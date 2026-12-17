/**
 * Electron 主进程：单窗口原生桌面容器
 *  - 窗口首次显示前先拉起 FastAPI sidecar（失败也照常开窗，错误透传给渲染层）
 *  - 退出时确保 Python 子进程组干净回收（window-all-closed / before-quit / 信号）
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { startSidecar, stopSidecar, getSidecarInfo, type SidecarInfo } from './sidecar';
import { installAppMenu } from './menu';
import { bridgeTokenFile, ensureBridgeToken } from './bridge';
import {
  extractDeepLinkFromArgv,
  queueDeepLink,
  registerProtocols,
  takePendingDeepLinks,
} from './protocol';

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const APP_ID = 'app.yueluo.reader';
const PRODUCT = app.getName();
app.setPath('userData', path.join(app.getPath('appData'), PRODUCT));

let mainWindow: BrowserWindow | null = null;
let sidecarError: string | null = null;
let quitting = false;

// 双击 .smap / 拖到 Dock 图标：把路径攒起来，等窗口就绪后由渲染层来取
const pendingSmap: string[] = [];

function takeSmapPaths(argv: string[]): string[] {
  return argv.filter((arg) => /\.smap$/i.test(arg) && fs.existsSync(arg));
}

function pushSmapPaths(argv: string[]): void {
  const found = takeSmapPaths(argv);
  if (!found.length) return;
  pendingSmap.push(...found);
  if (mainWindow) {
    mainWindow.webContents.send('yj:smap-open', found);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
}

// 单实例锁：双击两次不能起两个后端
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  pushSmapPaths(process.argv.slice(1));
  app.on('second-instance', (_evt, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    const link = extractDeepLinkFromArgv(argv);
    if (link) {
      queueDeepLink(link);
      mainWindow?.webContents.send('yj:deeplink', link);
    }
    pushSmapPaths(argv);
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    queueDeepLink(url);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('yj:deeplink', url);
    }
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#f6f3ec',
    title: PRODUCT,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 19 } }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // 窗口在后台时不要把定时器/rAF 节流掉：整份文档 OCR 与 PDF 预渲染要能继续跑
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (DEV_URL) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

interface UploadResult {
  file_name: string;
  source_path: string;
  status: string;
  md5?: string;
  display_name?: string;
  page_count?: number;
  has_text_layer?: number;
  encrypted?: boolean;
  size?: number;
  message?: string;
}

/**
 * 在「主进程」里上传文档：用 fs.openAsBlob 让 Node 直接以文件流做 multipart，
 * 500MB 的 PDF 不会被读进渲染进程内存。
 */
async function uploadPdf(
  info: SidecarInfo,
  caseId: string,
  filePath: string,
  password: string | null,
  logicalVol: string | null,
): Promise<UploadResult> {
  const { openAsBlob } = await import('node:fs');
  const blob = await openAsBlob(filePath);

  const form = new FormData();
  form.append('file', blob, path.basename(filePath));
  if (password) form.append('password', password);
  if (logicalVol) form.append('logical_vol', logicalVol);

  const res = await fetch(`${info.baseUrl}/api/cases/${encodeURIComponent(caseId)}/documents`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.token}` },
    body: form,
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { message: text.slice(0, 300) };
  }
  if (!res.ok) {
    const detail = data.detail as { message?: string } | string | undefined;
    const message =
      typeof detail === 'string' ? detail : (detail?.message ?? `HTTP ${res.status}`);
    return {
      file_name: path.basename(filePath),
      source_path: filePath,
      status: 'error',
      message,
    };
  }

  return {
    ...(data as unknown as UploadResult),
    file_name: String(data.file_name ?? path.basename(filePath)),
    source_path: filePath,
    status: String(data.status ?? 'imported'),
  };
}

function registerIpc(): void {
  ipcMain.handle('yj:config', () => {
    const info = getSidecarInfo();
    return {
      ok: !!info,
      baseUrl: info?.baseUrl ?? null,
      token: info?.token ?? null,
      version: app.getVersion(),
      platform: process.platform,
      dev: !!DEV_URL,
      error: sidecarError,
    };
  });

  ipcMain.handle('yj:pick-directory', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择项目存放目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('yj:pick-pdfs', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择要导入的 PDF 文档',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('yj:reveal', (_evt, target: string) => {
    if (target && fs.existsSync(target)) shell.showItemInFolder(target);
  });

  ipcMain.handle('yj:deeplink:take', () => takePendingDeepLinks());

  // ---- M5：外部跳转要能置顶窗口（后端无法直接操作 Electron 窗口）----
  ipcMain.handle('yj:window:focus', () => {
    if (!mainWindow) return false;
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    app.focus({ steal: true });
    mainWindow.focus();
    return true;
  });

  ipcMain.handle('yj:app:info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    appId: APP_ID,
    productName: PRODUCT,
    bridgeTokenFile: bridgeTokenFile(),
    userData: app.getPath('userData'),
  }));

  // ---- M4：.smap 交换包 ----
  ipcMain.handle('yj:pick-smap', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择 .smap 阅络 · 结构化阅读包',
      properties: ['openFile'],
      filters: [{ name: '阅络 · 结构化阅读包', extensions: ['smap'] }],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('yj:pick-smap-save', async (_evt, defaultName: string) => {
    const res = await dialog.showSaveDialog({
      title: '导出 .smap 阅络 · 结构化阅读包',
      defaultPath: path.join(app.getPath('downloads'), defaultName || '项目.smap'),
      filters: [{ name: '阅络 · 结构化阅读包', extensions: ['smap'] }],
    });
    if (res.canceled || !res.filePath) return null;
    return /\.smap$/i.test(res.filePath) ? res.filePath : `${res.filePath}.smap`;
  });

  ipcMain.handle('yj:smap-take', () => pendingSmap.splice(0, pendingSmap.length));

  ipcMain.handle(
    'yj:import-pdfs',
    async (
      event,
      args: { caseId: string; filePaths: string[]; password?: string | null; logicalVol?: string | null },
    ) => {
      const info = getSidecarInfo();
      if (!info) {
        throw new Error(sidecarError ?? '本地后端未就绪');
      }
      const paths = args.filePaths ?? [];
      const results: UploadResult[] = [];

      for (let i = 0; i < paths.length; i += 1) {
        const file = paths[i];
        event.sender.send('yj:import-progress', {
          filePath: file,
          index: i,
          total: paths.length,
          stage: 'uploading',
        });
        try {
          const result = await uploadPdf(
            info,
            args.caseId,
            file,
            args.password ?? null,
            args.logicalVol ?? null,
          );
          results.push(result);
          event.sender.send('yj:import-progress', {
            filePath: file,
            index: i,
            total: paths.length,
            stage: result.status === 'error' ? 'failed' : 'done',
          });
        } catch (err) {
          results.push({
            file_name: path.basename(file),
            source_path: file,
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
          event.sender.send('yj:import-progress', {
            filePath: file,
            index: i,
            total: paths.length,
            stage: 'failed',
          });
        }
      }
      return results;
    },
  );
}

app.on('open-file', (event, file) => {
  if (!/\.smap$/i.test(file)) return;
  event.preventDefault();
  pushSmapPaths([file]);
});
void app.whenReady().then(async () => {
  app.setAppUserModelId(APP_ID);
  registerProtocols();
  // M5：bridge token 落盘（0600），外部工具据此调 /api/v1/*
  const tok = ensureBridgeToken();
  console.log(`[bridge] token ${tok ? 'ready' : 'file-only'} → ${bridgeTokenFile()}`);
  registerIpc();
  // 自定义菜单：默认菜单的 Edit→Undo 会抢走 ⌘Z（见 electron/menu.ts 注释）
  installAppMenu();

  // 先起后端（15s 超时），失败不阻塞开窗，问题显示在状态栏
  try {
    await startSidecar();
  } catch (err) {
    sidecarError = err instanceof Error ? err.message : String(err);
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // macOS 也直接退出：本软件是单窗口工具，不需要驻留 Dock
  app.quit();
});

app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  void stopSidecar().finally(() => app.quit());
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    void stopSidecar().finally(() => app.exit(0));
  });
}
