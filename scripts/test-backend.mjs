import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const folder=mkdtempSync(path.join(tmpdir(),'yueluo-test-'));
const python=process.platform==='win32'?'backend/.venv/Scripts/python.exe':'backend/.venv/bin/python';
try {
  const result=spawnSync(path.resolve(python),['-B','-X','utf8','-m','unittest','discover','-s','tests'],{
    stdio:'inherit',env:{...process.env,YUELUO_BRIDGE_DIR:path.join(folder,'bridge'),YUELUO_DATA_ROOT:path.join(folder,'library')}
  });
  if (result.error) throw result.error;
  process.exitCode=result.status??1;
} finally {
  rmSync(folder,{recursive:true,force:true});
}
