"""文档路由：导入 / 列表 / 改名 / 移除 / 取文件 / 页几何 / 降级出图 / 一键统一 A4。"""
from __future__ import annotations

import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

import config
from services import case_service, pdf_service
from services.case_service import CaseError

router = APIRouter(prefix="/api", tags=["documents"])

CHUNK = 1024 * 1024


def _http_error(exc: CaseError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"message": exc.message})


def _doc_or_404(md5: str) -> tuple[Path, dict]:
    try:
        return case_service.resolve_document(md5)
    except CaseError as exc:
        raise _http_error(exc)


class UpdateDocumentBody(BaseModel):
    display_name: str | None = None
    logical_vol: str | None = None
    sort_order: int | None = None
    page_offset: int | None = None


class NormalizeA4Body(BaseModel):
    """scope: all | current | custom；pages: 自定义范围（如 "1-20,35,40-52"）。"""

    scope: str = "all"
    pages: str | None = None
    current_page: int | None = None
    force_portrait: bool = False


class DocumentOrderBody(BaseModel):
    previous: list[str]
    order: list[str]


@router.put("/cases/{case_id}/document-order")
def reorder_documents(case_id: str, body: DocumentOrderBody) -> dict:
    try:
        return case_service.reorder_documents(case_id, body.previous, body.order)
    except CaseError as exc:
        raise _http_error(exc)


@router.get("/cases/{case_id}/documents")
def list_documents(case_id: str) -> dict:
    try:
        docs = case_service.list_documents(case_id)
    except CaseError as exc:
        raise _http_error(exc)
    return {"documents": docs}


@router.post("/cases/{case_id}/documents")
async def upload_document(
    case_id: str,
    file: UploadFile = File(...),
    password: str | None = Form(None),
    logical_vol: str | None = Form(None),
) -> dict:
    """单文件上传导入。

    加密 PDF 且未带密码时返回 {"status": "needs_password"}，前端弹一次密码框后
    用同一文件带上 password 重新 POST 即可（不在服务端留临时状态）。
    """
    tmp_dir = config.ensure_dir(config.DATA_ROOT / ".tmp")
    tmp_path = tmp_dir / f"{uuid.uuid4().hex}.pdf"
    display_name = Path(file.filename or "未命名.pdf").name

    size = 0
    try:
        with tmp_path.open("wb") as fh:
            while True:
                chunk = await file.read(CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                fh.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail={"message": "空文件"})

        result = await run_in_threadpool(
            case_service.import_document,
            case_id,
            tmp_path,
            display_name,
            password or None,
            logical_vol or None,
        )
    except CaseError as exc:
        raise _http_error(exc)
    finally:
        if tmp_path.exists():
            tmp_path.unlink()

    result["file_name"] = display_name
    result["size"] = size
    return result


@router.patch("/cases/{case_id}/documents/{md5}")
def update_document(case_id: str, md5: str, body: UpdateDocumentBody) -> dict:
    try:
        doc = case_service.update_document(case_id, md5, body.model_dump(exclude_none=True))
    except CaseError as exc:
        raise _http_error(exc)
    return {"document": doc}


@router.delete("/cases/{case_id}/documents/{md5}")
def delete_document(case_id: str, md5: str, remove_file: bool = True) -> dict:
    try:
        result = case_service.delete_document(case_id, md5, remove_file=remove_file)
    except CaseError as exc:
        raise _http_error(exc)
    return result


# ---------------------------------------------------------------------------
# PDF 读取（给 pdfjs 用）
# ---------------------------------------------------------------------------
@router.get("/documents/{md5}/file")
def document_file(md5: str):
    """返回 PDF 原始字节。FileResponse 支持 Range，pdfjs 会按需分段拉取。"""
    _case_dir, doc = _doc_or_404(md5)
    path = Path(doc["file_path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail={"message": "文档文件已丢失"})
    return FileResponse(
        str(path),
        media_type="application/pdf",
        filename=doc["display_name"],
        headers={"Cache-Control": "no-store", "Accept-Ranges": "bytes"},
    )


@router.get("/documents/{md5}/pages")
def document_pages(md5: str) -> dict:
    """每页显示尺寸（已套 /Rotate），前端据此撑出虚拟滚动的占位高度。"""
    _case_dir, doc = _doc_or_404(md5)
    try:
        pages = pdf_service.page_geometries(Path(doc["file_path"]), doc["passwd"])
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"message": f"读取页尺寸失败：{exc}"})
    return {"md5": md5, "page_count": len(pages), "pages": pages}


@router.get("/documents/{md5}/page-image")
def document_page_image(
    md5: str,
    page: int = Query(ge=1),
    scale: float = Query(default=1.5, gt=0, le=6),
):
    """降级出图：pdfjs 渲染超时（4 秒）时由后端 pypdfium2 直接出 JPEG。"""
    _case_dir, doc = _doc_or_404(md5)
    try:
        jpeg = pdf_service.render_page_jpeg(Path(doc["file_path"]), page, scale, doc["passwd"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"message": f"出图失败：{exc}"})
    return Response(content=jpeg, media_type="image/jpeg", headers={"Cache-Control": "max-age=300"})


# ---------------------------------------------------------------------------
# 一键统一 A4
# ---------------------------------------------------------------------------
@router.post("/documents/{md5}/normalize-a4")
async def normalize_a4(md5: str, body: NormalizeA4Body) -> dict:
    """把全部/当前页/指定范围页面无损重排成标准 A4（pypdf 矢量重排）。"""
    _case_dir, doc = _doc_or_404(md5)
    page_count = int(doc["page_count"])

    if body.scope == "current":
        if not body.current_page:
            raise HTTPException(status_code=400, detail={"message": "缺少当前页码"})
        spec = str(body.current_page)
    elif body.scope == "custom":
        spec = body.pages or ""
    else:
        spec = "all"

    try:
        pages = pdf_service.parse_page_spec(spec, page_count)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})

    try:
        result = await run_in_threadpool(
            case_service.normalize_a4_document,
            md5,
            pages,
            body.force_portrait,
        )
    except CaseError as exc:
        raise _http_error(exc)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)})
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"message": f"统一 A4 失败：{exc}"})

    return result
