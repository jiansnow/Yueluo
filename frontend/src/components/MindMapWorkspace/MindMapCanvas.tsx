import {MARKS,findMark} from '../../types/anchor';
import {useShortcuts} from '../../shortcuts';
import WheelMode, { useWheelMode } from '../WheelMode';
import { Icon } from '../Ui';
import { navigate } from '../../services/navigate';
import {usePane} from '../../store/reading';
/**
 * 左侧思维导图画布（M3）。
 *
 * 结构：canvas 主画面 + ghost 拖拽层 + 小地图；所有交互都在世界坐标里算，
 * 视图只做 `screen = world * scale + (x,y)`。空转时 FrameClock 自动停摆（CPU 0%）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCardEditor } from '../../store/cardEditor';
import MapOptions from './MapOptions';
import { useMapStore } from '../../store/useMapStore';
import { useAppStore } from '../../store/useAppStore';
import type { MindCard } from '../../types/mindmap';
import { FrameClock, ViewSpring, clampScale } from '../../mindmap/animationLoop';
import {
  dropTarget,
  contactTarget,
  computeLayout, fitCards, mapLevels,
  nodeMetrics,
  subtreeIds,
  type LayoutNode,
  type LayoutResult,
} from '../../mindmap/layout';
import { drawDragLayer, drawMindMap, drawMinimap, type DragState, type SceneState } from '../../mindmap/renderer';
import MindMapOverlays from './MindMapOverlays';

const ANIM_MS = 220;

interface Props {
  /** 兼容 M2 调用方：卡片树由 useMapStore 自行加载，这里不再用 md5 过滤 */
  md5?: string | null;
}

type DragRuntime = {
  id: string;
  startX: number;
  startY: number;
  worldX: number;
  worldY: number;
  offsetX: number;
  offsetY: number;
  w: number;
  h: number;
  active: boolean;
  ghostIds: Set<string>;
  targetAt: number;
  targetId: string | null;
  mode: 'child' | 'before' | 'after' | null;
};

export default function MindMapCanvas(_props: Props) {
  const keys=useShortcuts();
  const docs=useAppStore(s=>s.documents);
  const viewMode=usePane(s=>s.mode);
  const prevMode=useRef(viewMode);
  const [zoom,setZoom]=useState(100);
  const [lineStyle,setLineStyle]=useState<'curve'|'elbow'>(()=>localStorage.getItem('map.lineStyle')==='curve'?'curve':'elbow');
  const [dragMode,setDragMode]=useState<'contact'|'cursor'>(()=>localStorage.getItem('map.dragMode')==='cursor'?'cursor':'contact');
  const [folding,setFolding]=useState(false);
  const [fitTick,setFitTick]=useState(0);
  const [showMini,setShowMini]=useState(false);
  const [createdNode,setCreatedNode]=useState<string|null>(null);
  const searchHits=useRef(new Set<string>());
  const cards = useMapStore((s) => s.cards);
  const caseId = useMapStore((s) => s.caseId);
  const selectedId = useMapStore((s) => s.selectedId);
  const mountTarget = useMapStore((s) => s.mountTarget);
  const focus = useMapStore((s) => s.focus);
  const undoDepth = useMapStore((s) => s.undoDepth);
  const redoDepth = useMapStore((s) => s.redoDepth);
  const error = useMapStore((s) => s.error);
  const select = useMapStore((s) => s.select);
  const toggleExpand = useMapStore((s) => s.toggleExpand);
  const levels = useMemo(()=>mapLevels(cards),[cards]);
  const undo = useMapStore((s) => s.undo);
  const redo = useMapStore((s) => s.redo);
  const createChild = useMapStore((s) => s.createChild);
  const createSibling = useMapStore((s) => s.createSibling);
  const removeCard = useMapStore((s) => s.removeCard);
  const moveCard = useMapStore((s) => s.moveCard);
  const clearFocus = useMapStore((s) => s.clearFocus);
  const refresh = useMapStore((s) => s.refresh);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ghostRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);

  const [size, setSize] = useState({ w: 800, h: 600 });
  const [animTick, setAnimTick] = useState(0);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pulse, setPulse] = useState<{ cardId: string; startAt: number } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchIdx, setSearchIdx] = useState(0);
  const [ctxMenu, setCtxMenu] = useState<{ cardId: string; x: number; y: number } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    cardId: string;
    title: string;
    descendantCount: number; linked:boolean;
  } | null>(null);

  const springRef = useRef<ViewSpring | null>(null);
  if (!springRef.current) springRef.current = new ViewSpring({ x: 80, y: 60, scale: 1 });
  const spring = springRef.current;

  const animInRef = useRef(new Map<string, number>());
  const animOutRef = useRef(new Map<string, number>());
  const anchorRef = useRef<{ id: string; sy: number } | null>(null);
  const dragRef = useRef<DragRuntime | null>(null);
  const panRef = useRef<{ x: number; y: number; viewX: number; viewY: number } | null>(null);
  const nowRef = useRef(0);
  const layoutRef = useRef<LayoutResult>(computeLayout([]));

  // ---- 布局（折叠动画期间保留即将消失的子树） ----
  const layout = useMemo(() => {
    void animTick;
    const forceVisible = new Set<string>();
    const now = performance.now();
    for (const [pid, start] of animOutRef.current) {
      if (now - start < ANIM_MS + 16) forceVisible.add(pid);
    }
    const next = computeLayout(cards, { forceVisible });
    layoutRef.current = next;
    return next;
  }, [cards, animTick]);

  const buildScene = useCallback(
    (now: number): SceneState => {
      const drag = dragRef.current;
      let dragState: DragState | null = null;
      if (drag?.active) {
        dragState = {
          cardId: drag.id,
          x: drag.worldX - drag.offsetX,
          y: drag.worldY - drag.offsetY,
          w: drag.w,
          h: drag.h,
          targetAt: drag.targetAt,
          targetId: drag.targetId,
          mode: drag.mode,
          ghostIds: drag.ghostIds,
        };
      }
      return {
        view: { ...spring.cur },
        layout: layoutRef.current,
        selectedId,
        mountTargetId: mountTarget.targetParentId,
        mountPulseAt: mountTarget.pulseAt,
        pulse,
        drag: dragState,
        animIn: animInRef.current,
        animOut: animOutRef.current,
        hits:searchHits.current,
        source:card=>{
          const idx=docs.findIndex(d=>d.md5===card.anchor?.md5);
          const category=findMark(card.color)?.label ?? '原始标注';
          return (idx<0?'未关联原文':'文档 '+(idx+1))+'   /   第 '+(card.anchor?.page||'—')+' 页     ·     '+category;
        },
        hoverId,
        lineStyle,
        now,
        dpr: window.devicePixelRatio || 1,
        width: size.w,
        height: size.h,
      };
    },
    [docs,lineStyle, hoverId, mountTarget.pulseAt, mountTarget.targetParentId, pulse, selectedId, size.h, size.w, spring],
  );

  // ---- 帧循环 ----
  const sceneRef=useRef(buildScene);
  sceneRef.current=buildScene;
  const clockRef = useRef<FrameClock | null>(null);
  if (!clockRef.current) {
    clockRef.current = new FrameClock((now) => {
      nowRef.current = now;
      let more = spring.step();

      // 展开/折叠的视线锚定：被点节点的屏幕 y 不变（否则整树重排会把视线甩走）
      const anchorComp = anchorRef.current;
      if (anchorComp && !animOutRef.current.has(anchorComp.id)) {
        const node = layoutRef.current.nodes.get(anchorComp.id);
        if (node) {
          const sy = node.y * spring.cur.scale + spring.cur.y;
          const delta = anchorComp.sy - sy;
          if (Math.abs(delta) > 0.5) {
            spring.cur.y += delta;
            spring.target.y += delta;
            more = true;
          }
        }
        anchorRef.current = null;
      }

      for (const [key, start] of animInRef.current) {
        if (now - start >= ANIM_MS + 16) animInRef.current.delete(key);
        else more = true;
      }
      let collapseDone = false;
      for (const [key, start] of animOutRef.current) {
        if (now - start >= ANIM_MS + 16) {
          animOutRef.current.delete(key);
          collapseDone = true;
        } else more = true;
      }
      if (collapseDone) { setAnimTick((t) => t + 1); more=true; }

      const scene = sceneRef.current(now);
      if(scene.drag?.targetId && now-scene.drag.targetAt<170)more=true;
      if(scene.pulse && now-scene.pulse.startAt<1300)more=true;
      if(!more)setZoom(Number((spring.cur.scale*100).toFixed(spring.cur.scale<.1?2:0)));
      const canvas = canvasRef.current;
      if (canvas) drawMindMap(canvas, scene);
      const ghost = ghostRef.current;
      if (ghost) drawDragLayer(ghost, scene);
      const mini = miniRef.current;
      if (mini?.clientWidth) drawMinimap(mini, scene);
      return more;
    });
  }
  const clock = clockRef.current;
  useEffect(()=>()=>clock.stop(),[clock]);
  useEffect(()=>{clock.wake()},[clock,showMini,layout,buildScene]);

  // ---- 尺寸 ----
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if(!w||!h)return;
      setSize({ w, h });
      for (const c of [canvasRef.current, ghostRef.current]) {
        if (!c) continue;
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      clock.wake();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [clock]);

  const centerOn = useCallback(
    (node: LayoutNode, zoom?: number, instant = false) => {
      const scale = zoom ?? spring.target.scale;
      const wx = node.x + node.width / 2;
      const wy = node.y + node.height / 2;
      spring.setTarget({ scale, x: size.w / 2 - wx * scale, y: size.h / 2 - wy * scale });
      if (instant) spring.snap();
      clock.wake();
    },
    [clock, size.h, size.w, spring],
  );

  // 首次布局 / 切换项目：把根节点贴到左边缘（x=40），保证不裁切
  const pendingFitRef = useRef(true);
  useEffect(() => {
    pendingFitRef.current = true;
  }, [caseId]);

  useEffect(() => {
    if (!pendingFitRef.current || layout.order.length === 0) return;
    const root = layout.rootId ? layout.nodes.get(layout.rootId) : null;
    if (!root) return;
    pendingFitRef.current = false;
    const initial=fitCards(layout.nodes.values(),size.w,size.h);
    if(initial && (initial.scale>=.65 || cards.some(c=>c.float_origin!=null))){
      const scale=Math.min(initial.scale,1);
      spring.setTarget({scale,x:(size.w-(layout.width-40)*scale)/2-layout.minX*scale,y:(size.h-(layout.height-40)*scale)/2-layout.minY*scale});
      spring.snap();clock.wake();return;
    }
    const tall = layout.height > size.h;
    const scale=Math.min(1,Math.max(.81,size.w/layout.width));
    spring.setTarget({
      scale,
      x:Math.max(22,(size.w-(layout.width-40)*scale)/2),
      // 树比视口高就对准根，否则整体居中（不要用 Math.max 夹住，否则大树会跑到屏幕外）
      y: tall ? Math.min(30, size.h / 2 - (root.y + root.height / 2)*scale) : Math.max(24, (size.h - layout.height*scale) / 2),
    });
    spring.snap();
    clock.wake();
  }, [layout, caseId, clock, size.h, spring]);

  const fitVisible=useCallback(()=>{
    if (!cards.length)return;
    animInRef.current.clear();animOutRef.current.clear();anchorRef.current=null;
    setCtxMenu(null);setAnimTick(t=>t+1);
    // 只计算当前展开分支。折叠过渡动画留下的临时卡片不参与取景。
    const actual=computeLayout(cards);
    const view=fitCards(actual.nodes.values(),size.w,size.h);
    if(view){spring.setTarget(view);spring.snap();setZoom(Number((view.scale*100).toFixed(1)));clock.wake()}
  },[cards,spring,clock,size]);
  const lastFit=useRef(0);
  useEffect(()=>{
    if(lastFit.current===fitTick)return;
    lastFit.current=fitTick;
    fitVisible();
  },[fitTick,fitVisible]);
  async function collapse(level:number){
    if(folding)return;
    setFolding(true);setSearchOpen(false);
    const store=useMapStore.getState();
    try {
      await store.setLevel(level);
      if(useMapStore.getState().caseId===store.caseId)setFitTick(t=>t+1);
    }catch(e){useAppStore.getState().setToast({kind:'error',text:e instanceof Error?e.message:'折叠失败'})}
    finally{setFolding(false)}
  }
  const zoomTo=(target:number)=>{
    const v=spring.target;
    const scale=clampScale(target);
    const k=scale/v.scale;
    spring.setTarget({scale,x:size.w/2-(size.w/2-v.x)*k,y:size.h/2-(size.h/2-v.y)*k});
    clock.wake();
  };
  useEffect(()=>{
    if(prevMode.current===viewMode)return;
    prevMode.current=viewMode;
    if(viewMode==='pdf')return;
    const frame=requestAnimationFrame(()=>{
      const el=wrapRef.current;
      const node=layoutRef.current.nodes.get(selectedId||'');
      if(!el||!node)return;
      const scale=spring.target.scale;
      const x=(node.x+node.width/2)*scale+spring.target.x;
      const y=(node.y+node.height/2)*scale+spring.target.y;
      spring.setTarget({x:spring.target.x+(el.clientWidth/2-x),y:spring.target.y+(el.clientHeight/2-y)});
      clock.wake();
    });
    return ()=>cancelAnimationFrame(frame);
  },[viewMode]);
  // ---- 外部聚焦请求（点 PDF 框 / 右侧联动） ----
  useEffect(() => {
    if (!focus || viewMode==='pdf') return;
    const node = layoutRef.current.nodes.get(focus.cardId);
    if (!node) return;
    if (focus.select) select(focus.cardId);
    // 在长导图中跨越多个屏幕时直接跳转，避免长距离滚动。
    const distance = Math.abs((node.y + node.height/2)*spring.cur.scale + spring.cur.y - size.h/2);
    centerOn(node, Math.max(.8, spring.target.scale), distance > size.h * 2);
    setPulse({ cardId: focus.cardId, startAt: performance.now() });
    clock.wake();
    clearFocus();
  }, [focus, centerOn, select, clearFocus, clock, viewMode, layout]);

  // 导图点卡 → 右侧切换文档、滚到框居中 + 1.2 秒脉冲（PdfViewer 的 focus 机制）
  const pendingJump=useRef<number>();
  useEffect(()=>()=>window.clearTimeout(pendingJump.current),[caseId]);
  const jumpToPdf = useCallback(
    (card: MindCard) => {
      const anchor = card.anchor;
      if (!anchor?.md5) return;
      window.clearTimeout(pendingJump.current);
      pendingJump.current=window.setTimeout(()=>{
        if(!useCardEditor.getState().target && useMapStore.getState().selectedId===card.id)
          navigate({md5:anchor.md5,page:anchor.page,anchor:card.anchor_id!});
      },320);
    },
    [],
  );

  // 自动化验收用的只读探针（不参与业务逻辑）
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__srMap = () => ({
      view: { ...spring.cur },
      nodes: [...layoutRef.current.nodes.values()].map((n) => ({
        id: n.id,
        x: n.x,
        y: n.y,
        w: n.width,
        h: n.height,
        parentId: n.parentId,
        hasAnchor: Boolean(n.card.anchor_id),
      })),
    });
  }, [spring]);

  const screenToWorld = useCallback(
    (sx: number, sy: number) => {
      const v = spring.cur;
      return { x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale };
    },
    [spring],
  );

  const hitNode = useCallback(
    (wx:number,wy:number)=>{
      const {order,nodes}=layoutRef.current;
      for(let i=order.length-1;i>=0;i--){
        const n=nodes.get(order[i])!;
        if(wx>=n.x&&wx<=n.x+n.width&&wy>=n.y&&wy<=n.y+n.height)return {node:n};
      }
      return null;
    },
    [],
  );

  const wheel=useWheelMode('map',ghostRef,caseId,{
    fit:fitVisible,
    zoom(px,py,factor){
      const cur=spring.target;
      const scale=clampScale(cur.scale*factor);
      const k=scale/cur.scale;
      spring.setTarget({scale,x:px-(px-cur.x)*k,y:py-(py-cur.y)*k});
      clock.wake();
    },
    pan(dx,dy){
      const cur=spring.target;
      spring.setTarget({x:cur.x-dx,y:cur.y-dy});
      clock.wake();
    },
  });

  const startEdit=useCallback((node:LayoutNode)=>{
    window.clearTimeout(pendingJump.current);
    useCardEditor.getState().openCard(node.id);
  },[]);
  const add=useCallback(async(sibling=false)=>{
    const card=sibling?await createSibling():await createChild(selectedId);
    if(card)setCreatedNode(card.id);
  },[createChild,createSibling,selectedId]);
  useEffect(()=>{
    if(!createdNode)return;
    const node=layout.nodes.get(createdNode);
    if(!node)return;
    centerOn(node,undefined,true);
    setCreatedNode(null);
  },[layout,createdNode,centerOn]);

  /** 折叠标记（卡片右缘 +10px 的圆形按钮）命中：它不在卡片矩形内，得单独判 */
  const markerHit = useCallback(
    (sx: number, sy: number): LayoutNode | null => {
      const v = spring.cur;
      for (const n of layoutRef.current.nodes.values()) {
        if (!n.hasChildren) continue;
        const mx = (n.x + n.width + 10) * v.scale + v.x;
        const my = (n.y + n.height / 2) * v.scale + v.y;
        if (Math.hypot(sx - mx, sy - my) <= 12) return n;
      }
      return null;
    },
    [spring],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const marker = markerHit(sx, sy);
      if (marker) {
        // 记下被点节点的屏幕 y，下一帧布局变化后补偿平移，视线不跳
        anchorRef.current = { id: marker.id, sy: marker.y * spring.cur.scale + spring.cur.y };
        if (marker.card.is_expanded) animOutRef.current.set(marker.id, performance.now());
        else animInRef.current.set(marker.id, performance.now());
        void toggleExpand(marker.id);
        clock.wake();
        return;
      }

      const { x: wx, y: wy } = screenToWorld(sx, sy);
      const hit = hitNode(wx, wy);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

      if (!hit) {
        panRef.current = { x: sx, y: sy, viewX: spring.target.x, viewY: spring.target.y };
        return;
      }
      const node = hit.node;
      select(node.id);
      if(!node.parentId&&node.card.float_origin==null&&cards.filter(c=>!c.parent_id&&c.float_origin==null).length===1){ if(node.card.anchor)jumpToPdf(node.card); return; }
      const metrics = nodeMetrics(node.card);
      dragRef.current = {
        id: node.id,
        startX: sx,
        startY: sy,
        worldX: wx,
        worldY: wy,
        offsetX: wx - node.x,
        offsetY: wy - node.y,
        w: metrics.w,
        h: metrics.h,
        active: false,
        ghostIds: subtreeIds(cards, node.id),
        targetAt: 0,
        targetId: null,
        mode: null,
      };
      clock.wake();
    },
    [cards, clock, hitNode, screenToWorld, select, spring, fitVisible, markerHit, jumpToPdf, toggleExpand],
  );

  const resolveDrop=useCallback((drag:DragRuntime,x:number,y:number,free:boolean)=>{
    const map=layoutRef.current;
    if(free && map.nodes.get(drag.id)?.card.float_origin!=null)return null;
    return (dragMode==='contact'?contactTarget:dropTarget)(map,drag,x,y);
  },[dragMode]);

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (panRef.current) {
        const pan = panRef.current;
        spring.setTarget({ x: pan.viewX + (sx - pan.x), y: pan.viewY + (sy - pan.y) });
        clock.wake();
        return;
      }

      const drag = dragRef.current;
      if (!drag) {
        const { x: wx, y: wy } = screenToWorld(sx, sy);
        const hit = hitNode(wx, wy);
        if ((hit?.node.id ?? null) !== hoverId) setHoverId(hit?.node.id ?? null);
        return;
      }

      if (!drag.active && Math.hypot(sx - drag.startX, sy - drag.startY) > 4) drag.active = true;
      const { x: wx, y: wy } = screenToWorld(sx, sy);
      drag.worldX = wx;
      drag.worldY = wy;

      if (drag.active) {
        const hit = resolveDrop(drag,wx,wy,e.altKey);
        if (hit && !drag.ghostIds.has(hit.node.id)) {
          if(drag.targetId!==hit.node.id||drag.mode!==hit.zone)drag.targetAt=performance.now();
          drag.targetId = hit.node.id;
          drag.mode = hit.zone;
        } else {
          drag.targetId = null;
          drag.mode = null;
        }
      }
      clock.wake();
    },
    [clock, hitNode, hoverId, screenToWorld, spring,resolveDrop],
  );

  const onPointerUp = useCallback(
    async (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const wasPan = panRef.current;
      panRef.current = null;
      const drag = dragRef.current;
      dragRef.current = null;
      if (wasPan || !drag) return;

      const box=e.currentTarget.getBoundingClientRect();
      const px=e.clientX-box.left,py=e.clientY-box.top;
      if (drag.active || Math.hypot(px-drag.startX,py-drag.startY)>4) {
        clock.wake();
        const point=screenToWorld(px,py);
        const hit = resolveDrop(drag,point.x,point.y,e.altKey);
        if (hit && !drag.ghostIds.has(hit.node.id)) {
          if (hit.zone === 'child') {
            await moveCard(drag.id, hit.node.id);
          } else {
            await moveCard(drag.id, hit.node.card.parent_id, {
              beforeId: hit.zone === 'before' ? hit.node.id : null,
              afterId: hit.zone === 'after' ? hit.node.id : null,
            });
          }
        } else if(layoutRef.current.nodes.get(drag.id)?.card.float_origin!=null){
          await moveCard(drag.id,null,{position:[point.x-drag.offsetX,point.y-drag.offsetY]});
        }
        clock.wake();
        return;
      }

      const node = layoutRef.current.nodes.get(drag.id);
      if (!node) return;
      // 单击卡片 = 双向联动：有锚点就跳到右侧对应文档/页/框
      if (node.card.anchor) jumpToPdf(node.card);
      if (!node.hasChildren) return;
      if (e.detail >= 2) return;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const v = spring.cur;
      const markerX = (node.x + node.width + 10) * v.scale + v.x;
      const markerY = (node.y + node.height / 2) * v.scale + v.y;
      if (Math.hypot(sx - markerX, sy - markerY) <= 12) {
        if (node.card.is_expanded) animOutRef.current.set(node.id, performance.now());
        else animInRef.current.set(node.id, performance.now());
        await toggleExpand(node.id);
        clock.wake();
      }
    },
    [clock, hitNode, moveCard, spring, toggleExpand, jumpToPdf, screenToWorld,resolveDrop],
  );

  const onDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.button!==0) return;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const { x: wx, y: wy } = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = hitNode(wx, wy);
      if (hit) startEdit(hit.node);
    },
    [hitNode, screenToWorld, startEdit],
  );

  // 统计某个卡片下面全部后代子卡片数量，含子卡片时删除必须弹窗二次确认
  const countDescendants = useCallback((cardId: string, allCards: MindCard[]): number => {
    const byParent = new Map<string, string[]>();
    for (const c of allCards) {
      if (!c.parent_id) continue;
      const arr = byParent.get(c.parent_id) ?? [];
      arr.push(c.id);
      byParent.set(c.parent_id, arr);
    }
    let count = 0;
    const stack = [...(byParent.get(cardId) ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      count += 1;
      const kids = byParent.get(id);
      if (kids?.length) stack.push(...kids);
    }
    return count;
  }, []);

  const requestDelete = useCallback(
    (cardId: string) => {
      const all = useMapStore.getState().cards;
      const card = all.find((c) => c.id === cardId);
      if (!card || (!card.parent_id&&card.float_origin==null&&all.filter(c=>!c.parent_id&&c.float_origin==null).length===1)) return;
      const descendantCount = countDescendants(cardId, all);
      const ids=subtreeIds(all,cardId);
      const linked=all.some(c=>ids.has(c.id)&&c.anchor_id);
      if (descendantCount > 0||linked) {
        setDeleteConfirm({
          cardId,
          title: (card.content || '（空卡片）').slice(0, 32),
          descendantCount,linked,
        });
        return;
      }
      void removeCard(cardId);
    },
    [countDescendants, removeCard],
  );

  // ---- 快捷键 ----
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      if(e.isComposing||document.querySelector('.overlay')||usePane.getState().mode==='pdf')return;
      const target = e.target as HTMLElement | null;
      if(target?.closest('.search-mini')||e.defaultPrevented)return;
      if (target && (target.tagName==='SELECT'||target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;

      const meta = e.metaKey || e.ctrlKey;
      if (meta && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (meta) return;

      const sel = selectedId;
      switch (e.key) {
        case 'Tab':
        case 'Enter':{
          if(target?.closest('button')&&target.matches(':focus-visible'))return;
          e.preventDefault();await add(e.key==='Enter');break;
        }
        case ' ':
        case 'Spacebar': {
          e.preventDefault();
          const node = sel ? layoutRef.current.nodes.get(sel) : undefined;
          if (node) centerOn(node);
          break;
        }
        case 'ArrowRight': {
          e.preventDefault();
          if (!sel) break;
          const kids = cards.filter((c) => c.parent_id === sel).sort((a, b) => a.sort_index - b.sort_index);
          if (!kids.length) break;
          const latest = kids.find((c) => c.id === useMapStore.getState().lastCreatedId) ?? kids[kids.length - 1];
          const parent = layoutRef.current.nodes.get(sel);
          if (parent && !parent.card.is_expanded) {
            animInRef.current.set(sel, performance.now());
            await toggleExpand(sel);
          }
          select(latest.id);
          const node = layoutRef.current.nodes.get(latest.id);
          if (node) centerOn(node);
          clock.wake();
          break;
        }
        case 'ArrowLeft': {
          e.preventDefault();
          if (!sel) break;
          const card = cards.find((c) => c.id === sel);
          if (!card?.parent_id) break;
          select(card.parent_id);
          const node = layoutRef.current.nodes.get(card.parent_id);
          if (node) centerOn(node);
          break;
        }
        case 'ArrowUp':
        case 'ArrowDown': {
          e.preventDefault();
          if (!sel) break;
          const card = cards.find((c) => c.id === sel);
          if (!card) break;
          const sibs = cards.filter((c) => c.parent_id === card.parent_id).sort((a, b) => a.sort_index - b.sort_index);
          const i = sibs.findIndex((c) => c.id === sel);
          const next = sibs[i + (e.key === 'ArrowDown' ? 1 : -1)];
          if (next) {
            select(next.id);
            const node = layoutRef.current.nodes.get(next.id);
            if (node) centerOn(node);
          }
          break;
        }
        case 'Backspace':
        case 'Delete': {
          if (!sel) break;
          e.preventDefault();
          requestDelete(sel);
          break;
        }
        case 'F2': {
          e.preventDefault();
          const node = sel ? layoutRef.current.nodes.get(sel) : undefined;
          if (node) startEdit(node);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    cards,add,
    centerOn,
    clock,
    createChild,
    createSibling,
    mountTarget.targetParentId,
    removeCard,
    requestDelete,
    select,
    selectedId,
    startEdit,
    toggleExpand,
  ]);

  // ---- 搜索 ----
  const hits = useMemo(() => {
    if (!searchOpen || !searchTerm.trim()) return [] as MindCard[];
    const term = searchTerm.trim().toLowerCase();
    return cards.filter(
      (c) => (c.content || '').toLowerCase().includes(term) || (c.anchor?.quote || '').toLowerCase().includes(term),
    );
  }, [cards, searchOpen, searchTerm]);

  const hitIds = useMemo(() => new Set(hits.map((h) => h.id)), [hits]);
  searchHits.current=hitIds;

  useEffect(() => {
    if (!searchOpen || hits.length === 0) return;
    const card = hits[Math.min(searchIdx, hits.length - 1)];
    const node = card ? layoutRef.current.nodes.get(card.id) : undefined;
    if(node)centerOn(node,Math.max(.8,spring.target.scale));
    else if(card){
      let cur=card;
      for(let i=0;i<cards.length&&cur.parent_id;i++){
        const parent=cards.find(c=>c.id===cur.parent_id);
        if(!parent)break;
        if(!parent.is_expanded)void toggleExpand(parent.id);
        cur=parent;
      }
    }
  }, [hits, searchIdx, searchOpen, centerOn]);

  // 悬停/命中/选中变化时补画一帧
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = buildScene(performance.now());
    scene.hits = hitIds;
    drawMindMap(canvas, scene);
  }, [buildScene, hitIds, layout, selectedId, mountTarget.targetParentId, mountTarget.pulseAt, pulse, hoverId]);

  // 点击画布外或按 Esc 关闭右键菜单
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const onContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = hitNode(w.x, w.y);
      if (!hit) {
        setCtxMenu(null);
        return;
      }
      select(hit.node.id);
      // 限制菜单不超出窗口右下角
      const x = Math.min(e.clientX, window.innerWidth - 216);
      const y = Math.min(e.clientY, window.innerHeight - 296);
      setCtxMenu({ cardId: hit.node.id, x, y });
    },
    [hitNode, screenToWorld, select],
  );

  let branch = layout.nodes.get(selectedId || '');
  while (branch?.parentId) branch = layout.nodes.get(branch.parentId);
  const selectedCard = cards.find((c) => c.id === selectedId) ?? null;
  const mountCard = cards.find((c) => c.id === mountTarget.targetParentId) ?? null;
  const multipleRoots=cards.filter(c=>!c.parent_id&&c.float_origin==null).length>1;
  const ctxCard = ctxMenu ? cards.find((c) => c.id === ctxMenu.cardId) ?? null : null;

  return (
    <div className="map-panel">
      <MindMapOverlays
        title={branch?.card.content || '项目导图'}
        selectedCard={selectedCard}
        mountCard={mountCard}
        canDelete={!!selectedCard&&(!!selectedCard.parent_id||selectedCard.float_origin!=null||multipleRoots)}
        undoDepth={undoDepth}
        redoDepth={redoDepth}
        error={error}
        searchOpen={searchOpen}
        searchTerm={searchTerm}
        searchCount={hits.length}
        onSearchChange={(v) => {
          setSearchTerm(v);
          setSearchIdx(0);
        }}
        onSearchClose={() => {
          setSearchOpen(false);
          setSearchTerm('');
        }}
        onSearchNext={(d=1) => setSearchIdx((i) => (hits.length ? (i + d + hits.length) % hits.length : 0))}
        onSearchOpen={()=>setSearchOpen(true)}
        onEdit={()=>{const n=layout.nodes.get(selectedId||'');if(n)startEdit(n)}}
        onCenter={()=>{const n=layout.nodes.get(mountCard?.id||'');if(n)centerOn(n)}}
        onCreateSibling={()=>void add(true)}
        showMini={showMini}
        onUndo={() => void undo()}
        onRedo={() => void redo()}
        onCreateChild={() => void add()}
        onDelete={() => (selectedId ? requestDelete(selectedId) : undefined)}
        onReload={() => void refresh()}
        onRecolor={(color) => {
          if (selectedId) void useMapStore.getState().recolor(selectedId, color);
        }}
        minimapRef={miniRef}
      />
      <div className="map-canvas-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} className="map-canvas" style={{ width: size.w, height: size.h }} />
        <canvas
          ref={ghostRef}
          className="map-canvas map-canvas--ghost"
          style={{ width: size.w, height: size.h }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => void onPointerUp(e)}
          onContextMenu={onContextMenu}
          onPointerCancel={() => {
            dragRef.current = null;
            panRef.current = null;
            clock.wake();
          }}
          onDoubleClick={onDoubleClick}
        />
        {cards.length===1&&<div className="map-hint">双击编辑主卡片 · 按 Tab 添加下一级分支 · 按 {keys.enter} 添加同级分支<br/>按 {keys.box} 在右侧文档框选，或直接划词，摘录会出现在这里</div>}
        <div className="zoom-controls">
          <button className="icon-btn" title="缩小" onClick={()=>zoomTo(spring.target.scale/1.2)}><Icon name="Minus" size={15}/></button>
          <button className="percent" title="恢复原始大小" onClick={()=>zoomTo(1)}>{zoom}%</button>
          <button className="icon-btn" title="放大" onClick={()=>zoomTo(spring.target.scale*1.2)}><Icon name="Plus" size={15}/></button>
          <i className="sep"/><button className="icon-btn" title="当前展开的卡片居中 · 双击鼠标中键" onClick={fitVisible}><Icon name="Focus" size={16}/></button>
          <button className={'icon-btn '+(showMini?'on':'')} title="缩略图" onClick={()=>setShowMini(!showMini)}><Icon name="Map" size={15}/></button>
          <i className="sep"/>
          <WheelMode {...wheel}/>
          <MapOptions dragMode={dragMode} onDragMode={value=>{setDragMode(value);localStorage.setItem('map.dragMode',value)}}
            levels={levels} busy={folding} collapse={collapse} style={lineStyle}
            onStyle={value=>{setLineStyle(value);localStorage.setItem('map.lineStyle',value)}}/>
        </div>
      </div>

      {ctxMenu && ctxCard && (
        <div
          className="ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            onClick={() => {
              const node = layoutRef.current.nodes.get(ctxCard.id);
              setCtxMenu(null);
              if (node) startEdit(node);
            }}
          >
            <span>编辑内容</span>
            <em>F2</em>
          </button>
          <button
            className="ctx-item"
            onClick={() => {
              setCtxMenu(null);
              void add();
            }}
          >
            <span>新建子节点</span>
            <em>Tab</em>
          </button>
          {(ctxCard.parent_id || (multipleRoots && ctxCard.float_origin==null))&&<button className="ctx-item" title="在这里断开连线，保留下级和原文关联"
            onClick={()=>{
              setCtxMenu(null);
              const n=layoutRef.current.nodes.get(ctxCard.id);
              if(n)void moveCard(ctxCard.id,null,{position:[n.x,n.y]});
            }}>
            <span>独立卡片</span>
          </button>}
          <div className="ctx-sep" />
          <div className="ctx-colors">
            <span>标记颜色</span>
            <div className="ctx-color-dots">
              {MARKS.map(it => (
                <button
                  key={it.value}
                  aria-pressed={findMark(ctxCard.color)===it}
                  className="map-color"
                  style={{color:it.value}}
                  title={'标为'+it.label}
                  onClick={() => {
                    setCtxMenu(null);
                    void useMapStore.getState().recolor(ctxCard.id, it.value);
                  }}
                ><i style={{background:it.value}}/></button>
              ))}
            </div>
          </div>
          {(ctxCard.parent_id||ctxCard.float_origin!=null||multipleRoots) && (
            <>
              <div className="ctx-sep" />
              <button
                className="ctx-item ctx-item--danger"
                onClick={() => {
                  const id = ctxCard.id;
                  setCtxMenu(null);
                  requestDelete(id);
                }}
              >
                <span>删除卡片</span>
                <em>Del</em>
              </button>
            </>
          )}
        </div>
      )}

      {deleteConfirm && (
        <div className="overlay" onClick={() => setDeleteConfirm(null)}>
          <div className="modal modal--narrow" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <header className="modal-head">
              <h2>确认删除卡片</h2>
              <button className="icon-btn" onClick={() => setDeleteConfirm(null)} title="关闭">
                ✕
              </button>
            </header>
            <div className="modal-body">
              <p className="confirm-text">
                确定删除 <b>「{deleteConfirm.title}」</b>{deleteConfirm.descendantCount>0&&<>及其下属的 <b className="confirm-num">{deleteConfirm.descendantCount} 张子卡片</b></>} 吗？
              </p>
              <p className="hint">
                {deleteConfirm.linked?'关联的未共享标注和截图也会移除。本次运行中可用 '+keys.undo+' 一起恢复。原始 PDF 保持不变。':'可通过 '+keys.undo+' 撤销。'}
              </p>
            </div>
            <footer className="modal-foot">
              <button className="btn btn--ghost" onClick={() => setDeleteConfirm(null)}>
                取消
              </button>
              <button
                className="btn btn--danger"
                onClick={() => {
                  const id = deleteConfirm.cardId;
                  setDeleteConfirm(null);
                  void removeCard(id);
                }}
              >
                确认全部删除
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
