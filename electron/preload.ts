/** contextBridge 安全 IPC 桥：渲染层只能拿到明确暴露的少量能力 */
import { webUtils, contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export interface YjConfig {
  ok: boolean;
  baseUrl: string | null;
  token: string | null;
  version: string;
  platform: string;
  dev: boolean;
  error: string | null;
}

export interface ImportArgs {
  caseId: string;
  filePaths: string[];
  password?: string | null;
  logicalVol?: string | null;
}

export interface ImportProgress {
  filePath: string;
  index: number;
  total: number;
  stage: 'uploading' | 'done' | 'failed';
}

const api = {
  filePath: (file: File):string => webUtils.getPathForFile(file),
  config: (): Promise<YjConfig> => ipcRenderer.invoke('yj:config'),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('yj:pick-directory'),
  pickPdfFiles: (): Promise<string[]> => ipcRenderer.invoke('yj:pick-pdfs'),
  reveal: (target: string): Promise<void> => ipcRenderer.invoke('yj:reveal', target),
  takeDeepLinks: (): Promise<string[]> => ipcRenderer.invoke('yj:deeplink:take'),
  // ---- M5：外部整合（深链跳转、置顶窗口）----
  onDeepLink: (cb: (url: string) => void): (() => void) => {
    const listener = (_evt: IpcRendererEvent, url: string) => cb(url);
    ipcRenderer.on('yj:deeplink', listener);
    return () => ipcRenderer.removeListener('yj:deeplink', listener);
  },
  focusWindow: (): Promise<boolean> => ipcRenderer.invoke('yj:window:focus'),
  appInfo: (): Promise<{
    name: string;
    version: string;
    appId: string;
    productName: string;
    bridgeTokenFile: string;
    userData: string;
  }> => ipcRenderer.invoke('yj:app:info'),
  importPdfs: (args: ImportArgs): Promise<unknown[]> => ipcRenderer.invoke('yj:import-pdfs', args),
  // M4：.smap 交换包
  pickSmap: (): Promise<string | null> => ipcRenderer.invoke('yj:pick-smap'),
  pickSmapSave: (defaultName: string): Promise<string | null> =>
    ipcRenderer.invoke('yj:pick-smap-save', defaultName),
  takeSmapPaths: (): Promise<string[]> => ipcRenderer.invoke('yj:smap-take'),
  onSmapOpen: (cb: (paths: string[]) => void): (() => void) => {
    const listener = (_evt: IpcRendererEvent, paths: string[]) => cb(paths);
    ipcRenderer.on('yj:smap-open', listener);
    return () => ipcRenderer.removeListener('yj:smap-open', listener);
  },
  onImportProgress: (cb: (p: ImportProgress) => void): (() => void) => {
    const listener = (_evt: IpcRendererEvent, payload: ImportProgress) => cb(payload);
    ipcRenderer.on('yj:import-progress', listener);
    return () => ipcRenderer.removeListener('yj:import-progress', listener);
  },
};

contextBridge.exposeInMainWorld('yj', api);
