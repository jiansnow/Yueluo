"""锚点与卡片写入服务。

M2 的数据流：右侧框选/划词 → 先落 `anchors`（零等待）→ 同一请求内创建一张 `cards`
→ 再调 enrich 裁缩略图 + 局部离线 OCR，把原文回填到 anchor.quote_text 与 card.content。

硬规则（与 M3 导图一致）：新卡片默认落在指定父节点的**下一级末尾**
（`parent_id = 目标节点`, `sort_index = 同级最大值 + 100`），绝不落平级。
"""
from __future__ import annotations

from pathlib import Path
import math
import tempfile

from db import repository as repo
from services import review_history as history
from services.paragraphs import paragraphs
from services import ocr_service, pdf_service

DEFAULT_COLOR = "#C83E37"
SORT_STEP = 100.0


def _next_sort_index(conn, case_id: str, parent_id: str | None) -> float:
    if parent_id:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_index), 0) AS m FROM cards WHERE case_id = ? AND parent_id = ?",
            (case_id, parent_id),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_index), 0) AS m FROM cards WHERE case_id = ? AND parent_id IS NULL",
            (case_id,),
        ).fetchone()
    return float(row["m"]) + SORT_STEP


def create_anchor(
    case_dir: Path,
    md5: str,
    case_id: str,
    page: int,
    rect: tuple[float, float, float, float],
    subtype: str = "Square",
    color: str = DEFAULT_COLOR,
    quote: str = "",
    parent_id: str | None = None,
    make_card: bool = True,
    heading_level: int = 0,
) -> dict:
    """建锚点（可选同时建卡片），返回 {anchor, card}。"""
    x1, y1, x2, y2 = rect
    if x2 < x1:
        x1, x2 = x2, x1
    if y2 < y1:
        y1, y2 = y2, y1

    ts = repo.now_ms()
    anchor_id = repo.new_id()
    card = None

    conn = repo.open_case_db(case_dir)
    try:
        with history.record(conn, case_dir, "新增摘录"):
            conn.execute(
                "INSERT INTO anchors(id, doc_md5, page, rect_x1, rect_y1, rect_x2, rect_y2,"
                " subtype, color, quote_text, created_at, updated_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (anchor_id, md5, page, x1, y1, x2, y2, subtype, color, quote, ts, ts),
            )
            if make_card:
                content = paragraphs(quote)
                card_id = repo.new_id()
                conn.execute(
                    "INSERT INTO cards(id, case_id, parent_id, sort_index, heading_level, content,"
                    " color, anchor_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (
                        card_id,
                        case_id,
                        parent_id,
                        _next_sort_index(conn, case_id, parent_id),
                        heading_level,
                        content,
                        color,
                        anchor_id,
                        ts,
                        ts,
                    ),
                )
                card = {
                    "id": card_id,
                    "case_id": case_id,
                    "parent_id": parent_id,
                    "content": content,
                    "color": color,
                    "anchor_id": anchor_id,
                }
                # 落卡后父节点自动展开（否则新卡片藏在折叠枝里，用户会以为没生成）
                if parent_id:
                    conn.execute("UPDATE cards SET is_expanded = 1 WHERE id = ?", (parent_id,))
            conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (ts, case_id))
    finally:
        conn.close()

    anchor = {
        "id": anchor_id,
        "doc_md5": md5,
        "page": page,
        "rect_x1": x1,
        "rect_y1": y1,
        "rect_x2": x2,
        "rect_y2": y2,
        "subtype": subtype,
        "color": color,
        "quote_text": quote,
        "crop_image": None,
        "created_at": ts,
        "updated_at": ts,
    }
    return {"anchor": anchor, "card": card}


def _read_source(conn, anchor_id: str, md5: str | None = None) -> dict:
    row = conn.execute("""
        SELECT a.*, d.file_path, d.passwd, d.case_id FROM anchors a
        JOIN documents d ON d.md5=a.doc_md5 WHERE a.id=?
    """, (anchor_id,)).fetchone()
    if not row or (md5 is not None and row["doc_md5"] != md5):
        raise ValueError("当前文档中没有这条摘录")
    return dict(row)


def _rectangle(row):
    return tuple(row[k] for k in ("rect_x1", "rect_y1", "rect_x2", "rect_y2"))


def _preview(source, rect, scale=2.5):
    return pdf_service.render_region_jpeg(Path(source["file_path"]), int(source["page"]),
                                          rect, scale=scale, password=source["passwd"])[0]


def preview_anchor(case_dir: Path, anchor_id: str, md5: str, *, ocr=False):
    """只读预览，不修改截图、笔记或原文。"""
    conn = repo.open_case_db(case_dir)
    try:
        src = _read_source(conn, anchor_id, md5)
    finally:
        conn.close()
    if ocr:
        res = ocr_service.region_ocr(Path(src["file_path"]), int(src["page"]), _rectangle(src),
                                     password=src["passwd"], crop_scale=3, force_image=True)
        return {"text": res.get("text", "").strip(), "engine": res.get("engine")}
    return _preview(src, _rectangle(src))


def _store_crop(case_dir: Path, jpeg: bytes) -> str:
    folder = repo.work_dir(case_dir) / "assets"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, suffix=".jpg", delete=False) as temp:
        try:
            temp.write(jpeg)
        except Exception:
            Path(temp.name).unlink(missing_ok=True)
            raise
        return Path(temp.name).name


def enrich_anchor(case_dir: Path, anchor_id: str, fill_quote: bool = True, crop_scale: float = 2.5,
                  *, md5: str | None = None, new_rect=None, previous_rect=None) -> dict:
    """裁图及识别成功后再提交新坐标。原文改变时保留用户另写的笔记。"""
    conn = repo.open_case_db(case_dir)
    crop_name = None
    committed = False
    try:
        src = _read_source(conn, anchor_id, md5)
        old_rect = _rectangle(src)
        rect = old_rect
        resizing = new_rect is not None
        if resizing:
            if previous_rect is not None and any(abs(a-b)>.001 for a,b in zip(previous_rect,old_rect)):
                raise ValueError("选框位置已变化，请重新调整")
            x1,y1,x2,y2 = new_rect
            if not all(math.isfinite(x) for x in new_rect) or x2-x1 < 1 or y2-y1 < 1:
                raise ValueError("框选范围过小")
            with pdf_service._LOCK:
                doc=pdf_service.open_document(Path(src["file_path"]), src["passwd"])
                page=doc[int(src["page"])-1]
                try:
                    left,bottom,right,top=page.get_bbox()
                finally:
                    page.close()
            rect=(max(left,x1), max(bottom,y1), min(right,x2), min(top,y2))
            if rect[2]-rect[0]<1 or rect[3]-rect[1]<1:
                raise ValueError("框选超出当前页面")
        try:
            jpeg = _preview(src, rect, crop_scale)
        except Exception as exc:
            if resizing:
                raise ValueError("新截图生成失败，已保留原选框") from exc
            jpeg = None
        try:
            ocr = ocr_service.region_ocr(Path(src["file_path"]), int(src["page"]), rect, password=src["passwd"])
        except Exception:
            ocr = {}
        text = (ocr.get("text") or "").strip()
        with (history.record(conn, case_dir, "调整选框") if resizing else repo.transaction(conn)):
            live = _read_source(conn, anchor_id, md5)
            # 避免较早发出的 OCR 回填覆盖用户刚调整的选框。
            if _rectangle(live) != old_rect or live["page"] != src["page"]:
                if resizing:
                    raise ValueError("选框位置已变化，请重试")
            else:
                previous = live["quote_text"] or ""
                quote = text if fill_quote and text and (resizing or not previous) else previous
                ts = repo.now_ms()
                if jpeg:
                    crop_name = _store_crop(case_dir, jpeg)
                conn.execute("""
                    UPDATE anchors SET rect_x1=?, rect_y1=?, rect_x2=?, rect_y2=?, quote_text=?,
                        crop_image=COALESCE(?,crop_image), updated_at=? WHERE id=?
                """, (*rect, quote, crop_name, ts, anchor_id))
                if fill_quote and text:
                    conn.execute("""
                        UPDATE cards SET content=?, updated_at=? WHERE anchor_id=?
                        AND (TRIM(content)='' OR (? AND content IN (?,?) AND content IS NOT NULL))
                    """, (text, ts, anchor_id, resizing, previous, paragraphs(previous)))
                if resizing:
                    conn.execute("UPDATE cases SET updated_at=? WHERE id=?", (ts, src["case_id"]))
            updated = dict(conn.execute("SELECT * FROM anchors WHERE id=?", (anchor_id,)).fetchone())
            card = conn.execute("SELECT * FROM cards WHERE anchor_id=?", (anchor_id,)).fetchone()
        committed = True
        old = live.get("crop_image")
        if not resizing and crop_name and old and old == Path(old).name and old != crop_name:
            if not conn.execute("SELECT 1 FROM anchors WHERE crop_image=?", (old,)).fetchone():
                try:
                    (repo.work_dir(case_dir)/"assets"/old).unlink(missing_ok=True)
                except OSError:
                    pass
        return {"anchor":updated, "card":dict(card) if card else None, "text":text,
                "tier":ocr.get("tier"), "engine":ocr.get("engine"), "elapsed_ms":ocr.get("elapsed_ms"),
                "crop_ok":bool(updated["crop_image"]), "image_size":ocr.get("image_size")}
    finally:
        conn.close()
        if crop_name and not committed:
            (repo.work_dir(case_dir)/"assets"/crop_name).unlink(missing_ok=True)


def list_anchors(case_dir: Path, md5: str) -> list[dict]:
    conn = repo.open_case_db(case_dir)
    try:
        rows = conn.execute(
            "SELECT a.*, c.id AS card_id, c.content AS card_content"
            " FROM anchors a LEFT JOIN cards c ON c.anchor_id = a.id"
            " WHERE a.doc_md5 = ? ORDER BY a.page, a.rect_y1 DESC",
            (md5,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def update_anchor(case_dir: Path, anchor_id: str, fields: dict) -> dict:
    allowed = {"color", "quote_text", "subtype"}
    updates = {k: v for k, v in fields.items() if k in allowed and v is not None}
    if not updates:
        raise ValueError("没有可更新的字段")
    conn = repo.open_case_db(case_dir)
    try:
        sets = ", ".join(f"{k} = ?" for k in updates)
        with history.record(conn, case_dir, "编辑选框"):
            cur = conn.execute(
                f"UPDATE anchors SET {sets}, updated_at = ? WHERE id = ?",
                (*updates.values(), repo.now_ms(), anchor_id),
            )
            if cur.rowcount == 0:
                raise ValueError("锚点不存在")
            if "color" in updates:
                conn.execute(
                    "UPDATE cards SET color = ?, updated_at = ? WHERE anchor_id = ?",
                    (updates["color"], repo.now_ms(), anchor_id),
                )
        row = conn.execute("SELECT * FROM anchors WHERE id = ?", (anchor_id,)).fetchone()
        return dict(row) if row else {}
    finally:
        conn.close()


def delete_anchor(case_dir: Path, anchor_id: str) -> dict:
    """删锚点：连同引用它的卡片与 assets 缩略图一起清掉。"""
    conn = repo.open_case_db(case_dir)
    try:
        row = conn.execute("SELECT crop_image FROM anchors WHERE id = ?", (anchor_id,)).fetchone()
        if row is None:
            raise ValueError("锚点不存在")
        with history.record(conn, case_dir, "删除选框"):
            conn.execute("DELETE FROM cards WHERE anchor_id = ?", (anchor_id,))
            conn.execute("DELETE FROM anchors WHERE id = ?", (anchor_id,))
        return {"status": "deleted", "id": anchor_id}
    finally:
        conn.close()


def retransform_after_normalize(
    case_dir: Path,
    old_md5: str,
    new_md5: str,
    transforms: dict[int, dict],
) -> dict:
    """统一 A4 之后：对受影响页的所有锚点执行同一仿射变换，并迁移 doc_md5。

    返回 {updated: n, pages: [...], anchors: [{id, page, rect_old, rect_new}]}，
    调用方据此异步重裁缩略图。
    """
    conn = repo.open_case_db(case_dir)
    try:
        with repo.transaction(conn):
            conn.execute("PRAGMA defer_foreign_keys = ON")
            return apply_transform(conn, old_md5, new_md5, transforms)
    finally:
        conn.close()


def apply_transform(conn, old_md5: str, new_md5: str, transforms: dict[int, dict]) -> dict:
    """在调用方的事务里做坐标迁移（供 case_service 与统一 A4 的原子更新复用）。"""
    rows = conn.execute("SELECT * FROM anchors WHERE doc_md5 = ?", (old_md5,)).fetchall()
    changed: list[dict] = []
    ts = repo.now_ms()
    for row in rows:
        page = int(row["page"])
        t = transforms.get(page)
        if t is None:
            conn.execute(
                "UPDATE anchors SET doc_md5 = ?, updated_at = ? WHERE id = ?",
                (new_md5, ts, row["id"]),
            )
            continue
        old_rect = (row["rect_x1"], row["rect_y1"], row["rect_x2"], row["rect_y2"])
        new_rect = pdf_service.transform_rect(old_rect, t)
        conn.execute(
            "UPDATE anchors SET doc_md5 = ?, rect_x1 = ?, rect_y1 = ?, rect_x2 = ?,"
            " rect_y2 = ?, updated_at = ? WHERE id = ?",
            (new_md5, *new_rect, ts, row["id"]),
        )
        changed.append(
            {
                "id": row["id"],
                "page": page,
                "rect_old": list(old_rect),
                "rect_new": list(new_rect),
            }
        )
    return {"updated": len(changed), "pages": sorted(transforms.keys()), "anchors": changed}


def recount_crops(case_dir: Path, anchor_ids: list[str]) -> int:
    """统一 A4 后重裁受影响锚点的缩略图，返回成功张数。"""
    ok = 0
    for aid in anchor_ids:
        try:
            enrich_anchor(case_dir, aid, fill_quote=False)
            ok += 1
        except Exception:
            continue
    return ok
