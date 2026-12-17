import {useShortcuts} from '../../shortcuts';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { usePdfStore } from '../../store/usePdfStore';
import { useReading } from '../../store/reading';
import { MARKS } from '../../types/anchor';
import {Icon} from '../Ui';

interface Props {
  wheelButton: React.ReactNode;
  onJumpPage:(page:number)=>void;
  onOpenA4:()=>void;
  color:string;
  setColor:(v:string)=>void;
}

export default function PdfToolbar({wheelButton,onJumpPage:jump,onOpenA4,color,setColor}:Props) {
  const keys=useShortcuts();
  const {documents,selectedMd5,selectDocument,activeCase}=useAppStore();
  const doc=documents.find(d=>d.md5===selectedMd5);
  const {page,pageCount,scale,fitWidth,tool,zoomBy,setScale,setFitWidth,setTool}=usePdfStore();
  const [input,setInput]=useState<string|null>(null);
  const {book,mark}=useReading();
  const marked=doc&&book[activeCase?.id??'']?.marks?.[doc.md5]?.includes(page);
  const box=!doc?.has_text_layer||tool==='rect';
  if(!doc)return <div className="pane-title"><Icon name="BookOpen"/>文档阅读</div>;
  return <>
    <div className="pane-title">
      <Icon name="FileText"/>
      <label className="doc-select" title={doc.display_name}><strong className="ellipsis">{doc.display_name}</strong><Icon name="ChevronDown" size={14}/>
        <select value={doc.md5} onChange={e=>selectDocument(e.target.value)} aria-label="切换文档">{documents.map(d=><option key={d.md5} value={d.md5}>{d.display_name}</option>)}</select>
      </label>
      <div className="grow"/>
      {wheelButton}
      <button className={'tool '+(!box?'on':'')} title={doc.has_text_layer?'划选文字后选择摘录类型':'扫描件请使用框选'} disabled={!doc.has_text_layer} onClick={()=>setTool('select')}><Icon name="TextSelect" size={15}/>划词</button>
      <button className={'tool '+(box?'on':'')} onClick={()=>setTool('rect')} title={'框选 '+keys.box+' · 拖动中右键取消 · 按住 Shift 创建同级摘录'}><Icon name="SquareDashedMousePointer" size={15}/>框选</button>
      {box&&<label className="type-select" title="框选摘录类型"><i style={{background:color}}/><select aria-label="框选标注颜色" value={color} onChange={e=>setColor(e.target.value)}>
        {MARKS.map(mark=><option key={mark.value} value={mark.value}>{mark.label}</option>)}
      </select></label>}
    </div>
    <div className="toolstrip">
      <button className="icon-btn" onClick={()=>jump(page-1)} disabled={page<=1} title="上一页"><Icon name="ChevronUp"/></button>
      <input className="page-input" aria-label="跳转到页码" value={input??page}
        onFocus={e=>e.target.select()} onChange={e=>setInput(e.target.value.replace(/\D/g,''))}
        onKeyDown={e=>{if(e.key==='Enter'){if(input)jump(Number(input));e.currentTarget.blur()}if(e.key==='Escape')e.currentTarget.blur()}}
        onBlur={()=>setInput(null)}/>
      <span>/ {pageCount||doc.page_count}</span>
      <button className="icon-btn" onClick={()=>jump(page+1)} disabled={page>=pageCount} title="下一页"><Icon name="ChevronDown"/></button>
      <button className={'icon-btn '+(marked?'gold':'')} disabled={!pageCount} title={marked?'移除书签':'添加书签'} onClick={()=>mark(activeCase?.id??'',doc.md5,page)}><Icon name="Bookmark" size={16} fill={marked?'currentColor':'none'}/></button>
      <div className="grow"/>
      <button className="icon-btn" title="缩小" onClick={()=>zoomBy(1/1.15)}><Icon name="Minus" size={15}/></button>
      <button className="percent" title="恢复 100%" onClick={()=>setScale(1)}>{Math.round(scale*100)}%</button>
      <button className="icon-btn" title="放大" onClick={()=>zoomBy(1.15)}><Icon name="Plus" size={15}/></button>
      <button className={'tool '+(fitWidth?'on':'')} onClick={()=>setFitWidth(true)}>适宽</button>
      <i className="sep"/><button className="tool" title="统一为 A4 纸张大小" disabled={!pageCount} onClick={onOpenA4}>统一 A4</button>
    </div>
  </>
}
