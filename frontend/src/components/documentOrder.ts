// A gap is numbered by the row below it. The final gap is after the last row.
export function insertionGap(rows:readonly {top:number;height:number}[],from:number,y:number){
  const slot=rows.findIndex((row,i)=>y<row.top+row.height*(i < from ? 0.58 : 0.42));
  return slot<0?rows.length:slot;
}

export function moveDocuments(all:string[],visible:string[],source:string,gap:number):string[]{
  const index=visible.indexOf(source);
  if(index<0||gap<0||gap>visible.length||index===gap||index+1===gap)return all;
  const moved=visible.slice();
  moved.splice(index,1);
  moved.splice(gap>index?gap-1:gap,0,source);
  // When filtered, only rearrange the visible slots. Hidden documents stay put.
  const slots=new Set(visible);
  let next=0;
  return all.map(id=>slots.has(id)?moved[next++]:id);
}
