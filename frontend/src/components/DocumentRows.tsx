import {useCallback,useEffect,useRef,useState,type PointerEvent as RowEvent} from 'react';
import {useAppStore} from '../store/useAppStore';
import type {DocumentMeta} from '../types/case';
import {Icon} from './Ui';
import {insertionGap,moveDocuments} from './documentOrder';

type Gesture={
  pointer:number; source:string; label:string; row:HTMLButtonElement; list:HTMLElement;
  startX:number; startY:number; x:number; y:number; dragging:boolean; frame:number;
};
type Indicator={source:string;label:string;gap:number;left:number;top:number;width:number};

function locate(g:Gesture) {
  const area=g.list.getBoundingClientRect();
  const inside=g.x>=area.left&&g.x<=area.right&&g.y>=area.top&&g.y<=area.bottom;
  if(!inside)return {gap:-1,speed:0,area};
  const rows=Array.from(g.list.querySelectorAll<HTMLElement>('[data-document]'));
  const from=rows.indexOf(g.row);
  const gap=insertionGap(rows.map(r=>r.getBoundingClientRect()),from,g.y);
  const edge=42;
  const speed=g.y<area.top+edge?-Math.ceil((area.top+edge-g.y)/4)
    :g.y>area.bottom-edge?Math.ceil((g.y-area.bottom+edge)/4):0;
  return {gap:from<0||gap===from||gap===from+1?-1:gap,speed,area};
}

export default function DocumentRows({docs,pages}:{docs:DocumentMeta[];pages?:Record<string,number>}) {
  const {documents,selectedMd5,selectDocument,reorderDocuments,sortingDocuments,importing}=useAppStore();
  const enabled=docs.length>1&&!sortingDocuments&&!importing;
  const gesture=useRef<Gesture|null>(null);
  const suppressClick=useRef(false);
  const [indicator,setIndicator]=useState<Indicator|null>(null);
  const visible=docs.map(d=>d.md5);
  const signature=visible.join(',');
  const cancel=useCallback(()=>{
    const g=gesture.current;
    if(!g)return;
    gesture.current=null;
    cancelAnimationFrame(g.frame);
    if(g.row.hasPointerCapture(g.pointer))g.row.releasePointerCapture(g.pointer);
    setIndicator(null);
  },[]);
  useEffect(()=>{
    function escape(e:KeyboardEvent){
      if(e.key==='Escape'&&gesture.current){e.preventDefault();e.stopPropagation();cancel()}
    }
    // 拖到最后一行下方、行距或列表外，也必须收到松手事件。
    window.addEventListener('pointermove',move,true);
    window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',cancel,true);
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',cancel);
    return ()=>{
      window.removeEventListener('pointermove',move,true);
      window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',cancel,true);
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',cancel);
      cancel();
    };
  },[cancel,signature,enabled,documents]);

  function down(e:RowEvent<HTMLButtonElement>,doc:DocumentMeta){
    if(!e.isPrimary||e.button!==0)return;
    cancel();
    suppressClick.current=false;
    if(!enabled)return;
    const row=e.currentTarget;
    row.setPointerCapture(e.pointerId);
    gesture.current={row,list:row.parentElement!,pointer:e.pointerId,source:doc.md5,label:doc.display_name,
      x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,frame:0,dragging:false};
  }

  function draw(g:Gesture){
    if(gesture.current!==g)return;
    const {area,gap,speed}=locate(g);
    const width=Math.max(120,area.width-30);
    setIndicator({source:g.source,label:g.label,gap,width,left:area.left+15,
      top:Math.min(area.bottom-40,Math.max(area.top+3,g.y+(g.y>area.bottom-60?-46:14)))});
    if(speed){
      const last=g.list.scrollTop;
      g.list.scrollTop+=speed;
      if(last!==g.list.scrollTop)g.frame=requestAnimationFrame(()=>draw(g));
    }
  }
  function move(e:PointerEvent){
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    if((e.buttons&2)!==0){cancel();return}
    g.x=e.clientX;g.y=e.clientY;
    if(!g.dragging&&Math.hypot(g.x-g.startX,g.y-g.startY)<5)return;
    g.dragging=true;
    suppressClick.current=true;
    cancelAnimationFrame(g.frame);
    draw(g);
  }
  function up(e:PointerEvent){
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    g.x=e.clientX;g.y=e.clientY;
    if(Math.hypot(g.x-g.startX,g.y-g.startY)>=5)g.dragging=true;
    suppressClick.current=g.dragging;
    const gap=g.dragging&&e.button===0?locate(g).gap:-1;
    cancel();
    if(enabled&&gap>=0){
      void reorderDocuments(moveDocuments(documents.map(d=>d.md5),visible,g.source,gap));
    }
  }

  return <>
    {docs.map((doc,i)=>{
      const here=indicator?.source===doc.md5;
      const before=indicator?.gap===i,after=i===docs.length-1&&indicator?.gap===docs.length;
      const hint=documents.length===docs.length?'拖动调整文档顺序':'拖动调整搜索结果的顺序，其他文档位置不变';
      return <button type="button" key={doc.md5} data-document={doc.md5} draggable={false}
        className={['doc-item','document-row',selectedMd5===doc.md5?'active':'',enabled?'can-move':'',
          here?'moving':'',before?'insert-before':'',after?'insert-after':''].join(' ')}
        title={doc.display_name+(enabled?' · '+hint:'')}
        onPointerDown={e=>down(e,doc)}
        onLostPointerCapture={cancel} onContextMenu={e=>{if(gesture.current){e.preventDefault();cancel()}}}
        onClick={e=>{if(e.detail&&suppressClick.current){suppressClick.current=false;e.preventDefault();return}selectDocument(doc.md5)}}>
        <Icon name={doc.has_password?'LockKeyhole':'FileText'} size={18}/>
        <div><strong>{doc.display_name}</strong><small>{doc.page_count} 页 · {doc.has_text_layer?'文字版':'扫描件'}{pages?.[doc.md5]?' · 第 '+pages[doc.md5]+' 页':''}</small></div>
        {enabled&&<span className="doc-grip" aria-hidden="true"><Icon name="GripVertical" size={15}/></span>}
      </button>
    })}
    {indicator&&<div aria-hidden="true" className="doc-moving-preview"
      style={{top:indicator.top,left:indicator.left,width:indicator.width}}>
      <Icon name="GripVertical" size={15}/><span className="ellipsis">{indicator.label}</span>
    </div>}
  </>;
}
