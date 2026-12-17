/**
 * 系统级深链协议：yueluo://
 *
 * M1 只做「注册 + 接收 + 暂存 + 转交渲染层」，真正的 4 级降级定位（anchor → rect → quote → page）
 * 在 Step 5（M5）实现。这里保证协议注册一次到位，后续不再改主进程入口。
 */
import { app } from 'electron';
import path from 'node:path';

const SCHEMES = ['yueluo'];
let pending: string[] = [];

export function isDevMode(): boolean {
  return !app.isPackaged;
}

export function registerProtocols(): void {
  for (const scheme of SCHEMES) {
    if (isDevMode() && process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [path.resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient(scheme);
    }
  }
}

/** 解析出启动参数里的深链（Windows/Linux 走 argv，macOS 走 open-url 事件） */
export function extractDeepLinkFromArgv(argv: string[]): string | null {
  return argv.find((a) => SCHEMES.some((s) => a.startsWith(`${s}://`))) ?? null;
}

export function queueDeepLink(url: string): void {
  if (!pending.includes(url)) pending.push(url);
}

export function takePendingDeepLinks(): string[] {
  const out = pending;
  pending = [];
  return out;
}
