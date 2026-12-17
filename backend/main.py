"""阅络 · 结构化阅读（Yueluo）本地后端入口。

启动方式（由 Electron sidecar 托管）：
    YUELUO_PORT=<空闲端口> YUELUO_TOKEN=<随机串> YUELUO_PARENT_PID=<主进程 pid> python main.py

设计要点：
  * 只监听 127.0.0.1，除健康检查外全部要求 Bearer token（token 由主进程随机生成，不落盘）
  * 自带父进程看门狗：主进程结束后自动退出
  * 不引入任何 AGPLv3 依赖
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import time
import urllib.parse
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

import config
from routers import anchors, cases, documents, integration_v1, jobs, mindmap, ocr, smap
from services import case_service, bridge_service, job_service, ws_hub

PUBLIC_PATHS = {"/api/health", "/api/ws"}  # /api/ws 自己在端点里校验 token；/api/v1/health 要令牌

app = FastAPI(title="Yueluo Backend", version=config.APP_VERSION, docs_url=None, redoc_url=None)

app.include_router(cases.router)
app.include_router(documents.router)
app.include_router(anchors.router)
app.include_router(mindmap.router)
app.include_router(ocr.router)
app.include_router(smap.router)
app.include_router(jobs.router)
app.include_router(integration_v1.router)




class AuthGuard:
    """纯 ASGI 鉴权中间件。

    不能用 `@app.middleware("http")`：那一层在 WebSocket 握手时也会被调用，
    `call_next` 对 ws scope 不成立（表现为握手 401/404）。纯 ASGI 里显式只处理 http。
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope.get("type") == "http" and config.TOKEN:
            path = scope.get("path", "")
            if path.startswith("/api") and path not in PUBLIC_PATHS:
                headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
                auth = headers.get("authorization", "")
                bearer = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
                ok = bool(auth) and auth == f"Bearer {config.TOKEN}"
                if not ok:
                    # <img>/<canvas> 拉图带不了自定义头，允许 ?token= 兜底（仍只听 127.0.0.1）
                    query = urllib.parse.parse_qs((scope.get("query_string") or b"").decode("latin-1"))
                    tok = (query.get("token") or [""])[0]
                    ok = bool(tok) and tok == config.TOKEN and (
                        path.endswith("/page-image") or path.endswith("/crop")
                    )
                if not ok and path.startswith("/api/v1/"):
                    # 外部整合接口：认 ~/.yueluo/bridge_token（外部工具 / 脚本 / 深链调试）
                    ok = bridge_service.token_ok(bearer) or bridge_service.token_ok(headers.get("x-bridge-token"))
                    if not ok:
                        # 渲染层自己也走 v1（深链解析），所以会话 token 也放行
                        ok = bool(bearer) and bearer == config.TOKEN
                if not ok:
                    resp = JSONResponse(
                        status_code=401,
                        content={"detail": {"message": "未授权：缺少或错误的本地 token（v1 接口用 ~/.yueluo/bridge_token）"}},
                    )
                    await resp(scope, receive, send)
                    return
        if scope.get("type") == "http" and scope.get("path","").startswith(("/api/documents/", "/api/anchors/", "/api/ocr/")):
            query = urllib.parse.parse_qs(scope.get("query_string", b"").decode("latin-1"))
            token = case_service.request_case.set(query.get("workspace_id", [None])[0])
            try:
                return await self.app(scope, receive, send)
            finally:
                case_service.request_case.reset(token)
        await self.app(scope, receive, send)


app.add_middleware(AuthGuard)


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "app": "Yueluo",
        "version": config.APP_VERSION,
        "pid": os.getpid(),
    }


@app.get("/api/capabilities")
def capabilities() -> dict:
    return {
        "version": config.APP_VERSION,
        "ocr": config.ocr_capabilities(),
        "features": {
            "pdf_viewer": True,  # M2
            "rect_anchor": True,  # M2
            "normalize_a4": True,  # M2
            "mindmap_canvas": True,  # M3
            "smap_package": True,  # M4
            "ocr_index": True,  # M4
            "fulltext_search": True,  # M4
            "integration_bridge": True,  # M5
            "deeplink_schemes": ["yueluo"],  # M5
            "bridge_token_file": str(config.BRIDGE_TOKEN_FILE),  # M5
        },
        "data_root": str(config.DATA_ROOT),
    }


@app.websocket("/api/ws")
async def ws_endpoint(websocket: WebSocket) -> None:
    """实时通道：后台任务进度、OCR 状态、外部跳转推送。

    WS 不走 HTTP 中间件，token 必须在这里自己校验（只监听 127.0.0.1 + 随机 token 双保险）。
    """
    if config.TOKEN and websocket.query_params.get("token", "") != config.TOKEN:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    ws_hub.bind_loop(asyncio.get_running_loop())
    queue = ws_hub.register()

    async def _pump() -> None:
        while True:
            msg = await queue.get()
            await websocket.send_json(msg)

    pump = asyncio.create_task(_pump())
    try:
        await websocket.send_json({
            "event": "hello",
            "payload": {"version": config.APP_VERSION, "jobs": job_service.active(),
                        "snapshot": ws_hub.snapshot()},
        })
        while True:
            # 前端每 20 秒发一次 ping；收不到就说明连接已断
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        pump.cancel()
        ws_hub.unregister(queue)


def _watch_parent(interval: float = 2.0) -> None:
    """Electron 主进程退出时自动结束后端。"""
    parent = config.PARENT_PID
    if parent <= 0:
        return
    while True:
        time.sleep(interval)
        if (not config.IS_WINDOWS and os.getppid() != parent) or not bridge_service.pid_alive(parent):
            os._exit(0)


def main() -> None:
    import uvicorn

    if config.PORT <= 0:
        raise SystemExit("YUELUO_PORT 未设置：本后端只应由 Electron sidecar 拉起，或手动指定端口")

    threading.Thread(target=_watch_parent, daemon=True, name="parent-watchdog").start()

    # 外部整合：令牌落盘 + 端口发现（外部工具靠 ~/.yueluo/bridge.json 找端口）
    bridge_service.ensure_token()
    info = bridge_service.publish_info(config.PORT)
    print(f"[yueluo] bridge: {info['base_url']} token={config.BRIDGE_TOKEN_FILE}", flush=True)

    print(
        f"[yueluo] listen http://{config.HOST}:{config.PORT} "
        f"token={'set' if config.TOKEN else 'EMPTY'} data_root={config.DATA_ROOT}",
        flush=True,
    )
    try:
        uvicorn.run(app, host=config.HOST, port=config.PORT, log_level="info", access_log=False)
    finally:
        bridge_service.clear_info()


if __name__ == "__main__":
    main()
