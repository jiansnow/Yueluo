import {useShortcuts} from '../../shortcuts';
import {useEffect,useRef,useState} from 'react';
import { Icon } from '../Ui';

type DragMode='contact'|'cursor';
type Line='elbow'|'curve';

function LineIcon({style}:{style:Line}) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <path d={style==='curve'?'M2 4C14 4 6 16 18 16':'M2 4H10V16H18'}/>
    <circle cx="2" cy="4" r="1"/><circle cx="18" cy="16" r="1"/>
  </svg>
}

export default function MapOptions({levels,busy,collapse,style,onStyle,dragMode,onDragMode}:{
  dragMode:DragMode;onDragMode:(mode:DragMode)=>void;
  levels:number[];busy:boolean;collapse:(level:number)=>void;style:Line;onStyle:(value:Line)=>void;
}) {
  const keys=useShortcuts();
  const [popup,setPopup]=useState<'levels'|'line'|'drag'|null>(null);
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!popup)return;
    const outside=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setPopup(null)};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();setPopup(null)}};
    window.addEventListener('pointerdown',outside,true);
    window.addEventListener('keydown',escape,true);
    return ()=>{window.removeEventListener('pointerdown',outside,true);window.removeEventListener('keydown',escape,true)};
  },[popup]);
  function fold(n:number){setPopup(null);collapse(n)}
  return <div className="map-options" ref={ref}>
    <button className="collapse-all" disabled={busy||levels.length<2} title="全部折叠至第 1 级" onClick={()=>fold(1)}>折叠</button>
    <button className="choose-depth" disabled={busy||levels.length<2} title="选择折叠层级" aria-expanded={popup==='levels'}
      onClick={()=>setPopup(popup==='levels'?null:'levels')}><Icon name="ChevronUp" size={14}/></button>
    <button className="icon-btn" title="连线样式" aria-expanded={popup==='line'}
      onClick={()=>setPopup(popup==='line'?null:'line')}><LineIcon style={style}/></button>
    <button className="collapse-all" title="拖拽方式" aria-expanded={popup==='drag'}
      onClick={()=>setPopup(popup==='drag'?null:'drag')}>拖拽</button>
    {popup==='drag'&&<div className="map-options-menu">
      <strong>拖拽时按什么定位</strong>
      {(['contact','cursor'] as const).map(key=><button key={key} className={key===dragMode?'chosen':''}
        onClick={()=>{onDragMode(key);setPopup(null)}}>
        <span>{key==='contact'?'卡片接触':'光标位置'}</span>{key===dragMode&&<Icon name="Check" size={14}/>}
      </button>)}
      <strong>{dragMode==='contact'?'碰侧边放到下级，碰上下边排同级。':'把光标移到目标卡片中间或边缘。'}<br/>独立卡片按住 {keys.alt} 拖动可忽略吸附。</strong>
    </div>}
    {popup==='levels'&&<div className="map-options-menu">
      <strong>显示到哪一级</strong>
      {levels.map((count,i)=><button key={i} onClick={()=>fold(i+1)}>
        <span>第 {i+1} 级{i===0?' · 主卡片':i===levels.length-1?' · 全部展开':''}</span>
        <small>{count} 张</small></button>)}
    </div>}
    {popup==='line'&&<div className="map-options-menu lines">
      <strong>连线样式</strong>
      {(['elbow','curve'] as const).map(key=><button key={key} className={key===style?'chosen':''} onClick={()=>{onStyle(key);setPopup(null)}}>
        <LineIcon style={key}/><span>{key==='curve'?'曲线':'直角线'}</span>{key===style&&<Icon name="Check" size={14}/>}
      </button>)}
    </div>}
  </div>
}
