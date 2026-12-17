"""导图卡片服务：树结构读写、挂载排序、移动防成环、删除清理孤儿锚点。

卡片树约定：
- `parent_id = NULL` 且 float_origin 为空值时为普通根，否则为自由卡片，坐标为画布绝对坐标。
- `sort_index` 浮点，末尾 = max + 100，插到两者之间取中点，间距过小则整层重排；
- 删除卡片走级联删子树，随后清理「已无任何卡片引用」的锚点与截图文件。
"""
from __future__ import annotations

import time
import uuid
from pathlib import Path
from typing import Any

from db import repository as repo

SORT_STEP = 100.0
MIN_GAP = 0.02
ROOT_CONTENT = "项目导图"


class CardError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _now() -> int:
    return int(time.time() * 1000)


def _row(conn, card_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
    return dict(row) if row else None


def list_cards(conn) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.*, a.doc_md5 AS anchor_md5, a.page AS anchor_page,
               a.quote_text AS anchor_quote, a.crop_image AS anchor_crop,
               a.color AS anchor_color
          FROM cards c
          LEFT JOIN anchors a ON a.id = c.anchor_id
         ORDER BY c.sort_index, c.created_at
        """
    ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["tags"] = _parse_tags(d.get("tags"))
        d["anchor"] = (
            {
                "md5": d.pop("anchor_md5"),
                "page": d.pop("anchor_page"),
                "quote": d.pop("anchor_quote"),
                "crop": d.pop("anchor_crop"),
                "color": d.pop("anchor_color"),
            }
            if d.get("anchor_id")
            else None
        )
        if not d.get("anchor_id"):
            d.pop("anchor_md5", None)
            d.pop("anchor_page", None)
            d.pop("anchor_quote", None)
            d.pop("anchor_crop", None)
            d.pop("anchor_color", None)
        out.append(d)
    return out


def _parse_tags(raw) -> list[str]:
    import json

    if not raw:
        return []
    try:
        val = json.loads(raw) if isinstance(raw, str) else raw
        return [str(t) for t in val] if isinstance(val, list) else []
    except Exception:
        return []


def ensure_root(conn, case_id: str) -> dict[str, Any]:
    row = conn.execute(
        "SELECT * FROM cards WHERE case_id = ? AND parent_id IS NULL AND float_origin IS NULL ORDER BY created_at LIMIT 1",
        (case_id,),
    ).fetchone()
    if row:
        return dict(row)
    case_row = conn.execute("SELECT name FROM cases WHERE id = ?", (case_id,)).fetchone()
    root_title = (case_row["name"] or "").strip() if case_row else ""
    if not root_title:
        root_title = ROOT_CONTENT
    now = _now()
    cid = f"root-{uuid.uuid4().hex[:12]}"
    with repo.transaction(conn):
        conn.execute(
            """INSERT INTO cards
               (id, case_id, parent_id, sort_index, heading_level, content, summary,
                color, tags, anchor_id, is_expanded, custom_dx, custom_dy, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (cid, case_id, None, 0.0, 1, root_title, "", "#E8EAED", "[]", None, 1, 0.0, 0.0, now, now),
        )
    return _row(conn, cid) or {}


def _children(conn, parent_id: str | None) -> list[dict[str, Any]]:
    if parent_id is None:
        rows = conn.execute(
            "SELECT * FROM cards WHERE parent_id IS NULL AND float_origin IS NULL ORDER BY sort_index"
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM cards WHERE parent_id = ? ORDER BY sort_index", (parent_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def next_sort(conn, parent_id: str | None) -> float:
    kids = _children(conn, parent_id)
    return (max((k["sort_index"] for k in kids), default=0.0)) + SORT_STEP


def _renumber(conn, parent_id: str | None) -> None:
    kids = _children(conn, parent_id)
    for i, k in enumerate(kids):
        conn.execute("UPDATE cards SET sort_index = ? WHERE id = ?", ((i + 1) * SORT_STEP, k["id"]))


def create_card(
    conn,
    case_id: str,
    *,
    parent_id: str | None,
    content: str = "",
    color: str = "#8A949E",
    heading_level: int = 0,
    anchor_id: str | None = None,
    card_id: str | None = None,
    sort_index: float | None = None,
    tags: list[str] | None = None,
    is_expanded: int = 1,
) -> dict[str, Any]:
    if parent_id is not None and _row(conn, parent_id) is None:
        raise CardError("父节点不存在", 404)
    if card_id and _row(conn, card_id) is not None:
        raise CardError("卡片 ID 已存在", 409)
    now = _now()
    cid = card_id or f"c-{uuid.uuid4().hex[:12]}"
    import json

    with repo.transaction(conn):
        conn.execute(
            """INSERT INTO cards
               (id, case_id, parent_id, sort_index, heading_level, content, summary,
                color, tags, anchor_id, is_expanded, custom_dx, custom_dy, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cid,
                case_id,
                parent_id,
                sort_index if sort_index is not None else next_sort(conn, parent_id),
                0 if parent_id is None else heading_level,
                content,
                "",
                color,
                json.dumps(tags or [], ensure_ascii=False),
                anchor_id,
                is_expanded,
                0.0,
                0.0,
                now,
                now,
            ),
        )
        # 新卡片落地后，父节点自动展开，否则用户看不到刚建的东西
        if parent_id:
            conn.execute("UPDATE cards SET is_expanded = 1 WHERE id = ?", (parent_id,))
    return _row(conn, cid) or {}


def update_card(conn, card_id: str, fields: dict[str, Any]) -> dict[str, Any]:
    if _row(conn, card_id) is None:
        raise CardError("卡片不存在", 404)
    allowed = {"content", "summary", "color", "is_expanded", "heading_level", "tags", "custom_dx", "custom_dy"}
    sets, vals = [], []
    import json

    for k, v in fields.items():
        if k not in allowed or v is None:
            continue
        sets.append(f"{k} = ?")
        vals.append(json.dumps(v, ensure_ascii=False) if k == "tags" and isinstance(v, list) else v)
    if not sets:
        return _row(conn, card_id) or {}
    with repo.transaction(conn):
        conn.execute(
            f"UPDATE cards SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            (*vals, _now(), card_id),
        )
        if fields.get("color"):
            conn.execute("UPDATE anchors SET color = ?, updated_at = ? WHERE id = (SELECT anchor_id FROM cards WHERE id = ?)",
                         (fields["color"], _now(), card_id))
    return _row(conn, card_id) or {}


def _ancestors(conn, card_id: str) -> list[str]:
    out: list[str] = []
    cur = _row(conn, card_id)
    while cur and cur.get("parent_id"):
        out.append(cur["parent_id"])
        cur = _row(conn, cur["parent_id"])
    return out


def move_card(
    conn,
    card_id: str,
    *,
    parent_id: str | None,
    before_id: str | None = None,
    after_id: str | None = None,
    sort_index: float | None = None,
    position: tuple[float, float] | None = None,
) -> dict[str, Any]:
    card = _row(conn, card_id)
    if card is None:
        raise CardError("卡片不存在", 404)
    if card["parent_id"] is None and card["float_origin"] is None and len(_children(conn, None)) < 2:
        raise CardError("根节点不能移动", 400)
    if position is not None:
        if any(v is not None for v in (parent_id, before_id, after_id, sort_index)):
            raise CardError("自由放置不能同时调整层级", 400)
        # Detachment keeps the original slot until the first free drag.
        with repo.transaction(conn):
            conn.execute(
                """UPDATE cards SET float_origin=COALESCE(parent_id,''), parent_id=NULL,
                   custom_dx=?, custom_dy=?, updated_at=? WHERE id=?""",
                (*position, _now(), card_id),
            )
        return _row(conn, card_id) or {}
    if parent_id is not None:
        if _row(conn, parent_id) is None:
            raise CardError("目标父节点不存在", 404)
        if parent_id == card_id or card_id in _ancestors(conn, parent_id):
            raise CardError("不能把节点挂到自己的子孙上（会成环）", 400)

    kids = [k for k in _children(conn, parent_id) if k["id"] != card_id]
    if parent_id and kids and not before_id and not after_id and sort_index is None:
        before_id = kids[len(kids) // 2]["id"]
    if sort_index is not None:
        # 撤销/重做要精确还原顺序，直接给定 sort_index（跳过参照节点计算）
        new_sort = float(sort_index)
    elif before_id:
        idx = next((i for i, k in enumerate(kids) if k["id"] == before_id), None)
        if idx is None:
            raise CardError("排序参照节点不在目标层级", 400)
        prev_sort = kids[idx - 1]["sort_index"] if idx > 0 else kids[idx]["sort_index"] - 2 * SORT_STEP
        new_sort = (prev_sort + kids[idx]["sort_index"]) / 2
        if abs(kids[idx]["sort_index"] - prev_sort) < MIN_GAP:
            _renumber(conn, parent_id)
            return move_card(conn, card_id, parent_id=parent_id, before_id=before_id)
    elif after_id:
        idx = next((i for i, k in enumerate(kids) if k["id"] == after_id), None)
        if idx is None:
            raise CardError("排序参照节点不在目标层级", 400)
        next_sort = kids[idx + 1]["sort_index"] if idx + 1 < len(kids) else kids[idx]["sort_index"] + 2 * SORT_STEP
        new_sort = (kids[idx]["sort_index"] + next_sort) / 2
        if abs(next_sort - kids[idx]["sort_index"]) < MIN_GAP:
            _renumber(conn, parent_id)
            return move_card(conn, card_id, parent_id=parent_id, after_id=after_id)
    else:
        new_sort = (max((k["sort_index"] for k in kids), default=0.0)) + SORT_STEP

    with repo.transaction(conn):
        conn.execute(
            "UPDATE cards SET parent_id = ?, sort_index = ?, float_origin=NULL, custom_dx=0, custom_dy=0, updated_at = ? WHERE id = ?",
            (parent_id, new_sort, _now(), card_id),
        )
        if parent_id:
            conn.execute("UPDATE cards SET is_expanded = 1 WHERE id = ?", (parent_id,))
    return _row(conn, card_id) or {}


def _subtree_ids(conn, card_id: str) -> list[str]:
    out = [card_id]
    stack = [card_id]
    while stack:
        cur = stack.pop()
        for k in conn.execute("SELECT id FROM cards WHERE parent_id = ?", (cur,)).fetchall():
            out.append(k["id"])
            stack.append(k["id"])
    return out


def delete_card(conn, case_dir: Path, card_id: str) -> dict[str, Any]:
    card = _row(conn, card_id)
    if card is None:
        raise CardError("卡片不存在", 404)
    if card["parent_id"] is None and card["float_origin"] is None and len(_children(conn, None)) < 2:
        raise CardError("根节点不能删除", 400)

    ids = _subtree_ids(conn, card_id)
    anchor_ids: list[str] = []
    for cid in ids:
        row = _row(conn, cid)
        if row and row.get("anchor_id"):
            anchor_ids.append(row["anchor_id"])

    with repo.transaction(conn):
        conn.execute("DELETE FROM cards WHERE id = ?", (card_id,))
        # 级联删子树（显式做一次，确保外键 PRAGMA 关闭的旧库也能删干净）
        if len(ids) > 1:
            q = ",".join("?" * len(ids[1:]))
            conn.execute(f"DELETE FROM cards WHERE id IN ({q})", tuple(ids[1:]))

        orphans: list[dict[str, Any]] = []
        for aid in set(anchor_ids):
            still = conn.execute("SELECT 1 FROM cards WHERE anchor_id = ? LIMIT 1", (aid,)).fetchone()
            if still:
                continue
            row = conn.execute("SELECT * FROM anchors WHERE id = ?", (aid,)).fetchone()
            if row is None:
                continue
            orphans.append(dict(row))
            conn.execute("DELETE FROM anchors WHERE id = ?", (aid,))

    removed_files = []
    # Outside a history transaction, the caller has no crop archive.
    for anchor in ([] if conn.in_transaction else orphans):
        crop = anchor.get("crop_image")
        if not crop or Path(crop).name != crop:
            continue
        path = Path(case_dir) / ".smap_work" / "assets" / crop
        try:
            if path.exists():
                path.unlink()
                removed_files.append(crop)
        except OSError:
            pass

    return {
        "deleted_cards": ids,
        "orphan_anchors": [a["id"] for a in orphans],
        "removed_files": removed_files,
    }


def set_level(conn, case_id: str, level: int) -> dict[str, int]:
    """一级从每棵树的根算起。一次事务更新分支，不改变叶节点、内容、挂载或排序。"""
    if level < 1:
        raise CardError("层级应从第 1 级开始")
    with repo.transaction(conn):
        children = {}
        for row in conn.execute("SELECT id, parent_id FROM cards WHERE case_id=? AND float_origin IS NULL", (case_id,)):
            children.setdefault(row["parent_id"], []).append(row["id"])
        changes = {}
        queue = [(k, 1) for k in children.get(None, [])]
        while queue:
            key, depth = queue.pop()
            if key not in children:
                continue
            changes[key] = int(depth < level)
            queue.extend((kid, depth + 1) for kid in children[key])
        conn.executemany("UPDATE cards SET is_expanded=? WHERE id=? AND case_id=? AND is_expanded<>?",
                         [(v, k, case_id, v) for k,v in changes.items()])
    return changes
