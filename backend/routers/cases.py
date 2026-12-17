"""项目相关路由。"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from services import case_service
from services.case_service import CaseError

router = APIRouter(prefix="/api", tags=["cases"])


def _http_error(exc: CaseError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"message": exc.message})


class CreateCaseBody(BaseModel):
    name: str
    directory: str | None = None


class OpenCaseBody(BaseModel):
    directory: str


class RenameCaseBody(BaseModel):
    name: str


@router.get("/cases")
def list_cases() -> dict:
    try:
        return {"cases": case_service.scan_cases()}
    except PermissionError as exc:
        raise HTTPException(403, detail={"message": "无法读取项目目录，请检查阅络对文稿及项目所在文件夹的访问权限后重试。"}) from exc
    except OSError as exc:
        raise HTTPException(503, detail={"message": "项目目录暂时不可用，请检查文件夹或同步磁盘后重试。"}) from exc


@router.post("/cases")
def create_case(body: CreateCaseBody) -> dict:
    try:
        case = case_service.create_case(body.name, body.directory)
    except CaseError as exc:
        raise _http_error(exc)
    return {"case": case}


@router.post("/cases/open")
def open_case(body: OpenCaseBody) -> dict:
    try:
        case = case_service.open_case(body.directory)
        removed = case_service.sweep_stale_documents(case["id"])
    except CaseError as exc:
        raise _http_error(exc)
    return {"case": case, "swept_documents": removed}


@router.get("/cases/{case_id}")
def case_detail(case_id: str) -> dict:
    try:
        case = case_service.resolve_case(case_id)[1]
        documents = case_service.list_documents(case_id)
    except CaseError as exc:
        raise _http_error(exc)
    return {
        "case": case,
        "documents": documents,
        "stats": {
            "doc_count": len(documents),
            "page_total": sum(int(d.get("page_count") or 0) for d in documents),
            "text_layer_docs": sum(1 for d in documents if d.get("has_text_layer")),
        },
    }


@router.patch("/cases/{case_id}")
def rename_case(case_id: str, body: RenameCaseBody) -> dict:
    try:
        case = case_service.rename_case(case_id, body.name)
    except CaseError as exc:
        raise _http_error(exc)
    return {"case": case}

class RemoveCaseBody(BaseModel):
    mode: Literal["record", "trash"]
    directory: str


@router.delete("/cases/{case_id}")
def remove_case(case_id: str, body: RemoveCaseBody) -> dict:
    try:
        case_service.remove_case(case_id, body.directory, body.mode)
    except CaseError as exc:
        raise _http_error(exc)
    except OSError as exc:
        raise HTTPException(status_code=409, detail={"message": "无法更新项目目录，请检查文件权限"}) from exc
    return {"removed": True}
