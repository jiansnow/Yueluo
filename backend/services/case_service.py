"""阅读库服务：新建项目 / 打开项目 / 扫描 / 文档导入（MD5 去重、密码本地托管）。

目录约定（与规格书 3.1 一致）：
  <项目目录>/.smap_work/
      workspace.sqlite
      assets/  ocr_cache/  backups/  page_cache/  documents/
文档原件复制进 documents/<md5>.pdf，项目自包含，便于后续 .smap 打包。
"""
from __future__ import annotations

from contextvars import ContextVar
import json
import shutil
import threading
import time
from pathlib import Path

import config
from db import repository as repo
from services import review_history as history
from services import pdf_service

_LOCK = threading.RLock()
_CACHE: dict[str, Path] = {}

SUBDIRS = ("assets", "ocr_cache", "backups", "page_cache", "documents")


class CaseError(Exception):
    """业务异常，路由层转成 4xx。"""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


# ---------------------------------------------------------------------------
# 注册表（跨重启记住外部目录的项目）
# ---------------------------------------------------------------------------
def _registry_path() -> Path:
    return config.ensure_dir(config.DATA_ROOT) / config.REGISTRY_FILENAME


def _load_registry() -> list[dict]:
    path = _registry_path()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return list(data.get("cases", []))
    except Exception:
        return []


def _hidden_ids() -> set[str]:
    path = _registry_path()
    if not path.exists():
        return set()
    return set(json.loads(path.read_text(encoding="utf-8")).get("removed_ids", []))


def _save_registry(items: list[dict], hidden: set[str] | None = None) -> None:
    path = _registry_path()
    tmp = path.with_suffix(".json.tmp")
    data = {"cases": items, "removed_ids": sorted(_hidden_ids() if hidden is None else hidden)}
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _register(case_id: str, name: str, case_dir: Path, created_at: int) -> None:
    with _LOCK:
        items = [i for i in _load_registry() if i.get("id") != case_id]
        items.append({"id": case_id, "name": name, "dir": str(case_dir), "created_at": created_at})
        _save_registry(items, _hidden_ids() - {case_id})
        _CACHE[case_id] = case_dir


def _unregister(case_id: str) -> None:
    with _LOCK:
        items = [i for i in _load_registry() if i.get("id") != case_id]
        _save_registry(items)
        _CACHE.pop(case_id, None)


# ---------------------------------------------------------------------------
# 扫描与定位
# ---------------------------------------------------------------------------
def _case_meta_from_db(case_dir: Path) -> dict | None:
    db_file = repo.db_path(case_dir)
    if not db_file.exists():
        return None
    conn = repo.connect(db_file)
    try:
        row = conn.execute("SELECT * FROM cases ORDER BY created_at LIMIT 1").fetchone()
        if row is None:
            return None
        doc_row = conn.execute(
            "SELECT COUNT(*) AS docs, COALESCE(SUM(page_count), 0) AS pages FROM documents WHERE case_id = ?",
            (row["id"],),
        ).fetchone()
        return {
            "id": row["id"],
            "name": row["name"],
            "dir": str(case_dir),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "doc_count": int(doc_row["docs"]),
            "page_total": int(doc_row["pages"]),
        }
    finally:
        conn.close()


def scan_cases() -> list[dict]:
    """注册表 + DATA_ROOT 下自动发现的项目，按更新时间倒序。"""
    with _LOCK:
        return _scan_cases_locked()


def _scan_cases_locked() -> list[dict]:
    hidden = _hidden_ids()
    found: dict[str, dict] = {}

    for item in _load_registry():
        case_dir = Path(item.get("dir", ""))
        meta = _case_meta_from_db(case_dir) if case_dir.exists() else None
        if meta and meta["id"] not in hidden:
            found[meta["id"]] = meta
            _CACHE[meta["id"]] = case_dir

    if config.DATA_ROOT.exists():
        for child in sorted(config.DATA_ROOT.iterdir()):
            if not child.is_dir() or (child / config.WORK_DIRNAME / config.DB_FILENAME).exists() is False:
                continue
            meta = _case_meta_from_db(child)
            if meta and meta["id"] not in hidden and meta["id"] not in found:
                found[meta["id"]] = meta
                _CACHE[meta["id"]] = child

    return sorted(found.values(), key=lambda m: m["updated_at"], reverse=True)


def _move_to_trash(target: Path) -> None:
    """只能移入系统废纸篓，系统拒绝时保留原件。"""
    if config.IS_WINDOWS:
        try:
            from services.windows_recycle import recycle
            recycle(target)
        except Exception as exc:
            raise CaseError("无法移入系统回收站，请检查目录、权限和文件占用，或选择仅移除记录。") from exc
        return
    if not config.IS_MACOS:
        raise CaseError("当前系统不支持移入废纸篓，请改选仅移除记录")
    try:
        from Foundation import NSFileManager, NSURL
        import objc
        with objc.autorelease_pool():
            url = NSURL.fileURLWithPath_(str(target))
            ok, _, error = NSFileManager.defaultManager().trashItemAtURL_resultingItemURL_error_(url, None, None)
            if not ok:
                raise CaseError(f"无法移入废纸篓，文件已保留。{error.localizedDescription() if error else ''}")
    except CaseError:
        raise
    except Exception as exc:
        raise CaseError("无法使用系统废纸篓，请检查目录权限") from exc


def remove_case(case_id: str, expected_dir: str, mode: str) -> None:
    if mode not in {"record", "trash"}:
        raise CaseError("请选择删除方式")
    with _LOCK:
        folder, meta = resolve_case(case_id)
        if not expected_dir or meta.get("id") != case_id or str(folder) != expected_dir:
            raise CaseError("项目目录已变化，请刷新阅读库后重试", 409)
        items = _load_registry()
        hidden = _hidden_ids()
        if mode == "trash":
            from services import job_service
            if job_service.active():
                raise CaseError("文档任务仍在运行，请在任务结束后删除文件", 409)
            # Windows 上空着的文件句柄会让整目录移不进回收站，先把渲染缓存里的 PDF 关掉
            from services import pdf_service
            pdf_service.close_cache()
            work = repo.work_dir(folder)
            junction = getattr(Path, "is_junction", lambda p: False)
            if (junction(folder) or junction(work) or folder.is_symlink() or work.is_symlink() or repo.db_path(folder).is_symlink()
                    or not work.is_dir() or not repo.db_path(folder).is_file()):
                raise CaseError("项目目录已变更或使用了链接，无法安全删除文件", 409)
            # 混合目录中可能另存了律师的原件，绝不能连同外层目录一起移动。
            owned = (folder.resolve().parent == config.DATA_ROOT.resolve()
                     and all(p.name in (config.WORK_DIRNAME, ".DS_Store") for p in folder.iterdir()))
            target = folder if owned else work
        _save_registry([i for i in items if i.get("id") != case_id], hidden | {case_id})
        if mode == "trash":
            try:
                _move_to_trash(target)
            except Exception:
                _save_registry(items, hidden)
                raise
        history.forget(folder)
        _CACHE.pop(case_id, None)
        for digest, directory in list(_DOC_CACHE.items()):
            if directory == folder:
                _DOC_CACHE.pop(digest, None)


def resolve_case(case_id: str) -> tuple[Path, dict]:
    case_dir = _CACHE.get(case_id)
    if case_dir is None:
        for item in _load_registry():
            if item.get("id") == case_id:
                case_dir = Path(item["dir"])
                _CACHE[case_id] = case_dir
                break
    if case_dir is None:
        for meta in scan_cases():
            if meta["id"] == case_id:
                case_dir = Path(meta["dir"])
                break
    if case_dir is None or not case_dir.exists():
        raise CaseError("项目不存在或目录已被移动", 404)
    return case_dir, _case_meta_from_db(case_dir) or {}


# ---------------------------------------------------------------------------
# 新建项目 / 打开项目
# ---------------------------------------------------------------------------
def _bootstrap_workdir(case_dir: Path) -> None:
    work = repo.work_dir(case_dir)
    config.ensure_dir(work)
    for sub in SUBDIRS:
        config.ensure_dir(work / sub)


def create_case(name: str, directory: str | None = None) -> dict:
    name = (name or "").strip()
    if not name:
        raise CaseError("项目名不能为空")
    if name in (".", "..") or Path(name).name != name:
        raise CaseError("项目名称不能包含目录路径")
    base = Path(directory).expanduser() if directory else config.DATA_ROOT
    case_dir = base / name
    if (case_dir / config.WORK_DIRNAME / config.DB_FILENAME).exists():
        raise CaseError(f"该目录下已存在同名项目：{case_dir}", 409)

    config.ensure_dir(case_dir)
    _bootstrap_workdir(case_dir)

    conn = repo.init_db(repo.db_path(case_dir))
    ts = repo.now_ms()
    case_id = repo.new_id()
    try:
        with repo.transaction(conn):
            conn.execute(
                "INSERT INTO cases(id, name, created_at, updated_at) VALUES(?,?,?,?)",
                (case_id, name, ts, ts),
            )
    finally:
        conn.close()

    _register(case_id, name, case_dir, ts)
    return _case_meta_from_db(case_dir) or {"id": case_id, "name": name, "dir": str(case_dir)}


def open_case(directory: str) -> dict:
    case_dir = Path(directory).expanduser().resolve()
    if not case_dir.exists() or not case_dir.is_dir():
        raise CaseError("目录不存在", 404)

    db_file = repo.db_path(case_dir)
    if not db_file.exists():
        raise CaseError("该目录不是阅络 · 结构化阅读项目目录（缺少 .smap_work/workspace.sqlite）", 400)

    _bootstrap_workdir(case_dir)
    conn = repo.init_db(db_file)
    try:
        row = conn.execute("SELECT * FROM cases ORDER BY created_at LIMIT 1").fetchone()
        if row is None:
            ts = repo.now_ms()
            case_id = repo.new_id()
            with repo.transaction(conn):
                conn.execute(
                    "INSERT INTO cases(id, name, created_at, updated_at) VALUES(?,?,?,?)",
                    (case_id, case_dir.name, ts, ts),
                )
            created = ts
        else:
            case_id, created = row["id"], row["created_at"]
            # 项目目录被整份复制出来时，库里的 id 会和原件撞车：换发新 id，避免两个目录互相顶掉
            if _id_taken_elsewhere(case_id, case_dir):
                case_id = _reissue_case_id(conn, case_id)
                created = repo.now_ms()
    finally:
        conn.close()

    _register(case_id, case_dir.name, case_dir, created)
    return _case_meta_from_db(case_dir) or {"id": case_id, "name": case_dir.name, "dir": str(case_dir)}


def _id_taken_elsewhere(case_id: str, case_dir: Path) -> bool:
    target = str(case_dir.resolve())
    for item in _load_registry():
        if item.get("id") == case_id and str(Path(item.get("dir", "")).resolve()) != target:
            return Path(item.get("dir", "")).exists()
    return False


def _reissue_case_id(conn, old_id: str) -> str:
    """换发新项目 id：先插新行 → 迁移子表 → 删旧行（满足外键约束的唯一顺序）。"""
    row = conn.execute("SELECT * FROM cases WHERE id = ?", (old_id,)).fetchone()
    if row is None:
        return old_id
    new_id = repo.new_id()
    with repo.transaction(conn):
        conn.execute(
            "INSERT INTO cases(id, name, external_case_id, created_at, updated_at) VALUES(?,?,?,?,?)",
            (new_id, row["name"], row["external_case_id"], row["created_at"], repo.now_ms()),
        )
        conn.execute("UPDATE documents SET case_id = ? WHERE case_id = ?", (new_id, old_id))
        conn.execute("UPDATE cards SET case_id = ? WHERE case_id = ?", (new_id, old_id))
        conn.execute("DELETE FROM cases WHERE id = ?", (old_id,))
    return new_id


def rename_case(case_id: str, name: str) -> dict:
    name = (name or "").strip()
    if not name:
        raise CaseError("项目名不能为空")
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with repo.transaction(conn):
            conn.execute(
                "UPDATE cases SET name = ?, updated_at = ? WHERE id = ?", (name, repo.now_ms(), case_id)
            )
    finally:
        conn.close()
    return _case_meta_from_db(case_dir) or {}


# ---------------------------------------------------------------------------
# 文档导入
# ---------------------------------------------------------------------------
request_case: ContextVar[str | None] = ContextVar("request_case", default=None)
_DOC_CACHE: dict[str, Path] = {}


def resolve_document(md5: str) -> tuple[Path, dict]:
    """按文档 MD5 反查所在项目目录与文档行（跨项目扫描，结果缓存）。"""
    def _query(case_dir: Path) -> dict | None:
        db_file = repo.db_path(case_dir)
        if not db_file.exists():
            return None
        conn = repo.connect(db_file)
        try:
            row = conn.execute("SELECT * FROM documents WHERE md5 = ?", (md5,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    scoped = request_case.get()
    if scoped:
        case_dir, _ = resolve_case(scoped)
        row = _query(case_dir)
        if row and row["case_id"] == scoped:
            return case_dir, row
        raise CaseError("当前项目内找不到这份文档", 404)

    cached_dir = _DOC_CACHE.get(md5)
    if cached_dir is not None:
        row = _query(cached_dir)
        if row:
            return cached_dir, row

    for meta in scan_cases():
        case_dir = Path(meta["dir"])
        row = _query(case_dir)
        if row:
            _DOC_CACHE[md5] = case_dir
            return case_dir, row

    raise CaseError("文档不存在（可能已被移除）", 404)


def document_password(doc: dict) -> str | None:
    """文档密码（仅本地库内明文托管，接口层永不回传）。"""
    return doc.get("passwd")


def list_documents(case_id: str) -> list[dict]:
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        rows = conn.execute(
            "SELECT md5, case_id, logical_vol, display_name, file_path, page_count, has_text_layer,"
            "       ocr_status, sort_order, page_offset, (passwd IS NOT NULL) AS has_password"
            " FROM documents WHERE case_id = ? ORDER BY sort_order, display_name, md5",
            (case_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def reorder_documents(case_id: str, previous: list[str], order: list[str]) -> dict:
    """一次写入本项目的展示顺序，保留 PDF、指纹、摘录和页码。"""
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with history.record(conn, case_dir, "文档排序", documents=True):
            rows = conn.execute(
                "SELECT md5 FROM documents WHERE case_id=? ORDER BY sort_order, display_name, md5",
                (case_id,),
            ).fetchall()
            current = [row["md5"] for row in rows]
            if previous != current:
                raise CaseError("文档列表已变化，请按最新列表重新拖动", 409)
            if len(order) != len(current) or set(order) != set(current):
                raise CaseError("排序需要包含本项目全部文档，且不能重复", 400)
            if order != current:
                conn.executemany(
                    "UPDATE documents SET sort_order=? WHERE case_id=? AND md5=?",
                    [(i * 10, case_id, md5) for i, md5 in enumerate(order, 1)],
                )
                conn.execute("UPDATE cases SET updated_at=? WHERE id=?", (repo.now_ms(), case_id))
            updated_at = conn.execute("SELECT updated_at FROM cases WHERE id=?", (case_id,)).fetchone()[0]
        return {"updated_at": updated_at}
    finally:
        conn.close()


def _next_sort_order(conn, case_id: str) -> int:
    row = conn.execute(
        "SELECT COALESCE(MAX(sort_order), 0) AS m FROM documents WHERE case_id = ?", (case_id,)
    ).fetchone()
    return int(row["m"]) + 10


def import_document(
    case_id: str,
    src_path: Path,
    display_name: str | None = None,
    password: str | None = None,
    logical_vol: str | None = None,
) -> dict:
    """把一个 PDF 纳入项目：MD5 去重 → 加密探测 → 复制入库 → 写 documents。

    注意：src_path 会被**移动**进 `<项目>/.smap_work/documents/<md5>.pdf`（不重复写盘，
    500MB 文档也不做二次拷贝）。因此调用方只应传**临时文件或副本**；上传路由正是把
    上传流先落到 DATA_ROOT/.tmp 再交给这里，绝不触碰用户的原件。
    """
    case_dir, _ = resolve_case(case_id)
    src_path = Path(src_path)
    name = (display_name or src_path.name).strip()

    md5 = pdf_service.md5_of(src_path)

    conn = repo.open_case_db(case_dir)
    try:
        existing = conn.execute(
            "SELECT md5, display_name FROM documents WHERE md5 = ?", (md5,)
        ).fetchone()
        if existing:
            return {
                "status": "duplicate",
                "md5": md5,
                "display_name": existing["display_name"],
                "message": "同一份文档（MD5 相同）已在库中，未重复导入",
            }

        probe = pdf_service.probe_pdf(src_path, password)
        if probe["status"] in {"needs_password", "bad_password", "error"}:
            return {"status": probe["status"], "md5": md5, "message": probe.get("message", "")}

        dest_dir = config.ensure_dir(repo.work_dir(case_dir) / "documents")
        dest = dest_dir / f"{md5}.pdf"
        if dest.exists():
            dest.unlink()
        shutil.move(str(src_path), str(dest))

        ts = repo.now_ms()
        with repo.transaction(conn):
            conn.execute(
                "INSERT INTO documents(md5, case_id, logical_vol, display_name, file_path, page_count,"
                " has_text_layer, ocr_status, passwd, sort_order, page_offset)"
                " VALUES(?,?,?,?,?,?,?,'none',?,?,0)",
                (
                    md5,
                    case_id,
                    logical_vol,
                    name,
                    str(dest),
                    int(probe["page_count"]),
                    int(probe["has_text_layer"]),
                    password,
                    _next_sort_order(conn, case_id),
                ),
            )
            conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (ts, case_id))

        return {
            "status": "imported",
            "md5": md5,
            "display_name": name,
            "page_count": int(probe["page_count"]),
            "has_text_layer": int(probe["has_text_layer"]),
            "encrypted": bool(probe.get("encrypted")),
            "message": "",
        }
    finally:
        conn.close()


def update_document(case_id: str, md5: str, fields: dict) -> dict:
    case_dir, _ = resolve_case(case_id)
    allowed = {"display_name", "logical_vol", "sort_order", "page_offset"}
    updates = {k: v for k, v in fields.items() if k in allowed and v is not None}
    if not updates:
        raise CaseError("没有可更新的字段")
    conn = repo.open_case_db(case_dir)
    try:
        sets = ", ".join(f"{k} = ?" for k in updates)
        with repo.transaction(conn):
            cur = conn.execute(
                f"UPDATE documents SET {sets} WHERE case_id = ? AND md5 = ?",
                (*updates.values(), case_id, md5),
            )
            if cur.rowcount == 0:
                raise CaseError("文档不存在", 404)
        row = conn.execute("SELECT * FROM documents WHERE md5 = ?", (md5,)).fetchone()
        return dict(row) if row else {}
    finally:
        conn.close()


def delete_document(case_id: str, md5: str, remove_file: bool = True) -> dict:
    """移除文档：先清锚点截图，再删记录（FK 级联删 anchors），最后删文件。"""
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    work = repo.work_dir(case_dir)
    try:
        row = conn.execute(
            "SELECT file_path FROM documents WHERE case_id = ? AND md5 = ?", (case_id, md5)
        ).fetchone()
        if row is None:
            raise CaseError("文档不存在", 404)

        assets = [r["crop_image"] for r in conn.execute(
            "SELECT crop_image FROM anchors WHERE doc_md5 = ?", (md5,)
        ).fetchall() if r["crop_image"]]

        with repo.transaction(conn):
            conn.execute("DELETE FROM documents WHERE case_id = ? AND md5 = ?", (case_id, md5))

        for crop in assets:
            f = work / "assets" / crop
            if f.exists():
                f.unlink()
        if remove_file:
            f = Path(row["file_path"])
            if f.exists():
                f.unlink()
        return {"status": "deleted", "md5": md5, "removed_assets": len(assets)}
    finally:
        conn.close()


def touch_case(case_id: str) -> None:
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with repo.transaction(conn):
            conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (repo.now_ms(), case_id))
    finally:
        conn.close()


def sweep_stale_documents(case_id: str) -> int:
    """清理「文件已不存在」的孤儿记录，返回清理条数（打开项目时兜底用）。"""
    case_dir, _ = resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    removed = 0
    try:
        rows = conn.execute(
            "SELECT md5, file_path FROM documents WHERE case_id = ?", (case_id,)
        ).fetchall()
        for r in rows:
            if not Path(r["file_path"]).exists():
                with repo.transaction(conn):
                    conn.execute("DELETE FROM documents WHERE md5 = ?", (r["md5"],))
                removed += 1
        return removed
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 一键统一 A4（pypdf 矢量重排 + 锚点仿射变换 + 新 MD5 原子迁移）
# ---------------------------------------------------------------------------
def normalize_a4_document(md5: str, pages: list[int], force_portrait: bool = False) -> dict:
    """把指定页重排成 A4，并保证「调整前后所有红框严丝合缝不偏移」。

    步骤：备份原件 → 生成新 PDF → 算新 MD5 → 同一 SQLite 事务里迁移 documents.row 与
    anchors.doc_md5/rect → 落盘换名 → 清理旧件 → 后台重裁受影响缩略图。
    """
    import shutil
    import threading

    from services import anchor_service

    case_dir, doc = resolve_document(md5)
    password = doc.get("passwd")
    old_path = Path(doc["file_path"])
    work = repo.work_dir(case_dir)

    backup_dir = config.ensure_dir(work / "backups")
    backup_path = backup_dir / f"{md5}.pdf"
    if not backup_path.exists():
        shutil.copy2(old_path, backup_path)

    tmp_dir = config.ensure_dir(work / "tmp")
    tmp_new = tmp_dir / f"normalized-{repo.new_id()}.pdf"

    started = time.perf_counter()
    info = pdf_service.normalize_a4(old_path, tmp_new, pages, force_portrait, password)

    if not info["transformed"]:
        tmp_new.unlink(missing_ok=True)
        return {
            "status": "unchanged",
            "md5": md5,
            "page_count": info["page_count"],
            "pages": [],
            "anchors_updated": 0,
            "backup_path": str(backup_path),
            "elapsed_ms": pdf_service.elapsed_ms(started),
            "force_portrait": force_portrait,
            "message": "选中的页面本来就已经是标准 A4，未改动文件",
        }

    new_md5 = pdf_service.md5_of(tmp_new)

    if new_md5 == md5:
        tmp_new.unlink(missing_ok=True)
        return {
            "status": "unchanged",
            "md5": md5,
            "pages": info["transformed"],
            "elapsed_ms": pdf_service.elapsed_ms(started),
            "message": "这些页本来就不是可改动的尺寸，文件未变化",
        }

    docs_dir = config.ensure_dir(work / "documents")
    new_path = docs_dir / f"{new_md5}.pdf"

    conn = repo.open_case_db(case_dir)
    try:
        clash = conn.execute(
            "SELECT display_name FROM documents WHERE md5 = ?", (new_md5,)
        ).fetchone()
        if clash is not None:
            tmp_new.unlink(missing_ok=True)
            raise CaseError(
                f"统一 A4 后生成的文档与本项目另一份「{clash['display_name']}」内容完全一致"
                "（同一份文档的另一个版本）。请先移除那一份，再执行统一 A4。",
                409,
            )

        if new_path.exists():
            new_path.unlink()
        shutil.move(str(tmp_new), str(new_path))

        transformed = info["transforms"]
        try:
            with repo.transaction(conn):
                conn.execute("PRAGMA defer_foreign_keys = ON")
                moved = anchor_service.apply_transform(conn, md5, new_md5, transformed)
                conn.execute(
                    "UPDATE documents SET md5 = ?, file_path = ? WHERE md5 = ?",
                    (new_md5, str(new_path), md5),
                )
                conn.execute(
                    "UPDATE cases SET updated_at = ? WHERE id = ?", (repo.now_ms(), doc["case_id"])
                )
        except Exception:
            # 事务失败：删掉新文件，原文件与备份都还在，项目不受影响
            new_path.unlink(missing_ok=True)
            raise
    finally:
        conn.close()

    # OCR 行框缓存也同步平移（M4 建索引后才有文件，这里做兼容迁移）
    _migrate_ocr_cache(work, md5, new_md5, transformed)

    history.forget(case_dir)
    old_path.unlink(missing_ok=True)
    _DOC_CACHE.pop(md5, None)

    anchor_ids = [a["id"] for a in moved["anchors"]]
    if anchor_ids:
        threading.Thread(
            target=anchor_service.recount_crops,
            args=(case_dir, anchor_ids),
            daemon=True,
            name="recount-crops",
        ).start()

    return {
        "status": "normalized",
        "old_md5": md5,
        "md5": new_md5,
        "page_count": info["page_count"],
        "pages": info["transformed"],
        "force_portrait": force_portrait,
        "anchors_updated": moved["updated"],
        "backup_path": str(backup_path),
        "elapsed_ms": pdf_service.elapsed_ms(started),
    }


def _migrate_ocr_cache(work: Path, old_md5: str, new_md5: str, transforms: dict[int, dict]) -> None:
    """把 ocr_cache/<old_md5>.jsonl 的行框按同一仿射变换迁移成新 md5 文件。"""
    import json

    src = work / "ocr_cache" / f"{old_md5}.jsonl"
    if not src.exists():
        return
    dst = work / "ocr_cache" / f"{new_md5}.jsonl"
    try:
        with src.open("r", encoding="utf-8") as fin, dst.open("w", encoding="utf-8") as fout:
            for line in fin:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except Exception:
                    continue
                page = int(item.get("page") or item.get("p") or 0)
                t = transforms.get(page)
                if t and all(k in item for k in ("x1", "y1", "x2", "y2")):
                    s, tx, ty = t["scale"], t["tx"], t["ty"]
                    item["x1"] = item["x1"] * s + tx
                    item["y1"] = item["y1"] * s + ty
                    item["x2"] = item["x2"] * s + tx
                    item["y2"] = item["y2"] * s + ty
                fout.write(json.dumps(item, ensure_ascii=False) + "\n")
        src.unlink(missing_ok=True)
    except Exception:
        dst.unlink(missing_ok=True)
