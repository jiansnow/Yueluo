"""锚点（摘录框）路由：创建、列表、局部 OCR 回填、改色、删除、缩略图。"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from db import repository as repo
from services import anchor_service, case_service
from services.case_service import CaseError

router = APIRouter(prefix="/api", tags=["anchors"])


def _http_error(exc: CaseError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"message": exc.message})


class RectBody(BaseModel):
    x1: float
    y1: float
    x2: float
    y2: float


class CreateAnchorBody(BaseModel):
    page: int = Field(ge=1)
    rect: RectBody
    subtype: str = "Square"
    color: str = "#C83E37"
    quote_text: str = ""
    parent_id: str | None = None
    make_card: bool = True
    heading_level: int = 0


class UpdateAnchorBody(BaseModel):
    color: str | None = None
    quote_text: str | None = None
    subtype: str | None = None


def _doc_context(md5: str) -> tuple[Path, dict]:
    case_dir, doc = case_service.resolve_document(md5)
    return case_dir, doc


@router.get("/documents/{md5}/anchors")
def list_anchors(md5: str) -> dict:
    try:
        case_dir, _doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    return {"anchors": anchor_service.list_anchors(case_dir, md5)}


@router.post("/documents/{md5}/anchors")
def create_anchor(md5: str, body: CreateAnchorBody) -> dict:
    try:
        case_dir, doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    try:
        result = anchor_service.create_anchor(
            case_dir=case_dir,
            md5=md5,
            case_id=doc["case_id"],
            page=body.page,
            rect=(body.rect.x1, body.rect.y1, body.rect.x2, body.rect.y2),
            subtype=body.subtype,
            color=body.color,
            quote=body.quote_text,
            parent_id=body.parent_id,
            make_card=body.make_card,
            heading_level=body.heading_level,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})
    return result


@router.post("/anchors/{anchor_id}/enrich")
async def enrich_anchor(anchor_id: str, md5: str) -> dict:
    """裁缩略图 + 局部离线 OCR（在工线程跑，别堵事件循环）。"""
    try:
        case_dir, _doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    try:
        return await run_in_threadpool(anchor_service.enrich_anchor, case_dir, anchor_id, md5=md5)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)})


@router.patch("/anchors/{anchor_id}")
def update_anchor(anchor_id: str, md5: str, body: UpdateAnchorBody) -> dict:
    try:
        case_dir, _doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    try:
        anchor = anchor_service.update_anchor(case_dir, anchor_id, body.model_dump(exclude_none=True))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)})
    return {"anchor": anchor}


@router.delete("/anchors/{anchor_id}")
def delete_anchor(anchor_id: str, md5: str) -> dict:
    try:
        case_dir, _doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    try:
        return anchor_service.delete_anchor(case_dir, anchor_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"message": str(exc)})


@router.get("/anchors/{anchor_id}/crop")
def anchor_crop(anchor_id: str, md5: str):
    try:
        case_dir, _doc = _doc_context(md5)
    except CaseError as exc:
        raise _http_error(exc)
    conn = repo.open_case_db(case_dir)
    try:
        row = conn.execute("SELECT crop_image FROM anchors WHERE id = ? AND doc_md5 = ?", (anchor_id,md5)).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(status_code=404, detail={"message": "当前文档中没有这条摘录"})
    headers = {"Cache-Control": "no-store"}
    if row["crop_image"]:
        path = repo.work_dir(case_dir) / "assets" / Path(row["crop_image"]).name
        if path.is_file():
            return FileResponse(str(path), media_type="image/jpeg", headers=headers)
    try:
        return Response(anchor_service.preview_anchor(case_dir,anchor_id,md5),
                        media_type="image/jpeg", headers=headers)
    except Exception as exc:
        raise HTTPException(status_code=404, detail={"message": "无法读取原文截图"}) from exc


class ResizeBody(BaseModel):
    rect: RectBody
    previous: RectBody


@router.put("/anchors/{anchor_id}/bounds")
def resize_anchor(anchor_id: str, md5: str, body: ResizeBody):
    try:
        folder,_ = _doc_context(md5)
        return anchor_service.enrich_anchor(folder, anchor_id, md5=md5,
                  new_rect=(body.rect.x1,body.rect.y1,body.rect.x2,body.rect.y2),
                  previous_rect=(body.previous.x1,body.previous.y1,body.previous.x2,body.previous.y2))
    except CaseError as exc:
        raise _http_error(exc)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail={"message": str(exc)})


@router.post("/anchors/{anchor_id}/recognize")
def recognize_anchor(anchor_id: str, md5: str):
    try:
        folder,_ = _doc_context(md5)
        return anchor_service.preview_anchor(folder, anchor_id, md5, ocr=True)
    except CaseError as exc:
        raise _http_error(exc)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})
