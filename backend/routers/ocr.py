"""OCR 路由：局部框选实时识别（M2）、全文档索引队列（M4）。

全链路离线；Tier 0 文字层优先，其次 macOS Vision，再次 RapidOCR。
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

import config
from services import case_service, ocr_index_service, ocr_service
from services.case_service import CaseError

router = APIRouter(prefix="/api", tags=["ocr"])


class Rect(BaseModel):
    x1: float
    y1: float
    x2: float
    y2: float


class RegionBody(BaseModel):
    md5: str
    page: int = Field(ge=1)
    rect: Rect
    crop_scale: float = 2.5


@router.get("/ocr/capabilities")
def ocr_capabilities() -> dict:
    return config.ocr_capabilities()


@router.post("/ocr/region")
async def ocr_region(body: RegionBody) -> dict:
    try:
        _case_dir, doc = case_service.resolve_document(body.md5)
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})

    rect = (body.rect.x1, body.rect.y1, body.rect.x2, body.rect.y2)
    try:
        return await run_in_threadpool(
            ocr_service.region_ocr,
            Path(doc["file_path"]),
            body.page,
            rect,
            doc["passwd"],
            body.crop_scale,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})


@router.post("/cases/{case_id}/documents/{md5}/index")
def build_index(case_id: str, md5: str) -> dict:
    """对单份文档建索引（同步，给「这份先扫一下」用；全文档批量走 /ocr/queue）。"""
    try:
        case_dir, _ = case_service.resolve_case(case_id)
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})
    docs = [d for d in case_service.list_documents(case_id) if d["md5"] == md5]
    if not docs:
        raise HTTPException(status_code=404, detail={"message": "项目里没有这份文档"})
    return ocr_index_service.index_document(case_dir, docs[0])


class QueueBody(BaseModel):
    docs: list[str] | None = None


@router.post("/cases/{case_id}/ocr/queue")
def start_queue(case_id: str, body: QueueBody | None = None) -> dict:
    """整份文档 OCR 索引队列：4 并发 + 断点续跑，进度走 WebSocket。"""
    try:
        return ocr_index_service.start_index_job(case_id, (body.docs if body else None))
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})


@router.get("/cases/{case_id}/ocr/status")
def queue_status(case_id: str) -> dict:
    try:
        return ocr_index_service.status(case_id)
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})


@router.get("/cases/{case_id}/search")
def search_case(case_id: str, q: str = "", limit: int = 300) -> dict:
    """跨文档全文搜索：命中行带 PDF 坐标矩形，前端可直接框亮。"""
    try:
        return ocr_index_service.search_case(case_id, q, limit)
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})
