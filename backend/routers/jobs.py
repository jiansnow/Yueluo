"""通用后台任务路由：查询/取消（导出、导入、全文档索引都靠它）。

进度不靠轮询：/api/ws 会持续推 job.progress。这两个接口只用于「重连后补一次状态」与取消。
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from services import job_service

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("")
def list_jobs(active_only: bool = False) -> dict:
    return {"jobs": job_service.active() if active_only else job_service.recent()}


@router.get("/{job_id}")
def get_job(job_id: str) -> dict:
    job = job_service.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"message": "任务不存在或已过期"})
    return job


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str) -> dict:
    ok = job_service.cancel(job_id)
    return {"status": "cancelling" if ok else "not_running"}
