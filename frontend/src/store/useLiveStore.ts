/**
 * 实时状态（M4）：后台任务进度 + 整份文档 OCR 状态，全部走 /api/ws 推送。
 *
 * 断线自动重连（指数退避），重连后后端会补一条 hello（含进行中的任务），
 * 所以「导出到一半刷新窗口」也能把进度条接回来，不需要轮询。
 */
import { create } from 'zustand';
import { api, type JobSnapshot, type OcrStatus } from '../services/api';

interface LiveState {
  connected: boolean;
  jobs: Record<string, JobSnapshot>;
  lastJobId: string | null;
  ocr: OcrStatus | null;
  connect: () => void;
  disconnect: () => void;
  upsertJob: (job: JobSnapshot) => void;
  refreshOcr: (caseId: string | null) => Promise<void>;
}

type LiveListener = (event: string, payload: unknown) => void;
const listeners = new Set<LiveListener>();

/** 订阅 integration.* 事件（M5 外部跳转 / 外部锚点灌入） */
export function onLiveEvent(cb: LiveListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

let socket: WebSocket | null = null;
let retry = 0;
let heartbeat: number | null = null;
let retryTimer: number | null = null;
let closedByUser = false;

function scheduleReconnect(): void {
  if (closedByUser) return;
  retry = Math.min(retry + 1, 6);
  const delay = Math.min(800 * 2 ** retry, 12000);
  retryTimer = window.setTimeout(() => connectSocket(), delay);
}

async function connectSocket(): Promise<void> {
  let cfg: Awaited<ReturnType<typeof window.yj.config>>;
  try {
    cfg = await window.yj.config();
  } catch {
    scheduleReconnect();
    return;
  }
  if (!cfg.ok || !cfg.baseUrl || !cfg.token) {
    scheduleReconnect();
    return;
  }
  try {
    socket = new WebSocket(`${cfg.baseUrl.replace(/^http/, 'ws')}/api/ws?token=${encodeURIComponent(cfg.token)}`);
  } catch {
    scheduleReconnect();
    return;
  }
  socket.onopen = () => {
    retry = 0;
    useLiveStore.setState({ connected: true });
    if (heartbeat) window.clearInterval(heartbeat);
    heartbeat = window.setInterval(() => {
      try {
        socket?.send('ping');
      } catch {
        /* ignore */
      }
    }, 20000);
  };
  socket.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as { event?: string; payload?: unknown };
      const event = msg.event;
      if (!event) return;
      if (event === 'hello') {
        const payload = msg.payload as { jobs?: JobSnapshot[] };
        for (const job of payload?.jobs ?? []) useLiveStore.getState().upsertJob(job);
        return;
      }
      if (event.startsWith('job.') && msg.payload && typeof msg.payload === 'object') {
        const job = msg.payload as JobSnapshot;
        if (job.id) useLiveStore.getState().upsertJob(job);
        return;
      }
      if (event.startsWith('integration.')) {
        for (const cb of listeners) {
          try {
            cb(event, msg.payload);
          } catch {
            /* 单个订阅者出错不影响其它 */
          }
        }
      }
    } catch {
      /* 非 JSON 帧忽略 */
    }
  };
  socket.onclose = () => {
    useLiveStore.setState({ connected: false });
    if (heartbeat) window.clearInterval(heartbeat);
    scheduleReconnect();
  };
  socket.onerror = () => socket?.close();
}

export const useLiveStore = create<LiveState>((set, get) => ({
  connected: false,
  jobs: {},
  lastJobId: null,
  ocr: null,

  connect: () => {
    closedByUser = false;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    void connectSocket();
  },

  disconnect: () => {
    closedByUser = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    if (heartbeat) window.clearInterval(heartbeat);
    socket?.close();
    socket = null;
    set({ connected: false });
  },

  upsertJob: (job) =>
    set((state) => ({
      jobs: { ...state.jobs, [job.id]: job },
      lastJobId: job.id,
    })),

  refreshOcr: async (caseId) => {
    if (!caseId) {
      set({ ocr: null });
      return;
    }
    try {
      set({ ocr: await api.ocrStatus(caseId) });
    } catch {
      /* 项目刚关掉或后端忙，下一次再拉 */
    }
  },
}));

/** 供组件订阅单个任务（任务结束自动停用） */
export function useJob(jobId: string | null): JobSnapshot | null {
  return useLiveStore((s) => (jobId ? s.jobs[jobId] ?? null : null));
}

export function activeJobs(jobs: Record<string, JobSnapshot>): JobSnapshot[] {
  return Object.values(jobs).filter((j) => j.status === 'running' || j.status === 'pending');
}
