import {useShortcuts} from '../shortcuts';
import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import { useAppStore } from '../store/useAppStore';
import { useReading } from '../store/reading';
import { THEMES, useTheme } from '../store/theme';
import type { CaseSummary } from '../types/case';
import { ReadingArt, Folder, Icon, Logo } from './Ui';

interface Props {
  onImportSmap: () => void;
}

const filters = ['全部项目','最近打开','星标项目'];
function date(ms:number) {
  const d=new Date(ms);
  return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('.');
}

export default function CaseHomeView({ onImportSmap }: Props) {
  const keys=useShortcuts();
  const trash=keys.mac?'废纸篓':'回收站';
  const { cases, caps, config, createCase, refreshCases, openCaseById, openCaseByDir, setToast } = useAppStore();
  const {book,update}=useReading();
  const { theme, setTheme, cycleTheme } = useTheme();
  const [filter,setFilter]=useState(0);
  const [q,setQ]=useState('');
  const [sort,setSort]=useState('更新日期');
  const [grid,setGrid]=useState(()=>localStorage.getItem('caseView')!=='list');
  const [edit,setEdit]=useState<CaseSummary|'new'|null>(null);
  const [menu,setMenu]=useState<{item:CaseSummary;x:number;y:number}|null>(null);
  const [name,setName]=useState('');
  const [dir,setDir]=useState('');
  const [busy,setBusy]=useState(false);
  const [removing,setRemoving]=useState<CaseSummary|null>(null);
  const [removeMode,setRemoveMode]=useState<'record'|'trash'>('record');
  const [confirmed,setConfirmed]=useState(false);
  const [hidden,setHidden]=useState(false);
  const search=useRef<HTMLInputElement>(null);
  const recent=cases.filter(c=>book[c.id]?.opened).sort((a,b)=>book[b.id].opened!-book[a.id].opened!);
  const stars=cases.filter(c=>book[c.id]?.star);
  const groups=[cases,recent,stars];
  const featured=recent[0] || cases[0];
  const history=featured && book[featured.id];
  const last=history?.last && history.pages?.[history.last];
  const items=groups[filter].filter(c=>c.name.toLowerCase().includes(q.trim().toLowerCase()));
  if(filter!==1) items.sort((a,b)=>sort==='项目名称'? a.name.localeCompare(b.name,'zh-Hans-CN',{numeric:true}):
    sort==='文档数量'? b.doc_count-a.doc_count : b.updated_at-a.updated_at);
  const label=(c:CaseSummary)=>hidden?'项目 '+String(cases.indexOf(c)+1).padStart(2,'0'):c.name;
  function newCase() {
    setName('');setDir(caps?.data_root || '');setEdit('new');
  }
  useEffect(()=>{ void refreshCases() },[refreshCases]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing) return;
      if(e.key==='Escape'){
        if(removing && !busy) setRemoving(null);
        else if(menu) setMenu(null);
        else if(edit && !busy) setEdit(null);
        else if(!document.querySelector('.overlay')) setQ('');
      }
      if(document.querySelector('.overlay')||!(e.metaKey||e.ctrlKey)) return;
      if(e.key.toLowerCase()==='f'){e.preventDefault();search.current?.select()}
      if(e.key.toLowerCase()==='n'){e.preventDefault();newCase()}
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });
  async function save(){
    if(!name.trim()||busy||!edit) return;
    setBusy(true);
    try {
      if(edit==='new') await createCase(name.trim(),dir||null);
      else {await api.renameCase(edit.id,name.trim());await refreshCases();setEdit(null)}
    }catch(e){setToast({kind:'error',text:String(e)})}
    finally{setBusy(false)}
  }
  async function remove() {
    if(!removing || busy || (removeMode==='trash'&&!confirmed))return;
    setBusy(true);
    try {
      await api.removeCase(removing,removeMode);
      useReading.getState().forget(removing.id);
      useAppStore.setState(s=>({cases:s.cases.filter(c=>c.id!==removing.id)}));
      setRemoving(null);
      await refreshCases();
      setToast({kind:'success',text:removeMode==='record'?'已移除记录，项目文件仍在原目录':'项目文件已移入系统'+trash});
    }catch(e){setToast({kind:'error',text:e instanceof Error?e.message:'删除失败，请重试'})}
    finally {setBusy(false)}
  }
  const showMenu=(item:CaseSummary,x:number,y:number)=>setMenu({item,x:Math.min(x,innerWidth-168),y:Math.min(y,innerHeight-148)});
  return <div className="library">
    <aside className="library-side">
      <div className="wordmark"><Logo/><span>阅络<small>结构化阅读</small></span></div>
      <button className="btn btn--primary create" onClick={newCase} title={'新建项目 '+keys.create}><Icon name="Plus" size={19}/>新建项目</button>
      <div className="section-label">项目管理</div>
      {filters.map((s,i)=><button key={s} className={'nav-row '+(i===filter?'active':'')} onClick={()=>{setFilter(i);setQ('')}}>
        <Icon name={i===0?'Files':i===1?'Clock3':'Star'} size={18}/>{s}<small>{groups[i].length}</small>
      </button>)}
      <div className="section-label">打开与导入</div>
      <button className="nav-row" onClick={async()=>{const p=await window.yj.pickDirectory();if(p)await openCaseByDir(p)}}><Icon name="FolderOpen" size={18}/>打开项目目录</button>
      <button className="nav-row" onClick={onImportSmap} title="导入 .smap 项目包"><Icon name="FileArchive" size={18}/>导入项目包</button>
      <div className="grow"/>
      <div
        className="theme-row"
        role="button"
        tabIndex={0}
        onClick={cycleTheme}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycleTheme(); } }}
        title="点击切换界面配色（米色 / 青灰 / 青瓷）"
      >
        <Icon name="Palette" size={18}/>
        <span>界面配色</span>
        <span className="theme-dots" onClick={(e) => e.stopPropagation()}>
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={'theme-dot ' + (theme === t.id ? 'is-active' : '')}
              style={{ background: t.swatch, ['--dot-ring' as string]: t.ring }}
              title={`切换为${t.label}主题`}
              aria-label={`切换为${t.label}主题`}
              aria-pressed={theme === t.id}
              onClick={() => setTheme(t.id)}
            />
          ))}
        </span>
      </div>
      <button className="nav-row" onClick={()=>setHidden(!hidden)} title="仅隐藏阅读库中的名称"><Icon name={hidden?'Eye':'EyeOff'}/>{hidden?'显示项目名':'隐藏项目名'}</button>
      <div className="local-info" title={caps?.data_root}><Icon name="ShieldCheck" size={16}/> 本地存储 <small>v{config?.version}</small></div>
    </aside>
    <main className="library-main">
      <div className="library-head">
        <div><h1>阅读库</h1><p>让阅读形成脉络，让笔记回到原文。</p></div>
        <label className="finder"><Icon name="Search"/><input ref={search} value={q} onChange={e=>setQ(e.target.value)} placeholder="搜索项目名称"/>
        {q?<button onClick={()=>setQ('')} title="清空"><Icon name="X" size={15}/></button>:<kbd>{keys.find}</kbd>}</label>
      </div>
      <div className="library-scroll" key={filter}>
        {!filter&&!q&&<div className="feature">
          <ReadingArt/>
          <div className="feature-info">
            <div className="feature-caption"><Icon name={recent.length?'History':'FolderOpen'} size={16}/>{featured?recent.length?'上次打开':'最近更新':'PDF 精读 · 原文溯源'}</div>
            <h2 title={featured?label(featured):''}>{featured?label(featured):'从一篇文献开始'}</h2>
            <div className="feature-meta">{featured?<>{featured.doc_count} 份文档　·　{featured.page_total.toLocaleString()} 页{last?'　·　上次读到第 '+last+' 页':''}</>:'新建项目并导入 PDF，框选原文即可生成导图卡片。'}</div>
            <button className="continue" onClick={()=>featured?void openCaseById(featured.id):newCase()}>{featured?recent.length?'继续阅读':'打开项目':'新建项目'}<Icon name="ArrowRight" size={15}/></button>
          </div>
        </div>}
        <div className="library-tools">
          <h3>{q?'搜索结果':filters[filter]}</h3><span>{items.length}</span>
          <div className="grow"/>
          {filter!==1&&<label className="sort"><Icon name="ArrowDownWideNarrow" size={16}/>{sort}<Icon name="ChevronDown" size={14}/>
            <select value={sort} aria-label="项目排序" onChange={e=>setSort(e.target.value)}>{['更新日期','项目名称','文档数量'].map(s=><option key={s}>{s}</option>)}</select>
          </label>}
          <div className="segments">{[true,false].map(v=><button key={String(v)} className={grid===v?'on':''} onClick={()=>{setGrid(v);localStorage.setItem('caseView',v?'grid':'list')}} title={v?'卡片视图':'列表视图'}><Icon name={v?'LayoutGrid':'List'} size={16}/></button>)}</div>
        </div>
        {!items.length&&!q&&!filter&&<section className="reading-ideas" aria-label="阅读思路">
          <article><Icon name="BookOpenText" size={23}/><h3>论文精读</h3><p>按研究问题、方法和结论分组，比较多篇论文的发现。</p></article>
          <article><Icon name="NotebookPen" size={23}/><h3>文章笔记</h3><p>框选段落，写下自己的理解。点一下卡片就能回到出处。</p></article>
          <article><Icon name="Scale" size={23}/><h3>法律阅卷</h3><p>围绕争议焦点整理证据，随时核对卷宗中的原句和页码。</p></article>
        </section>}
        {!items.length&&!!(q||filter)&&<div className="blank"><Icon name={filter===2?'Star':'FolderSearch'} size={38}/>{q?'没有匹配的项目':filter===2?'点击项目上的星标，即可在这里快速找到它':filter===1?'打开过的项目会显示在这里':'可从左侧打开项目目录或导入项目包'}</div>}
        <div className={grid?'shelf':'shelf rows'}>
          {items.map(c=><article key={c.id} onContextMenu={e=>{e.preventDefault();showMenu(c,e.clientX,e.clientY)}}>
            <button className="case-open" onClick={()=>void openCaseById(c.id)}>
              <Folder tone={cases.indexOf(c)}/>
              <strong title={label(c)}>{label(c)}</strong>
              <span>{c.doc_count} 份文档　·　{c.page_total.toLocaleString()} 页</span>
              <time>{date(filter===1?book[c.id].opened!:c.updated_at)}</time>
            </button>
            <div className="case-actions">
              <button title={book[c.id]?.star?'取消星标':'添加星标'} className={'icon-btn '+(book[c.id]?.star?'gold':'')} onClick={()=>update(c.id,{star:!book[c.id]?.star})}>
                <Icon name="Star" fill={book[c.id]?.star?'currentColor':'none'} size={16}/></button>
              <button className="icon-btn" title="更多操作" onClick={e=>{const r=e.currentTarget.getBoundingClientRect();showMenu(c,r.right-150,r.bottom+4)}}><Icon name="Ellipsis"/></button>
            </div>
          </article>)}
        </div>
      </div>
    </main>
    {menu&&<div className="menu-mask" onClick={()=>setMenu(null)} onContextMenu={e=>{e.preventDefault();setMenu(null)}}>
      <div className="ctx-menu" style={{left:menu.x,top:menu.y}}>
        <button className="ctx-item" onClick={()=>{setEdit(menu.item);setName(menu.item.name)}}>重命名项目<Icon name="PenLine" size={15}/></button>
        <button className="ctx-item" onClick={()=>void window.yj.reveal(menu.item.dir)}>在访达中显示<Icon name="FolderOpen" size={15}/></button>
        <button className="ctx-item ctx-item--danger" onClick={()=>{
          setRemoving(menu.item);setRemoveMode('record');setConfirmed(false);
        }}>删除项目<Icon name="Trash2" size={15}/></button>
      </div>
    </div>}
    {removing&&<div className="overlay" onClick={()=>!busy&&setRemoving(null)}>
      <section className="modal modal--narrow remove-case" role="dialog" aria-modal="true" aria-label="删除项目" onClick={e=>e.stopPropagation()}>
        <header className="modal-head"><h2>删除项目</h2>
          <button className="icon-btn" disabled={busy} onClick={()=>setRemoving(null)}><Icon name="X"/></button>
        </header>
        <div className="modal-body">
          <strong className="case-to-remove">{label(removing)}</strong>
          <p className="hint">{removing.doc_count} 份文档 · {removing.page_total.toLocaleString()} 页</p>
          <label className="remove-choice">
            <input type="radio" autoFocus name="remove" checked={removeMode==='record'} disabled={busy}
              onChange={()=>{setRemoveMode('record');setConfirmed(false)}}/>
            <span>仅删除软件记录<small>保留项目目录、文档、导图和标注。以后可用「打开项目目录」重新加入。</small></span>
          </label>
          <label className="remove-choice files">
            <input type="radio" name="remove" checked={removeMode==='trash'} disabled={busy} onChange={()=>setRemoveMode('trash')}/>
            <span>一并删除项目文件<small>将本项目保存的 PDF、导图、标注和缓存移入系统{trash}。不会删除外部原始 PDF 或同目录其他文件。{!keys.mac&&"回收站仅支持本地固定磁盘。"}</small></span>
          </label>
          <p className="remove-path">{hidden?'项目名与路径已隐藏':removing.dir}</p>
          {removeMode==='trash'&&<label className="delete-check"><input type="checkbox" disabled={busy}
            checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>确认将本项目文件移入{trash}</label>}
        </div>
        <footer className="modal-foot">
          <button className="btn" disabled={busy} onClick={()=>setRemoving(null)}>取消</button>
          <button className={'btn '+(removeMode==='trash'?'remove-files':'btn--primary')}
            disabled={busy||(removeMode==='trash'&&!confirmed)} onClick={()=>void remove()}>
            {busy?'正在处理…':removeMode==='trash'?'移入'+trash:'仅删除记录'}
          </button>
        </footer>
      </section>
    </div>}
    {edit&&<div className="overlay" onClick={()=>!busy&&setEdit(null)}>
      <div className="modal modal--narrow" role="dialog" aria-modal="true" onClick={e=>e.stopPropagation()}>
        <header className="modal-head"><h2>{edit==='new'?'新建项目':'重命名项目'}</h2><button className="icon-btn" disabled={busy} onClick={()=>setEdit(null)}><Icon name="X"/></button></header>
        <div className="modal-body">
          <label className="field"><span>项目名称</span><input autoFocus onFocus={e=>e.target.select()} placeholder="例如，城市更新文献综述" className="input" value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)void save()}}/></label>
          {edit==='new'?<div className="field"><span>存放目录</span><div className="path-row">
            <input className="input" readOnly value={dir} title={dir}/><button className="btn" onClick={async()=>{const p=await window.yj.pickDirectory();if(p)setDir(p)}}>选择目录</button>
          </div></div>:<p className="hint">仅修改阅读库名称。原目录和已整理的导图保持不变。</p>}
        </div>
        <footer className="modal-foot"><button className="btn" disabled={busy} onClick={()=>setEdit(null)}>取消</button>
          <button className="btn btn--primary" disabled={!name.trim()||busy} onClick={()=>void save()}>{busy?'正在保存…':edit==='new'?'创建并打开':'保存'}</button></footer>
      </div>
    </div>}
  </div>
}
