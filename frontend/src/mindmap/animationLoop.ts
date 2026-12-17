/**
 * 阻尼缩放/平移的视图弹簧 + 按需唤醒的 rAF 循环（M3）。
 *
 * 静止时停掉 rAF（CPU 0%），任何输入（滚轮、拖拽、键盘、数据变化）调用 wake() 重新起跳。
 */

export interface View {
  /** 画布坐标 → 屏幕：screen = world * scale + (x, y) */
  x: number;
  y: number;
  scale: number;
}

export const MIN_VIEW_SCALE = 0.000001;
export const MAX_VIEW_SCALE = 2.6;
const DAMPING = 0.22;
const EPS = 0.4;

export function clampScale(s: number): number {
  return Math.min(MAX_VIEW_SCALE, Math.max(MIN_VIEW_SCALE, s));
}

export class ViewSpring {
  cur: View;
  target: View;

  constructor(initial: View) {
    this.cur = { ...initial };
    this.target = { ...initial };
  }

  setTarget(patch: Partial<View>): void {
    if (patch.scale !== undefined) patch.scale = clampScale(patch.scale);
    Object.assign(this.target, patch);
  }

  /** 立即到位（首次布局、飞屏复位用） */
  snap(): void {
    this.cur = { ...this.target };
  }

  /** 从当前位置无缝接力（拖拽平移时避免弹簧拖尾） */
  syncFromCurrent(): void {
    this.target = { ...this.cur };
  }

  /** 推进一帧；返回是否还在动 */
  step(): boolean {
    const dx = this.target.x - this.cur.x;
    const dy = this.target.y - this.cur.y;
    const ds = this.target.scale - this.cur.scale;
    if (Math.abs(dx) < EPS && Math.abs(dy) < EPS && Math.abs(ds) < 0.0008) {
      this.cur = { ...this.target };
      return false;
    }
    this.cur.x += dx * DAMPING;
    this.cur.y += dy * DAMPING;
    this.cur.scale += ds * DAMPING;
    return true;
  }
}

export class FrameClock {
  private raf = 0;
  private running = false;
  private readonly tick: (now: number) => boolean;

  constructor(tick: (now: number) => boolean) {
    this.tick = tick;
  }

  wake(): void {
    if (this.running) return;
    this.running = true;
    this.raf = requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  get active(): boolean {
    return this.running;
  }

  private loop = (now: number): void => {
    if (!this.running) return;
    const more = this.tick(now);
    if (more) {
      this.raf = requestAnimationFrame(this.loop);
    } else {
      this.running = false;
      this.raf = 0;
    }
  };
}

/** 220ms easeOutCubic 展开/折叠进度 */
export function easeProgress(startAt: number, now: number, duration = 220): number {
  if (!startAt) return 1;
  const t = Math.min(1, Math.max(0, (now - startAt) / duration));
  return 1 - Math.pow(1 - t, 3);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
