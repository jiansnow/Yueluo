# 阅络的第三方组件

阅络的应用源码采用 Apache-2.0。下列独立组件沿用各自的许可证，随安装包一同分发的许可文本位于应用内容的 macOS 的 `Contents/Resources/Licenses`、Windows 的 `resources/Licenses`、`app.asar` 和 Python 运行环境中。

| 组件 | 用途 | 许可与说明 |
| --- | --- | --- |
| Electron、Chromium、Node.js | 桌面应用容器 | MIT 及各自附带的开源声明，见 Electron-LICENSE 和 Electron-LICENSES.chromium.html |
| React、React DOM、Zustand、Konva、React Konva | 界面与导图 | MIT，见 Licenses 内对应文件 |
| Mozilla PDF.js | 阅读器、字体与字符映射 | Apache-2.0，字体与映射保留原声明 |
| Lucide、Feather | 界面线条图标 | ISC、MIT，见 frontend/public/lucide-LICENSE.txt |
| CPython | 本地服务运行环境 | PSF 及其附带声明 |
| pypdf、pypdfium2、PDFium、Pillow | PDF 处理与截图 | 见各包的 dist-info、pypdfium2_raw 和许可证文件 |
| PyObjC | 调用系统 Vision | 见 pyobjc 组件许可，识别引擎由 macOS 提供 |
| RapidOCR、ONNX Runtime、OpenCV、NumPy 及模型依赖 | Windows 本地识别 | 见 Windows 运行时 `Lib/site-packages` 内随包许可及上游模型说明 |
| pywin32 | Windows 回收站 | 见 pywin32 的许可文件 |
| FastAPI、Uvicorn、Starlette、WebSockets、Pydantic、cryptography 及其依赖 | 本地接口、数据校验和项目包加密 | 见 backend/.venv/lib/python3.13/site-packages 下对应许可 |

前端版本见 package-lock.json，后端依赖见 backend/requirements-mac.txt 和 backend/requirements-win.txt。构建工具未随应用运行时分发。分发修改版时请保留所用组件的版权与许可文件。
