/**
 * 外部整合桥：令牌文件与端口发现（M5）
 *
 * `~/.yueluo/bridge_token` 是 外部工具 / 本地脚本调 `/api/v1/*` 的凭证。
 * Electron 启动时先确保它存在（0600），并把同一把令牌通过 env 传给 sidecar，
 * 这样即便用户把文件删了/权限坏了，本次运行两端仍然一致。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function bridgeDir(): string {
  return process.env.YUELUO_BRIDGE_DIR || path.join(os.homedir(), '.yueluo');
}

export function bridgeTokenFile(): string {
  return path.join(bridgeDir(), 'bridge_token');
}

/** 读取或生成 bridge token；返回 null 表示写不了盘（只读家目录等），交给后端兜底。 */
export function ensureBridgeToken(): string | null {
  try {
    const dir = bridgeDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = bridgeTokenFile();
    if (fs.existsSync(file)) {
      const tok = fs.readFileSync(file, 'utf8').trim();
      if (tok.length >= 32) return tok;
    }
    const tok = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, `${tok}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* 某些文件系统不支持 chmod */
    }
    return tok;
  } catch {
    return null;
  }
}

/** 端口发现文件：外部工具读它拿 baseUrl（sidecar 端口是随机挑的）。 */
export function bridgeInfo(): { tokenFile: string; dir: string } {
  return { tokenFile: bridgeTokenFile(), dir: bridgeDir() };
}
