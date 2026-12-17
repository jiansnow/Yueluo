"""Bundle a relocatable uv-managed CPython 3.13 with the macOS arm64 application."""
import sys
import shutil
import subprocess
from pathlib import Path

if sys.platform != "darwin" or sys.version_info[:2] != (3, 13) or sys.prefix == sys.base_prefix:
    raise SystemExit("请用 backend/.venv/bin/python 3.13 构建 macOS 软件包")
app, = Path("release/mac-arm64").glob("*.app")
resources = app / "Contents/Resources"
base = Path(sys.base_prefix)
runtime = resources / "backend/.venv"
(runtime / "bin").mkdir(parents=True)
shutil.copy2(base / "bin/python3.13", runtime / "bin/python3.13")
lib = Path("lib/python3.13")
ignore = shutil.ignore_patterns
shutil.copytree(base / lib, runtime / lib, symlinks=True,
                ignore=ignore("__pycache__", "*.pyc", "*.pyo", "site-packages", "_tkinter.*",
                              "tkinter", "turtledemo", "idlelib", "ensurepip"))
# uv stores the builder's absolute home in the generated Python configuration.
# Resolve that prefix from the installed interpreter even after moving the app.
for data in (runtime / lib).glob("_sysconfigdata_*.py"):
    content = data.read_text(encoding="utf-8")
    if str(base) in content:
        content = content.replace(str(base), "@RUNTIME_PREFIX@")
        content += '''
import sys
build_time_vars = {
    key: value.replace("@RUNTIME_PREFIX@", sys.base_prefix) if isinstance(value, str) else value
    for key, value in build_time_vars.items()
}
'''
        data.write_text(content, encoding="utf-8")
site = lib / "site-packages"
shutil.copytree(Path(sys.prefix) / site, runtime / site, symlinks=True,
                ignore=ignore("__pycache__", "*.pyc", "*.pyo", "_virtualenv.*", ".DS_Store", "direct_url.json"))
licenses = resources / "Licenses"
licenses.mkdir(exist_ok=True)
for name in ("LICENSE", "LICENSES.chromium.html"):
    shutil.copy2(Path("node_modules/electron/dist") / name, licenses / ("Electron-" + name))
for module in ("react", "react-dom", "zustand", "react-konva", "konva", "pdfjs-dist",
               "scheduler", "react-reconciler", "its-fine", "use-sync-external-store"):
    for file in (Path("node_modules") / module).glob("LICENSE*"):
        if file.is_file():
            shutil.copy2(file, licenses / (module + "-" + file.name))
shutil.copy2("frontend/public/lucide-LICENSE.txt", licenses)
subprocess.run(["bash", "scripts/sign.sh", str(app)], check=True)
subprocess.run([".venv/bin/python3.13", "-EsBu", "-c",
                "import main; assert main.capabilities()['ocr']['vision_available']"],
               cwd=resources / "backend", check=True)
