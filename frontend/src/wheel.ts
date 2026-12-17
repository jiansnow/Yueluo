import { doubleMiddle, MIDDLE_INTERVAL } from './mindmap/layout';

export interface WheelActions {
  zoom: (x:number, y:number, factor:number) => void;
  pan?: (dx:number, dy:number) => void;
  fit?: () => void;
  change: (zoom:boolean) => void;
}

export function zoomFactor(delta:number) {
  return Math.exp(-Math.max(-180,Math.min(180,delta)) * .0018);
}

// A pending single click commits before the next wheel event, so even the
// first notch after pressing the wheel uses the requested mode.
export function bindWheel(el:HTMLElement, initial:boolean, actions:WheelActions){
  let zoom=initial;
  let first:{x:number;y:number;time:number}|null=null;
  let timer:number|undefined;
  function cancel(){
    window.clearTimeout(timer);
    timer=undefined;
    first=null;
  }
  function toggle(){
    cancel();
    zoom=!zoom;
    actions.change(zoom);
  }
  function press(e:PointerEvent){
    if(e.button!==1){
      if(first)toggle();
      return;
    }
    e.preventDefault();
    if(!actions.fit){toggle();return}
    const now={x:e.clientX,y:e.clientY,time:e.timeStamp};
    if(doubleMiddle(first,now)){
      cancel();
      actions.fit();
      return;
    }
    if(first)toggle();
    first=now;
    timer=window.setTimeout(toggle,MIDDLE_INTERVAL+1);
  }
  function preventMiddle(e:MouseEvent){
    if(e.button===1)e.preventDefault();
  }
  function wheel(e:WheelEvent){
    if(!e.deltaX&&!e.deltaY)return;
    if(first)toggle();
    const unit=e.deltaMode===1?16:e.deltaMode===2?el.clientHeight:1;
    if((zoom||e.ctrlKey||e.metaKey)&&e.deltaY){
      e.preventDefault();
      const box=el.getBoundingClientRect();
      actions.zoom(e.clientX-box.left,e.clientY-box.top,zoomFactor(e.deltaY*unit));
    }else if(actions.pan){
      e.preventDefault();
      actions.pan(e.deltaX*unit,e.deltaY*unit);
    }
    // The PDF pane keeps native scrolling, including inertial trackpad input.
  }
  el.addEventListener('pointerdown',press,true);
  el.addEventListener('mousedown',preventMiddle,true);
  el.addEventListener('auxclick',preventMiddle,true);
  el.addEventListener('wheel',wheel,{passive:false});
  return {toggle, dispose(){
    cancel();
    el.removeEventListener('pointerdown',press,true);
    el.removeEventListener('mousedown',preventMiddle,true);
    el.removeEventListener('auxclick',preventMiddle,true);
    el.removeEventListener('wheel',wheel);
  }};
}

export function pageAt(offsets:number[],y:number){
  let low=0,high=offsets.length;
  while(low+1<high){
    const mid=(low+high)>>1;
    if(offsets[mid]<=y)low=mid;
    else high=mid;
  }
  return low;
}
