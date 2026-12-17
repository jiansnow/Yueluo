/**
 * 开发模式启动器：vite dev server + 编译主进程 + 启动 Electron
 * 不引第三方 concurrently / wait-on，保证零额外依赖。
 */
import { createServer } from 'vite';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

console.log('[dev] 编译主进程 TypeScript …');
const tsc = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.electron.json'], { cwd: root, stdio: 'inherit' });
if (tsc.status !== 0) {
  console.error('[dev] 主进程编译失败');
  process.exit(tsc.status ?? 1);
}

const server = await createServer({ configFile: path.join(root, 'frontend', 'vite.config.ts') });
await server.listen();
const url = server.resolvedUrls?.local?.[0];
if (!url) {
  console.error('[dev] vite 未返回地址');
  process.exit(1);
}
console.log(`[dev] renderer: ${url}`);

const electronBin = require('electron');
const child = spawn(electronBin, ['.'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url.replace(/\/$/, '') },
});

const shutdown = async (code = 0) => {
  try {
    await server.close();
  } catch {
    /* ignore */
  }
  process.exit(code);
};

child.on('exit', (code) => void shutdown(code ?? 0));
process.on('SIGINT', () => {
  child.kill('SIGTERM');
  void shutdown(0);
});
process.on('SIGTERM', () => {
  child.kill('SIGTERM');
  void shutdown(0);
});

if (!fs.existsSync(electronBin)) {
  console.warn('[dev] 未找到 Electron 可执行文件，首次运行可能需要先执行 npm install');
}
