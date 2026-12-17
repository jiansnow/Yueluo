/**
 * WebSocket 客户端（M2 接入：OCR 进度 / A4 完成 / 外部 jump 推送）。
 * M1 阶段后端还没有 /api/ws 端点，这里保留连接与重连骨架，调用方可安全忽略。
 */
export type WsHandler = (event: string, payload: unknown) => void;

export class WsClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private retry = 0;
  private timer: number | null = null;

  constructor(
    private baseUrl: string,
    private token: string,
    private handler: WsHandler,
  ) {}

  connect(): void {
    this.closedByUser = false;
    const url = `${this.baseUrl.replace(/^http/, 'ws')}/api/ws?token=${encodeURIComponent(this.token)}`;
    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws.onopen = () => {
      this.retry = 0;
    };
    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { event?: string; payload?: unknown };
        if (msg.event) this.handler(msg.event, msg.payload);
      } catch {
        /* 忽略非 JSON 帧 */
      }
    };
    this.ws.onclose = () => {
      if (!this.closedByUser) this.scheduleRetry();
    };
    this.ws.onerror = () => this.ws?.close();
  }

  private scheduleRetry(): void {
    if (this.closedByUser) return;
    this.retry = Math.min(this.retry + 1, 6);
    const delay = Math.min(1000 * 2 ** this.retry, 15000);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  close(): void {
    this.closedByUser = true;
    if (this.timer) window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }
}
