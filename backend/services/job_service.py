"""通用后台任务：一次导出/导入/整份文档 OCR = 一个 Job。

设计要点：
  * 工作函数跑在独立线程里，HTTP 立刻返回 job_id，前端靠 WebSocket 收进度；
  * Job 自己节流发布（默认 120ms 一帧），避免几千页 OCR 把消息队列灌爆；
  * 任务表只在内存里（进程退出即失效），但每一步的产物都落盘，重启后能断点续跑。
"""
from __future__ import annotations

import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

from services import ws_hub

PUBLISH_INTERVAL_S = 0.12


def _now() -> int:
    return int(time.time() * 1000)


@dataclass
class Job:
    id: str
    kind: str
    title: str
    status: str = "pending"  # pending | running | done | error | cancelled
    total: int = 0
    done: int = 0
    stage: str = ""
    message: str = ""
    result: dict[str, Any] | None = None
    error: str = ""
    created_at: int = field(default_factory=_now)
    updated_at: int = field(default_factory=_now)
    cancel: threading.Event = field(default_factory=threading.Event)
    _last_publish: float = 0.0
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def snapshot(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "status": self.status,
            "total": self.total,
            "done": self.done,
            "stage": self.stage,
            "message": self.message,
            "error": self.error,
            "result": self.result,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "elapsed_ms": max(0, self.updated_at - self.created_at),
        }

    # ---- 供工作函数调用 ----
    def set_total(self, total: int) -> None:
        with self._lock:
            self.total = max(0, int(total))
        self._emit("job.progress")

    def step(self, n: int = 1, stage: str | None = None, message: str | None = None) -> None:
        with self._lock:
            self.done = min(self.total, self.done + n) if self.total else self.done + n
            if stage is not None:
                self.stage = stage
            if message is not None:
                self.message = message
        self._emit("job.progress")

    def note(self, stage: str, message: str = "") -> None:
        with self._lock:
            self.stage = stage
            if message:
                self.message = message
        self._emit("job.progress", force=True)

    def cancelled(self) -> bool:
        return self.cancel.is_set()

    def _emit(self, event: str, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_publish < PUBLISH_INTERVAL_S:
            return
        self._last_publish = now
        self.updated_at = _now()
        ws_hub.publish(event, self.snapshot(), state_key=f"job:{self.id}")


_jobs: dict[str, Job] = {}
_lock = threading.Lock()


def _register(job: Job) -> None:
    with _lock:
        _jobs[job.id] = job


def get(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
    return job.snapshot() if job else None


def active() -> list[dict[str, Any]]:
    with _lock:
        return [j.snapshot() for j in _jobs.values() if j.status in {"pending", "running"}]


def recent(limit: int = 20) -> list[dict[str, Any]]:
    with _lock:
        items = sorted(_jobs.values(), key=lambda j: j.created_at, reverse=True)[:limit]
    return [j.snapshot() for j in items]


def start(
    kind: str,
    title: str,
    fn: Callable[[Job], dict[str, Any] | None],
    total: int = 0,
) -> Job:
    job = Job(id=uuid.uuid4().hex[:16], kind=kind, title=title, total=total)
    _register(job)
    ws_hub.publish("job.created", job.snapshot(), state_key=f"job:{job.id}")

    def _run() -> None:
        job.status = "running"
        job._emit("job.progress", force=True)
        try:
            result = fn(job)
            if job.cancelled():
                job.status = "cancelled"
                job.message = "已取消"
            else:
                job.status = "done"
                job.result = result or {}
                job.done = job.total = job.total or job.done
                job.message = job.message or "完成"
        except Exception as exc:  # noqa: BLE001 - 后台任务必须吞掉异常并上报
            job.status = "error"
            job.error = str(exc)
            job.message = str(exc)
            traceback.print_exc()
        finally:
            job.updated_at = _now()
            job._emit("job.finished", force=True)
            ws_hub.publish(f"job.{job.status}", job.snapshot(), state_key=f"job:{job.id}")

    threading.Thread(target=_run, name=f"job-{kind}-{job.id[:6]}", daemon=True).start()
    return job


def cancel(job_id: str) -> bool:
    with _lock:
        job = _jobs.get(job_id)
    if not job or job.status not in {"pending", "running"}:
        return False
    job.cancel.set()
    job.note("cancelling", "正在停止…")
    return True


def start_async(kind: str, title: str, fn: Callable[[Job], dict[str, Any] | None], total: int = 0) -> dict[str, Any]:
    return start(kind, title, fn, total).snapshot()
