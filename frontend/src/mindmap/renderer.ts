/**
 * 思维导图 Canvas 渲染（M3）。
 *
 * 三块画布：主画布（节点/连线/靶心/脉冲）、拖拽幽灵层（只画被拖的那张卡）、小地图。
 * 每帧只画与可视区（外扩 120px）相交的节点，2000 节点也不会掉帧。
 */
import { easeProgress, type View } from './animationLoop';
import { linkBezier, type LayoutResult, type LayoutNode, PAD, FONT_TITLE, FONT_BODY, LINE_H } from './layout';
import type { MindCard } from '../types/mindmap';

const CANVAS_THEMES = {
  paper: {
    bg: '#f2efe7',
    grid: 'rgba(30, 58, 95, 0.09)',
    link: '#94a7bc',
    linkActive: '#1e3a5f',
    node: '#ffffff',
    nodeRoot: '#1e3a5f',
    nodeStroke: '#dfd9cd',
    nodeHit: '#fff4cf',
    text: '#1c2b3a',
    textDim: '#5b6c7d',
    rootSub: '#d7e5f5',
    badgeBg: '#e7eef6',
    badgeStroke: '#1e3a5f',
    toggleBg: '#ffffff',
    ghostBg: '#e3ecf7',
    minimapBg: '#ffffff',
    shadow: 'rgba(28,43,58,.08)',
    accent: '#1e3a5f',
    ok: '#2b7a57',
    warn: '#c98a2e',
    danger: '#c83e37',
    thumbBg: '#f6f3ec',
  },
  slate: {
    bg: '#141b22',
    grid: 'rgba(130, 160, 190, 0.11)',
    link: '#4c6075',
    linkActive: '#3b9eff',
    node: '#1c2530',
    nodeRoot: '#244b7a',
    nodeStroke: '#2d3b4b',
    nodeHit: '#3e3319',
    text: '#e2eaf2',
    textDim: '#92a5b8',
    rootSub: '#c5defa',
    badgeBg: 'rgba(59,158,255,0.18)',
    badgeStroke: '#6bb6ff',
    toggleBg: '#1c2530',
    ghostBg: 'rgba(59,158,255,0.22)',
    minimapBg: '#1b242e',
    shadow: 'rgba(0,0,0,.32)',
    accent: '#3b9eff',
    ok: '#38b48b',
    warn: '#e5a943',
    danger: '#e25b55',
    thumbBg: '#12181f',
  },
  celadon: {
    bg: '#e7f0ee',
    grid: 'rgba(28, 93, 88, 0.11)',
    link: '#8eb1ac',
    linkActive: '#1c5d58',
    node: '#ffffff',
    nodeRoot: '#1c5d58',
    nodeStroke: '#cfe0dc',
    nodeHit: '#fff4cf',
    text: '#18302f',
    textDim: '#55716f',
    rootSub: '#cfeae5',
    badgeBg: '#dfeeeb',
    badgeStroke: '#1c5d58',
    toggleBg: '#ffffff',
    ghostBg: '#d8ece7',
    minimapBg: '#ffffff',
    shadow: 'rgba(24,48,47,.08)',
    accent: '#1c5d58',
    ok: '#277a63',
    warn: '#c78b2e',
    danger: '#c6453e',
    thumbBg: '#edf4f2',
  },
} as const;

export function currentTheme() {
  const key = typeof document !== 'undefined' ? document.documentElement.dataset.theme : 'paper';
  if (key === 'slate' || key === 'celadon') return CANVAS_THEMES[key];
  return CANVAS_THEMES.paper;
}

export const THEME = CANVAS_THEMES.paper;

export interface DragState {
  cardId: string;
  /** 幽灵卡片左上角（世界坐标） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 磁吸结果 */
  targetAt: number;
  targetId: string | null;
  mode: 'child' | 'before' | 'after' | null;
  /** 结构树里被拖节点整枝：拖动时主画布降透明度 */
  ghostIds: Set<string>;
}

export interface SceneState {
  view: View;
  layout: LayoutResult;
  selectedId: string | null;
  mountTargetId: string | null;
  /** 靶心角标脉冲起点（点选挂靠目标时闪一下） */
  mountPulseAt: number;
  /** 卡片脉冲高亮：{ cardId, startAt } */
  pulse: { cardId: string; startAt: number } | null;
  drag: DragState | null;
  /** 展开动画：父节点 → 起始时间（子节点由此淡入、右移到位） */
  animIn: Map<string, number>;
  /** 收起动画：父节点 → 起始时间（子节点淡出） */
  animOut: Map<string, number>;
  /** 搜索命中的卡片 */
  hits: Set<string>;
  /** 悬停高亮 */
  hoverId: string | null;
  /** 文档出处及页码 */
  source: (card:MindCard)=>string;
  lineStyle: 'elbow' | 'curve';
  now: number;
  dpr: number;
  width: number;
  height: number;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 视口裁剪：世界坐标可视矩形（外扩 120px） */
export function visibleWorldRect(state: SceneState) {
  const pad = 120;
  const x0 = (-state.view.x) / state.view.scale - pad;
  const y0 = (-state.view.y) / state.view.scale - pad;
  const x1 = (state.width - state.view.x) / state.view.scale + pad;
  const y1 = (state.height - state.view.y) / state.view.scale + pad;
  return { x0, y0, x1, y1 };
}

function nodeAlpha(state: SceneState, node: LayoutNode): number {
  const parentId = node.parentId;
  if (!parentId) return 1;
  const out = state.animOut.get(parentId);
  if (out) return 1 - easeProgress(out, state.now);
  return 1;
}

function nodeOffset(state: SceneState, node: LayoutNode): number {
  const parentId = node.parentId;
  if (!parentId) return 0;
  const inc = state.animIn.get(parentId);
  if (inc) return (1 - easeProgress(inc, state.now)) * -26;
  return 0;
}

export function drawMindMap(canvas: HTMLCanvasElement, state: SceneState): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const T = currentTheme();
  const { width, height, dpr, view, layout } = state;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, width, height);

  // 点阵背景（跟着视图走，视觉上不飘）
  const step = 24 * view.scale;
  if (step > 8) {
    const ox = view.x % step;
    const oy = view.y % step;
    ctx.fillStyle = T.grid;
    for (let x = ox; x < width; x += step) {
      for (let y = oy; y < height; y += step) ctx.fillRect(x, y, 1, 1);
    }
  }

  ctx.translate(view.x, view.y);
  ctx.scale(view.scale, view.scale);

  const rect = visibleWorldRect(state);
  const inView = (x: number, y: number, w: number, h: number) =>
    x + w >= rect.x0 && x <= rect.x1 && y + h >= rect.y0 && y <= rect.y1;

  // 连线
  ctx.lineWidth = Math.max(1.6, .72/view.scale);
  ctx.strokeStyle = T.link;
  for (const link of layout.links) {
    const a = layout.nodes.get(link.fromId);
    const b = layout.nodes.get(link.toId);
    if (!a || !b) continue;
    if (!inView(Math.min(link.x1, link.x2) - 40, Math.min(link.y1, link.y2) - 20, Math.abs(link.x2 - link.x1) + 80, Math.abs(link.y2 - link.y1) + 40))
      continue;
    const alpha = nodeAlpha(state, b);
    if (alpha <= 0.01) continue;
    const dx = nodeOffset(state, b);
    const [c1x, c1y, c2x, c2y, ex, ey] = linkBezier(link);
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(link.x1, link.y1);
    if (state.lineStyle==='elbow') {
      const mid=(link.x1+ex+dx)/2;
      ctx.lineTo(mid,link.y1);
      ctx.lineTo(mid,ey);
      ctx.lineTo(ex+dx,ey);
    } else {
      ctx.bezierCurveTo(c1x, c1y, c2x + dx, c2y, ex + dx, ey);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 节点
  for (const node of layout.nodes.values()) {
    const alpha = nodeAlpha(state, node);
    if (alpha <= 0.01) continue;
    const dx = nodeOffset(state, node);
    if (!inView(node.x + dx, node.y, node.width, node.height)) continue;
    // 全图缩到文字无法辨认时用卡片色块表示，避免同时解码几百张原图。
    if (view.scale < .18) {
      ctx.fillStyle = node.id===state.selectedId || node.depth===0 ? T.nodeRoot :
        node.card.color && !['#EEEEEE','#8C96A0','#8A949E'].includes(node.card.color.toUpperCase()) ? node.card.color : T.link;
      ctx.fillRect(node.x,node.y,node.width,node.height);
    } else drawNode(ctx, state, node, state.drag?.cardId===node.id?alpha*.32:alpha, dx);
  }

  ctx.restore();
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  state: SceneState,
  node: LayoutNode,
  alpha: number,
  dx: number,
): void {
  const T = currentTheme();
  const card: MindCard = node.card;
  const x = node.x + dx;
  const y = node.y;
  const w = node.width;
  const h = node.height;
  const isSel = state.selectedId === node.id;
  const isTarget = state.mountTargetId === node.id;
  const isHit = state.hits.has(node.id);
  const isRoot = node.depth === 0;
  const accent = card.color || T.textDim;

  ctx.save();
  ctx.globalAlpha = alpha;

  roundRect(ctx,x,y,w,h,6);
  ctx.shadowBlur=7;
  ctx.shadowOffsetY=2;
  ctx.shadowColor=T.shadow;
  ctx.fillStyle=isRoot?T.nodeRoot:isHit?T.nodeHit:T.node;
  ctx.fill();
  ctx.shadowColor='transparent';
  ctx.lineWidth=isSel?2:1;
  ctx.strokeStyle=isSel||state.hoverId===card.id?T.accent:T.nodeStroke;
  ctx.stroke();
  if(card.anchor_id || (card.color && !['#8c96a0','#8a949e','#eeeeee'].includes(card.color.toLowerCase()))){
    roundRect(ctx,x+1,y+9,3,h-18,1.5);ctx.fillStyle=accent;ctx.fill();
  }
  let cursor=y+(h-(card.anchor_id?21:0)-node.lines.length*LINE_H)/2;
  ctx.textBaseline='middle';
  if(card.anchor_id){
    ctx.font='500 11.5px -apple-system, "PingFang SC",sans-serif';
    ctx.fillStyle=isRoot?T.rootSub:T.textDim;
    ctx.fillText(state.source(card),x+PAD+4,cursor+6,w-48);
    // Four corners echo the PDF selection tool, independently of the annotation colour.
    ctx.save();
    ctx.translate(x+w-18,y+16);
    roundRect(ctx,-9,-8,18,16,4);
    ctx.fillStyle=isRoot?T.rootSub:T.badgeBg;ctx.fill();
    ctx.strokeStyle=T.badgeStroke;ctx.lineWidth=1.5;ctx.lineCap='round';
    ctx.beginPath();
    for(const a of [-1,1])for(const b of [-1,1]){
      ctx.moveTo(a*2,b*4);ctx.lineTo(a*5,b*4);ctx.lineTo(a*5,b);
    }
    ctx.stroke();ctx.restore();
    cursor+=21;
  }
  ctx.fillStyle=isRoot?'white':T.text;
  ctx.textAlign=isRoot?'center':'left';
  ctx.font=card.anchor_id?FONT_BODY:FONT_TITLE;
  node.lines.forEach((line,i)=>ctx.fillText(line,isRoot?x+w/2:x+PAD+4,cursor+i*LINE_H+LINE_H/2,w-2*PAD-8));
  ctx.textAlign='left';
  ctx.textBaseline='top';
  // 展开/折叠按钮：折叠显示「+」，展开显示「−」（都要能点，否则收不起来）
  if (node.hasChildren) {
    ctx.beginPath();
    ctx.arc(x + w + 10, y + h / 2, 8, 0, Math.PI * 2);
    ctx.fillStyle = T.toggleBg;
    ctx.fill();
    ctx.strokeStyle = node.collapsed ? T.nodeStroke : withAlpha(T.accent, 0.55);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = node.collapsed ? T.textDim : T.accent;
    ctx.font = '11px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(node.collapsed ? '+' : '−', x + w + 10, y + h / 2 + 0.5);
    ctx.textAlign = 'left';
  }

  if(isTarget||isSel){
    roundRect(ctx,x-3,y-3,w+6,h+6,9);
    ctx.strokeStyle=withAlpha(T.accent,.24);
    ctx.lineWidth=3;
    ctx.stroke();
  }
  // 1.2 秒呼吸脉冲高亮
  if (state.pulse && state.pulse.cardId === node.id) {
    const t = Math.min(1, Math.max(0, (state.now - state.pulse.startAt) / 1200));
    const k = Math.sin(t * Math.PI);
    if (k > 0.02) {
      roundRect(ctx, x - 3, y - 3, w + 6, h + 6, 12);
      ctx.fillStyle = withAlpha(T.accent, 0.16 * k);
      ctx.fill();
      ctx.strokeStyle = withAlpha(T.accent, 0.75 * k);
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  // 搜索命中描边
  if (isHit) {
    roundRect(ctx, x - 2, y - 2, w + 4, h + 4, 11);
    ctx.strokeStyle = 'rgba(232, 163, 61, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.restore();
}

/** 顶层幽灵层：只画被拖动的半透明卡片 + 磁吸提示 */
export function drawDragLayer(canvas: HTMLCanvasElement, state: SceneState): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const T = currentTheme();
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.clearRect(0, 0, state.width, state.height);
  const drag = state.drag;
  if (!drag) return;

  const { view, layout } = state;
  ctx.save();
  ctx.translate(view.x, view.y);
  ctx.scale(view.scale, view.scale);

  const moving=layout.nodes.get(drag.cardId);
  if(moving)drawNode(ctx,state,{...moving,x:drag.x,y:drag.y},drag.targetId ? .55 : .87,0);
  const progress=Math.min(1,Math.max(0,(state.now-drag.targetAt)/160));
  const pulse=1-(1-progress)**3;
  // 磁吸目标：子节点 = 目标边框高亮；排序 = 强调色插入线
  if (drag.targetId) {
    const target = layout.nodes.get(drag.targetId);
    if (target) {
      if (drag.mode === 'child') {
        roundRect(ctx, target.x - 3, target.y - 3, target.width + 6, target.height + 6, 12);
        ctx.strokeStyle = T.accent;
        ctx.lineWidth = (4-1.5*pulse)/Math.min(1,view.scale);
        ctx.stroke();
        ctx.fillStyle = withAlpha(T.accent, 0.10);
        ctx.fill();
      } else {
        const yLine = drag.mode === 'before' ? target.y - 4 : target.y + target.height + 4;
        ctx.beginPath();
        ctx.moveTo(target.x - 6, yLine);
        ctx.lineTo(target.x + target.width*(.55+.45*pulse) + 6, yLine);
        ctx.strokeStyle = T.accent;
        ctx.lineWidth = Math.max(4,3/view.scale);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(target.x - 6, yLine, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = T.accent;
        ctx.fill();
      }
    }
  }

  // Show the exact action that releasing here will commit, even at low zoom.
  if(drag.targetId){
    const target=layout.nodes.get(drag.targetId);
    if(target){
      const label=drag.mode==='child'?'加入下级':drag.mode==='before'?'插到上方':'插到下方';
      const scale=view.scale;
      ctx.save();
      ctx.scale(1/scale,1/scale);
      const x=(target.x+target.width/2)*scale;
      const y=4*(1-pulse)+(drag.mode==='after'?target.y+target.height:target.y)*scale+(drag.mode==='after'?10:-34);
      roundRect(ctx,x-35,y,70,24,7);
      ctx.fillStyle=T.accent;ctx.fill();
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='white';
      ctx.font='600 12px -apple-system, sans-serif';
      ctx.fillText(label,x,y+12);ctx.restore();
    }
  }
  ctx.restore();
}

/** 小地图：整树缩略 + 当前视口框 */
export function drawMinimap(canvas: HTMLCanvasElement, state: SceneState): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const T = currentTheme();
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = T.minimapBg;
  ctx.fillRect(0, 0, w, h);

  const { layout, view, width, height } = state;
  const pad = 8;
  const scale = Math.min(
    (w - pad * 2) / Math.max(1, layout.width),
    (h - pad * 2) / Math.max(1, layout.height),
  );
  const ox = pad + ((w - pad * 2) - layout.width * scale) / 2 - layout.minX*scale;
  const oy = pad + ((h - pad * 2) - layout.height * scale) / 2 - layout.minY*scale;

  for (const node of layout.nodes.values()) {
    ctx.fillStyle =
      node.id === state.selectedId ? T.accent : node.card.anchor_id ? withAlpha(node.card.color || '#8A949E', 0.85) : T.link;
    ctx.fillRect(ox + node.x * scale, oy + node.y * scale, Math.max(1.5, node.width * scale), Math.max(1.2, node.height * scale));
  }

  // 当前视口
  const vx = ox + (-view.x / view.scale) * scale;
  const vy = oy + (-view.y / view.scale) * scale;
  const vw = (width / view.scale) * scale;
  const vh = (height / view.scale) * scale;
  ctx.strokeStyle = withAlpha(T.accent, 0.85);
  ctx.lineWidth = 1;
  ctx.strokeRect(vx, vy, vw, vh);
  ctx.fillStyle = withAlpha(T.accent, 0.12);
  ctx.fillRect(vx, vy, vw, vh);
}
