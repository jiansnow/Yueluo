import type { MindCard, MindNodeLayout } from '../types/mindmap';

export const NODE_W = 224;
export const NODE_H = 82;
export const COL_GAP = 54;
export const ROW_GAP = 16;
export const PAD = 12;
export const FONT_TITLE = '600 14px -apple-system, "PingFang SC", "Helvetica Neue", sans-serif';
export const FONT_BODY = '14px -apple-system, "PingFang SC", "Helvetica Neue", sans-serif';
export const LINE_H = 21;

let measureCtx: CanvasRenderingContext2D | null = null;
function ctx(): CanvasRenderingContext2D {
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  return measureCtx as CanvasRenderingContext2D;
}

const wrapCache = new Map<string, string[]>();

/** 按像素宽折行（中文按字符断，英文尽量按词断），带缓存 */
export function wrapText(text: string, maxWidth: number, font: string): string[] {
  const key = `${maxWidth}|${font}|${text}`;
  const hit = wrapCache.get(key);
  if (hit) return hit;

  const c = ctx();
  c.font = font;
  const out: string[] = [];
  for (const paragraph of (text || '').split('\n')) {
    if (!paragraph) {
      out.push('');
      continue;
    }
    let line = '';
    const tokens = (paragraph.match(/[A-Za-z0-9 _.,;:'"()\-–%/]+|[\s\S]/g) ?? []).flatMap(t=>t.length>10&&c.measureText(t).width>maxWidth?Array.from(t):[t]);
    for (const token of tokens) {
      const next = line + token;
      if (line && c.measureText(next).width > maxWidth) {
        out.push(line.trimEnd());
        line = token.trimStart();
      } else {
        line = next;
      }
    }
    if (line.trim()) out.push(line.trimEnd());
  }
  if (out.length === 0) out.push('');
  // 只留前 8 行，超出的用省略号（卡片是提示，不是全文阅读器）
  const clipped = out.slice(0, 8);
  if (out.length > 8) clipped[7] = `${clipped[7].slice(0, Math.max(1, clipped[7].length - 1))}…`;
  if (wrapCache.size > 4000) wrapCache.clear();
  wrapCache.set(key, clipped);
  return clipped;
}

export function cardText(card: MindCard): string {
  const content = (card.content || '').trim();
  if (content) return content;
  const quote = card.anchor?.quote?.trim();
  return quote || '（空节点）';
}

export function nodeMetrics(card: MindCard): { w: number; h: number; lines: string[] } {
  const text=cardText(card);
  const font=card.anchor_id?FONT_BODY:FONT_TITLE;
  const cap=card.anchor_id?2:3;
  const raw=wrapText(text,NODE_W-2*PAD-10,font);
  const lines=raw.slice(0,cap);
  if(raw.length>cap)lines[cap-1]=lines[cap-1].slice(0,-1)+'…';
  return {w:NODE_W,h:NODE_H,lines};
}

export interface LayoutNode extends MindNodeLayout {
  card: MindCard;
  parentId: string | null;
  hasChildren: boolean;
  collapsed: boolean;
  lines: string[];
}

export interface LinkGeom {
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface LayoutResult {
  nodes: Map<string, LayoutNode>;
  order: string[];
  links: LinkGeom[];
  width: number;
  height: number;
  minX: number;
  minY: number;
  rootId: string | null;
}

interface LayoutOpts {
  /** 折叠动画期间临时保留其子节点（父 id 集合） */
  forceVisible?: Set<string>;
}

export function groupCards(cards: MindCard[]) {
  const kids = new Map<string | null, MindCard[]>();
  for (const c of cards) {
    const list = kids.get(c.parent_id) ?? [];
    list.push(c);
    kids.set(c.parent_id, list);
  }
  for (const list of kids.values()) list.sort((a, b) => a.sort_index - b.sort_index);

  return kids;
}

export function computeLayout(cards: MindCard[], opts: LayoutOpts = {}): LayoutResult {
  const kids = groupCards(cards);
  const topCards = kids.get(null) ?? [];
  const roots = topCards.filter(c=>c.float_origin==null);
  const floating = topCards.filter(c=>c.float_origin!=null);
  // A detached branch occupies its old slot until the user moves it.
  // A slot has no children, links or hit area. It can never create a cycle.
  const slots = new Map<MindCard,number>();
  const nodes = new Map<string, LayoutNode>();
  const order: string[] = [];
  const links: LinkGeom[] = [];

  let maxX = 0;

  const visibleKids = (card: MindCard): MindCard[] => {
    const list = kids.get(card.id) ?? [];
    if (!list.length) return [];
    if (card.is_expanded || opts.forceVisible?.has(card.id)) return list;
    return [];
  };

  // Allocate the taller of parent and descendants, keeping neighbouring branches disjoint.
  const heights=new Map<string,number>();
  const dimensions=new Map<string,ReturnType<typeof nodeMetrics>>();
  function measure(c:MindCard):number{
    const gap=slots.get(c);
    if(gap!=null){heights.set(c.id,gap);return gap}
    const m=nodeMetrics(c);dimensions.set(c.id,m);
    const children=visibleKids(c);
    const total=children.reduce((n,ch)=>n+measure(ch),0)+Math.max(0,children.length-1)*ROW_GAP;
    const h=Math.max(m.h,total);heights.set(c.id,h);return h;
  }
  function place(card:MindCard,depth:number,x:number,top:number){
    if(slots.has(card))return;
    const m=dimensions.get(card.id)!;
    const children=visibleKids(card);
    const height=heights.get(card.id)!;
    const y=top+(height-m.h)/2;
    const hasChildren=!!kids.get(card.id)?.some(c=>!slots.has(c));
    nodes.set(card.id,{id:card.id,card,parentId:card.parent_id,x,y,width:m.w,height:m.h,
      depth,hasChildren,collapsed:hasChildren&&!card.is_expanded&&!opts.forceVisible?.has(card.id),lines:m.lines});
    order.push(card.id);
    maxX=Math.max(maxX,x+m.w);
    const total=children.reduce((v,k)=>v+heights.get(k.id)!+ROW_GAP,-ROW_GAP);
    let cursor=top+(height-total)/2;
    for (const k of children){place(k,depth+1,x+m.w+COL_GAP,cursor);cursor+=heights.get(k.id)!+ROW_GAP}
  }
  // 导入的项目可能有多个独立分支。每个顶层节点都保留，不创建虚拟根节点。
  for(const c of floating)measure(c);
  for(const c of floating){
    if(!c.float_origin)continue;
    const slot={...c,id:'slot:'+c.id};
    slots.set(slot,heights.get(c.id)!);
    const siblings=kids.get(c.float_origin)??[];
    siblings.push(slot);
    kids.set(c.float_origin,siblings.sort((a,b)=>a.sort_index-b.sort_index));
  }
  let top = 0;
  for (const branch of roots) {
    const height = measure(branch);
    place(branch, 0, 0, top);
    top += height + 2 * ROW_GAP;
  }

  for(const c of floating){
    const h=measure(c);
    place(c,1,c.custom_dx,c.custom_dy-(h-dimensions.get(c.id)!.h)/2);
  }

  // 连线：父右中 → 子左中，缓出贝塞尔
  for (const node of nodes.values()) {
    if (!node.parentId) continue;
    const parent = nodes.get(node.parentId);
    if (!parent) continue;
    links.push({
      fromId: parent.id,
      toId: node.id,
      x1: parent.x + parent.width,
      y1: parent.y + parent.height / 2,
      x2: node.x,
      y2: node.y + node.height / 2,
    });
  }

  let minX=0,minY=0,maxY=0;
  for (const n of nodes.values()) {
    minX=Math.min(minX,n.x);minY=Math.min(minY,n.y);
    maxY = Math.max(maxY, n.y + n.height);
  }


  return {
    nodes,
    order,
    links,
    minX,minY,
    width: maxX-minX+40,
    height: maxY-minY+40,
    rootId: roots[0]?.id ?? null,
  };
}

/** 连线路径：两段三次贝塞尔，横向缓出 */
export function linkBezier(link: LinkGeom): [number, number, number, number, number, number] {
  const dx = Math.max(36, (link.x2 - link.x1) * 0.45);
  return [link.x1 + dx, link.y1, link.x2 - dx, link.y2, link.x2, link.y2];
}

/** 取某节点的祖先链（不含自己），由近及远 */
export function ancestorChain(cards: Map<string, MindCard>, id: string): string[] {
  const out: string[] = [];
  let cur = cards.get(id);
  let guard = 0;
  while (cur?.parent_id && guard++ < 200) {
    out.push(cur.parent_id);
    cur = cards.get(cur.parent_id);
  }
  return out;
}

/** 子树 id 集合（含自己） */
export function subtreeIds(cards: MindCard[], id: string): Set<string> {
  const kids = new Map<string | null, string[]>();
  for (const c of cards) {
    const list = kids.get(c.parent_id) ?? [];
    list.push(c.id);
    kids.set(c.parent_id, list);
  }
  const out = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop() as string;
    for (const child of kids.get(cur) ?? []) {
      if (out.has(child)) continue;
      out.add(child);
      stack.push(child);
    }
  }
  return out;
}

/** 根据实际卡片边界居中，避开底部浮动工具条，左右和上下各自对称。 */
export function fitCards(nodes: Iterable<LayoutNode>, width: number, height: number) {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const n of nodes) {
    left=Math.min(left,n.x); right=Math.max(right,n.x+n.width);
    top=Math.min(top,n.y); bottom=Math.max(bottom,n.y+n.height);
  }
  if (!Number.isFinite(left) || width<1 || height<1) return null;
  const padX=Math.min(24,width*.1), padY=Math.min(61,height*.16);
  const scale=Math.min(2.6,(width-2*padX)/(right-left),(height-2*padY)/(bottom-top));
  return {scale, x:(width-(left+right)*scale)/2, y:(height-(top+bottom)*scale)/2};
}

type Press = {x:number; y:number; time:number};
export const MIDDLE_INTERVAL=450;
export function doubleMiddle(previous:Press|null, current:Press):boolean {
  return !!previous && current.time-previous.time>=0 && current.time-previous.time<=MIDDLE_INTERVAL
    && Math.hypot(current.x-previous.x,current.y-previous.y)<=7;
}

/** 根据完整树计算折叠菜单层级。主卡片记为第 1 级。 */
export function mapLevels(cards: MindCard[]):number[] {
  const children=groupCards(cards);
  const counts:number[]=[];
  let row=(children.get(null)??[]).filter(c=>c.float_origin==null);
  while(row.length && counts.length<cards.length){
    counts.push((counts.at(-1)??0)+row.length);
    row=row.flatMap(c=>children.get(c.id)??[]);
  }
  return counts;
}

/** Preview and release share the same target. Gaps use the moving card's centre. */
export function dropTarget(layout:LayoutResult, drag:{
  id:string;ghostIds:Set<string>;offsetX:number;offsetY:number;w:number;h:number
}, wx:number,wy:number):{node:LayoutNode;zone:'child'|'before'|'after'}|null {
  const source=layout.nodes.get(drag.id);
  if(!source)return null;
  const cx=wx-drag.offsetX+drag.w/2, cy=wy-drag.offsetY+drag.h/2;
  let near:LayoutNode|undefined, distance=Infinity;
  let top=Infinity,bottom=-Infinity;
  for(const n of layout.nodes.values()){
    if(drag.ghostIds.has(n.id))continue;
    const same=n.parentId===source.parentId && source.card.float_origin==null && n.card.float_origin==null;
    if(wx>=n.x&&wx<=n.x+n.width&&wy>=n.y&&wy<=n.y+n.height){
      // An off-centre grab should not turn a card hovering above its peer into a child.
      const ratio=((same?cy:wy)-n.y)/n.height;
      if(!n.parentId&&!same)return {node:n,zone:'child'};
      const edge=same?0.35:0.23;
      return {node:n,zone:ratio<edge?'before':ratio>1-edge?'after':'child'};
    }
    if(!same||cx<n.x-COL_GAP/2||cx>n.x+n.width+COL_GAP/2)continue;
    top=Math.min(top,n.y);
    bottom=Math.max(bottom,n.y+n.height);
    const dy=Math.abs(cy-n.y-n.height/2);
    if(dy<distance){near=n;distance=dy}
  }
  if(!near||cy<top-90||cy>bottom+90)return null;
  if(wx>=source.x&&wx<=source.x+source.width&&wy>=source.y&&wy<=source.y+source.height)return null;
  return {node:near,zone:cy<near.y+near.height/2?'before':'after'};
}

/** Classify contact in world coordinates, independently of the grab point. */
export function contactTarget(layout:LayoutResult, drag:Parameters<typeof dropTarget>[1],
    wx:number, wy:number):ReturnType<typeof dropTarget>{
  const source=layout.nodes.get(drag.id);
  if(!source)return null;
  const x=wx-drag.offsetX,y=wy-drag.offsetY;
  let best:ReturnType<typeof dropTarget>=null, score=-Infinity;
  for(const n of layout.nodes.values()){
    if(n.id===drag.id||drag.ghostIds.has(n.id))continue;
    const overlapX=Math.min(x+drag.w,n.x+n.width)-Math.max(x,n.x);
    const overlapY=Math.min(y+drag.h,n.y+n.height)-Math.max(y,n.y);
    if(overlapX<0||overlapY<0||(overlapX===0&&overlapY===0))continue;
    const alongX=overlapX/Math.min(n.width,drag.w);
    const alongY=overlapY/Math.min(n.height,drag.h);
    const dy=(y+drag.h/2)-(n.y+n.height/2);
    // A broad top/bottom edge inserts a sibling. A side or central hit attaches a child.
    const vertical=alongX>alongY && Math.abs(dy)>.5;
    if(vertical && !n.parentId && (n.card.float_origin!=null || source.parentId || source.card.float_origin!=null)){
      // Floating and main cards have no sibling list. A side hit still accepts a child.
      continue;
    }
    const strength=alongX*alongY + .001*(alongX+alongY);
    if(strength<=score)continue;
    score=strength;
    best={node:n,zone:vertical?(dy<0?'before':'after'):'child'};
  }
  return best;
}
