// Deterministic mouse event sequencing and platform-specific help. Run with node tests/wheel.cjs.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {renderToStaticMarkup}=require('react-dom/server');
let platform='darwin';
const timers=new Map();
let id=0;
const win={
  setTimeout(cb,ms){timers.set(++id,{cb,ms});return id},
  clearTimeout(i){timers.delete(i)}
};
function flush(){
  for(const {cb,ms} of [...timers.values()]){assert.ok(ms>=450);cb()}
}
function load(name,links={}){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  const result=ts.transpileModule(source,{fileName:name,compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function('exports','window','require',result.outputText)(exports,win,k=>links[k]??require(k));
  return exports;
}
const wheel=load('wheel.ts',{'./mindmap/layout':load('mindmap/layout.ts')});
const handlers=new Map();
const el={
  addEventListener(k,h,opt){if(k==='wheel')assert.equal(opt.passive,false);handlers.set(k,h)},
  removeEventListener(k,h){assert.equal(handlers.get(k),h);handlers.delete(k)},
  clientHeight:500,getBoundingClientRect:()=>({left:13,top:8})
};
function fire(k,props){
  let prevented=false;
  handlers.get(k)({clientX:30,clientY:34,deltaX:0,deltaY:0,deltaMode:0,preventDefault(){prevented=true},...props});
  return prevented;
}
const press=t=>fire('pointerdown',{button:1,timeStamp:t});
const turn=(deltaY,props={})=>fire('wheel',{deltaY,...props});
const changes=[],moves=[],zoomed=[];
let fits=0;
const actions={change:v=>changes.push(v),pan:(...p)=>moves.push(p),fit:()=>fits++,zoom:(...p)=>zoomed.push(p)};
const map=wheel.bindWheel(el,false,actions);
assert.ok(turn(70));assert.deepEqual(moves.pop(),[0,70]);
assert.ok(press(0));assert.ok(press(320));flush();
assert.equal(fits,1);assert.deepEqual(changes,[]);
press(1000);assert.ok(turn(-90));flush();
assert.deepEqual(changes,[true]);assert.deepEqual(zoomed[0].slice(0,2),[17,26]);assert.ok(zoomed[0][2]>1);
press(2000);press(2399);flush();assert.equal(fits,2);assert.deepEqual(changes,[true]);
turn(2,{deltaMode:1});assert.ok(zoomed.at(-1)[2]<1);
press(3000);flush();assert.equal(changes.at(-1),false);
turn(3,{deltaMode:1});assert.deepEqual(moves.pop(),[0,48]);
turn(1,{deltaMode:2});assert.deepEqual(moves.pop(),[0,500]);
for(const key of ['metaKey','ctrlKey'])turn(-14,{[key]:true});
assert.equal(zoomed.length,4);
press(4000);map.dispose();flush();assert.equal(handlers.size,0);assert.equal(changes.length,2);
console.log('PASS single vs double, immediate wheel, modifiers, pan, zoom, timer cleanup');
const pdf=wheel.bindWheel(el,false,{...actions,fit:undefined,pan:undefined});
assert.equal(turn(80),false);press(5000);assert.equal(turn(20),true);
assert.equal(turn(0,{deltaX:35}),false);press(5500);assert.equal(turn(-40),false);
assert.equal(fits,2);pdf.dispose();
assert.deepEqual([0,16,930,931,1300,1850].map(y=>wheel.pageAt([16,931,1846],y)),[0,0,0,1,1,2]);
console.log('PASS native PDF scroll, independent zoom, horizontal gestures and cursor page lookup');
const keys=load('shortcuts.ts',{'./store/useAppStore':{useAppStore:fn=>fn({config:{platform}})}});
const Help=load('components/ShortcutHelp.tsx',{'../shortcuts':keys,'./Ui':{Icon:()=>null}}).default;
for(platform of ['darwin','win32']){
  const ui=renderToStaticMarkup(Help({close(){}}));
  for(const label of ['单击鼠标中键','双击鼠标中键','上下滚动','缩放'])assert.ok(ui.includes(label),label);
  const mac=platform==='darwin';
  for(const label of mac?['macOS','⌘ Command + Shift + Z','⌥ Option + Q','⌘ Command + Return']:
      ['Windows','Ctrl + Z','Ctrl + Y','Alt + Q','Ctrl + Enter'])assert.ok(ui.includes(label),label);
  assert.doesNotMatch(ui,mac?/Ctrl|Alt|Enter/:/⌘|⌥|Command|Option|Return/);
}
console.log('PASS macOS and Windows shortcut dialog rendering');
