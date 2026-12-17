"""外部整合服务（M5）：bridge 令牌、EvidenceAnchor 转换、四级降级定位、大纲导出。

设计要点
--------
1. **令牌共用一份文件**：`~/.yueluo/bridge_token`（0600）。Electron 启动时若不存在则生成，
   后端启动时也会兜底生成；外部工具（外部工具 / shell 脚本）读同一个文件即可调 `/api/v1/*`。
2. **端口发现**：`~/.yueluo/bridge.json` 每次启动覆写 `{port, base_url, pid, version, started_at}`，
   因为 sidecar 端口是随机挑的，外部工具不能写死 8080。
3. **四级降级定位**（规格书第 7 节）：
      L1 `anchor_id` 直取锚点 → 文档/页/矩形都来自库；
      L2 `rect` 直接给定（会按页尺寸裁剪）；
      L3 `quote`/`q` 反查：文字层 `get_charbox` → 扫描件走 OCR 行框；
      L4 只有 `doc + page`：回到页顶，前端用整页脉冲提示。
   返回值里永远带 `level`，调用方可以知道这次是几级命中、精度如何。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from typing import Any

import config
from db import repository as repo
from services import case_service, ocr_index_service


class BridgeError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


# ---------------------------------------------------------------------------
# 令牌与端口发现
# ---------------------------------------------------------------------------
def ensure_token() -> str:
    """读取（必要时生成）bridge token；文件权限固定 0600。"""
    try:
        config.BRIDGE_DIR.mkdir(parents=True, exist_ok=True)
        if config.BRIDGE_TOKEN_FILE.exists():
            tok = config.BRIDGE_TOKEN_FILE.read_text(encoding="utf-8").strip()
            if len(tok) >= 32:
                return tok
        tok = secrets.token_hex(32)
        config.BRIDGE_TOKEN_FILE.write_text(tok + "\n", encoding="utf-8")
        os.chmod(config.BRIDGE_TOKEN_FILE, 0o600)
        return tok
    except OSError as exc:  # 只读家目录等极端情况：退化成进程内一次性令牌
        fallback = os.environ.get("YUELUO_BRIDGE_TOKEN") or secrets.token_hex(32)
        os.environ["YUELUO_BRIDGE_TOKEN"] = fallback
        print(f"[bridge] 无法写入 {config.BRIDGE_TOKEN_FILE}: {exc}；改用进程内令牌", flush=True)
        return fallback


def token() -> str:
    return (os.environ.get("YUELUO_BRIDGE_TOKEN") or "").strip() or ensure_token()


def token_ok(value: str | None) -> bool:
    if not value:
        return False
    return hmac.compare_digest(value.strip(), token())


def app_identity() -> tuple[str, str]:
    """(bundle id, 产品名)：供本地工具区分正在运行的实例。"""
    app_id = (os.environ.get("YUELUO_APP_ID") or "app.yueluo.reader").strip()
    product = (os.environ.get("YUELUO_PRODUCT_NAME") or "阅络 · 结构化阅读").strip()
    return app_id, product


def publish_info(port: int) -> dict[str, Any]:
    """把本次启动的端口写进 bridge.json（多 App 并存时按 appId 分别登记）。"""
    app_id, product = app_identity()
    info = {
        "app": "Yueluo",
        "app_id": app_id,
        "product": product,
        "version": config.APP_VERSION,
        "port": port,
        "base_url": f"http://{config.HOST}:{port}",
        "pid": os.getpid(),
        "started_at": int(time.time() * 1000),
        "token_file": str(config.BRIDGE_TOKEN_FILE),
    }
    try:
        config.BRIDGE_DIR.mkdir(parents=True, exist_ok=True)
        current = read_info()
        apps = current.get("apps") if isinstance(current.get("apps"), dict) else {}
        # 清掉本 appId 的僵尸条目（pid 已不存在），再登记本次
        for key, entry in list(apps.items()):
            if key != app_id and isinstance(entry, dict) and not pid_alive(entry.get("pid")):
                apps.pop(key, None)
        apps[app_id] = info
        merged = {
            "updated_at": int(time.time() * 1000),
            "token_file": str(config.BRIDGE_TOKEN_FILE),
            # 顶层字段保留「最近启动的那个」，方便只关心单一实例的脚本
            **{k: info[k] for k in ("app_id", "product", "version", "port", "base_url", "pid", "started_at")},
            "apps": apps,
        }
        config.BRIDGE_INFO_FILE.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
        return info
    except OSError:
        return info


def pid_alive(pid: Any) -> bool:
    try:
        pid = int(pid or 0)
    except (TypeError, ValueError):
        return False
    if pid <= 0 or pid > 0xFFFFFFFF:
        return False
    try:
        if config.IS_WINDOWS:
            # On Windows os.kill(pid, 0) would terminate the process.
            import _winapi
            synchronize = 0x00100000
            handle = _winapi.OpenProcess(synchronize, False, pid)
            try:
                return _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT
            finally:
                _winapi.CloseHandle(handle)
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False


def read_info() -> dict[str, Any]:
    """读 bridge.json；顺手剔除已退出的 App 条目（后端被杀时 finally 来不及跑）。"""
    try:
        info = json.loads(config.BRIDGE_INFO_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}
    apps = info.get("apps")
    if isinstance(apps, dict):
        alive = {k: v for k, v in apps.items() if isinstance(v, dict) and pid_alive(v.get("pid"))}
        if alive != apps:
            info["apps"] = alive
            try:
                config.BRIDGE_INFO_FILE.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
            except OSError:
                pass
    return info


def clear_info() -> None:
    """退出时只摘掉自己的条目；令牌文件保留（外部工具书写好的路径不失效）。"""
    app_id, _product = app_identity()
    try:
        info = read_info()
        apps = info.get("apps")
        if isinstance(apps, dict):
            apps.pop(app_id, None)
            if apps:
                info["apps"] = apps
                current = apps.get(info.get("app_id") or "")
                if current:
                    info.update({k: current[k] for k in ("app_id", "product", "version", "port", "base_url", "pid", "started_at") if k in current})
                else:
                    latest = max(apps.values(), key=lambda e: e.get("started_at") or 0)
                    info.update({k: latest[k] for k in ("app_id", "product", "version", "port", "base_url", "pid", "started_at") if k in latest})
                config.BRIDGE_INFO_FILE.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
                return
        config.BRIDGE_INFO_FILE.unlink(missing_ok=True)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# EvidenceAnchor Schema（规格书第 7 节第 1 条）
# ---------------------------------------------------------------------------
def to_evidence(row: dict[str, Any], case_id: str, logical_vol: str | None = None) -> dict[str, Any]:
    return {
        "anchor_id": row.get("id"),
        "case_id": case_id,
        "doc_md5": row.get("doc_md5"),
        "logical_vol": logical_vol,
        "page": int(row.get("page") or 0),
        "rect": [
            float(row.get("rect_x1") or 0),
            float(row.get("rect_y1") or 0),
            float(row.get("rect_x2") or 0),
            float(row.get("rect_y2") or 0),
        ],
        "quote": row.get("quote_text") or "",
        "color": row.get("color"),
        "crop_image": row.get("crop_image"),
        "external_chunk_id": row.get("external_chunk_id"),
        "external_line_ids": _json_or_none(row.get("external_line_ids")),
        "external_source_ref": row.get("external_source_ref"),
        "created_at": row.get("created_at"),
    }


def _json_or_none(raw: Any) -> Any:
    if raw in (None, ""):
        return None
    if isinstance(raw, (list, tuple)):
        return list(raw)
    try:
        return json.loads(raw)
    except Exception:
        return raw


# ---------------------------------------------------------------------------
# 项目/文档解析
# ---------------------------------------------------------------------------
def _case_of(payload: dict[str, Any]) -> tuple[str, Path, dict]:
    """优先用 case_id；只给了 doc_md5 就跨项目反查。"""
    case_id = (payload.get("case_id") or payload.get("case") or "").strip()
    if case_id:
        try:
            case_dir, meta = case_service.resolve_case(case_id)
            return case_id, case_dir, meta
        except Exception as exc:
            raise BridgeError(f"项目不存在：{case_id}", 404) from exc
    md5 = (payload.get("doc_md5") or payload.get("doc") or "").strip()
    if md5:
        try:
            case_dir, doc = case_service.resolve_document(md5)
        except Exception as exc:
            raise BridgeError(f"文档不存在：{md5}", 404) from exc
        meta = case_service.resolve_case(doc["case_id"])[1]
        return doc["case_id"], case_dir, meta
    anchor_id = (payload.get("anchor_id") or payload.get("anchor") or "").strip()
    if anchor_id:
        # 只给了 anchor_id：跨项目扫一遍锚点表（锚点 id 全局唯一）
        for meta_item in case_service.scan_cases():
            case_dir = Path(meta_item["dir"])
            row = _anchor_row(case_dir, anchor_id)
            if row and row.get("doc_md5"):
                return meta_item["id"], case_dir, meta_item
        raise BridgeError(f"锚点不存在：{anchor_id}", 404)
    raise BridgeError("缺少 case_id / doc_md5 / anchor_id")


def _document(case_id: str, md5: str) -> dict:
    if not md5:
        raise BridgeError("缺少 doc_md5（或 doc）")
    for doc in case_service.list_documents(case_id):
        if doc.get("md5") == md5:
            return doc
    # 允许用「显示名」或「前缀」指定文档，方便人在脚本里手写
    for doc in case_service.list_documents(case_id):
        if doc.get("display_name") == md5:
            return doc
    raise BridgeError(f"该项目下没有这份文档：{md5}", 404)


def page_size(doc: dict, page: int) -> tuple[float, float]:
    """页宽高（pt，显示空间）。拿不到就返回 A4，宁可框偏一点也不让整条链路失败。"""
    try:
        from services import pdf_service

        doc_obj = pdf_service.open_document(Path(doc["file_path"]), doc.get("passwd"))
        if page < 1 or page > len(doc_obj):
            return (595.0, 842.0)
        _, _, w, h = doc_obj[page - 1].get_size()
        return (float(w), float(h))
    except Exception:
        return (595.0, 842.0)


def _clamp_rect(rect: Any, width: float, height: float) -> list[float] | None:
    if not rect:
        return None
    try:
        vals = [float(v) for v in (rect if isinstance(rect, (list, tuple)) else json.loads(rect))]
    except Exception:
        return None
    if len(vals) != 4:
        return None
    # 兼容 [x,y,w,h] 写法：第 3/4 个明显小于前两个时按「宽高」解释
    x1, y1, x2, y2 = vals
    if x2 <= x1 or y2 <= y1:
        if x2 > 0 and y2 > 0 and x2 < width * 0.6 and y2 < height * 0.6:
            x2, y2 = x1 + x2, y1 + y2
        else:
            return None
    x1, x2 = sorted((max(0.0, min(x1, width)), max(0.0, min(x2, width))))
    y1, y2 = sorted((max(0.0, min(y1, height)), max(0.0, min(y2, height))))
    if x2 - x1 < 1 or y2 - y1 < 1:
        return None
    return [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)]


def _anchor_row(case_dir: Path, anchor_id: str) -> dict | None:
    db_file = repo.db_path(case_dir)
    if not db_file.exists():
        return None
    conn = repo.connect(db_file)
    try:
        row = conn.execute("SELECT * FROM anchors WHERE id = ?", (anchor_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _quote_box(case_dir: Path, doc: dict, page: int, quote: str) -> tuple[list[float] | None, str]:
    """L3：先用文字层反查字符框，再退回 OCR 行框。返回 (rect, 来源)。"""
    md5 = doc["md5"]
    path = Path(doc["file_path"])
    password = case_service.document_password(doc)
    if doc.get("has_text_layer"):
        box = ocr_index_service._hit_box_from_textpage(path, password, page, quote)  # noqa: SLF001
        if box:
            return [round(v, 2) for v in box], "text"
    # OCR 行：整行包含关键词即命中（Vision 分词有误差，逐字符定位不可靠）
    needle = quote.strip().casefold()[:60]
    if needle:
        for row in ocr_index_service._load_rows(case_dir, md5):  # noqa: SLF001
            if int(row.get("page") or 0) != page:
                continue
            for line in row.get("lines") or []:
                text = (line.get("t") or "").casefold()
                if needle and needle in text:
                    box = line.get("b")
                    if box:
                        return [round(float(v), 2) for v in box], "ocr"
                # 长句命中不满时，退一步用前 12 个字做锚
                elif needle[:12] and needle[:12] in text:
                    box = line.get("b")
                    if box:
                        return [round(float(v), 2) for v in box], "ocr"
            break
    return None, "none"


# ---------------------------------------------------------------------------
# L1–L4 定位
# ---------------------------------------------------------------------------
def resolve_jump(payload: dict[str, Any]) -> dict[str, Any]:
    case_id, case_dir, meta = _case_of(payload)

    anchor_id = (payload.get("anchor_id") or payload.get("anchor") or "").strip()
    md5 = (payload.get("doc_md5") or payload.get("doc") or "").strip()
    page_in = payload.get("page")
    rect_in = payload.get("rect")
    quote = (payload.get("quote") or payload.get("q") or "").strip()

    anchor_row: dict | None = None
    if anchor_id:
        anchor_row = _anchor_row(case_dir, anchor_id)
        if anchor_row:
            md5 = anchor_row["doc_md5"]
            page_in = anchor_row["page"]
            quote = quote or (anchor_row.get("quote_text") or "")
            rect_in = [
                anchor_row["rect_x1"],
                anchor_row["rect_y1"],
                anchor_row["rect_x2"],
                anchor_row["rect_y2"],
            ]

    doc = _document(case_id, md5)
    page_count = int(doc.get("page_count") or 0)
    try:
        page = int(page_in) if page_in not in (None, "") else 1
    except (TypeError, ValueError):
        page = 1
    page = max(1, min(page, page_count or 1))
    width, height = page_size(doc, page)

    level = 4
    rect: list[float] | None = None
    mode = "page"

    if anchor_row:
        level, rect, mode = 1, _clamp_rect(rect_in, width, height), "anchor"
    if rect is None and rect_in:
        candidate = _clamp_rect(rect_in, width, height)
        if candidate:
            level, rect, mode = 2, candidate, "rect"
    if rect is None and quote:
        box, source = _quote_box(case_dir, doc, page, quote)
        if box:
            level, rect, mode = 3, _clamp_rect(box, width, height), source
    if rect is None:
        level, mode = 4, "page"

    return {
        "ok": True,
        "level": level,
        "mode": mode,
        "case_id": case_id,
        "case_name": meta.get("name"),
        "doc_md5": doc["md5"],
        "doc_name": doc.get("display_name"),
        "page": page,
        "page_count": page_count,
        "page_size": [round(width, 2), round(height, 2)],
        "rect": rect,
        "quote": quote,
        "anchor_id": anchor_row.get("id") if anchor_row else (anchor_id or None),
        "external_chunk_id": (anchor_row or {}).get("external_chunk_id") or payload.get("external_chunk_id"),
        "external_source_ref": (anchor_row or {}).get("external_source_ref") or payload.get("external_source_ref"),
        "requested_at": int(time.time() * 1000),
    }


# ---------------------------------------------------------------------------
# 锚点查询 / 批量灌入
# ---------------------------------------------------------------------------
def list_evidence(case_id: str, doc_md5: str | None = None, limit: int = 500, offset: int = 0) -> dict:
    case_dir, _meta = case_service.resolve_case(case_id)
    docs = {d["md5"]: d for d in case_service.list_documents(case_id)}
    db_file = repo.db_path(case_dir)
    conn = repo.connect(db_file)
    try:
        sql = "SELECT * FROM anchors"
        params: list[Any] = []
        if doc_md5:
            sql += " WHERE doc_md5 = ?"
            params.append(doc_md5)
        total = conn.execute(sql.replace("SELECT *", "SELECT COUNT(*) AS n"), params).fetchone()["n"]
        sql += " ORDER BY doc_md5, page, rect_y1 DESC LIMIT ? OFFSET ?"
        params += [max(1, min(limit, 2000)), max(0, offset)]
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()
    items = [to_evidence(r, case_id, (docs.get(r["doc_md5"]) or {}).get("logical_vol")) for r in rows]
    return {"case_id": case_id, "total": int(total), "offset": offset, "items": items}


def _upsert_external(conn, anchor_id: str, fields: dict[str, Any]) -> None:
    sets = ", ".join(f"{k} = ?" for k in fields)
    conn.execute(f"UPDATE anchors SET {sets} WHERE id = ?", [*fields.values(), anchor_id])


def batch_upsert(case_id: str, items: list[dict], make_cards: bool = False, parent_id: str | None = None) -> dict:
    """批量灌入外部锚点（外部工具 生成初始导图）。

    * 同一 `external_source_ref` 或 `quota_key`（doc+page+rect）视为同一锚点，重复调用不会翻倍；
    * `make_cards=true` 时每张锚点生成一张摘录卡，挂在 `parent_id`（默认根节点）下，按顺序 100 递增。
    """
    case_dir, _meta = case_service.resolve_case(case_id)
    docs = {d["md5"]: d for d in case_service.list_documents(case_id)}
    db_file = repo.db_path(case_dir)
    conn = repo.connect(db_file)
    created: list[dict] = []
    updated: list[str] = []
    skipped: list[dict] = []
    card_ids: list[str] = []

    try:
        with repo.transaction(conn):
            for raw in items:
                md5 = (raw.get("doc_md5") or raw.get("doc") or "").strip()
                if md5 not in docs:
                    skipped.append({"reason": "文档不属于本项目", "doc_md5": md5})
                    continue
                page = int(raw.get("page") or 0)
                if page < 1 or page > int(docs[md5].get("page_count") or 0):
                    skipped.append({"reason": "页码越界", "doc_md5": md5, "page": page})
                    continue
                width, height = page_size(docs[md5], page)
                rect = _clamp_rect(raw.get("rect"), width, height)
                quote = (raw.get("quote") or "").strip()
                if rect is None and quote:
                    box, _src = _quote_box(case_dir, docs[md5], page, quote)
                    rect = _clamp_rect(box, width, height) if box else None
                if rect is None:
                    # 没有 rect 也没有可反查的原文：用页顶一条 60pt 高的提示带，保证外部锚点也有落点
                    rect = [40.0, round(height - 80, 2), round(width - 40, 2), round(height - 60, 2)]
                anchor_id = (raw.get("anchor_id") or "").strip()
                existing = _anchor_row(case_dir, anchor_id) if anchor_id else None
                if existing is None and raw.get("external_source_ref"):
                    existing = conn.execute(
                        "SELECT * FROM anchors WHERE external_source_ref = ? AND doc_md5 = ?",
                        (raw["external_source_ref"], md5),
                    ).fetchone()
                    existing = dict(existing) if existing else None
                now = repo.now_ms()
                if existing:
                    _upsert_external(
                        conn,
                        existing["id"],
                        {
                            "rect_x1": rect[0],
                            "rect_y1": rect[1],
                            "rect_x2": rect[2],
                            "rect_y2": rect[3],
                            "quote_text": quote or existing.get("quote_text") or "",
                            "external_chunk_id": raw.get("external_chunk_id") or existing.get("external_chunk_id"),
                            "external_line_ids": json.dumps(raw.get("external_line_ids") or [], ensure_ascii=False)
                            if raw.get("external_line_ids") is not None
                            else existing.get("external_line_ids"),
                            "external_source_ref": raw.get("external_source_ref") or existing.get("external_source_ref"),
                            "updated_at": repo.now_ms(),
                        },
                    )
                    updated.append(existing["id"])
                    aid = existing["id"]
                else:
                    aid = anchor_id or f"ext-{hashlib.sha1(f'{case_id}:{md5}:{page}:{rect}:{quote}'.encode()).hexdigest()[:12]}"
                    conn.execute(
                        """INSERT INTO anchors
                           (id, doc_md5, page, rect_x1, rect_y1, rect_x2, rect_y2, subtype, color,
                            quote_text, crop_image, external_chunk_id, external_line_ids, external_source_ref,
                            created_at, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (
                            aid,
                            md5,
                            page,
                            rect[0],
                            rect[1],
                            rect[2],
                            rect[3],
                            raw.get("subtype") or "Square",
                            raw.get("color") or "#2B6CB0",
                            quote,
                            None,
                            raw.get("external_chunk_id"),
                            json.dumps(raw.get("external_line_ids") or [], ensure_ascii=False)
                            if raw.get("external_line_ids") is not None
                            else None,
                            raw.get("external_source_ref"),
                            now,
                            now,
                        ),
                    )
                    created.append(
                        {
                            "anchor_id": aid,
                            "doc_md5": md5,
                            "page": page,
                            "rect": rect,
                            "quote": quote,
                            "external_source_ref": raw.get("external_source_ref"),
                        }
                    )
                if make_cards:
                    title = (raw.get("card_title") or quote or f"第 {page} 页摘录").strip()[:120]
                    level = int(raw.get("heading_level") or 0)
                    card = _insert_anchor_card(conn, case_id, aid, title, parent_id, level, raw.get("color"))
                    if card:
                        card_ids.append(card)
        conn.commit()
    finally:
        conn.close()

    return {
        "case_id": case_id,
        "created": len(created),
        "updated": len(updated),
        "skipped": skipped,
        "items": created,
        "updated_ids": updated,
        "card_ids": card_ids,
    }


def _insert_anchor_card(conn, case_id: str, anchor_id: str, title: str, parent_id: str | None, level: int, color: str | None) -> str | None:
    if parent_id is None:
        row = conn.execute("SELECT id FROM cards WHERE case_id = ? AND parent_id IS NULL AND float_origin IS NULL LIMIT 1", (case_id,)).fetchone()
        parent_id = row["id"] if row else None
    if parent_id:
        owner = conn.execute("SELECT case_id FROM cards WHERE id = ?", (parent_id,)).fetchone()
        if not owner or owner["case_id"] != case_id:
            return None
    sort_index = conn.execute(
        "SELECT COALESCE(MAX(sort_index), 0) + 100 AS next FROM cards WHERE CASE WHEN ? IS NULL THEN parent_id IS NULL ELSE parent_id = ? END",
        (parent_id, parent_id),
    ).fetchone()["next"]
    card_id = f"card-{secrets.token_hex(6)}"
    conn.execute(
        """INSERT INTO cards (id, case_id, parent_id, sort_index, heading_level, content, summary, color, tags, anchor_id, is_expanded, created_at, updated_at)
           VALUES (?,?,?,?,?,?,'',?, '[]', ?, 1, ?, ?)""",
        (card_id, case_id, parent_id, float(sort_index), level, title, color or "#2B6CB0", anchor_id, repo.now_ms(), repo.now_ms()),
    )
    return card_id


# ---------------------------------------------------------------------------
# 大纲导出
# ---------------------------------------------------------------------------
def build_outline(case_id: str, fmt: str = "json") -> dict[str, Any]:
    case_dir, meta = case_service.resolve_case(case_id)
    docs = {d["md5"]: d for d in case_service.list_documents(case_id)}
    conn = repo.connect(repo.db_path(case_dir))
    try:
        cards = [dict(r) for r in conn.execute("SELECT * FROM cards ORDER BY sort_index").fetchall()]
        anchors = {r["id"]: dict(r) for r in conn.execute("SELECT * FROM anchors").fetchall()}
    finally:
        conn.close()

    by_parent: dict[str | None, list[dict]] = {}
    for card in cards:
        by_parent.setdefault(card.get("parent_id"), []).append(card)

    def walk(parent_id: str | None) -> list[dict]:
        out = []
        for card in sorted(by_parent.get(parent_id, []), key=lambda c: float(c.get("sort_index") or 0)):
            anchor = anchors.get(card.get("anchor_id") or "")
            node: dict[str, Any] = {
                "card_id": card["id"],
                "title": card.get("content") or "",
                "heading_level": int(card.get("heading_level") or 0),
                "color": card.get("color"),
                "anchor": None,
                "children": walk(card["id"]),
            }
            if anchor:
                doc = docs.get(anchor["doc_md5"]) or {}
                node["anchor"] = {
                    "anchor_id": anchor["id"],
                    "doc_md5": anchor["doc_md5"],
                    "doc_name": doc.get("display_name"),
                    "logical_vol": doc.get("logical_vol"),
                    "page": int(anchor["page"]),
                    "rect": [anchor["rect_x1"], anchor["rect_y1"], anchor["rect_x2"], anchor["rect_y2"]],
                    "quote": anchor.get("quote_text") or "",
                    "external_source_ref": anchor.get("external_source_ref"),
                }
            out.append(node)
        return out

    tree = walk(None)
    payload = {
        "format": "yueluo.outline/v1",
        "case": {
            "case_id": case_id,
            "name": meta.get("name"),
            "external_case_id": meta.get("external_case_id"),
            "documents": [
                {
                    "md5": d["md5"],
                    "name": d.get("display_name"),
                    "logical_vol": d.get("logical_vol"),
                    "pages": d.get("page_count"),
                }
                for d in docs.values()
            ],
            "stats": {"cards": len(cards), "anchors": len(anchors)},
        },
        "tree": tree,
        "exported_at": int(time.time() * 1000),
    }
    if fmt in {"md", "markdown"}:
        payload["markdown"] = outline_markdown(payload)
    return payload


def outline_markdown(payload: dict) -> str:
    lines: list[str] = []
    case = payload["case"]
    lines.append(f"# {case.get('name') or '未命名项目'}｜阅络 · 结构化阅读大纲")
    lines.append("")
    lines.append("| 文档 | MD5 | 文档编号 | 页数 |")
    lines.append("| --- | --- | --- | --- |")
    for doc in case.get("documents") or []:
        lines.append(f"| {doc.get('name')} | `{doc.get('md5')}` | {doc.get('logical_vol') or '—'} | {doc.get('pages')} |")
    lines.append("")

    def walk(nodes: list[dict], depth: int) -> None:
        for node in nodes:
            indent = "  " * depth
            title = (node.get("title") or "").replace("\n", " ").strip() or "（未命名）"
            anchor = node.get("anchor")
            suffix = ""
            if anchor:
                quote = (anchor.get("quote") or "").replace("\n", " ").strip()
                quote_part = f"「{quote[:40]}」" if quote else ""
                suffix = (
                    f" — `{anchor['anchor_id']}` {anchor.get('doc_name') or ''} "
                    f"p{anchor['page']} {quote_part} (yueluo://jump?anchor={anchor['anchor_id']})"
                )
            prefix = "- " if depth == 0 else "- "
            lines.append(f"{indent}{prefix}{title}{suffix}")
            walk(node.get("children") or [], depth + 1)

    walk(payload.get("tree") or [], 0)
    if not payload.get("tree"):
        lines.append("_（导图为空）_")
    lines.append("")
    lines.append(f"导出时间：{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(payload['exported_at'] / 1000))}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 深链解析（Electron 与脚本共用同一套规则）
# ---------------------------------------------------------------------------
def parse_deeplink(url: str) -> dict[str, Any]:
    """`yueluo://jump?case=..&doc=..&page=..&rect=..&q=..&anchor=..` → 请求字典。

    兼容几种常见写法：
      * 路径式：`yueluo://jump?...`
      * 主机式：`yueluo:///jump?...`、`yueluo:jump?...`
      * 打开包：`yueluo://open?file=/path/x.smap`（交给 Electron 走导入流程）
    """
    import urllib.parse

    raw = (url or "").strip()
    if not raw:
        raise BridgeError("空链接")
    parsed = urllib.parse.urlparse(raw if "://" in raw else raw.replace(":", "://", 1))
    scheme = parsed.scheme.lower()
    if scheme not in {"yueluo"}:
        raise BridgeError(f"不支持的协议：{scheme}", 400)
    host = (parsed.netloc or "").lower()
    path = (parsed.path or "").strip("/")
    action = host or path or "jump"
    if path and not host:
        action = path
    elif host in {"jump", "open", "import"}:
        action = host
    q = urllib.parse.parse_qs(parsed.query)

    def one(*names: str) -> str | None:
        for name in names:
            v = (q.get(name) or [""])[0]
            if v:
                return v
        return None

    if action in {"open", "import"}:
        return {"kind": "open", "file": one("file", "path"), "raw": raw, "scheme": scheme}

    rect_raw = one("rect", "box")
    rect = None
    if rect_raw:
        try:
            rect = [float(v) for v in rect_raw.replace(" ", "").split(",") if v != ""]
        except ValueError:
            rect = None
    return {
        "kind": "jump",
        "scheme": scheme,
        "raw": raw,
        "case_id": one("case", "case_id"),
        "doc_md5": one("doc", "doc_md5", "md5"),
        "page": int(one("page", "p") or 1) if (one("page", "p") or "1").isdigit() else 1,
        "rect": rect,
        "quote": one("q", "quote", "text"),
        "anchor_id": one("anchor", "anchor_id", "a"),
        "external_source_ref": one("ref", "source"),
    }


def sign_roundtrip(payload: dict[str, Any]) -> str:
    """把 jump 结果压成一条可粘贴的深链（用于导出到外部文书/表格里）。"""
    import urllib.parse

    parts = [f"case={urllib.parse.quote(payload['case_id'])}", f"doc={payload['doc_md5']}", f"page={payload['page']}"]
    if payload.get("anchor_id"):
        parts.append(f"anchor={payload['anchor_id']}")
    if payload.get("rect"):
        parts.append("rect=" + ",".join(f"{v:.1f}" for v in payload["rect"]))
    if payload.get("quote"):
        parts.append("q=" + urllib.parse.quote(payload["quote"][:80]))
    return "yueluo://jump?" + "&".join(parts)
