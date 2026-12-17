// Run against the bundled interpreter and backend, outside the real reading library.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';

const win=process.platform==='win32';
const resources=path.resolve(win?'release/win-unpacked/resources':
  'release/mac-arm64/阅络 · 结构化阅读.app/Contents/Resources');
const cwd=path.join(resources,'backend');
const python=path.join(cwd,'.venv',win?'python.exe':'bin/python3.13');
assert.ok(fs.existsSync(python) && fs.existsSync(path.join(resources,'app.asar')));
const code=dir=>fs.readdirSync(dir,{recursive:true}).map(String)
  .filter(p=>!p.split(path.sep).some(s=>s.startsWith('.') || s==='__pycache__'))
  .filter(p=>/\.(py|sql)$/.test(p)).sort();
const expected=code('backend');
assert.deepEqual(code(cwd),expected);
assert.ok(!fs.existsSync(path.join(cwd,'plugins')));
for(const name of expected){
  assert.deepEqual(fs.readFileSync(path.join(cwd,name)),fs.readFileSync(path.join('backend',name)));
}

const server=createServer();
server.listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
server.close();
await once(server,'close');
const dir=fs.mkdtempSync(path.join(tmpdir(),'yueluo-smoke-'));
const token=randomUUID();
const child=spawn(python,['-EsBu','-X','utf8','main.py'],{
  cwd,stdio:'inherit',env:{...process.env,YUELUO_DATA_ROOT:path.join(dir,'library'),
    YUELUO_BRIDGE_DIR:path.join(dir,'bridge'),YUELUO_PARENT_PID:String(process.pid),
    YUELUO_PORT:String(port),YUELUO_TOKEN:token,YUELUO_HOST:'127.0.0.1'}
});
const stopped=once(child,'exit');
async function get(route){
  const response=await fetch('http://127.0.0.1:'+port+'/api/'+route,{
    headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
  assert.ok(response.ok,route+' '+response.status);
  return response.json();
}
try {
  let ready=false;
  for(let i=0;i<100;i++){
    assert.equal(child.exitCode,null,'Backend exited during startup');
    try { ready=(await get('health')).status==='ok' } catch {}
    if(ready) break;
    await wait(200);
  }
  assert.ok(ready);
  const caps=await get('capabilities');
  assert.deepEqual(caps.features.deeplink_schemes,['yueluo']);
  assert.ok(win?caps.ocr.rapidocr_available:caps.ocr.vision_available);
  assert.deepEqual((await get('cases')).cases,[]);
  await wait(2300); // Cross the first interval of the parent process monitor.
  assert.equal((await get('health')).pid,child.pid);
  console.log('PASS packaged backend, local library, OCR and parent monitor');
} finally {
  if(child.exitCode===null)child.kill();
  await stopped;
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
}
