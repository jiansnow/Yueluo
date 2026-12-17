import { create } from 'zustand';
import type { AnchorRecord } from '../types/anchor';
import type { PageGeometry } from '../types/case';
import { api, ApiError } from '../services/api';

export type PdfTool = 'select' | 'rect';

export interface RectPayload {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PdfState {
  md5: string | null;
  hasTextLayer: boolean;
  pageCount: number;
  pages: PageGeometry[];
  page: number;
  /** 1 = PDF 100%（1pt → 1px） */
  scale: number;
  fitWidth: boolean;
  tool: PdfTool;
  anchors: AnchorRecord[];
  selectedAnchorId: string | null;
  /** 一次性跳转请求：{ anchorId, page, at } */
  focus: { anchorId: string; page: number; at: number } | null;
  /** 全文搜索命中：跳到该页并临时框亮命中行（M4） */
  searchHit: { page: number; rect: number[] | null; at: number } | null;
  pending: number;
  error: string | null;

  loadDocument: (md5: string, hasTextLayer: boolean, resume?:number) => Promise<void>;
  clearDocument: () => void;
  setScale: (scale: number) => void;
  zoomBy: (factor: number) => void;
  setFitWidth: (fit: boolean) => void;
  setTool: (tool: PdfTool) => void;
  setPage: (page: number) => void;
  selectAnchor: (id: string | null) => void;
  jumpToAnchor: (id: string, page: number) => void;
  focusSearchHit: (page: number, rect: number[] | null) => void;
  clearSearchHit: () => void;
  refreshAnchors: () => Promise<void>;
  addAnchor: (rect: RectPayload, page: number, color: string, quote: string, opts?: { sibling?: boolean }) => Promise<AnchorRecord | null>;
  resizing:string[];
  resizeAnchor:(anchor:AnchorRecord,rect:RectPayload)=>Promise<void>;
  recolorAnchor: (id: string, color: string) => Promise<void>;
  deleteAnchor: (id: string) => Promise<void>;
  setPending: (n: number) => void;
  setError: (msg: string | null) => void;
}

export const MIN_SCALE = 0.3;
export const MAX_SCALE = 4;

function clampScale(v: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(v.toFixed(3))));
}

export const usePdfStore = create<PdfState>((set, get) => ({
  md5: null,
  hasTextLayer: false,
  pageCount: 0,
  pages: [],
  page: 1,
  scale: 1.15,
  fitWidth: true,
  tool: 'select',
  resizing: [],
  anchors: [],
  selectedAnchorId: null,
  focus: null,
  searchHit: null,
  pending: 0,
  error: null,

  async loadDocument(md5, hasTextLayer,resume=1) {
    set({
      md5, resizing:[], pending:0,
      hasTextLayer,
      anchors: [],
      selectedAnchorId: null,
      page: 1,
      pages: [],
      pageCount: 0,
      error: null,
    });
    try {
      const res = await api.documentPages(md5);
      if (get().md5 !== md5) return;
      set({ pages: res.pages, pageCount: res.page_count,page:Math.min(res.page_count,Math.max(1,resume)) });
      await get().refreshAnchors();
    } catch (err) {
      set({ error: err instanceof ApiError ? err.message : String(err) });
    }
  },

  clearDocument() {
    set({
      md5: null,focus:null,searchHit:null,pending:0,
      pages: [],
      pageCount: 0,
      anchors: [],
      selectedAnchorId: null,
      page: 1,
      error: null,
    });
  },

  setScale(scale) {
    set({ scale: clampScale(scale), fitWidth: false });
  },

  zoomBy(factor) {
    set({ scale: clampScale(get().scale * factor), fitWidth: false });
  },

  setFitWidth(fit) {
    set({ fitWidth: fit });
  },

  setTool(tool) {
    set({ tool });
  },

  setPage(page) {
    const max = get().pageCount || 1;
    set({ page: Math.min(max, Math.max(1, Math.round(page))) });
  },

  selectAnchor(id) {
    const anchor = id ? get().anchors.find((a) => a.id === id) ?? null : null;
    set({ selectedAnchorId: id, page: anchor ? anchor.page : get().page });
  },

  jumpToAnchor(id, page) {
    set({ searchHit:null, selectedAnchorId: id, focus: { anchorId: id, page, at: Date.now() } });
  },

  focusSearchHit(page, rect) {
    set({ focus:null,searchHit: { page, rect, at: Date.now() } });
    // 命中框留 8 秒（够读完整行再决定下一步）；换卷或再点一条会立刻覆盖
    window.setTimeout(() => {
      const cur = get().searchHit;
      if (cur && Date.now() - cur.at >= 8000) set({ searchHit: null });
    }, 8200);
  },

  clearSearchHit() {
    set({ searchHit: null });
  },

  async refreshAnchors() {
    const md5 = get().md5;
    if (!md5) return;
    try {
      const res = await api.listAnchors(md5);
      if (get().md5 !== md5) return;
      set({ anchors: res.anchors ?? [] });
    } catch (err) {
      set({ error: err instanceof ApiError ? err.message : String(err) });
    }
  },

  async addAnchor(rect, page, color, quote, opts) {
    const md5 = get().md5;
    if (!md5) return null;
    set({ pending: get().pending + 1,error:null });
    // 挂载规则（M3）：默认挂到左侧选中的挂靠目标 S 的下一级；Shift = 与 S 平级
    const { useMapStore } = await import('./useMapStore');
    const map = useMapStore.getState();
    const selected = map.cards.find((c) => c.id === map.selectedId) ?? null;
    // Shift = 与选中节点平级；选中根节点时没有平级可言，退回挂到根下，避免出现第二个根
    const parentId=(opts?.sibling?selected?.parent_id:null)??map.mountTarget.targetParentId??map.cards.find(c=>!c.parent_id && c.float_origin==null)?.id;
    if (!parentId || map.loading) {
      set({pending:Math.max(0,get().pending-1),error:'请等待导图加载完成后重试'});return null;
    }
    try {
      const res = await api.createAnchor(md5, {
        page,
        rect,
        color,
        quote_text: quote,
        subtype: quote ? 'Highlight' : 'Square',
        parent_id: parentId,
      });
      if (useMapStore.getState().caseId!==map.caseId) return res.anchor;
      if(get().md5===md5)set({
        anchors: [...get().anchors.filter(a=>a.id!==res.anchor.id), res.anchor],
        selectedAnchorId: res.anchor.id,
      });
      // 导图侧同步刷新（新卡片已由后端落在 parent_id 下）
      void map.refresh().then(()=>{
        const current=useMapStore.getState();
        const added=current.cards.find(c=>c.anchor_id===res.anchor.id);
        if(added&&current.caseId===map.caseId)current.requestFocus(added.id,{select:false});
      });
      // 裁缩略图 + 局部离线 OCR 回来后回填正文（不阻塞画框），并立刻刷新左侧导图卡片
      void (async () => {
        try {
          const enriched = await api.enrichAnchor(md5, res.anchor.id);
          if(useMapStore.getState().caseId!==map.caseId)return;
          if(get().md5===md5)set({
            anchors: get().anchors.map((a) =>
              a.id === enriched.anchor.id ? { ...a, ...enriched.anchor } : a,
            ),
          });
          await useMapStore.getState().refresh();
        } catch {
          if(get().md5===md5)set({error:'摘录已保留，文字识别未完成'});
        }finally{
          if(get().md5===md5)set({pending:Math.max(0,get().pending-1)});
        }
      })();
      return res.anchor;
    } catch (err) {
      if(get().md5!==md5)return null;
      set({
        pending: Math.max(0, get().pending - 1),
        error: err instanceof ApiError ? err.message : String(err),
      });
      return null;
    }
  },

  async resizeAnchor(anchor,rect) {
    const md5=get().md5;
    if(!md5||md5!==anchor.doc_md5||get().resizing.includes(anchor.id))return;
    const {useMapStore}=await import('./useMapStore');
    const caseId=useMapStore.getState().caseId;
    const active=()=>get().md5===md5&&useMapStore.getState().caseId===caseId;
    if(!active())return;
    set({resizing:[...get().resizing,anchor.id],error:null,selectedAnchorId:anchor.id,
      anchors:get().anchors.map(a=>a.id===anchor.id?{...a,rect_x1:rect.x1,rect_x2:rect.x2,rect_y1:rect.y1,rect_y2:rect.y2}:a)});
    try{
      const res=await api.resizeAnchor(md5,anchor.id,rect,{x1:anchor.rect_x1,y1:anchor.rect_y1,x2:anchor.rect_x2,y2:anchor.rect_y2});
      if(active())set({anchors:get().anchors.map(a=>a.id===anchor.id?{...a,...res.anchor,card_content:res.card?.content}:a)});
      if(useMapStore.getState().caseId===caseId)await useMapStore.getState().refresh();
    }catch(err){
      if(active()){
        set({anchors:get().anchors.map(a=>a.id===anchor.id?anchor:a),error:err instanceof Error?err.message:'调整失败，已恢复原选框'});
        await get().refreshAnchors();
      }
    }finally{
      if(active())set({resizing:get().resizing.filter(id=>id!==anchor.id)});
    }
  },
  async recolorAnchor(id, color) {
    const md5 = get().md5;
    if (!md5) return;
    set({ anchors: get().anchors.map((a) => (a.id === id ? { ...a, color } : a)) });
    try {
      await api.updateAnchor(md5, id, { color });
      await import('./useMapStore').then(({useMapStore})=>useMapStore.getState().refresh());
    } catch {
      await get().refreshAnchors();
    }
  },

  async deleteAnchor(id) {
    const md5 = get().md5;
    if (!md5) return;
    const before = get().anchors;
    set({
      anchors: before.filter((a) => a.id !== id),
      selectedAnchorId: get().selectedAnchorId === id ? null : get().selectedAnchorId,
    });
    try {
      await api.deleteAnchor(md5, id);
      await import('./useMapStore').then(({useMapStore})=>useMapStore.getState().refresh());
    } catch {
      set({ anchors: before });
    }
  },

  setPending(n) {
    set({ pending: Math.max(0, n) });
  },

  setError(msg) {
    set({ error: msg });
  },
}));
