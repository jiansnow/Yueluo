"""Bundle a relocatable uv-managed CPython 3.13 + RapidOCR with the Windows x64 application."""
import shutil
import subprocess
import sys
from pathlib import Path

# Windows 控制台/管道默认 cp1252，打印 ✓ 或中文会抛 UnicodeEncodeError，统一改成 UTF-8
for _name in ("stdout", "stderr"):
    _reconfigure = getattr(getattr(sys, _name, None), "reconfigure", None)
    if _reconfigure is not None:
        try:
            _reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

if not sys.platform.startswith("win") or sys.version_info[:2] != (3, 13) or sys.prefix == sys.base_prefix:
    raise SystemExit("请用 backend\\.venv\\Scripts\\python.exe (Python 3.13) 构建 Windows 软件包")

unpacked = Path("release/win-unpacked")
resources = unpacked / "resources"
if not resources.exists():
    raise SystemExit(f"未找到打包目录：{resources}")

base = Path(sys.base_prefix)
runtime = resources / "backend" / ".venv"
if runtime.exists():
    shutil.rmtree(runtime)

# Keep the standard standalone layout. Resolve DLLs and Lib from the executable,
# never from an unrelated system Python installation or a relative pyvenv.cfg.
runtime.mkdir(parents=True, exist_ok=True)

# 复制嵌入式/独立 CPython 可执行文件与 DLL
for pattern in ("python.exe", "pythonw.exe", "*.dll"):
    for f in base.glob(pattern):
        if f.is_file():
            shutil.copy2(f, runtime / f.name)

ignore = shutil.ignore_patterns(
    "__pycache__", "*.pyc", "*.pyo", "_virtualenv.*", "direct_url.json",
    "tkinter", "turtledemo", "idlelib", "ensurepip", "test", "tests",
)

# 复制标准库（DLLs + Lib）
if (base / "DLLs").exists():
    shutil.copytree(base / "DLLs", runtime / "DLLs", ignore=ignore)
shutil.copytree(
    base / "Lib",
    runtime / "Lib",
    ignore=shutil.ignore_patterns(
        "__pycache__", "*.pyc", "*.pyo", "site-packages",
        "tkinter", "turtledemo", "idlelib", "ensurepip", "test", "tests",
    ),
)

# 复制虚拟环境 site-packages（含 rapidocr-onnxruntime 及内置离线模型）
shutil.copytree(
    Path(sys.prefix) / "Lib" / "site-packages",
    runtime / "Lib" / "site-packages",
    ignore=ignore,
)

if not (runtime / "python.exe").is_file() or not (runtime / "Lib/os.py").is_file():
    raise SystemExit("Windows Python 运行时不完整")

# 随包附带第三方许可证
licenses = resources / "Licenses"
licenses.mkdir(exist_ok=True)
for license_file in base.glob("LICENSE*"):
    if license_file.is_file():
        shutil.copy2(license_file, licenses / ("Python-" + license_file.name))
for name in ("LICENSE", "LICENSES.chromium.html"):
    src = Path("node_modules/electron/dist") / name
    if src.exists():
        shutil.copy2(src, licenses / ("Electron-" + name))
for module in ("react", "react-dom", "zustand", "react-konva", "konva", "pdfjs-dist",
               "scheduler", "react-reconciler", "its-fine", "use-sync-external-store"):
    for file in (Path("node_modules") / module).glob("LICENSE*"):
        if file.is_file():
            shutil.copy2(file, licenses / (module + "-" + file.name))
lucide_lic = Path("frontend/public/lucide-LICENSE.txt")
if lucide_lic.exists():
    shutil.copy2(lucide_lic, licenses)

# Run from the packaged backend with absolute paths and without developer PYTHONPATH.
subprocess.run(
    [str((runtime / "python.exe").resolve()), "-EsBu", "-X", "utf8", "-c",
     "import main, sys, pythoncom, win32file; from win32com.shell import shell; "
     "from pathlib import Path; from rapidocr_onnxruntime import RapidOCR; "
     "assert Path(sys.prefix).resolve() == Path('.venv').resolve(), sys.prefix; "
     "assert shell.IID_IFileOperation and shell.CLSID_FileOperation; "
     "assert main.capabilities()['ocr']['rapidocr_available']; RapidOCR()"],
    cwd=resources / "backend", check=True, timeout=120,
)
print("✓ Windows 离线 Python + RapidOCR 运行时打包与冒烟校验通过")
