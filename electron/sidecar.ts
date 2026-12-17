/**
 * Python Sidecar 生命周期托管（Electron 主进程侧）
 *
 * 职责：
 *  1. 挑一个空闲的本地端口（不写死 8765/8766，避免与旧版冲突）
 *  2. 生成一次性随机鉴权 token（只存在内存与子进程环境变量里，不落盘）
 *  3. spawn 后端（独立进程组），轮询 /api/health 就绪
 *  4. 退出时按「进程组 SIGTERM → 3s → SIGKILL」干净回收，杜绝僵尸 uvicorn
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { ensureBridgeToken } from './bridge';

export interface SidecarInfo {
  baseUrl: string;
  token: string;
  pid: number;
  pythonPath: string;
  backendDir: string;
}

let child: ChildProcess | null = null;
let info: SidecarInfo | null = null;
let logStream: fs.WriteStream | null = null;
let stopping = false;

export function getSidecarInfo(): SidecarInfo | null {
  return info;
}

export function backendDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'backend')
    : path.join(app.getAppPath(), 'backend');
}

function logDir(): string {
  const dir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolvePython(): string {
  const isWin = process.platform === 'win32';
  if (app.isPackaged) {
    return isWin
      ? path.join(backendDir(), '.venv', 'python.exe')
      : path.join(backendDir(), '.venv', 'bin', 'python3.13');
  }
  if (process.env.YUELUO_PYTHON && fs.existsSync(process.env.YUELUO_PYTHON)) return process.env.YUELUO_PYTHON;
  const candidates = isWin
    ? [
        path.join(backendDir(), '.venv', 'Scripts', 'python.exe'),
        path.join(backendDir(), '.venv', 'python.exe'),
      ]
    : [
        path.join(backendDir(), '.venv', 'bin', 'python'),
        path.join(backendDir(), '.venv', 'bin', 'python3'),
        '/opt/homebrew/bin/python3.13',
        '/usr/local/bin/python3',
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return isWin ? 'python' : 'python3';
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

async function waitHealthy(baseUrl: string, token: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`后端进程已退出（code=${child.exitCode}） ${lastErr}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) return;
      lastErr = `health ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`后端 15 秒内未就绪：${lastErr}`);
}

export async function startSidecar(): Promise<SidecarInfo> {
  if (info) return info;

  const dir = backendDir();
  const pythonPath = resolvePython();
  const port = await pickFreePort();
  const token = crypto.randomBytes(32).toString('hex');
  const baseUrl = `http://127.0.0.1:${port}`;

  const bridgeToken = ensureBridgeToken();
  const logFile = path.join(logDir(), 'sidecar.log');
  logStream = fs.createWriteStream(logFile, { flags: 'a' });
  logStream.write(
    `\n=== ${new Date().toISOString()} start sidecar port=${port} python=${pythonPath} bridge=${bridgeToken ? 'set' : 'file-only'} ===\n`,
  );

  child = spawn(pythonPath, ['-EsBu', '-X', 'utf8', 'main.py'], {
    cwd: dir,
    detached: process.platform !== 'win32', // POSIX 独立进程组，便于整组回收
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PYTHONPATH: '',
      PYTHONUNBUFFERED: '1',
      YUELUO_PORT: String(port),
      YUELUO_HOST: '127.0.0.1',
      YUELUO_TOKEN: token,
      YUELUO_PARENT_PID: String(process.pid),
      YUELUO_APP_VERSION: app.getVersion(),
      YUELUO_APP_ID: 'app.yueluo.reader',
      YUELUO_DATA_ROOT: process.env.YUELUO_DATA_ROOT || path.join(app.getPath('userData'), 'Library'),
      YUELUO_PRODUCT_NAME: app.getName(),
      // M5：外部整合令牌（后端仍会自己读/建同一个文件，这里只是保证两端一致）
      ...(bridgeToken ? { YUELUO_BRIDGE_TOKEN: bridgeToken } : {}),
    },
  });

  child.stdout?.on('data', (d: Buffer) => logStream?.write(d));
  child.stderr?.on('data', (d: Buffer) => logStream?.write(d));
  child.on('exit', (code, signal) => {
    logStream?.write(`\n=== sidecar exit code=${code} signal=${signal} ===\n`);
    if (!stopping) child = null;
  });

  info = { baseUrl, token, pid: child.pid ?? -1, pythonPath, backendDir: dir };
  await waitHealthy(baseUrl, token, 15000);
  return info;
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* 已退出 */
    }
    return;
  }
  try {
    process.kill(-pid, signal); // 负号 = 整个进程组
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* 已退出 */
    }
  }
}

export async function stopSidecar(): Promise<void> {
  stopping = true;
  const pid = child?.pid;
  if (!pid) {
    info = null;
    logStream?.end();
    logStream = null;
    return;
  }
  killGroup(pid, 'SIGTERM');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (isAlive(pid)) killGroup(pid, 'SIGKILL');
  child = null;
  info = null;
  logStream?.end();
  logStream = null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
