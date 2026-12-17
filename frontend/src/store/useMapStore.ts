import { create } from 'zustand';
import type { CreateCardPayload, MindCard, MountTarget } from '../types/mindmap';
import { api, ApiError } from '../services/api';

/**
 * 导图树状态机（M3）：卡片树 + 选中项 + 挂靠目标 + 项目独立的撤销记录。
 *
 * 两条关键规则写在这里，不散落到组件：
 * 1. 右侧新建卡片挂到 `mountTarget.targetParentId` 的下一级末尾；建完 **不改挂靠目标**（防连框套娃）。
 * 2. 只有用户主动点节点（或按 →）时才把挂靠目标移到该节点。
 */

export interface FocusRequest {
  cardId: string;
  at: number;
  /** 是否同时选中并设为挂靠目标 */
  select?: boolean;
}

interface MapState {
  caseId: string | null;
  cards: MindCard[];
  selectedId: string | null;
  mountTarget: MountTarget;
  loading: boolean;
  error: string | null;
  focus: FocusRequest | null;
  undoDepth: number;
  redoDepth: number;
  lastCreatedId: string | null;

  load: (caseId: string) => Promise<void>;
  reset: () => void;

  select: (id: string | null, opts?: { drill?: boolean }) => void;
  setMount: (id: string | null) => void;

  createCard: (input: Partial<CreateCardPayload> & { parent_id: string | null }) => Promise<MindCard | null>;
  createChild: (parentId?: string | null) => Promise<MindCard | null>;
  createSibling: (siblingId?: string) => Promise<MindCard | null>;
  rename: (id: string, content: string) => Promise<void>;
  recolor: (id: string, color: string) => Promise<void>;
  editCard: (id:string,patch:{content?:string;color?:string})=>Promise<void>;
  setLevel: (level:number)=>Promise<void>;
  toggleExpand: (id: string) => Promise<void>;
  moveCard: (id: string, parentId: string | null, opts?: { position?: [number,number]; beforeId?: string | null; afterId?: string | null }) => Promise<void>;
  removeCard: (id: string) => Promise<void>;

  requestFocus: (cardId: string, opts?: { select?: boolean }) => void;
  clearFocus: () => void;
  focusCard: (cardId: string) => void;
  focusByAnchor: (anchorId: string) => void;

  undo: () => Promise<void>;
  redo: () => Promise<void>;
  refresh: () => Promise<void>;
}

function sortCards(cards: MindCard[]): MindCard[] {
  return [...cards].sort((a, b) => (a.sort_index === b.sort_index ? a.created_at - b.created_at : a.sort_index - b.sort_index));
}

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : String(err);
}

export const useMapStore = create<MapState>((set, get) => {
  let traveling=false;
  let generation=0;
  const travel=async (direction:'undo'|'redo')=>{
    const {caseId}=get();
    if(!caseId||traveling)return;
    traveling=true;
    try {
      const {useAppStore}=await import('./useAppStore');
      const {usePdfStore}=await import('./usePdfStore');
      const app=useAppStore.getState(), pdf=usePdfStore.getState();
      if(get().caseId!==caseId)return;
      if(pdf.pending||pdf.resizing.length||app.sortingDocuments){
        app.setToast({kind:'info',text:'正在处理摘录或排序，完成后再试'});return;
      }
      const step=await api.history(caseId,direction);
      await get().refresh();
      if(get().caseId!==caseId)return;
      if(step.documents){
        const {documents}=await api.listDocuments(caseId);
        if(useAppStore.getState().activeCase?.id===caseId)useAppStore.setState({documents});
      }else{
        if(step.focus && get().cards.some(c=>c.id===step.focus)){
          get().select(step.focus,{drill:true});
        }
        await usePdfStore.getState().refreshAnchors();
      }
      if(get().caseId===caseId)app.setToast({kind:'info',text:(direction==='undo'?'已撤销':'已重做')+step.label});
    }catch(err){
      if(get().caseId===caseId){
        const {useAppStore}=await import('./useAppStore');
        useAppStore.getState().setToast({kind:'error',text:errText(err)});
      }
    }finally{traveling=false}
  };

  return {
    caseId: null,
    cards: [],
    selectedId: null,
    mountTarget: { targetParentId: null, pulseAt: 0 },
    loading: false,
    error: null,
    focus: null,
    undoDepth: 0,
    redoDepth: 0,
    lastCreatedId: null,

    async load(caseId) {
      generation++;
      set({ caseId, cards:[],focus:null,selectedId:null,mountTarget:{targetParentId:null,pulseAt:0}, loading: true, error: null, undoDepth: 0, redoDepth: 0 });
      try {
        const res = await api.listCards(caseId);
        if(get().caseId!==caseId)return;
        const cards = sortCards(res.cards);
        const rootId = res.root_id ?? cards.find((c) => !c.parent_id && c.float_origin==null)?.id ?? null;
        set({
          cards, undoDepth:res.undoDepth, redoDepth:res.redoDepth,
          loading: false,
          selectedId: rootId,
          mountTarget: { targetParentId: rootId, pulseAt: 0 },
        });
      } catch (err) {
        set({ loading: false, error: errText(err) });
      }
    },

    reset() {
      generation++;
      set({
        caseId: null,
        cards: [],
        selectedId: null,
        mountTarget: { targetParentId: null, pulseAt: 0 },
        focus: null,
        undoDepth: 0,
        redoDepth: 0,
        lastCreatedId: null,
        error: null,
      });
    },

    select(id, opts) {
      // 点节点 = 选中它，同时把「新摘录挂这里」的靶心移到它身上
      set({
        selectedId: id,
        mountTarget: { targetParentId: id, pulseAt: performance.now() },
        focus: opts?.drill ? { cardId: id ?? '', at: Date.now(), select: true } : get().focus,
      });
    },

    setMount(id) {
      set({ mountTarget: { targetParentId: id, pulseAt: performance.now() } });
    },

    async createCard(input) {
      const caseId = get().caseId;
      if (!caseId) return null;
      try {
        const res = await api.createCard(caseId, {
          content: input.content ?? '新节点',
          color: input.color ?? '#8A949E',
          ...input,
        });
        if(get().caseId!==caseId)return null;
        await get().refresh();
        if(get().caseId!==caseId)return null;
        get().select(res.card.id);
        set({lastCreatedId:res.card.id});
        return res.card;
      } catch (err) {
        set({ error: errText(err) });
        return null;
      }
    },

    async createChild(parentId) {
      const pid = parentId ?? get().mountTarget.targetParentId ?? get().selectedId;
      return get().createCard({ parent_id: pid ?? null, content: '新节点' });
    },

    async createSibling(siblingId) {
      const id = siblingId ?? get().selectedId;
      const card = get().cards.find((c) => c.id === id);
      if (!card || !card.parent_id) return get().createChild(card?.id ?? null);
      return get().createCard({ parent_id: card.parent_id, content: '新节点' });
    },

    async rename(id,content){
      try{await get().editCard(id,{content})}catch(e){set({error:errText(e)})}
    },
    async recolor(id,color){
      try{await get().editCard(id,{color})}catch(e){set({error:errText(e)})}
    },
    async editCard(id,patch){
      const {caseId,cards}=get();
      const card=cards.find(c=>c.id===id);
      if(!caseId||!card)throw Error('该卡片已不存在');
      if(!Object.keys(patch).length)return;
      await api.updateCard(caseId,id,patch);
      if(get().caseId!==caseId)return;
      await get().refresh();
      if(card.anchor_id&&patch.color)void import('./usePdfStore').then(({usePdfStore})=>usePdfStore.getState().refreshAnchors());
    },
    async setLevel(level) {
      const {caseId}=get();
      if(!caseId)return;
      const {expanded}=await api.setMapLevel(caseId,level);
      if(get().caseId!==caseId)return;
      const cards=get().cards.map(c=>expanded[c.id]===undefined?c:{...c,is_expanded:expanded[c.id]});
      const index=new Map(cards.map(c=>[c.id,c]));
      let node=index.get(get().selectedId || '');
      const chain:MindCard[]=[];
      while(node && chain.length < cards.length){
        chain.push(node);
        node=index.get(node.parent_id || '');
      }
      const id=chain.reverse()[Math.min(level,chain.length)-1]?.id ?? cards.find(c=>!c.parent_id && c.float_origin==null)?.id ?? null;
      set({cards,selectedId:id,mountTarget:{targetParentId:id,pulseAt:0},focus:null,error:null});
      await get().refresh();
    },
    async toggleExpand(id) {
      const card = get().cards.find((c) => c.id === id);
      if (!card) return;
      const next = card.is_expanded ? 0 : 1;
      set({cards:get().cards.map(c=>c.id===id?{...c,is_expanded:next}:c)});
      try {
        await api.updateCard(get().caseId as string, id, { is_expanded: next });
      } catch (err) {
        set({ error: errText(err) });
        await get().refresh();
      }
    },

    async moveCard(id, parentId, opts) {
      const caseId = get().caseId;
      if (!caseId) return;
      try {
        await api.moveCard(caseId, id, {
          parent_id: parentId,
          position: opts?.position,
          before_id: opts?.beforeId ?? null,
          after_id: opts?.afterId ?? null,
        });
        await get().refresh();
        if(get().caseId===caseId)get().select(id,{drill:!opts?.position});
      } catch (err) {
        set({ error: errText(err) });
      }
    },

    async removeCard(id) {
      const caseId = get().caseId;
      if (!caseId) return;
      try {
        await api.deleteCard(caseId, id);
        if(get().caseId!==caseId)return;
        await get().refresh();
        void import('./usePdfStore').then(({ usePdfStore }) => usePdfStore.getState().refreshAnchors());
      } catch (err) {
        set({ error: errText(err) });
      }
    },

    requestFocus(cardId, opts) {
      set({ focus: { cardId, at: Date.now(), select: opts?.select } });
    },

    clearFocus() {
      set({ focus: null });
    },

    focusByAnchor(anchorId) {
      const card = get().cards.find((c) => c.anchor_id === anchorId);
      if (card) get().focusCard(card.id);
    },

    focusCard(id) {
      const card = get().cards.find(c => c.id === id);
      if (!card) return;
      // 展开祖先枝，保证被选节点可见
      const byId = new Map(get().cards.map((c) => [c.id, c]));
      let cur = card.parent_id;
      const expand: MindCard[] = [];
      let guard = 0;
      while (cur && guard++ < 200) {
        const parent = byId.get(cur);
        if (!parent) break;
        if (!parent.is_expanded) expand.push(parent);
        cur = parent.parent_id;
      }
      if (expand.length) {
        set({
          cards: get().cards.map((c) => (expand.some((e) => e.id === c.id) ? { ...c, is_expanded: 1 } : c)),
        });
        for (const e of expand) {
          void api.updateCard(get().caseId as string, e.id, { is_expanded: 1 }).catch(() => undefined);
        }
      }
      set({
        selectedId: card.id,
        mountTarget: { targetParentId: card.id, pulseAt: performance.now() },
        focus: { cardId: card.id, at: Date.now(), select: true },
      });
    },

    undo:()=>travel('undo'),
    redo:()=>travel('redo'),
    async refresh() {
      const caseId=get().caseId;
      if(!caseId)return;
      const token=++generation;
      try {
        const res=await api.listCards(caseId);
        if(get().caseId!==caseId||token!==generation)return;
        const cards=sortCards(res.cards);
        const valid=(id:string|null)=>cards.some(c=>c.id===id)?id:res.root_id;
        set({cards,selectedId:valid(get().selectedId),undoDepth:res.undoDepth,redoDepth:res.redoDepth,
          mountTarget:{...get().mountTarget,targetParentId:valid(get().mountTarget.targetParentId)},error:null});
      } catch (err) {
        set({ error: errText(err) });
      }
    },
  };
});
