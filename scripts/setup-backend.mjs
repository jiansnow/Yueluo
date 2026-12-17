/**
 * 后端环境准备：用 uv 建 backend/.venv 并安装 pyproject 里声明的依赖。
 * 用法：npm run setup:backend
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backend = path.join(root, 'backend');

const uvCandidates = [
  process.env.UV_BIN,
  path.join(process.env.HOME ?? '', '.local', 'bin', 'uv'),
  '/opt/homebrew/bin/uv',
  '/usr/local/bin/uv',
];
const uv = uvCandidates.find((p) => p && fs.existsSync(p)) ?? 'uv';

function run(args) {
  console.log(`[setup] uv ${args.join(' ')}`);
  const r = spawnSync(uv, args, { cwd: backend, stdio: 'inherit', env: { ...process.env, PYTHONPATH: '' } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run(['venv', '--managed-python', '--python', '3.13']);
const isWin = process.platform === 'win32';
const pyBin = isWin ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const reqFile = process.platform === 'darwin'
  ? 'requirements-mac.txt'
  : (isWin ? 'requirements-win.txt' : 'pyproject.toml');
run(['pip', 'install', '--python', pyBin, '-r', reqFile]);
console.log('[setup] 完成：backend/.venv 就绪');
