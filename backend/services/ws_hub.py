"""进程内 WebSocket 广播中心。

后台线程（smap 导出、整份文档 OCR）不能直接 await，所以这里做一层线程安全的发布：
  * 每个 WS 连接注册一个 asyncio.Queue；
  * publish() 可以从任意线程调用，内部 call_soon_threadsafe 回到事件循环；
  * 新连接会收到一份「当前进度快照」，窗口刷新/重连后进度条不会丢。
"""
from __future__ import annotations

import asyncio
import threading
from typing import Any

_lock = threading.Lock()
_clients: set[asyncio.Queue] = set()
_loop: asyncio.AbstractEventLoop | None = None
_snapshot: dict[str, Any] = {}


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


def snapshot() -> dict[str, Any]:
    with _lock:
        return dict(_snapshot)


def register() -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=256)
    with _lock:
        _clients.add(q)
    return q


def unregister(q: asyncio.Queue) -> None:
    with _lock:
        _clients.discard(q)


def _fanout(event: str, payload: Any) -> None:
    msg = {"event": event, "payload": payload}
    with _lock:
        targets = list(_clients)
    for q in targets:
        try:
            if q.full():
                q.get_nowait()  # 丢最旧的，宁可少一帧进度也不阻塞后台线程
            q.put_nowait(msg)
        except Exception:
            pass


def publish(event: str, payload: Any, state_key: str | None = None) -> None:
    """线程安全地推一条事件；state_key 用于覆盖式快照（如 ocr.progress）。"""
    if state_key:
        with _lock:
            _snapshot[state_key] = payload
    loop = _loop
    if loop is not None and loop.is_running():
        loop.call_soon_threadsafe(_fanout, event, payload)
    else:
        _fanout(event, payload)
