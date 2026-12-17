import { usePane } from '../store/reading';
/**
 * 深链与外部跳转（M5）
 *
 * 两类入口最终都落到同一个函数 `applyJump`：
 *   1. `yueluo://jump?...` 走 Electron 的 open-url / second-instance；
 *   2. 外部工具 或脚本直接 POST `/api/v1/jump`，后端经 WS 推 `integration.jump`。
 *
 * 四级降级定位在后端做（anchor → rect → quote → page），前端只负责「切案 → 切换文档 → 滚到命中 → 脉冲高亮」。
 */
import { api } from './api';
import type { JumpRequest, JumpResult } from '../types/integration';
import { useAppStore } from '../store/useAppStore';
import { usePdfStore } from '../store/usePdfStore';

export interface ParsedDeepLink {
  kind: 'jump' | 'open' | 'import' | 'unknown';
  file?: string;
  request?: JumpRequest;
  raw: string;
}

const SCHEMES = new Set(['yueluo']);

/** 前端只做「是不是深链、是不是打开包」的粗解析，参数交给后端统一解释。 */
export function parseDeepLink(url: string): ParsedDeepLink {
  const raw = (url ?? '').trim();
  if (!raw) return { kind: 'unknown', raw };
  let parsed: URL;
  try {
    parsed = new URL(raw.includes('://') ? raw : raw.replace(':', '://'));
  } catch {
    return { kind: 'unknown', raw };
  }
  if (!SCHEMES.has(parsed.protocol.replace(':', '').toLowerCase())) return { kind: 'unknown', raw };

  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, '') || 'jump').toLowerCase();
  const q = parsed.searchParams;

  if (action === 'open' || action === 'import') {
    return { kind: action as 'open' | 'import', file: q.get('file') ?? q.get('path') ?? undefined, raw };
  }

  const rectRaw = q.get('rect') ?? q.get('box');
  const rect = rectRaw
    ? rectRaw
        .replace(/\s/g, '')
        .split(',')
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v))
    : null;

  const pageRaw = Number(q.get('page') ?? q.get('p') ?? 1);
  return {
    kind: 'jump',
    raw,
    request: {
      case_id: q.get('case') ?? q.get('case_id'),
      doc_md5: q.get('doc') ?? q.get('doc_md5') ?? q.get('md5'),
      page: Number.isFinite(pageRaw) ? pageRaw : 1,
      rect: rect && rect.length === 4 ? rect : null,
      quote: q.get('q') ?? q.get('quote') ?? q.get('text'),
      anchor_id: q.get('anchor') ?? q.get('anchor_id') ?? q.get('a'),
      focus_window: true,
    },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function waitForPdf(md5: string, timeoutMs = 2500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pdf = usePdfStore.getState();
    if (pdf.md5 === md5 && pdf.pageCount > 0 && pdf.pages.length > 0) return true;
    await sleep(80);
  }
  return false;
}

/**
 * 等目标页真的画出来（canvas 有像素尺寸）。
 * 不等的话，命中框会按占位页的 viewport 换算，出现「框只有几像素宽」的假象。
 */
async function waitForPageCanvas(page: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const el = document.querySelector<HTMLCanvasElement>(`[data-page="${page}"] canvas`);
    if (el && el.width > 8 && el.height > 8) return true;
    await sleep(80);
  }
  return false;
}

/**
 * 执行一次跳转。
 * @returns 实际命中的层级（1–4），调用方可以据此提示「只到了页顶」
 */
export async function applyJump(jump: JumpResult, opts: { focus?: boolean } = {}): Promise<number> {
  if (opts.focus !== false) {
    try {
      await window.yj?.focusWindow?.();
    } catch {
      /* 纯浏览器调试时没有 bridge */
    }
  }

  const app = useAppStore.getState();
  if (jump.case_id && app.activeCase?.id !== jump.case_id) {
    await app.openCaseById(jump.case_id);
    await sleep(120);
  }

  usePane.getState().revealPdf();
  const app2 = useAppStore.getState();
  if (app2.selectedMd5 !== jump.doc_md5) {
    app2.selectDocument(jump.doc_md5);
    const ok = await waitForPdf(jump.doc_md5);
    if (!ok) await sleep(200);
  } else {
    await waitForPdf(jump.doc_md5, 1200);
  }

  // 没有矩形（L4 只给到页）时，在页顶画一条提示带，至少让人看到「跳过来了」
  const [w, h] = jump.page_size ?? [595, 842];
  const rect =
    jump.rect && jump.rect.length === 4
      ? jump.rect
      : ([Math.round(w * 0.08), Math.round(h - 96), Math.round(w * 0.92), Math.round(h - 64)] as [
          number,
          number,
          number,
          number,
        ]);

  // 先让这一页真正渲染出来，再定位；否则框会按占位尺寸换算成几像素宽
  usePdfStore.getState().focusSearchHit(jump.page, rect);
  await waitForPageCanvas(jump.page);

  // 主动上报一次「我跳到第几页」：滚动监听算出的 page 在跳转瞬间还不稳
  void api
    .reportSession({ case_id: jump.case_id, doc_md5: jump.doc_md5, page: jump.page })
    .catch(() => {
      /* 后端忙时忽略 */
    });

  // 打开阅读库弹层时先关掉，否则跳过去看不见文档
  document.querySelectorAll('.overlay').forEach((el) => {
    const closeable = el.querySelector('.modal-head .icon-btn') as HTMLElement | null;
    if (closeable) closeable.click();
  });

  return jump.level;
}

/** 处理一条深链：打开包 → 交给调用方弹导入框；跳转 → 直接执行 */
export async function handleDeepLink(
  url: string,
  onOpenPackage: (file: string) => void,
): Promise<{ kind: ParsedDeepLink['kind']; level?: number }> {
  const parsed = parseDeepLink(url);
  if (parsed.kind === 'open' || parsed.kind === 'import') {
    if (parsed.file) onOpenPackage(parsed.file);
    return { kind: parsed.kind };
  }
  if (parsed.kind !== 'jump') return { kind: 'unknown' };
  try {
    // 统一交给后端做四级定位（前端不重复实现一套，避免两边规则漂移）
    const jump = await api.jumpDeeplink(url);
    const level = await applyJump(jump);
    return { kind: 'jump', level };
  } catch (err) {
    useAppStore.getState().setToast({
      kind: 'error',
      text: `跳转失败：${err instanceof Error ? err.message : String(err)}`,
    });
    return { kind: 'jump' };
  }
}
