"""对外整合标准接口 `/api/v1/*`（规格书第 7 节）。

鉴权：`Authorization: Bearer <~/.yueluo/bridge_token>` 或 `X-Bridge-Token`。
这些接口是给 外部工具 / ONLYOFFICE / 本地脚本用的，不要放任何需要人工交互的东西进来。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET  | /api/v1/health | 探活 + 当前项目/端口/能力 |
| POST | /api/v1/jump | 接收 EvidenceAnchor，四级降级定位后推给前端跳转 |
| GET  | /api/v1/anchors | 批量查询锚点（外部文书/表格写超链接用） |
| POST | /api/v1/anchors/batch | 批量灌入锚点（可顺带生成初始导图） |
| GET  | /api/v1/export/outline | 导出带锚点 ID 的结构化大纲（json / markdown） |
| POST | /api/v1/deeplink | 解析并执行一条 `yueluo://jump?...`（脚本调试用） |
"""
from __future__ import annotations

import time
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

import config
from services import bridge_service, case_service, ws_hub

router = APIRouter(prefix="/api/v1", tags=["integration"])

_STARTED_AT = int(time.time() * 1000)
# 前端最近一次打开的项目（由渲染层通过 /api/v1/session 上报，health 里回显给外部工具）
_SESSION: dict[str, Any] = {"case_id": None, "doc_md5": None, "page": None, "updated_at": None}


class EvidenceAnchorBody(BaseModel):
    anchor_id: str | None = None
    case_id: str | None = None
    doc_md5: str | None = None
    logical_vol: str | None = None
    page: int | None = None
    rect: list[float] | None = None
    quote: str | None = None
    external_chunk_id: str | None = None
    external_line_ids: list[int] | None = None
    external_source_ref: str | None = None
    # 批量灌入时的可选项
    card_title: str | None = None
    heading_level: int | None = None
    color: str | None = None
    subtype: str | None = None


class JumpBody(EvidenceAnchorBody):
    # 兼容深链参数名
    case: str | None = None
    doc: str | None = None
    q: str | None = None
    anchor: str | None = None
    focus_window: bool = True

    def as_payload(self) -> dict[str, Any]:
        data = self.model_dump(exclude_none=True)
        data.setdefault("case_id", data.get("case"))
        data.setdefault("doc_md5", data.get("doc"))
        data.setdefault("quote", data.get("q"))
        data.setdefault("anchor_id", data.get("anchor"))
        return {k: v for k, v in data.items() if v is not None}


class BatchBody(BaseModel):
    case_id: str
    anchors: list[EvidenceAnchorBody] = Field(default_factory=list)
    make_cards: bool = False
    parent_id: str | None = None


class DeeplinkBody(BaseModel):
    url: str
    focus_window: bool = True


class SessionBody(BaseModel):
    case_id: str | None = None
    doc_md5: str | None = None
    page: int | None = None


def _boom(exc: bridge_service.BridgeError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"message": exc.message})


@router.get("/health")
def health(request: Request) -> dict:
    try:
        cases = case_service.scan_cases()
        case_count = len(cases)
    except Exception:
        cases, case_count = [], -1
    info = bridge_service.read_info()
    app_id, product = bridge_service.app_identity()
    # 注意：bridge.json 里可能登记着另一个 App（阅络 / 阅络 · 结构化阅读 并存），
    # 这里必须报「我自己」的端口，不能读文件里的顶层值
    return {
        "app": "Yueluo",
        "product": product,
        "app_id": app_id,
        "version": config.APP_VERSION,
        "api": "v1",
        "port": config.PORT,
        "peers": sorted((info.get("apps") or {}).keys()),
        "case_count": case_count,
        "cases": [{"case_id": c["id"], "name": c.get("name")} for c in cases[:20]],
        "session": _SESSION,
        "started_at": _STARTED_AT,
        "uptime_ms": int(time.time() * 1000) - _STARTED_AT,
        "features": {
            "jump_fallback_levels": 4,
            "deeplink_schemes": ["yueluo"],
            "outline_formats": ["json", "markdown"],
        },
        "token_file": str(config.BRIDGE_TOKEN_FILE),
    }


@router.post("/session")
def report_session(body: SessionBody) -> dict:
    """渲染层把「当前打开的项目/文档/页」报上来，health 里回显，外部工具据此决定跳哪儿。"""
    _SESSION.update(
        {
            "case_id": body.case_id,
            "doc_md5": body.doc_md5,
            "page": body.page,
            "updated_at": int(time.time() * 1000),
        }
    )
    return {"ok": True, "session": _SESSION}


def _do_jump(payload: dict[str, Any], focus_window: bool = True) -> dict:
    try:
        resolved = bridge_service.resolve_jump(payload)
    except bridge_service.BridgeError as exc:
        raise _boom(exc) from exc

    resolved["deeplink"] = bridge_service.sign_roundtrip(resolved)
    # 推给渲染层：置顶 + 切换文档 + 滚到命中 + 脉冲高亮（前端 200ms 内完成）
    ws_hub.publish(
        "integration.jump",
        {**resolved, "focus_window": bool(focus_window)},
    )
    _SESSION.update(
        {
            "case_id": resolved["case_id"],
            "doc_md5": resolved["doc_md5"],
            "page": resolved["page"],
            "updated_at": int(time.time() * 1000),
        }
    )
    return resolved


@router.post("/jump")
def jump(body: JumpBody) -> dict:
    return _do_jump(body.as_payload(), body.focus_window)


@router.post("/deeplink")
def deeplink(body: DeeplinkBody) -> dict:
    try:
        parsed = bridge_service.parse_deeplink(body.url)
    except bridge_service.BridgeError as exc:
        raise _boom(exc) from exc
    if parsed.get("kind") != "jump":
        raise HTTPException(status_code=400, detail={"message": "该链接不是 jump 动作，请交给 Electron 处理"})
    return _do_jump(parsed, body.focus_window)


@router.get("/anchors")
def anchors(
    case_id: str = Query(..., description="项目 ID"),
    doc_md5: str | None = Query(None),
    limit: int = Query(500, ge=1, le=2000),
    offset: int = Query(0, ge=0),
) -> dict:
    try:
        return bridge_service.list_evidence(case_id, doc_md5, limit, offset)
    except bridge_service.BridgeError as exc:
        raise _boom(exc) from exc
    except Exception as exc:  # CaseError 等
        raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc


@router.post("/anchors/batch")
def anchors_batch(body: BatchBody) -> dict:
    if not body.anchors:
        return {"case_id": body.case_id, "created": 0, "updated": 0, "skipped": [], "items": [], "card_ids": []}
    try:
        result = bridge_service.batch_upsert(
            body.case_id,
            [a.model_dump(exclude_none=True) for a in body.anchors],
            make_cards=body.make_cards,
            parent_id=body.parent_id,
        )
    except bridge_service.BridgeError as exc:
        raise _boom(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    if result.get("created") or result.get("updated"):
        ws_hub.publish("integration.anchors", {"case_id": body.case_id, **{k: result[k] for k in ("created", "updated", "card_ids")}})
    return result


@router.get("/export/outline")
def export_outline(case_id: str = Query(...), format: str = Query("json", pattern="^(json|markdown|md)$")) -> dict:
    try:
        return bridge_service.build_outline(case_id, format)
    except bridge_service.BridgeError as exc:
        raise _boom(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
