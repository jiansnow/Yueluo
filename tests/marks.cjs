const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');

function load(name, mocks = {}) {
  const source = fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  const {outputText} = ts.transpileModule(source,{fileName:name,compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
  }});
  const exports = {};
  new Function('exports','require',outputText)(exports, id => mocks[id] ?? require(id));
  return exports;
}

const palette = load('types/anchor.ts');
const {MARKS,findMark,ANCHOR_COLORS} = palette;
assert.equal(new Set(MARKS.map(m=>m.value)).size,5);
for (const mark of MARKS) assert.equal(findMark(mark.value.toLowerCase()),mark);
assert.equal(findMark('#20A0FF'), findMark('#2B6CB0'));
assert.equal(findMark('#F03E3E'), findMark('#C83E37'));
assert.equal(findMark('#eeeeee').value, ANCHOR_COLORS.neutral);
assert.equal(findMark('#654321'),undefined);
const mocks = {
  '../../types/anchor':palette, '../Ui':{Icon:()=>null},
  '../../shortcuts':{useShortcuts:()=>({})},
  '../../store/useAppStore':{useAppStore:()=>({documents:[{md5:'x',display_name:'sample.pdf'}],selectedMd5:'x'})},
  '../../store/usePdfStore':{usePdfStore:()=>({scale:1,tool:'rect',page:1,pageCount:1})},
  '../../store/reading':{useReading:()=>({book:{}})},
};
const map = load('components/MindMapWorkspace/MindMapOverlays.tsx',mocks).default;
const pdf = load('components/PdfWorkspace/PdfToolbar.tsx',mocks).default;
for(const [label,value] of [['绿色','#219A60'],['黄色','#E6B415']]){
  assert.equal(findMark(value).label,label);
  const doc = renderToStaticMarkup(React.createElement(pdf,{color:value,setColor:()=>{}}));
  assert.ok(doc.includes('value="'+value+'" selected="">'+label+'</option>'),doc);
  const board=renderToStaticMarkup(React.createElement(map,{selectedCard:{color:value}}));
  assert.ok(board.includes('标为'+label));
  assert.equal((board.match(/aria-pressed="true"/g)||[]).length,1);
}
console.log('PASS five-color map and PDF controls, legacy color matching');
