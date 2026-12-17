import type { ImportResult } from './case';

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

export interface YjBridge {
  filePath(file:File):string;
  config(): Promise<YjConfig>;
  pickDirectory(): Promise<string | null>;
  pickPdfFiles(): Promise<string[]>;
  reveal(target: string): Promise<void>;
  takeDeepLinks(): Promise<string[]>;
  importPdfs(args: ImportArgs): Promise<ImportResult[]>;
  pickSmap(): Promise<string | null>;
  pickSmapSave(defaultName: string): Promise<string | null>;
  takeSmapPaths(): Promise<string[]>;
  onSmapOpen(cb: (paths: string[]) => void): () => void;
  onImportProgress(cb: (p: ImportProgress) => void): () => void;
  // ---- M5：外部整合 ----
  onDeepLink(cb: (url: string) => void): () => void;
  focusWindow(): Promise<boolean>;
  appInfo(): Promise<{
    name: string;
    version: string;
    appId: string;
    productName: string;
    bridgeTokenFile: string;
    userData: string;
  }>;
}

declare global {
  interface Window {
    yj: YjBridge;
  }
}

export {};
