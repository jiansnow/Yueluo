import {useShortcuts} from '../shortcuts';
import {useEffect,useRef,useState} from 'react';
import {useCardEditor} from '../store/cardEditor';
import {useMapStore} from '../store/useMapStore';
import {usePdfStore} from '../store/usePdfStore';
import {useAppStore} from '../store/useAppStore';
import {api} from '../services/api';
import {ANCHOR_COLORS,MARKS,findMark} from '../types/anchor';
import {Icon} from './Ui';

export default function CardEditor({caseId}:{caseId:string}) {
  const target=useCardEditor(s=>s.target);
  useEffect(()=>()=>useCardEditor.getState().close(),[caseId]);
  if(!target||target.caseId!==caseId)return null;
  return <Editor key={target.cardId || target.anchor?.id} {...target}/>;
}

type Target=NonNullable<ReturnType<typeof useCardEditor.getState>['target']>;
function Editor({cardId,anchor,caseId}:Target) {
  const keys=useShortcuts();
  const card=useMapStore(s=>s.cards.find(c=>c.id===cardId));
  const anchorId=card?.anchor_id || anchor?.id;
  const md5=card?.anchor?.md5 || anchor?.doc_md5;
  const page=card?.anchor?.page || anchor?.page;
  const doc=useAppStore(s=>s.documents.find(d=>d.md5===md5));
  const resizing=usePdfStore(s=>s.resizing.includes(anchorId||''));
  const source=card?.content ?? anchor?.card_content ?? anchor?.quote_text ?? '';
  const originalColor=card?.color || anchor?.color || ANCHOR_COLORS.neutral;
  // Untouched fields follow the first background OCR. User drafts always take priority.
  const [draft,setDraft]=useState<string>();
  const [mark,setMark]=useState<string>();
  const color=mark ?? originalColor;
  const [preview,setPreview]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState<'save'|'ocr'|null>(null);
  const [failed,setFailed]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const close=useCardEditor(s=>s.close);
  const linked=!!(md5&&anchorId);
  const image=linked&&!resizing?api.anchorCropUrlSync(md5,anchorId)+'&v='+encodeURIComponent(card?.anchor?.crop || anchor?.crop_image || 'source'):'';
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    input.current?.focus({preventScroll:true});
    if(input.current?.value==='新节点')input.current.select();
    return ()=>el.close();
  },[]);
  async function recognize(){
    if(!md5||!anchorId||busy||resizing)return;
    setBusy('ocr');setError('');setPreview('');
    try {
      const result=await api.recognizeAnchor(md5,anchorId);
      if(result.text)setPreview(result.text);
      else setError('未识别到文字，可调整选框后再试。原内容已保留。');
    } catch(e){setError('识别失败，原内容已保留。'+String(e))}
    finally{setBusy(current=>current==='ocr'?null:current)}
  }
  async function save(){
    if(busy==='save'||resizing||useMapStore.getState().caseId!==caseId)return;
    setBusy('save');setError('');
    try {
      const changed=draft!==undefined&&draft!==source;
      const tint=mark&&mark!==originalColor?{color:mark}:{};
      if(cardId)await useMapStore.getState().editCard(cardId,{...tint,...(changed?{content:draft}:{})});
      else if(anchor&&(changed||mark)){
        await api.updateAnchor(anchor.doc_md5,anchor.id,{...tint,...(changed?{quote_text:draft}:{})});
        await usePdfStore.getState().refreshAnchors();
        await useMapStore.getState().refresh();
      }
      if(dialog.current?.open)close();
    } catch(e){setError('保存失败。'+String(e))}
    finally{setBusy(null)}
  }
  return <dialog ref={dialog} className="overlay editor-backdrop" aria-labelledby="editor-title"
    onCancel={e=>{e.preventDefault();void save()}}
    onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();void save();return}
      if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void save()}
    }}>
    <section className="modal card-editor">
      <header className="modal-head">
        <h2 id="editor-title">编辑卡片</h2>
        {linked&&<span className="ellipsis" title={doc?.display_name}>{doc?.display_name}　·　第 {page} 页</span>}
        <button className="icon-btn" disabled={busy==='save'} title="放弃修改并关闭" onClick={close}><Icon name="X"/></button>
      </header>
      <div className="editor-scroll">
        {linked&&<>
          <div className="editor-row"><strong>原文截图</strong>
            <button className="btn btn--sm" disabled={!!busy||resizing} onClick={recognize}>{busy==='ocr'?'识别中…':'识别'}</button>
          </div>
          <div className="excerpt-image">{resizing?'正在更新截图…':image===failed?'未能读取截图，请检查原文档。':
            <img src={image} alt="框选原文" onError={()=>setFailed(image)}/>}</div>
          {preview&&<div className="ocr-preview"><div className="editor-row"><strong>OCR 识别结果</strong>
            <button className="btn btn--sm" onClick={()=>{setDraft(preview);setPreview('');input.current?.focus()}}>使用识别结果</button></div>
            <p>{preview}</p></div>}
        </>}
        <label htmlFor="note-body" className="editor-row"><strong>卡片内容</strong></label>
        <textarea id="note-body" ref={input} value={draft??source} placeholder="输入卡片内容…" spellCheck={false}
          disabled={busy==='save'} onChange={e=>setDraft(e.target.value)}/>
        <div className="editor-colors"><strong>标注颜色</strong>
          {MARKS.map(({label:name,value})=><button key={value} className="btn" disabled={busy==='save'}
            aria-pressed={value===findMark(color)?.value} onClick={()=>setMark(value)}>
            <i style={{background:value}}/>{name}</button>)}
        </div>
        {error&&<div role="alert">{error}</div>}
      </div>
      <footer className="modal-foot"><span>Esc 或 {keys.save} 保存并关闭</span>
        <button className="btn" disabled={busy==='save'} onClick={close}>取消</button>
        <button className="btn btn--primary" disabled={!!busy||resizing} onClick={save}>{busy==='save'?'正在保存…':'保存'}</button>
      </footer>
    </section>
  </dialog>
}
