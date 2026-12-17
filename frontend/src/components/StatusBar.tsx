import { useEffect } from 'react';
import { useAppStore } from '../store/useAppStore';
import { activeJobs, useLiveStore } from '../store/useLiveStore';
import { useMapStore } from '../store/useMapStore';
import { usePdfStore } from '../store/usePdfStore';
import { Icon } from './Ui';

export default function StatusBar(){
 const {activeCase,toast,setToast,caps,importing}=useAppStore();
 const running=activeJobs(useLiveStore(s=>s.jobs));
 const count=useMapStore(s=>s.cards.length);
 const pending=usePdfStore(s=>s.pending);
 const anchors=usePdfStore(s=>s.anchors.length);
 useEffect(()=>{
   if(!toast)return;
   const timer=setTimeout(()=>setToast(null),toast.kind==='error'?8500:3200);
   return ()=>clearTimeout(timer);
 },[toast,setToast]);
 return <>
  {toast&&<button className={'toast '+toast.kind} role="status" onClick={()=>setToast(null)}>{toast.text}<Icon name="X" size={15}/></button>}
  {(activeCase||running.length>0)&&<footer className="statusbar">
    <Icon name="ShieldCheck" size={14}/>本地存储
    {activeCase&&<><i className="sep"/>{count} 个节点　·　本文档 {anchors} 条摘录</>}
    <div className="grow"/>
    {importing&&<span className="ellipsis">正在导入 {importing.done+1}/{importing.total}　{importing.current}</span>}
    {running.map(job=><span key={job.id} title={job.message}>{job.title} {job.done}/{job.total}</span>)}
    {pending>0&&<span>正在识别 {pending} 条摘录</span>}
    <i className="dot"/>{(caps?.ocr.vision_available||caps?.ocr.rapidocr_available)?'离线 OCR 就绪':'本地服务已连接'}
  </footer>}
 </>
}
