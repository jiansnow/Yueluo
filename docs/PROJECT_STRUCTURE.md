# 项目目录结构与维护指南

本仓库为 **阅络 · 结构化阅读（Yueluo）** 的开源主仓，采用 Electron + React + FastAPI（Python Sidecar）架构，面向 macOS（Apple Silicon）与 Windows（x64）。Windows 版仍需安装验收。

## 顶层目录说明

| 路径 | 职责说明 |
| :--- | :--- |
| `electron/` | Electron 主进程、预加载脚本、本地协议与 Python Sidecar 生命周期管理 |
| `frontend/` | React + TypeScript + Konva 渲染层（首页、PDF 阅览器、思维导图画布、主题系统） |
| `backend/` | FastAPI 本地后端（SQLite 数据层、PDF 渲染、离线 OCR 引擎、`.smap` 导入导出） |
| `build/` | 应用图标源码与打包产物（`icon.svg`、`icon.png`、`icon.icns`、`icon.ico`） |
| `scripts/` | 开发启动、依赖初始化、图标生成、macOS / Windows 打包与签名脚本 |
| `tests/` | 前端布局算法测试（Node）与后端核心服务单元测试（Python `unittest`） |
| `docs/` | 项目结构说明与维护文档 |
| `.github/workflows/` | GitHub Actions 双平台构建、测试及安装包检查流程，不自动发布 |
| `release/` | 本地打包输出目录（已加入 `.gitignore`，不提交至 Git） |

## 常用维护命令

```bash
# 1. 初始化 Python 后端虚拟环境
npm ci
npm run setup:backend

# 2. 启动开发模式（Vite + Electron + FastAPI）
npm run dev

# 3. 类型检查与全量测试
npm run typecheck
npm test

# 4. 按需在 macOS 生成 PNG、ICNS 和界面标识。Windows 图标使用 build/icon.ico
npm run icons

# 5. 打包 macOS Apple Silicon 安装包（.dmg）
npm run dist

# 6. 打包 Windows x64 安装包（.exe，需在 Windows 环境或 GitHub Actions 运行）
npm run dist:win
```

## 发布前检查

执行对应平台打包命令后，运行 `node scripts/verify-package.mjs`。它核对随包后端与源码，启动隔离的临时阅读库，检查系统 OCR 能力和父进程监测。正式发布前还需在干净系统安装、重启，实测文字 PDF、扫描件框选、五色标注、颜色筛选、撤销、导出和另一端导入，确认颜色、页码和卡片回跳正确。回收站测试请使用临时项目。

## 平台 OCR 引擎说明

- **macOS**：优先使用系统内置 Apple Vision Framework（离线高精度中英文识别，零额外模型体积）。
- **Windows**：默认使用 `RapidOCR`（`rapidocr-onnxruntime`，Apache-2.0 协议，纯离线 ONNX 推理，内置中英文轻量模型，支持框选识别与整卷扫描件全文索引）。
