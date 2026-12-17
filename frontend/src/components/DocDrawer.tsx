import DocumentRows from './DocumentRows';
import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useReading } from '../store/reading';
import { useMapStore } from '../store/useMapStore';
import { navigate } from '../services/navigate';
import { Icon } from './Ui';
import CaseOutline from './CaseOutline';
import { MARKS, findMark } from '../types/anchor';

interface Props {collapsed:boolean;onToggle:()=>void}
const tags=['全部',...MARKS.map(mark=>mark.label)];
const colors=['',...MARKS.map(mark=>mark.value)];
function tagOf(value:string){
  const mark=findMark(value);
  return mark ? MARKS.indexOf(mark)+1 : -1;
}
export default function DocDrawer({collapsed,onToggle}:Props) {
  const {documents,selectedMd5,activeCase,importing,setToast}=useAppStore();
  const cards=useMapStore(s=>s.cards);
  const {book,mark}=useReading();
  const history=book[activeCase?.id??''];
  const [tab,setTab]=useState(0);
  const [q,setQ]=useState('');
  const [tag,setTag]=useState(0);
  const match=(s:string)=>s.toLowerCase().includes(q.trim().toLowerCase());
  const docs=documents.filter(d=>match(d.display_name));
  const entries=useMemo(()=>{
    const order=new Map(documents.map((d,i)=>[d.md5,i]));
    return cards.filter(c=>c.anchor?.md5&&c.anchor_id)
      .map(c=>({card:c,anchor:c.anchor!,idx:order.get(c.anchor!.md5)??-1}))
      .sort((a,b)=>a.idx-b.idx||a.anchor.page-b.anchor.page||a.card.created_at-b.card.created_at)
  },[cards,documents]);
  const notes=entries.filter(({card:c,anchor:a,idx})=>(!tag||tagOf(c.color)===tag)&&match([c.content,a.quote,documents[idx]?.display_name].join(' ')));
  const marks=docs.flatMap(doc=>(history?.marks?.[doc.md5]||[]).map(page=>({doc,page})));
  useEffect(()=>{if(tab===0&&!collapsed) {
    const item=document.querySelector<HTMLElement>('.doc-item.active');
    const list=item?.parentElement;
    if(item&&list){
      const box=item.getBoundingClientRect(), frame=list.getBoundingClientRect();
      if(box.top<frame.top||box.bottom>frame.bottom)list.scrollTop+=box.top-frame.top-8;
    }
  }},[selectedMd5,tab,collapsed]);
  const copy=async()=>{
    const lines=notes.map(({card,anchor,idx},i)=>{
      const k=tagOf(card.color);
      const note=card.content?.trim()||'';
      const original=anchor.quote?.trim();
      return [(i+1)+'. '+(tags[k]||'摘录')+' ｜ '+(documents[idx]?.display_name||'原文未关联')+' · 第 '+anchor.page+' 页',original||'（图片摘录）',note&&note!==original?'笔记：'+note:''].filter(Boolean).join('\n');
    });
    try{await navigator.clipboard.writeText(lines.join('\n\n'));setToast({kind:'success',text:'已复制 '+notes.length+' 条摘录及出处'})}
    catch{setToast({kind:'error',text:'复制失败，请检查剪贴板权限'})}
  };
  const tabs=['文档','摘录','书签','大纲'];
  const toolbar=<button className="icon-btn" title={collapsed?'展开侧栏':'收起侧栏'} onClick={onToggle}><Icon name={collapsed?'PanelLeftOpen':'PanelLeftClose'} size={17}/></button>;
  return <aside className={'drawer '+(collapsed?'rail':'')}>
    {collapsed?toolbar:<div className="drawer-top">{tabs.map((t,i)=><button key={t} className={tab===i?'chosen':''} onClick={()=>{setTab(i);setQ('')}}>{t}</button>)}{toolbar}</div>}
    {collapsed?tabs.map((t,i)=><button title={t} key={t} className="icon-btn" onClick={()=>{setTab(i);setQ('');onToggle()}}><Icon name={i===0?'Files':i===1?'Quote':i===2?'Bookmark':'ListTree'}/></button>):<>
      <label className="finder"><Icon name="Search" size={15}/><input placeholder={tab===3?'搜索全部导图节点':tab===1?'搜索摘录或文档名':'搜索文档名称'} value={q} onChange={e=>setQ(e.target.value)}/>{q&&<button onClick={()=>setQ('')}><Icon name="X" size={14}/></button>}</label>
      {tab===3?<CaseOutline query={q}/>:<>
      {tab===1&&<div className="tag-filters">{tags.map((t,i)=><button key={t} aria-pressed={i===tag} className={i===tag?'chosen':''} onClick={()=>setTag(i)}>{i>0&&<i style={{background:colors[i]}}/>}{t}</button>)}</div>}
      <div className="drawer-list">
        {tab===0&&<DocumentRows docs={docs} pages={history?.pages}/>}
        {tab===1&&notes.map(({card,anchor,idx})=><button className="doc-item note" key={card.id} title={anchor.quote||card.content} onClick={()=>{
          navigate({md5:anchor.md5,page:anchor.page,anchor:card.anchor_id!});useMapStore.getState().focusByAnchor(card.anchor_id!)
        }}><div style={{borderLeftColor:card.color}}><strong>{card.content||anchor.quote||'图片摘录'}</strong><small className="ellipsis">{idx<0?'未关联':documents[idx].display_name}</small><small>第 {anchor.page} 页</small></div></button>)}
        {tab===2&&marks.map(({doc,page})=><div key={doc.md5+':'+page} className="bookmark-row">
          <button className="doc-item" onClick={()=>navigate({md5:doc.md5,page})}><div><strong>{doc.display_name}</strong><small>第 {page} 页</small></div></button>
          <button className="icon-btn gold" title="移除书签" onClick={()=>mark(activeCase?.id??'',doc.md5,page)}><Icon name="Bookmark" fill="currentColor" size={15}/></button>
        </div>)}
        {![docs,notes,marks][tab].length&&<div className="blank"><Icon name={tab===0?'Files':tab===1?'Quote':'Bookmark'} size={27}/>{q?'没有匹配的结果':tab===0?'拖入 PDF 或点击导入文档':tab===1?tag?'暂无此类摘录':'在原文上框选或划词即可摘录':'点击页码旁的书签，标记待复核的页面'}</div>}
      </div>
      <footer>{tab===1?<button className="btn btn--block" disabled={!notes.length} onClick={()=>void copy()}><Icon name="Copy" size={15}/>复制摘录及出处 ({notes.length})</button>:
        importing?'正在导入 '+(importing.done+1)+' / '+importing.total:tab===0?docs.length+' 份文档　·　'+docs.reduce((n,d)=>n+d.page_count,0).toLocaleString()+' 页':marks.length+' 个书签'}</footer>
      </>}
    </>}
  </aside>
}
