"""`.smap` 原生开放包路由（标准 ZIP 内核，M4）。

导出/导入都做成后台任务：HTTP 立刻返回 job，进度通过 /api/ws 推给前端进度条。
"""
from __future__ import annotations

import json
import time
import zipfile
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import config
from services import case_service, job_service, smap_service
from services.case_service import CaseError
from services.smap_service import SmapError

router = APIRouter(prefix="/api", tags=["smap"])


def _smap_error(exc: Exception) -> HTTPException:
    if isinstance(exc, SmapError):
        return HTTPException(status_code=exc.status, detail={"message": str(exc)})
    if isinstance(exc, CaseError):
        return HTTPException(status_code=exc.status_code, detail={"message": exc.message})
    return HTTPException(status_code=500, detail={"message": str(exc)})


class ExportBody(BaseModel):
    out_path: str | None = None
    include_documents: bool = False
    password: str | None = None


class ImportBody(BaseModel):
    path: str
    password: str | None = None


class InspectBody(BaseModel):
    path: str


@router.post("/cases/{case_id}/export")
def export_smap(case_id: str, body: ExportBody) -> dict:
    try:
        meta = case_service.resolve_case(case_id)[1]
    except CaseError as exc:
        raise _smap_error(exc) from exc

    name = (meta.get("name") or "项目").replace("/", "_")
    default_dir = config.DATA_ROOT.parent / "导出"
    out_path = Path(body.out_path).expanduser() if body.out_path else (
        default_dir / f"{name}-{time.strftime('%Y%m%d-%H%M')}.smap"
    )
    include_documents = bool(body.include_documents)
    password = (body.password or "").strip() or None

    def _work(job):
        return smap_service.export_package(
            case_id, out_path, include_documents=include_documents, password=password, job=job
        )

    title = "导出 .smap（含文档）" if include_documents else "导出 .smap（仅导图）"
    return job_service.start("smap_export", title, _work).snapshot()


@router.post("/smap/inspect")
def inspect_smap(body: InspectBody) -> dict:
    try:
        return smap_service.inspect_package(Path(body.path))
    except SmapError as exc:
        raise _smap_error(exc) from exc


@router.post("/smap/import")
def import_smap(body: ImportBody) -> dict:
    path = Path(body.path).expanduser()
    try:
        info = smap_service.inspect_package(path)
    except SmapError as exc:
        raise _smap_error(exc) from exc

    password = (body.password or "").strip() or None
    # 密码在请求内就校验：错密码立刻 403，不要起一个注定失败的后台任务
    if info.get("encrypted"):
        if not password:
            raise HTTPException(status_code=401, detail={"message": "该包已加密，请先输入密码"})
        try:
            with zipfile.ZipFile(path) as zf:
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            smap_service.unlock(password, manifest.get("crypto") or {})
        except SmapError as exc:
            raise _smap_error(exc) from exc

    def _work(job):
        return smap_service.import_package(path, password=password, job=job)

    return job_service.start("smap_import", f"导入 {path.name}", _work).snapshot()
