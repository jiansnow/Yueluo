import { useReading, usePane } from './reading';
import { scopeRequests } from '../services/api';
import { create } from 'zustand';
import type { CaseSummary, DocumentMeta, ImportResult } from '../types/case';
import { api, type Capabilities } from '../services/api';
import type { YjConfig } from '../types/global';

export interface Toast {
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface ImportProgressState {
  total: number;
  done: number;
  current: string;
}

interface AppState {
  config: YjConfig | null;
  caps: Capabilities | null;
  booting: boolean;
  bootError: string | null;

  cases: CaseSummary[];
  activeCase: CaseSummary | null;
  documents: DocumentMeta[];
  selectedMd5: string | null;

  importing: ImportProgressState | null;
  passwordRequest: { paths: string[] } | null;
  toast: Toast | null;

  bootstrap: () => Promise<void>;
  refreshCases: () => Promise<void>;
  createCase: (name: string, dir: string | null) => Promise<boolean>;
  openCaseById: (id: string) => Promise<void>;
  openCaseByDir: (dir: string) => Promise<boolean>;
  closeCase: () => void;
  importPdfs: () => Promise<void>;
  runImport: (paths: string[], password: string | null) => Promise<void>;
  clearPasswordRequest: () => void;
  selectDocument: (md5: string) => void;
  sortingDocuments: boolean;
  reorderDocuments: (order:string[])=>Promise<void>;
  setToast: (toast: Toast | null) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  config: null,
  caps: null,
  booting: true,
  bootError: null,

  cases: [],
  activeCase: null,
  documents: [],
  selectedMd5: null,
  sortingDocuments: false,

  importing: null,
  passwordRequest: null,
  toast: null,

  async bootstrap() {
    set({ booting: true, bootError: null });
    try {
      const cfg = await window.yj.config();
      set({ config: cfg });
      if (!cfg.ok) {
        set({ booting: false, bootError: cfg.error ?? '后端未就绪' });
        return;
      }
      const [caps, cases] = await Promise.all([api.capabilities(), api.listCases()]);
      set({ caps, cases: cases.cases ?? [], booting: false });


    } catch (err) {
      set({
        booting: false,
        bootError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async refreshCases() {
    try {
      const res = await api.listCases();
      set({ cases: res.cases ?? [] });
    } catch (err) {
      get().setToast({ kind: 'error', text: `读取阅读库失败：${msg(err)}` });
    }
  },

  async createCase(name, dir) {
    try {
      const res = await api.createCase(name, dir);
      await get().refreshCases();
      await get().openCaseById(res.case.id);
      get().setToast({ kind: 'success', text: `已新建项目「${res.case.name}」` });
      return true;
    } catch (err) {
      get().setToast({ kind: 'error', text: `新建项目失败：${msg(err)}` });
      return false;
    }
  },

  async openCaseById(id) {
    try {
      const detail = await api.caseDetail(id);
      const same = get().activeCase?.id === id;
      const prev = same ? get().selectedMd5 : useReading.getState().book[id]?.last;
      scopeRequests(id);
      if (!same) {
        usePane.getState().show('both');
        useReading.getState().update(id,{opened:Date.now()});
      }
      const keep = prev && detail.documents.some((d) => d.md5 === prev) ? prev : null;
      set({
        activeCase: detail.case, sortingDocuments:false,
        documents: detail.documents ?? [],
        selectedMd5: keep ?? detail.documents?.[0]?.md5 ?? null,
      });
    } catch (err) {
      get().setToast({ kind: 'error', text: `打开项目失败：${msg(err)}` });
    }
  },

  async openCaseByDir(dir) {
    try {
      const res = await api.openCase(dir);
      await get().refreshCases();
      await get().openCaseById(res.case.id);
      if (res.swept_documents > 0) {
        get().setToast({ kind: 'info', text: `已清理 ${res.swept_documents} 条失效文档记录` });
      }
      return true;
    } catch (err) {
      get().setToast({ kind: 'error', text: `打开目录失败：${msg(err)}` });
      return false;
    }
  },

  closeCase() {
    if(get().importing) return;
    scopeRequests(null);
    set({ activeCase: null, documents: [], selectedMd5: null, sortingDocuments:false });
  },

  async importPdfs() {
    if(get().importing)return;
    const activeCase = get().activeCase;
    if (!activeCase) {
      get().setToast({ kind: 'info', text: '请先新建或打开一个项目' });
      return;
    }
    const paths = await window.yj.pickPdfFiles();
    if (!paths.length) return;
    await get().runImport(paths, null);
  },

  async runImport(paths, password) {
    const activeCase = get().activeCase;
    if (get().importing || !activeCase || !paths.length) return;

    const pendingPassword: string[] = [];
    const results: ImportResult[] = [];
    set({ importing: { total: paths.length, done: 0, current: '' }, passwordRequest: null });

    for (let i = 0; i < paths.length; i += 1) {
      const p = paths[i];
      set({ importing: { total: paths.length, done: i, current: basename(p) } });
      try {
        const [res] = await api.importPdfs(activeCase.id, [p], password);
        results.push(res);
        if (res?.status === 'needs_password' || res?.status === 'bad_password') {
          pendingPassword.push(p);
        }
      } catch (err) {
        results.push({ file_name: basename(p), source_path: p, status: 'error', message: msg(err) });
      }
    }

    set({ importing: null });
    if (get().activeCase?.id !== activeCase.id) return;
    await get().openCaseById(activeCase.id);
    await get().refreshCases();

    const imported = results.filter((r) => r.status === 'imported');
    const duplicated = results.filter((r) => r.status === 'duplicate');
    const failed = results.filter((r) => r.status === 'error');

    const parts: string[] = [];
    if (imported.length) parts.push(`导入 ${imported.length} 份（${imported.reduce((s, r) => s + (r.page_count ?? 0), 0)} 页）`);
    if (duplicated.length) parts.push(`重复跳过 ${duplicated.length} 份`);
    if (failed.length) parts.push(`失败 ${failed.length} 份`);
    if (parts.length) {
      get().setToast({ kind: failed.length ? 'error' : 'success', text: parts.join('，') });
    }
    if (failed.length) {
      const first = failed[0];
      get().setToast({ kind: 'error', text: `${first.file_name}：${first.message ?? '导入失败'}` });
    }

    if (pendingPassword.length) set({ passwordRequest: { paths: pendingPassword } });
  },

  clearPasswordRequest() {
    set({ passwordRequest: null });
  },

  async reorderDocuments(order) {
    const {activeCase,documents,sortingDocuments,importing}=get();
    if(!activeCase||sortingDocuments||importing||order.length!==documents.length)return;
    const previous=documents.map(d=>d.md5);
    if(previous.every((md5,i)=>md5===order[i]))return;
    const byId=new Map(documents.map(d=>[d.md5,d]));
    if(new Set(order).size!==documents.length||order.some(id=>!byId.has(id)))return;
    const sorted=order.map((id,i)=>({...byId.get(id)!,sort_order:(i+1)*10}));
    const current=()=>get().activeCase===activeCase&&get().documents===sorted;
    // 文档选择、阅读位置与摘录均按文件指纹绑定，排序不用重新打开 PDF。
    set({documents:sorted,sortingDocuments:true});
    try {
      const {updated_at}=await api.reorderDocuments(activeCase.id,previous,order);
      if(!current())return;
      void import('./useMapStore').then(({useMapStore})=>useMapStore.getState().refresh());
      set({activeCase:{...activeCase,updated_at},sortingDocuments:false,
        cases:get().cases.map(c=>c.id===activeCase.id?{...c,updated_at}:c)});
    } catch(err) {
      if(!current())return;
      let restored=documents;
      try{restored=(await api.listDocuments(activeCase.id)).documents}catch{/* 离线时回退到拖动前 */}
      if(!current())return;
      const selected=get().selectedMd5;
      set({documents:restored,sortingDocuments:false,
        selectedMd5:restored.some(d=>d.md5===selected)?selected:restored[0]?.md5??null});
      get().setToast({kind:'error',text:'未能保存文档顺序。'+msg(err)});
    }
  },

  selectDocument(md5) {
    usePane.getState().revealPdf();
    set({ selectedMd5: md5 });
  },

  setToast(toast) {
    set({ toast });
  },
}));

function basename(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function msg(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
