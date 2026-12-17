import { useAppStore } from '../store/useAppStore';
import { usePdfStore } from '../store/usePdfStore';
import { usePane } from '../store/reading';

type Destination = {md5:string; page:number; anchor?:string; box?:number[]|null};
let release:(()=>void)|undefined;
export function navigate({md5,page,anchor,box}:Destination){
  const app=useAppStore.getState();
  if(!app.documents.some(d=>d.md5===md5)){
    app.setToast({kind:'info',text:'未找到对应原文，请先导入 PDF'});return;
  }
  release?.();
  usePane.getState().revealPdf();
  if(app.selectedMd5!==md5)app.selectDocument(md5);
  // Wait for this exact file. Older, slower requests must not move a newer document.
  const stop=()=>{offPdf();offApp();release=undefined};
  const go=()=>{
    const state=usePdfStore.getState();
    if(useAppStore.getState().selectedMd5!==md5||useAppStore.getState().activeCase?.id!==app.activeCase?.id){stop();return}
    if(state.md5!==md5||!state.pageCount)return;
    stop();
    if(anchor)state.jumpToAnchor(anchor,page);
    else state.focusSearchHit(page,box??null);
  };
  const offPdf=usePdfStore.subscribe(go);
  const offApp=useAppStore.subscribe(go);
  release=stop;
  go();
}
