<p align="center"><img src="./build/icon.png" width="112" alt="Yueluo four-node icon"></p>

# Yueluo · Structured Reading

[简体中文](./README.md) | English

**Let reading take shape. Let every note lead back to the source.**

Yueluo is a local-first PDF reading and note-taking tool for macOS and Windows. Build the structure on the left; read the source on the right. Select a passage into a card, rewrite it in your own words, and jump back to the exact page and selection whenever you want to check the context. Yueluo ties structured notes to their source locations on one mind map — a note is not a copy of the text, but a hook that pulls you back to it.

V1.0.0 · Apple silicon Mac / Windows x64 · Simplified Chinese UI · Apache-2.0

<p align="center"><img src="./docs/assets/yueluo-workspace.png" width="100%" alt="Yueluo workspace: mind map on the left, source PDF on the right; source-linked cards correspond to selections in the document"></p>

## Contents

- [The problem it solves](#the-problem-it-solves)
- [Key features](#key-features)
- [How people use it](#how-people-use-it)
- [Start from your first excerpt](#start-from-your-first-excerpt)
- [Excerpts, cards and mind maps](#excerpts-cards-and-mind-maps)
- [Common actions and shortcuts](#common-actions-and-shortcuts)
- [Interface themes](#interface-themes)
- [Project packages and data storage](#project-packages-and-data-storage)
- [Installation and system requirements](#installation-and-system-requirements)
- [Privacy and known limitations](#privacy-and-known-limitations)
- [Run from source](#run-from-source)
- [Architecture](#architecture)
- [Contributing](#contributing)
- [License](#license)

## The problem it solves

Reading papers, books or lecture notes — or reviewing a case file as a lawyer — has one thing in common: you finish the material, your notes end up scattered, and a month later you cannot find which page you meant to cite. Ordinary note apps keep only "what you wrote"; the page it came from and the surrounding context are lost quickly. PDF highlighters leave annotations inside the file, but they never become your own structure.

Yueluo closes this gap with two ideas:

1. **Structure on the left** — build your own mind map out of cards (question / method / findings / limitations for a paper, or issues / timeline / evidence / to-verify items for a case file) to capture how you understand the material.
2. **Provenance on the right** — every card captured from the source carries its origin: file name, page number, and the rectangular selection on the page. Click a card and the right pane jumps to that page and selection; double-click a card to see the screenshot and write your own take.

Reading, selection, OCR and indexing all run on your own machine. No login. No upload.

## Key features

- **Mind map on the left, source on the right, traceable both ways.** Click a card that carries a source link to locate the document, page and selection on the right. Selections in the PDF and cards in the mind map map one-to-one. Come back a month later and the surrounding context is still there.
- **Five-colour marks.** Red for questions, blue for key points, plus green, yellow and plain grey that you can define yourself. Colour text selections on the PDF, or switch to Box-select and pick a colour in the top-right corner. Colours can also be changed from the mind-map toolbar, the card context menu and the card editor.
- **Filter excerpts by colour and copy with provenance.** The Excerpts panel on the left lists every excerpt in the project and lets you filter by colour (questions only, key points only, or all). Copy Excerpts with Source puts the quoted text, page number, file name and your own annotation together on your clipboard, ready to paste into notes or documents.
- **Card notes.** The top half of a card is the source screenshot; the bottom half is your own writing. Double-click a card or selection to open the editor. On scanned pages, click Recognize to check the OCR result. Mark as Question, then press `Esc` to save and close.
- **Mind map.** Create child / sibling cards, drag to re-level and reorder, fold by level to see only the main line, minimap and fit-to-view, undo / redo. Any card can be made an Independent card, keeping it and its children in place so you can lay them out freely.
- **Reader.** Mind map / side-by-side / document views, mind-map search and full-text search (the latter needs an index first), bookmarks, thumbnails, page jump, fit-width and zoom. You can normalise mismatched scanned pages to A4 in one step, keeping the original orientation or forcing portrait.
- **Wheel behaviour your way.** Single-click the middle mouse button to toggle between vertical scrolling and zooming; the mind map and PDF each remember their own mode. Hold `Command` / `Ctrl` while scrolling to zoom temporarily.
- **Three interface themes.** Xuan-paper Beige (宣纸米色), Ink-grey (青灰深墨) and Song-smoke Celadon (松烟青瓷), applied to the mind-map canvas, minimap and workspace.
- **`.smap` project packages.** Export a project package from the toolbar and import it on another computer. Choose whether to include the PDFs, and optionally protect notes and attachments with a password.
- **Offline first, local first.** PDF rendering, OCR, selection recognition and indexing all happen locally; no sign-in; the local service listens on the loopback interface only.

## How people use it

| Use case | Suggested first-level branches | What you can do when going back to the source |
| --- | --- | --- |
| Students reading papers and writing reviews | Question, method, findings, limitations | Put conclusions from several papers on the same branch and jump back to check samples and conditions one by one |
| Readers close-reading articles and book chapters | Claims, arguments, counterexamples, my questions | Keep the original sentence, write your understanding in the card, compare with the author's context |
| Teachers preparing classes; researchers organising material | Concepts, cases, classroom questions | Compare several handouts and papers on one map and find the source quickly |
| Lawyers reviewing case files | Disputed issues, timeline, evidence, items to verify | Group excerpts from different volumes by issue and re-check the original text, page numbers and neighbouring paragraphs |

The source format currently supported for import is PDF. Web articles can be printed to PDF from a browser first.

## Start from your first excerpt

1. In the Library, click **New project** (for example "Urban-renewal literature review"). Import one or more PDFs, or drag them in.
2. Select a parent card in the mind map, press `Option + Q` on Mac / `Alt + Q` on Windows, and drag a rectangle over the source text on the right. PDFs with selectable text use the text layer first; scanned pages use system Vision on Mac and RapidOCR in the Windows build.
3. Double-click the card or the selection to see the cropped screenshot, rewrite your note, mark it red as a question or blue as a key point, or choose green, yellow or plain grey. Press `Esc` to save and close. When the OCR result needs checking, click **Recognize**.
4. Click a card with a source link; the right pane jumps to the matching document, page and selection. Drag documents in the document bar to change their order.
5. Export a `.smap` project package from the toolbar. To view the sources directly on another computer, include the PDFs when exporting, then import on the new device.

## Excerpts, cards and mind maps

### Excerpts and marks

- **Text-selection excerpt.** Select text in a PDF and choose a colour to create an excerpt — best for PDFs with a text layer.
- **Box-select excerpt.** Press `Option + Q` (Mac) / `Alt + Q` (Windows), or click **Box-select** in the toolbar, then drag a rectangle on the page; releasing the mouse creates a card with a screenshot. Right-click to cancel while drawing. After it is created, click the selection and drag its handles to adjust. Hold `Shift` while box-selecting to create a sibling excerpt.
- **Five colours.** Red means a question, blue means a key point; green, yellow and plain grey are yours to define (for instance green for citable conclusions, yellow for data to verify). Colours can be changed from the popup after selecting text, the top-right corner of box-select, the mind-map toolbar, the card context menu and the editor.
- **Excerpts panel.** The left panel lists every excerpt in the current project and filters by colour (questions only, key points only, or all). **Copy Excerpts with Source** copies the quoted text, page number, file name and your annotation together.
- **Bookmarks.** While reading a PDF, use the bookmark button in the toolbar to add or remove a bookmark for the current page.

### Cards

- Double-click a card (or select it and press `F2`) to open the editor: the top half is the source screenshot, the bottom half is your note. Click **Recognize** to inspect the OCR result of a scanned page.
- Save and close the editor with `Esc`, or `Command + Return` on Mac / `Ctrl + Enter` on Windows; closing without saving discards the edit.
- `Tab` creates a child card, `Return` (`Enter` on Windows) creates a sibling; `←` / `→` move to the parent / child, Space centres the selected card, `Delete` removes it (`Backspace` also works on Windows).
- Right-click a card and choose **Independent card** to leave it and its children in place instead of following the parent. Drop it on empty canvas to place it there; hold `⌥` / `Alt` while dragging to ignore snapping. Drop it on the side of another card to re-attach.
- Undo / redo: `Command + Z`, `Command + Shift + Z` on Mac; `Ctrl + Z`, `Ctrl + Y` on Windows (`Ctrl + Shift + Z` also works). History is kept for the current session only and does not apply to deleting a project.

### Mind map

- Fold the map by level (**Fold all to level 1**, or pick a folding level); the main card is level 1. Double-click the middle mouse button or click the centre button to fit only the currently expanded, visible cards.
- When dragging a card, touching the top / bottom edge of a target re-orders it as a sibling; touching the side makes it a child. The **Drag** switch at the bottom of the map can be changed to cursor-position mode.
- Search the map with `Command + F` / `Ctrl + F`: matching nodes are highlighted and listed. `Command + Shift + F` / `Ctrl + Shift + F` runs a full-text search (build the index first).
- The canvas provides a minimap and fit-to-view, and supports negative card coordinates.

## Common actions and shortcuts

**Single-click the middle mouse button** to toggle between vertical scrolling and zooming. The mind map and the PDF remember their modes separately; the mouse button in the toolbar shows the current mode and can be clicked directly. Double-clicking the middle button on the map centres only the expanded cards. In scroll mode, hold Command on Mac or Ctrl on Windows while turning the wheel to zoom temporarily.

| Action | Shortcut / how |
| --- | --- |
| Mind map / side-by-side / document view | `Command + 1 / 2 / 3` on Mac, `Ctrl + 1 / 2 / 3` on Windows |
| Search map; full-text search | `Command + F`, `Command + Shift + F` on Mac; `Ctrl + F`, `Ctrl + Shift + F` on Windows. Full-text search needs an index first |
| New child / sibling card | `Tab`, `Return` (`Enter` on Windows) |
| Edit card / selection | Double-click; `F2` also edits a card |
| Save and close the editor | `Esc`, or `Command + Return` on Mac / `Ctrl + Enter` on Windows |
| Re-level and reorder | Default: touching top/bottom edge makes a sibling, touching the side makes a child. Switch **Drag** at the bottom to cursor-position mode |
| Free placement | Right-click → **Independent card**; it and its children stay put. Drop on empty canvas; hold `⌥` / `Alt` to ignore snapping. Drop on another card's side to re-attach |
| See only the main line | Fold by level; the main card is level 1. Double-click the middle button or click centre to fit visible cards only |
| Resize a selection | Click the selection, drag its handles. Right-click to cancel while drawing |
| Sibling excerpt | `Shift` + box-select |
| Parent / child, centre, delete | `←` / `→`, Space, `Delete` (`Backspace` on Windows) |
| Previous / next page | `Page Up` / `Page Down` (or jump by page number) |
| Undo / redo | `Command + Z`, `Command + Shift + Z` on Mac; `Ctrl + Z`, `Ctrl + Y` on Windows. History lasts for the current session only and does not cover deleting a project |

The **Shortcuts** button in the mind-map toolbar shows the list for your current platform (Mac and Windows keys differ).

## Interface themes

In the Library sidebar, click **Theme** to switch instantly among three themes: **Xuan-paper Beige**, **Ink-grey** and **Song-smoke Celadon**. The theme also applies to the mind-map canvas, minimap and workspace. The app icon, "Xuan Paper Ink", shares the same palette: one cinnabar-red node on the left and three deep ink-blue nodes on the right.

## Project packages and data storage

### `.smap` project packages

- Export a `.smap` package from the toolbar; the Library home page offers **Import project package** / **Import .smap package**. It is Yueluo's open project format and contains the mind map, cards, excerpts, document list and more.
- On export you can choose **whether to include the PDFs**: without them the package is smaller and suits a recipient who already has the sources; with them the new device can display the pages directly.
- On export you can set a **password** for notes and attachments; project name, document list and similar metadata are always stored in plain text.
- A lightweight package may still contain excerpts and screenshots. Check the contents before sharing; do not send sensitive packages to people you do not trust.
- Double-click a `.smap` file or pick it on the home page to import; encrypted packages ask for the password first. The package validates project names, document identifiers and attachment paths.

### Data storage

- The default Library on Mac is at `~/Library/Application Support/阅络 · 结构化阅读/Library`; on Windows it is `%APPDATA%\阅络 · 结构化阅读\Library`. A new project can choose another directory.
- Each project's hidden `.smap_work` directory holds PDF copies, the SQLite database, screenshots and indexes. **To back up, copy the whole project directory**, not just an exported package. Opening an existing project directory may update its data, so back it up first.
- **Delete record only** keeps the project files; you can add the project back to the Library via **Open project directory**. Deleting the files moves project-managed files to the macOS Trash or Windows Recycle Bin (local fixed disks only). Original PDFs imported from elsewhere are kept.
- The local project database is **not encrypted as a whole** and may retain the password used to open a PDF. For encrypted sharing use the `.smap` export password, or encrypt the disk / directory yourself.
- The local service listens on the loopback address only. External tools use `~/.yueluo/bridge_token` and `bridge.json`; source jump supports the `yueluo://jump` scheme. Never share these files or commit them to a repository.

## Installation and system requirements

- **macOS**: Apple silicon (arm64), macOS 13 or later. Open the locally built DMG and drag the app to Applications. The installer bundles a Python runtime. This build is ad-hoc signed and not notarised by Apple, so other Macs may warn that the developer cannot be verified; verify the source and the SHA-256 digest first, and do not disable system security protections.
- **Windows**: Windows x64, NSIS installer; you can choose the install directory and create Desktop / Start Menu shortcuts. Installation, offline OCR and use have been tested on a real Windows x64 machine.
- Both platforms share the reading UI and the `.smap` format; OCR results and processing speed on scanned pages may differ (system Vision on Mac, RapidOCR on Windows).
- Installers and their SHA-256 digests are on the `v1.0.0` [GitHub Releases](https://github.com/jiansnow/Yueluo/releases) assets (`Yueluo-1.0.0-mac-arm64.dmg`, `Yueluo-1.0.0-win-x64.exe` and `.sha256`). Verify the digest before installing.

## Privacy and known limitations

- **Local processing, no sign-in.** Reading, selection, OCR and indexing all run on your machine; nothing is uploaded.
- **No built-in cloud sync.** To sync across devices, put the project directory in a sync folder of your choice; synchronisation behaviour (conflict handling, delays) depends on that service.
- **PDF only for now.** The supported source format is PDF; print web articles to PDF first. Word, EPUB and web links are not imported directly.
- **OCR can be wrong.** Scanned-page recognition relies on system OCR; similar-looking characters, handwriting and print noise can be misread. For important citations, trust the screenshot and the source page; click **Recognize** in the editor to check.
- **Local database not fully encrypted.** The project database may retain the PDF open password; encrypt the disk yourself or use a password-protected `.smap` export if needed.
- **Signing and notarisation.** The macOS build is ad-hoc signed and not notarised; you may need to allow it in System Settings on first launch. The Windows installer may trigger SmartScreen on some machines.
- **No mobile app.** There is currently no iOS or Android client.

## Run from source

Both platforms need Node.js 22, npm and uv; Mac also needs Xcode Command Line Tools. Run the following in the project root.

```sh
npm ci
npm run setup:backend
npm run dev
```

Installing dependencies needs network access. The backend uses Python 3.13 managed by uv, with `backend/requirements-mac.txt` or `backend/requirements-win.txt` depending on the platform. `npm run typecheck` and `npm test` check the frontend, backend and mind-map behaviour. Tests use synthetic documents; verify real OCR quality with scanned pages on the target platform.

```sh
npm run dist
node scripts/verify-package.mjs
(cd release && shasum -a 256 -c Yueluo-1.0.0-mac-arm64.dmg.sha256)
```

`npm run dist` builds the app, disk image and digest into `release/`. The icon source is `build/icon.svg` (the four-node "Xuan Paper Ink" palette); `npm run icons` regenerates `build/icon.png`, `build/icon.icns` and `frontend/public/mark.svg` with native macOS tools. Commit the regenerated assets after changing the icon.

On Windows x64 run `npm run dist:win`, then `node scripts/verify-package.mjs` to check the bundled backend. The GitHub Actions workflow `Build and check Yueluo` can be triggered manually and also runs on `v*` tags; it only saves build artifacts and never publishes automatically. Install and verify on the target system first, then upload the installers and SHA-256 files to Releases.

The code is split into `frontend/`, `electron/` and `backend/` for the reading UI, desktop shell and local service. Tests use synthetic documents. When filing issues or contributing code, use fictional material and remove real names, paths, screenshots and tokens. See [`docs/PROJECT_STRUCTURE.md`](./docs/PROJECT_STRUCTURE.md) for directories and maintenance commands.

## Architecture

| Layer | Technology | Notes |
| --- | --- | --- |
| Desktop shell | Electron 33 | Main process manages windows, menus, the `yueluo://` scheme and the Python sidecar lifecycle |
| UI | React 18 + TypeScript + Vite | Library home, PDF reader, mind-map canvas (Konva), themes |
| PDF rendering | PDF.js (pdfjs-dist) | Renders pages in the renderer; text-layer selection and box overlays |
| Local service | FastAPI (Python 3.13, managed by uv) | PDF processing, SQLite data layer, offline OCR, `.smap` import/export, search |
| Storage | SQLite | Projects, documents, cards, excerpts and page indexes all live in the local project directory |
| OCR | macOS: system Vision; Windows: RapidOCR (ONNXRuntime, offline) | Scanned-page OCR, selection recognition and full-text indexing; resumable indexing only processes unfinished pages |
| Communication | Loopback HTTP + local token | Listens on `127.0.0.1` only; token in `~/.yueluo/bridge_token`, bridge config in `bridge.json` |

See [`docs/PROJECT_STRUCTURE.md`](./docs/PROJECT_STRUCTURE.md) for more.

## Contributing

- Issues and Pull Requests are welcome on GitHub: feature ideas, OCR problems, UI improvements and documentation fixes alike.
- When filing issues or contributing code, use **fictional material** and remove real names, paths, screenshots and tokens; test data should be synthetic.
- Before submitting, run `npm run typecheck` and `npm test`. For OCR-related changes, verify scanned pages on both Mac and Windows.

## License

The application source is licensed under [Apache-2.0](LICENSE). Third-party components keep their own licences, listed in [THIRD_PARTY.md](THIRD_PARTY.md). See [CHANGELOG.md](CHANGELOG.md) for release notes.
