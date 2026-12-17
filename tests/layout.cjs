// Run with node tests/layout.cjs. The deterministic text measurement avoids OS font dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../frontend/src/mindmap/layout.ts'), 'utf8');
const js = ts.transpileModule(source, {compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}});
const layout = {};
const document = {createElement: () => ({getContext: () => ({measureText: s => ({width: s.length*14})})})};
new Function('exports','document',js.outputText)(layout, document);
function card(id, parent_id, sort_index) {
  return {id, parent_id, sort_index, is_expanded:1, content: '节点 '+id+'。'.repeat(sort_index%85)};
}
const roots = Array.from({length:209}, (_,i) => card('r'+i, null, i));
const children = Array.from({length:520}, (_,i) => card('c'+i, 'r'+i%209, i));
const cards = [...roots,...children].reverse();
const full = layout.computeLayout(cards);
assert.equal(full.nodes.size, 729);
assert.equal(full.rootId, 'r0');
assert.equal(full.links.length, 520);
assert.deepEqual(full.order.slice(0,5), ['r0','c0','c209','c418','r1']);
let bottom = -Infinity;
for (const root of roots) {
  const group = [root,...children.filter(c => c.parent_id === root.id)].map(c => full.nodes.get(c.id));
  assert.ok(Math.min(...group.map(n => n.y)) > bottom);
  bottom = Math.max(...group.map(n => n.y+n.height));
}
roots[0].is_expanded = 0;
const folded = layout.computeLayout(cards);
assert.equal(folded.nodes.size, 726);
assert.ok(folded.nodes.has('r208') && folded.nodes.has('c208') && !folded.nodes.has('c0'));
assert.equal(layout.computeLayout(cards, {forceVisible:new Set(['r0'])}).nodes.size,729);
assert.equal(layout.computeLayout([roots[3]]).nodes.size, 1);
assert.equal(layout.computeLayout([]).rootId,null);
console.log('PASS 209 branches, 729 nodes, sorting, separation, collapse, animation, single and empty tree');
const fitted = layout.fitCards(full.nodes.values(), 470, 610);
assert.ok(fitted.scale < 0.25);
for (const node of full.nodes.values()) {
  assert.ok(node.x*fitted.scale + fitted.x >= 0 && (node.x+node.width)*fitted.scale + fitted.x <= 470);
  assert.ok(node.y*fitted.scale + fitted.y >= 0 && (node.y+node.height)*fitted.scale + fitted.y <= 610);
}
assert.ok(Math.abs((full.width-40)*fitted.scale+2*fitted.x-470)<.01);
assert.ok(Math.abs((full.height-40)*fitted.scale+2*fitted.y-610)<.01);
const press = {time:100,x:80,y:100};
assert.equal(layout.doubleMiddle(press,{time:421,x:82,y:98}),true);
assert.equal(layout.doubleMiddle(press,{time:620,x:82,y:98}),false);
assert.equal(layout.doubleMiddle(press,{time:323,x:80,y:120}),false);
assert.equal(layout.fitCards([],800,600),null);
console.log('PASS double middle click tolerance, small scales, centering and bounds');


assert.deepEqual(layout.mapLevels(cards),[209,729]);
const one = layout.computeLayout([{...roots[0],anchor:{crop:'example.jpg'},anchor_id:'a'}]);
assert.equal(one.nodes.get('r0').height,full.nodes.get('r0').height);
assert.equal(full.nodes.get('r0').width,full.nodes.get('c209').width);
const view = layout.fitCards(folded.nodes.values(),600,740);
assert.equal(folded.nodes.size,726);
assert.equal(roots[0].is_expanded,0);
assert.ok(view.scale>fitted.scale);
assert.deepEqual(layout.mapLevels([card('a',null,0),card('b','a',1),card('c','b',2)]),[1,2,3]);
console.log('PASS visible-only fit, rectangle sizing, root level=1, hidden descendants unchanged');

const geometry=fs.readFileSync(path.resolve(__dirname, '../frontend/src/components/PdfWorkspace/rectangle.ts'),'utf8');
const rect={};
new Function('exports',ts.transpileModule(geometry,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(rect);
const original=rect.box(130,90,30,40);
const start={x:50,y:50};
assert.deepEqual(rect.changeBox(start,{x:10,y:20},300,300),rect.box(10,20,50,50));
for(const side of rect.handles) {
  const result=rect.changeBox(start,{x:55,y:56},300,300,side,original);
  assert.equal(result.left,side.includes('w')?35:30);
  assert.equal(result.top,side.includes('n')?46:40);
  assert.equal(result.left+result.width,side.includes('e')?135:130);
  assert.equal(result.top+result.height,side.includes('s')?96:90);
}
assert.deepEqual(rect.changeBox(start,{x:1000,y:800},300,250,'se',original),rect.box(30,40,300,250));
assert.deepEqual(rect.changeBox(start,{x:1000,y:800},300,250,'nw',original),rect.box(124,84,130,90));
assert.ok(rect.rightClick({button:2,buttons:3}));
assert.ok(rect.rightClick({button:-1,buttons:3}));
assert.ok(!rect.rightClick({button:0,buttons:1}));
console.log('PASS draw, eight resize handles, page limits, right-click chord');

// Feed the real overlay handlers pointer sequences with and without a button mask.
// Capture permits a move with buttons=0 on macOS. Only pointerup commits.
const tsx=fs.readFileSync(path.resolve(__dirname,'../frontend/src/components/PdfWorkspace/AnnotOverlay.tsx'),'utf8');
const component=ts.transpileModule(tsx,{compilerOptions:{module:ts.ModuleKind.CommonJS,
  target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const hooks={useRef:current=>({current}),useEffect:run=>run(),useCallback:fn=>fn,useState:x=>[x,()=>{}]};
const jsx=(_,props)=>props;
const listeners={};
const overlay={};
const resized=[],added=[];
const usePdfStore=selector=>selector({resizing:[]});
usePdfStore.getState=()=>({resizeAnchor:(_,r)=>resized.push(r)});
new Function('exports','require','window',component)(overlay,id=>({
  'react':hooks,'react/jsx-runtime':{jsx,jsxs:jsx},'./rectangle':rect,'../../store/usePdfStore':{usePdfStore}
})[id],{addEventListener:(name,fn)=>{listeners[name]=fn}});
const anchor={id:'id',rect_x1:20,rect_y1:40,rect_x2:120,rect_y2:60};
const handlers=overlay.default({viewport:{width:300,height:400,convertToViewportRectangle:r=>r,
  convertToPdfPoint:(x,y)=>[x,400-y]},anchors:[anchor],selectedId:'id',rectMode:true,onCreateRect:r=>added.push(r)});
const evt=(clientX,clientY,side,button=0,buttons=0)=>({
  pointerId:1,clientX,clientY,isPrimary:true,button,buttons,
  preventDefault(){},stopPropagation(){},target:{dataset:{handle:side},closest:()=>side?{dataset:{anchorId:'id'}}:null},
  currentTarget:{setPointerCapture(){},getBoundingClientRect:()=>({width:300,height:400,left:0,top:0})}
});
handlers.onPointerDown(evt(50,90));
handlers.onPointerMove(evt(200,140,undefined,-1,0));
handlers.onPointerUp(evt(200,140));
assert.deepEqual(added,[{x1:50,y1:260,x2:200,y2:310}]);
for(const side of [undefined,'se']){
  for(const method of ['mousedown','contextmenu','move','blur','capture','escape']) {
    handlers.onPointerDown(evt(120,60,side,0,1));
    handlers.onPointerMove(evt(170,104,side,-1,1));
    if(method==='capture')handlers.onLostPointerCapture();
    else if(method==='move')handlers.onPointerMove(evt(170,104,side,-1,3));
    else if(method==='escape')listeners.keydown({...evt(0,0),key:'Escape'});
    else listeners[method]({...evt(170,105,side,2,3),type:method});
    handlers.onPointerUp(evt(170,105,side));
    assert.equal(added.length,1);
    assert.equal(resized.length,0);
  }
}
handlers.onPointerDown(evt(120,60,'se'));
handlers.onPointerMove(evt(180,115,'se',-1));
handlers.onPointerUp(evt(180,115,'se'));
assert.deepEqual(resized,[{x1:20,y1:285,x2:180,y2:360}]);
console.log('PASS overlay draw/resize, macOS pointer without button mask and cancellation before mouseup');

const sorter = {};
const sortText = fs.readFileSync(path.resolve(__dirname,'../frontend/src/components/documentOrder.ts'),'utf8');
new Function('exports',ts.transpileModule(sortText,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(sorter);
const order0=['a','b','c','d','e'];
const subset=['a','c','e'];
assert.deepEqual(sorter.moveDocuments(order0,order0,'a',5),['b','c','d','e','a']);
assert.deepEqual(sorter.moveDocuments(order0,order0,'e',0),['e','a','b','c','d']);
assert.deepEqual(sorter.moveDocuments(order0,subset,'e',0),['e','b','a','d','c']);
assert.deepEqual(sorter.moveDocuments(order0,subset,'a',3),['c','b','e','d','a']);
assert.equal(sorter.moveDocuments(order0,subset,'c',2),order0);
assert.equal(sorter.moveDocuments(order0,subset,'c',-1),order0);
const rows=[{top:10,height:80},{top:95,height:60},{top:160,height:80}];
assert.equal(sorter.insertionGap(rows,0,125),2);
assert.equal(sorter.insertionGap(rows,2,125),1);
assert.equal(sorter.insertionGap(rows,1,8),0);
assert.equal(sorter.insertionGap(rows,0,283),3);
console.log('PASS document drag targets, move both directions, no-op, filtered positions');

{
  const tree=layout.computeLayout([card('root',null,1),card('one','root',1),card('two','root',2),card('three','root',3),card('kid','three',4)]);
  const target=tree.nodes.get('one'),source=tree.nodes.get('three');
  const drag={id:'three',ghostIds:new Set(['three','kid']),offsetX:source.width/2,offsetY:source.height/2,w:source.width,h:source.height};
  const hit=(y,x=target.x+target.width/2)=>layout.dropTarget(tree,drag,x,y);
  assert.equal(hit(target.y-52,target.x-14).zone,'before');
  assert.equal(hit(target.y+target.height*.3).zone,'before');
  assert.equal(hit(target.y+target.height*.5).zone,'child');
  assert.equal(hit(target.y+target.height+4).zone,'after');
  assert.equal(layout.dropTarget(tree,{...drag,offsetY:drag.h-3},target.x+80,target.y+target.height/2).zone,'before');
  assert.equal(hit(target.y-300),null);
  const kid=tree.nodes.get('kid');
  assert.equal(hit(kid.y+12,kid.x+12),null);
  console.log('PASS broad sibling insertion, inter-card gap, child centre, cycle protection');
}

{
  const rows=[card('top',null,1),card('a','top',1),card('b','top',2),card('d','top',3),card('k','b',1)];
  const before=layout.computeLayout(rows);
  const old=before.nodes.get('b');
  const drag={id:'a',ghostIds:new Set(['a']),offsetX:1,offsetY:9,w:old.width,h:old.height};
  const isolated={nodes:new Map([[old.id,old],["a",before.nodes.get("a")]])};
  const where=(dx,dy)=>layout.contactTarget(isolated,drag,old.x+dx+drag.offsetX,old.y+dy+drag.offsetY);
  assert.equal(where(-old.width,0).zone,'child');
  assert.equal(where(old.width,0).zone,'child');
  assert.equal(where(old.width+1,0),null);
  assert.equal(where(0,-old.height).zone,'before');
  assert.equal(where(0,old.height).zone,'after');
  assert.equal(where(-20,60).zone,'after');
  assert.equal(where(-180,2).zone,'child');
  drag.offsetX=222;drag.offsetY=79;
  assert.equal(where(-old.width,0).zone,'child');
  drag.ghostIds.add('b');
  assert.equal(where(0,0),null);
  Object.assign(rows[2],{parent_id:null,custom_dx:old.x,custom_dy:old.y,float_origin:'top'});
  const loose=layout.computeLayout(rows);
  assert.equal(loose.rootId,'top');
  for(const [key,node] of before.nodes){
    const n=loose.nodes.get(key);
    assert.deepEqual([n.x,n.y],[node.x,node.y]);
  }
  assert.equal(loose.links.length,before.links.length-1);
  assert.equal(loose.nodes.get('b').depth,1);
  assert.deepEqual(layout.mapLevels(rows),[1,3]);
  Object.assign(rows[2],{custom_dx:-524,custom_dy:-211,float_origin:''});
  rows[0].is_expanded=0;
  const moved=layout.computeLayout(rows);
  assert.equal(moved.nodes.get('b').x,-524);
  assert.equal(moved.nodes.get('k').y,-211);
  assert.equal(moved.nodes.size,3);
  assert.equal(moved.minY,-211);
  assert.equal(moved.minX,-524);
  console.log('PASS in-place detachment, off-canvas placement, subtree, contact edges and off-centre grabs');
}
