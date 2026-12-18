<p align="center"><img src="./build/icon.png" width="112" alt="阅络的四节点图标"></p>

# 阅络 · 结构化阅读

**让阅读形成脉络，让笔记回到原文。**

阅络是一款在本机处理 PDF 的阅读和笔记工具。左边梳理思路，右边看原文。把一段话框进卡片后，可以改写成自己的笔记，随时点回原文核对上下文。

V1.0.0 · Apple 芯片 Mac · Windows x64 · 简体中文 · Apache-2.0

<p align="center"><img src="./docs/assets/yueluo-workspace.png" width="100%" alt="阅络主界面：左侧思维导图，右侧原文；带来源标记的卡片对应原文中的选框"></p>

## 可以怎么读

| 使用场景 | 推荐的第一层分支 | 回看原文时能做什么 |
| --- | --- | --- |
| 学生读论文、写综述 | 研究问题、方法、发现、局限 | 把多篇论文的结论放在同一分支，逐一回到原页核对样本和条件 |
| 读者精读文章和书籍章节 | 观点、论据、反例、我的问题 | 保留原句，在卡片里写自己的理解，再对照作者的语境 |
| 教师备课、研究人员整理材料 | 概念、案例、课堂问题 | 在同一张导图里对比多份讲义和文献，快速找到出处 |
| 律师阅卷 | 争议焦点、时间线、证据、待核实事项 | 按问题归类不同卷宗中的摘录，复核原文、页码及相邻段落 |

目前导入的原文格式为 PDF。网页文章可先通过浏览器打印为 PDF。

## 从第一条摘录开始

1. 在阅读库点击「新建项目」，例如「城市更新文献综述」。导入一篇或多篇 PDF，也可以直接拖入。
2. 选中导图中的父卡片，在 Mac 按 `Option + Q`，在 Windows 按 `Alt + Q`，在右侧框选一段原文。可选中文字的 PDF 优先读取文字层，扫描页在 Mac 上使用 Vision，在 Windows 构建中使用 RapidOCR。
3. 双击卡片或选框，查看矩形截图、改写笔记、用红色标疑问、蓝色标重点，或选择绿色、黄色和普通灰色。按 `Esc` 保存并退出。识别结果需要核对时，可以点击「识别」。
4. 单击有来源标记的卡片，右侧会定位到对应文档、页码和选框。在文档栏可以拖动调整文档顺序。
5. 从工具栏导出 `.smap` 项目包。换电脑后如需直接查看原文，请在导出时选择包含 PDF，再到新设备导入。

## 用颜色整理摘录

在 PDF 上划词后点击颜色，或切换到「框选」后在右上角选色。导图工具栏、卡片右键菜单和编辑窗也可以改色。绿、黄两色由你定义用途。例如读论文时用绿色标记可引用的结论，黄色标记需要查证的数据。在左侧「摘录」按颜色筛选，再点「复制摘录及出处」，即可整理对应的原句、笔记和页码。

## 常用操作

**单击鼠标中键**切换上下滚动和缩放。导图和 PDF 各自保存模式，工具栏的鼠标按钮显示当前状态，也可以直接点击。导图双击中键只居中已展开的卡片。滚动模式下按住 Mac 的 Command 或 Windows 的 Ctrl 再转滚轮，仍可临时缩放。


| 操作 | 用法 |
| --- | --- |
| 切换导图、并排、文档 | Mac 用 `Command + 1 / 2 / 3`，Windows 用 `Ctrl + 1 / 2 / 3` |
| 搜索导图、全文搜索 | Mac 用 `Command + F`、`Command + Shift + F`，Windows 用 `Ctrl + F`、`Ctrl + Shift + F`。全文搜索要先建立索引 |
| 新建子卡片、同级卡片 | `Tab`、`Return`（Windows 为 `Enter`） |
| 保存并关闭编辑窗 | `Esc`，或 Mac 的 `Command + Return`、Windows 的 `Ctrl + Enter` |
| 调整层级和顺序 | 默认碰到目标上下边时排在同级，碰到侧边时放入下级。底部「拖拽」可切换为光标定位 |
| 自由放置 | 右键选择「独立卡片」，连同下级留在原地。拖到空白处放下，按住 `⌥` / `Alt` 可忽略吸附。拖到其他卡片侧边可重新挂接 |
| 只看主线 | 按层级折叠，主卡片为第一级。双击鼠标中键或点居中按钮只适配当前可见的卡片 |
| 调整框选范围 | 单击选框，拖动控制点。正在框选时右键取消 |
| 撤销、重做 | Mac 用 `Command + Z`、`Command + Shift + Z`，Windows 用 `Ctrl + Z`、`Ctrl + Y`。记录仅在当前会话中保留，删除项目不适用 |

## 安装与存储

Apple 芯片的 Mac 需要 macOS 13 或以上。打开本地构建的 DMG，拖入「应用程序」。安装包内置 Python 运行环境。当前构建使用临时签名，未经 Apple 公证，其他 Mac 可能提示无法验证开发者。请先核实来源与摘要，勿关闭系统安全保护。

Windows x64 安装器为 NSIS 格式，已在 Windows x64 实机完成安装、离线识别与使用测试。两端共用阅读界面与 `.smap` 格式，扫描件识别结果和处理速度可能不同。

- Mac 默认阅读库位于 `~/Library/Application Support/阅络 · 结构化阅读/Library`，Windows 位于 `%APPDATA%\阅络 · 结构化阅读\Library`。新建项目也可以另选目录。阅读、框选和索引在本机处理，无需登录。自行选择同步盘会受该同步服务的设置影响。
- 每个项目的隐藏目录 `.smap_work` 包含 PDF 副本、SQLite 数据库、截图与索引。备份请复制完整项目目录。打开已有项目目录可能更新其中的数据，建议先备份。
- 「仅删除记录」会保留项目文件，可以通过打开项目目录重新加入阅读库。选择一并删除会把项目管理的文件移到 Mac 废纸篓或 Windows 回收站（仅本地固定磁盘）。由其他位置导入的原始 PDF 保留。
- 本地项目数据库没有整体加密，可能保留用于打开 PDF 的密码。导出时可为笔记和附件设置密码，项目名称、文档清单等元数据仍为明文。轻量包也可能带有摘录和截图。分享前请检查内容。
- 本地服务只监听回环地址。外部工具使用 `~/.yueluo/bridge_token` 与 `bridge.json`，原文定位支持 `yueluo://jump`。请勿分享这些文件或把它们提交到仓库。

## 从源码运行

两端都需要 Node.js 22、npm 和 uv。Mac 另需 Xcode 命令行工具。在项目根目录执行以下命令。

```sh
npm ci
npm run setup:backend
npm run dev
```

安装依赖需要联网。后端使用 uv 管理的 Python 3.13。按系统选用 `backend/requirements-mac.txt` 或 `backend/requirements-win.txt`。运行 `npm run typecheck` 和 `npm test` 可检查前后端与导图行为。实际识别效果请使用扫描页在目标系统验证。

```sh
npm run dist
node scripts/verify-package.mjs
(cd release && shasum -a 256 -c Yueluo-1.0.0-mac-arm64.dmg.sha256)
```

`npm run dist` 生成应用、磁盘映像和摘要，输出在 `release/`。图标源文件位于 `build/icon.svg`（宣纸墨韵四节点配色），运行 `npm run icons` 会用 macOS 原生工具重新生成 `build/icon.png`、`build/icon.icns` 和 `frontend/public/mark.svg`。变更图标后请先提交生成的资源。

在 Windows x64 上运行 `npm run dist:win`，再用 `node scripts/verify-package.mjs` 检查随包后端。GitHub Actions 的 `Build and check Yueluo` 可手动触发，推送 `v*` 标签也会构建。它仅保存构建产物，不会自动发布。请先在对应系统安装验收，再将安装包和 SHA-256 上传到 Releases。

代码按 `frontend/`、`electron/` 和 `backend/` 分为阅读界面、桌面容器与本地服务。测试使用合成文档。提交问题或代码时请使用虚构材料，移除真实姓名、路径、截图和令牌。

## 许可

应用源码沿用 [Apache-2.0](LICENSE)。第三方组件保留各自的许可，详见 [THIRD_PARTY.md](THIRD_PARTY.md)。版本记录见 [CHANGELOG.md](CHANGELOG.md)。
