"""路径与环境配置。

所有路径都在这里集中解析，前端与其它服务不重复猜路径。
"""
from __future__ import annotations

import os
import platform
import shutil
import sys
from pathlib import Path

APP_VERSION = os.environ.get("YUELUO_APP_VERSION", "1.0.0")

HOST = os.environ.get("YUELUO_HOST", "127.0.0.1")
PORT = int(os.environ.get("YUELUO_PORT", "0") or 0)
TOKEN = os.environ.get("YUELUO_TOKEN", "")
PARENT_PID = int(os.environ.get("YUELUO_PARENT_PID", "0") or 0)

# 阅读库默认根目录（可在前端新建项目时另选）
DEFAULT_ROOT = (Path.home() / "Library" / "Application Support" / "阅络 · 结构化阅读" / "Library"
                if sys.platform == "darwin" else Path.home() / ".yueluo" / "library")
DATA_ROOT = Path(os.environ.get("YUELUO_DATA_ROOT") or DEFAULT_ROOT)

WORK_DIRNAME = ".smap_work"
DB_FILENAME = "workspace.sqlite"
REGISTRY_FILENAME = ".registry.json"

# 外部整合（M5）：桥接口的令牌与端口发现文件，放在用户主目录，外部工具（外部工具/脚本）可读
BRIDGE_DIR = Path(os.environ.get("YUELUO_BRIDGE_DIR") or (Path.home() / ".yueluo"))
BRIDGE_TOKEN_FILE = BRIDGE_DIR / "bridge_token"
BRIDGE_INFO_FILE = BRIDGE_DIR / "bridge.json"

BACKEND_DIR = Path(__file__).resolve().parent
SCHEMA_PATH = BACKEND_DIR / "db" / "schema.sql"

IS_MACOS = sys.platform == "darwin"
IS_WINDOWS = sys.platform.startswith("win")


def ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def ocr_capabilities() -> dict:
    """M1 只做能力探测（不跑 OCR），供前端展示与后续步骤路由使用。"""
    tiers: list[dict] = []

    try:
        import pypdfium2  # noqa: F401

        tiers.append({"tier": 0, "name": "原生文字层（pypdfium2）", "ready": True})
    except Exception:
        tiers.append({"tier": 0, "name": "原生文字层（pypdfium2）", "ready": False})

    from services import vision_inprocess
    ready = IS_MACOS and vision_inprocess.available()
    tiers.append({"tier": 1, "name": "Apple Vision", "ready": ready})

    try:
        import rapidocr_onnxruntime  # noqa: F401
        rapid_ready = True
    except Exception:
        rapid_ready = False
    tiers.append({"tier": 2, "name": "RapidOCR（本地 ONNX）", "ready": rapid_ready})

    return {
        "tiers": tiers,
        "vision_available": ready,
        "rapidocr_available": rapid_ready,
        "platform": platform.platform(),
        "python": sys.version.split()[0],
        "disk_free_gb": round(shutil.disk_usage(Path.home()).free / 1024**3, 1),
    }
