"""Per-case, in-process undo. Only touched rows and displaced crops are retained.
Temporary triggers capture cascading deletes without copying the entire case or any PDFs.
"""
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
import threading

from db import repository as repo

_KEYS = {"anchors": "id", "cards": "id", "documents": "md5"}
_lock = threading.RLock()
_sessions = OrderedDict()
_MAX_BYTES = 96 * 1024 * 1024


class Conflict(ValueError):
    pass


@dataclass
class Step:
    label: str
    focus: str | None
    rows: dict
    images: dict

    @property
    def size(self):
        return sum(len(data) for data in self.images.values())


def _stack(folder):
    path = repo.db_path(folder).resolve()
    key = (path, path.stat().st_ino)
    if key not in _sessions:
        if len(_sessions) >= 8:
            _sessions.popitem(last=False)
        _sessions[key] = ([], [])
    _sessions.move_to_end(key)
    return _sessions[key]


def forget(folder):
    with _lock:
        for key in list(_sessions):
            if key[0] == repo.db_path(folder).resolve():
                del _sessions[key]


def status(folder):
    with _lock:
        back, forward = _stack(folder)
        return {"undoDepth": len(back), "redoDepth": len(forward),
                "undoLabel": back[-1].label if back else "",
                "redoLabel": forward[-1].label if forward else ""}


def _row(conn, table, key):
    cols = "md5,sort_order" if table == "documents" else "*"
    r = conn.execute(f"SELECT {cols} FROM {table} WHERE {_KEYS[table]}=?", (key,)).fetchone()
    return dict(r) if r else None


def _watch(conn, seen, documents):
    for table in (["documents"] if documents else ["cards", "anchors"]):
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})")]
        if not cols:
            continue
        if documents:
            cols = ["md5", "sort_order"]
        def remember(key, *old, tab=table, fields=cols):
            seen.setdefault((tab, key), dict(zip(fields, old)) if old else None)
        conn.create_function("remember_" + table, -1, remember)
        for op in (["UPDATE"] if documents else ["INSERT", "DELETE", "UPDATE"]):
            key = _KEYS[table]
            args = "NEW." + key if op == "INSERT" else "OLD." + key + "".join(
                ',OLD."' + col.replace('"', '""') + '"' for col in cols)
            conn.execute(f"""CREATE TEMP TRIGGER hist_{table}_{op} BEFORE {op} ON main.{table}
                             BEGIN SELECT remember_{table}({args}); END""")


def _crop(folder, name):
    if not name or name != Path(name).name or name in ('.', '..'):
        return None
    assets = repo.work_dir(folder) / "assets"
    path = assets / name
    if repo.work_dir(folder).is_symlink() or assets.is_symlink() or path.is_symlink():
        raise Conflict("截图路径已变化，请重新打开项目")
    return path


def _diff(conn, folder, seen):
    delta, images = {}, {}
    for (table, key), old in seen.items():
        new = _row(conn, table, key)
        if old == new:
            continue
        if old and new:
            fields = [k for k in old if k != "updated_at" and old[k] != new[k]]
            if not fields:
                continue
            old, new = ({k: row[k] for k in fields} for row in (old, new))
        if table == "anchors" and old and old.get("crop_image"):
            name = old["crop_image"]
            path = _crop(folder, name)
            if path and path.is_file():
                images[name] = path.read_bytes()
        delta[table, key] = (old, new)
    return delta, images


def _discard_unused(conn, folder, images):
    for name in images:
        if not conn.execute("SELECT 1 FROM anchors WHERE crop_image=?", (name,)).fetchone():
            try:
                _crop(folder, name).unlink(missing_ok=True)
            except OSError:
                pass


def _drop(conn):
    for table in _KEYS:
        for op in ("INSERT", "UPDATE", "DELETE"):
            conn.execute(f"DROP TRIGGER IF EXISTS temp.hist_{table}_{op}")


@contextmanager
def record(conn, folder, label, focus=None, *, documents=False):
    """One top-level write transaction per user gesture. No OCR work under the lock."""
    with _lock:
        stacks = _stack(folder)
        seen = {}
        with repo.transaction(conn):
            _watch(conn, seen, documents)
            yield
            delta, images = _diff(conn, folder, seen)
            _drop(conn)
        if delta:
            back, forward = stacks
            forward.clear()
            back.append(Step(label, focus, delta, images))
            while len(back) > 60 or (len(back)>1 and sum(s.size for s in back)>_MAX_BYTES):
                back.pop(0)
            _discard_unused(conn, folder, images)


def _check(conn, rows):
    for (table, key), (target, expected) in rows.items():
        current = _row(conn, table, key)
        if expected is None:
            if current is None:
                continue
        elif current:
            if target is None:
                # OCR can finish asynchronously after a new clip is created.
                if current.get("created_at") == expected.get("created_at"):
                    continue
            elif all(current[k] == v for k,v in expected.items() if k != 'is_expanded'):
                continue
        raise Conflict("项目数据已改变，无法安全恢复这一步。请刷新后重试")


def _apply(conn, rows):
    conn.execute("PRAGMA defer_foreign_keys=ON")
    for table in ("anchors", "cards", "documents"):
        for (name, key), (target, expected) in rows.items():
            if name != table or target is None:
                continue
            columns = list(target)
            if expected is None:
                cols = ','.join('"'+c.replace('"','""')+'"' for c in columns)
                params = ','.join('?' for _ in columns)
                conn.execute(f"INSERT INTO {name} ({cols}) VALUES ({params})", tuple(target.values()))
            else:
                pairs = ','.join('"'+c.replace('"','""')+'"=?' for c in columns)
                conn.execute(f"UPDATE {name} SET {pairs} WHERE {_KEYS[name]}=?",
                             (*target.values(), key))
    for table in ("cards", "anchors"):
        for (name, key), (target, _) in rows.items():
            if table == name and target is None:
                conn.execute(f"DELETE FROM {name} WHERE {_KEYS[name]}=?", (key,))


def travel(conn, folder, redo=False):
    with _lock:
        source, dest = _stack(folder)[::(-1 if redo else 1)]
        if not source:
            raise Conflict("没有可重做的操作" if redo else "没有可撤销的操作")
        step = source[-1]
        documents = any(t == 'documents' for t, _ in step.rows)
        written, seen = [], {}
        try:
            with repo.transaction(conn):
                _check(conn, step.rows)
                _watch(conn, seen, documents)
                _apply(conn, step.rows)
                if not seen.keys() <= step.rows.keys():
                    raise Conflict("检测到新的关联数据，已取消恢复")
                delta, images = _diff(conn, folder, seen)
                _drop(conn)
                for name, data in step.images.items():
                    path = _crop(folder, name)
                    if path.exists():
                        if path.read_bytes() != data:
                            raise Conflict("截图已变化，已取消恢复")
                    else:
                        path.parent.mkdir(exist_ok=True)
                        with path.open("xb") as f:
                            written.append(path)
                            f.write(data)
                conn.execute("UPDATE cases SET updated_at=?", (repo.now_ms(),))
        except Exception:
            for path in written:
                path.unlink(missing_ok=True)
            raise
        source.pop()
        dest.append(Step(step.label, step.focus, delta, images))
        _discard_unused(conn, folder, images)
        return {"focus":step.focus, "label":step.label, "documents":documents}
