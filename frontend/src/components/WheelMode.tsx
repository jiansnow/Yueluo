import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { bindWheel, type WheelActions } from '../wheel';

type Props={zoom:boolean;toggle:()=>void;pane:'map'|'pdf'};

export function useWheelMode(pane:Props['pane'], target:RefObject<HTMLElement>,
    scope:string|null|undefined, actions:Omit<WheelActions,'change'>):Props{
  const key='wheel.mode.'+pane;
  const [zoom,setZoom]=useState(()=>localStorage.getItem(key)==='zoom');
  const current=useRef({zoom,actions});
  current.current={zoom,actions};
  const control=useRef<ReturnType<typeof bindWheel>>();
  useLayoutEffect(()=>{
    const el=target.current;
    if(!el)return;
    const handler=bindWheel(el,current.current.zoom,{
      zoom:(x,y,k)=>current.current.actions.zoom(x,y,k),
      pan:pane==='map'?(x,y)=>current.current.actions.pan?.(x,y):undefined,
      fit:pane==='map'?()=>current.current.actions.fit?.():undefined,
      change:value=>{
        setZoom(value);
        localStorage.setItem(key,value?'zoom':'scroll');
      },
    });
    control.current=handler;
    return ()=>{handler.dispose();control.current=undefined};
  },[target,pane,key,scope]);
  return {zoom,pane,toggle:()=>control.current?.toggle()};
}

export default function WheelMode({zoom,pane,toggle}:Props){
  const label=zoom?'缩放':'滚动';
  const hint=(pane==='map'?'导图':'PDF')+'滚轮'+label+' · 单击鼠标中键或此按钮切换'+(pane==='map'?'，双击中键居中':'');
  return <button type="button" className={'wheel-mode'+(zoom?' on':'')} title={hint}
      aria-label={hint} aria-pressed={zoom} onClick={toggle}>
    <svg aria-hidden="true" viewBox="0 0 24 20" width="21" height="18" fill="none"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1.75" y="1.75" width="11.5" height="16.5" rx="5.6"/>
      <path d="M7.5 5v3"/>
      <path d={zoom?'M16 6h6m-3-3v6m-3 6h6':'M16 7l3-3 3 3m-6 6 3 3 3-3'}/>
    </svg>
    <span aria-live="polite">{label}</span>
  </button>;
}
