export type Point={x:number;y:number};
export type Box={left:number;top:number;width:number;height:number};
export const handles=['nw','n','ne','e','se','s','sw','w'] as const;
export type Handle=typeof handles[number];

export function box(x1:number,y1:number,x2:number,y2:number):Box{
  return {left:Math.min(x1,x2),top:Math.min(y1,y2),width:Math.abs(x1-x2),height:Math.abs(y1-y2)};
}
export function changeBox(start:Point,end:Point,w:number,h:number,side?:Handle,b?:Box):Box{
  if(!side||!b)return box(start.x,start.y,end.x,end.y);
  let {left,top}=b;
  let right=left+b.width,bottom=top+b.height;
  const dx=end.x-start.x,dy=end.y-start.y;
  // Offsets are relative to the grab point, including clicks on a handle's outer edge.
  if(side.includes('w'))left=Math.max(0,Math.min(left+dx,right-6));
  if(side.includes('e'))right=Math.min(w,Math.max(right+dx,left+6));
  if(side.includes('n'))top=Math.max(0,Math.min(top+dy,bottom-6));
  if(side.includes('s'))bottom=Math.min(h,Math.max(bottom+dy,top+6));
  return box(left,top,right,bottom);
}
export function rightClick(event:{buttons:number;button:number}) {
  return event.button===2 || (event.buttons&2)!==0;
}
