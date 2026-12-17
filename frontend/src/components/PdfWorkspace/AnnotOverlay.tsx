import {useCardEditor} from '../../store/cardEditor';
import {usePdfStore} from '../../store/usePdfStore';
import {box,changeBox,handles,rightClick,type Box,type Handle,type Point} from './rectangle';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageViewport } from 'pdfjs-dist';
import type { AnchorRecord } from '../../types/anchor';

export interface PdfRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Props {
  viewport: PageViewport | null;
  anchors: AnchorRecord[];
  selectedId: string | null;
  /** true = 拖拽即拉框；false = 让文字层优先选中（扫描件仍会传 true） */
  rectMode: boolean;
  /** 全文搜索命中行：黄色脉冲框，只显示不落库 */
  highlight?: { page: number; rect: number[] | null; at: number } | null;
  onCreateRect: (rect: PdfRect, shiftKey: boolean) => void;
  onAnchorClick: (id: string) => void;
}
type Drag={
  pointer:number; start:Point; side?:Handle; anchor?:AnchorRecord; original?:Box;
};

export default function AnnotOverlay({viewport,anchors,selectedId,rectMode,highlight,onCreateRect,onAnchorClick}:Props) {
  const layer=useRef<HTMLDivElement>(null);
  const current=useRef<Drag|null>(null);
  const [draft,setDraft]=useState<Box|null>(null);
  const resizing=usePdfStore(s=>s.resizing);

  const cancel=useCallback(()=>{
    const d=current.current;
    if(!d)return;
    current.current=null;
    setDraft(null);
    if(layer.current?.hasPointerCapture(d.pointer))layer.current.releasePointerCapture(d.pointer);
  },[]);
  useEffect(()=>{
    // A second mouse button pressed with the first still down emits mousedown,
    // while pointerdown only fires for the first one.
    function secondary(e:MouseEvent) {
      if(current.current&&(rightClick(e)||e.type==='contextmenu')){
        e.preventDefault();e.stopPropagation();cancel();
      }
    }
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&current.current){e.preventDefault();cancel()}}
    window.addEventListener('blur',cancel);
    window.addEventListener('mousedown',secondary,true);
    window.addEventListener('contextmenu',secondary,true);
    window.addEventListener('keydown',escape,true);
    return ()=>{
      window.removeEventListener('blur',cancel);
      window.removeEventListener('mousedown',secondary,true);
      window.removeEventListener('contextmenu',secondary,true);
      window.removeEventListener('keydown',escape,true);
      cancel();
    }
  },[cancel,viewport,rectMode]);

  if(!viewport)return null;
  const vp=viewport;
  function bounds(a:AnchorRecord){
    const [x1,y1,x2,y2]=vp.convertToViewportRectangle([a.rect_x1,a.rect_y1,a.rect_x2,a.rect_y2]);
    return box(x1,y1,x2,y2);
  }
  function point(e:React.PointerEvent<HTMLDivElement>){
    const r=e.currentTarget.getBoundingClientRect();
    return {x:Math.max(0,Math.min(vp.width,(e.clientX-r.left)*vp.width/r.width)),
            y:Math.max(0,Math.min(vp.height,(e.clientY-r.top)*vp.height/r.height))};
  }
  function down(e:React.PointerEvent<HTMLDivElement>){
    if(e.button!==0||!e.isPrimary||current.current)return;
    const el=e.target as HTMLElement;
    const side=el.dataset.handle as Handle|undefined;
    const id=el.closest<HTMLElement>('[data-anchor-id]')?.dataset.anchorId;
    if(id?!side||resizing.includes(id):!rectMode)return;
    const anchor=id?anchors.find(a=>a.id===id):undefined;
    if(id&&!anchor)return;
    e.preventDefault();e.stopPropagation();
    const start=point(e);
    const original=anchor?bounds(anchor):undefined;
    current.current={pointer:e.pointerId,start,side,anchor,original};
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(original||box(start.x,start.y,start.x,start.y));
  }
  function move(e:React.PointerEvent<HTMLDivElement>){
    const d=current.current;
    if(!d||e.pointerId!==d.pointer)return;
    // Some macOS input devices report buttons=0 throughout a captured drag.
    // End on up, lost capture, cancel or blur, and abort on the secondary button.
    if(rightClick(e)){cancel();return}
    setDraft(changeBox(d.start,point(e),vp.width,vp.height,d.side,d.original));
  }
  function up(e:React.PointerEvent<HTMLDivElement>){
    const d=current.current;
    if(!d||d.pointer!==e.pointerId)return;
    cancel();
    if(e.button!==0||rightClick(e))return;
    const r=changeBox(d.start,point(e),vp.width,vp.height,d.side,d.original);
    if(r.width<6||r.height<6)return;
    if(d.original&&Math.abs(d.original.width-r.width)+Math.abs(d.original.height-r.height)<1)return;
    const [a,b]=vp.convertToPdfPoint(r.left,r.top);
    const [c,f]=vp.convertToPdfPoint(r.left+r.width,r.top+r.height);
    const rect={x1:Math.min(a,c),x2:Math.max(a,c),y1:Math.min(b,f),y2:Math.max(b,f)};
    if(d.anchor)void usePdfStore.getState().resizeAnchor(d.anchor,rect);
    else onCreateRect(rect,e.shiftKey);
  }

  return <div ref={layer} className={'annot-layer '+(rectMode?'is-drawing':'')}
    onPointerDown={down} onPointerMove={move} onPointerUp={up}
    onLostPointerCapture={cancel} onPointerCancel={cancel}
    onContextMenu={e=>{if(rectMode||current.current||(e.target as Element).closest('.annot-box')){
      e.preventDefault();e.stopPropagation();cancel()
    }}}>
    {anchors.map(a=>{
      const active=a.id===selectedId;
      const changing=current.current?.anchor?.id===a.id;
      const r=changing&&draft?draft:bounds(a);
      const pending=resizing.includes(a.id);
      return <button key={a.id} type="button" data-anchor-id={a.id}
        className={'annot-box'+(active?' is-selected':'')+(pending?' is-saving':'')}
        style={{...r,backgroundColor:a.color+'26',borderColor:changing || active ||
          /^#(8A949E|8C96A0|EEEEEE)$/i.test(a.color) ? undefined : a.color}}
        onClick={e=>{e.stopPropagation();if(!(e.target as HTMLElement).dataset.handle)onAnchorClick(a.id)}}
        onDoubleClick={e=>{e.stopPropagation();if(!(e.target as HTMLElement).dataset.handle)useCardEditor.getState().openAnchor(a)}}
        title={pending?'正在更新截图…':'双击编辑卡片 · 单击后拖动控制点调整大小'}>
        {active&&!pending&&handles.map(side=>{
          if((r.width<36&&side.length===1&&'ns'.includes(side))||(r.height<36&&side.length===1&&'we'.includes(side)))return null;
          return <span key={side} className="annot-handle" data-handle={side} title="拖动调整大小 · 右键取消"
            style={{left:side.includes('w')?0:side.includes('e')?'100%':'50%',
              top:side.includes('n')?0:side.includes('s')?'100%':'50%',cursor:side+'-resize'}}/>
        })}
      </button>
    })}
    {highlight?.rect&&(()=>{
      const [x,y,x2,y2]=vp.convertToViewportRectangle(highlight.rect);
      const r=box(x,y,x2,y2);
      return <div key={highlight.at} className="annot-hit" style={{...r,width:Math.max(4,r.width),height:Math.max(4,r.height)}} title="搜索命中"/>
    })()}
    {draft&&!current.current?.anchor&&<div className="annot-draft" style={draft}/>}
  </div>;
}
