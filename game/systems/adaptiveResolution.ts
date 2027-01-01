/**
 * Trades resolution, then scenery, for frame rate on phones, whose speed varies
 * tenfold.
 *
 * Feed it one timestamp per frame. It looks at windows of frames and returns
 * true when `scale` or `detail` has changed. Pixels go first. If that does not
 * help, the processor is the bottleneck: the pixels come back and the scene gets
 * simpler instead. Two cases need care: a display capped at 30 Hz (battery
 * saver) gains nothing from either, and a scale that was too slow once must not
 * be tried again and again.
 */
const WINDOW_MS = 1500;
/** A longer gap is a hidden tab or a loading hitch, not a slow GPU. */
const GAP_MS = 400;
const SLOW_FPS = 45;
const FAST_FPS = 57;
/** Below this a flight is hardly playable: take larger steps. */
const AWFUL_FPS = 24;
const STEP = 0.85;
const BIG_STEP = 0.7;
const MIN_DETAIL = 0.4;
/** Good windows in a row before a sharper picture is tried. */
const PATIENCE = 6;
/** A step must raise the frame rate by this much to count. */
const WORTHWHILE = 1.06;

export class AdaptiveResolution {
  /** Share of the full resolution. */
  scale = 1;
  /** Share of the full viewing distances. */
  detail = 1;
  private ceiling = 1;
  private start = -1;
  private last = -1;
  private frames = 0;
  private good = 0;
  private useless = 0;
  private fpsBefore = 0;
  /** Value before the steps that have not helped so far. */
  private fallback = 1;
  private simplify = false;
  private settled = false;

  constructor(private readonly min: number) {}

  /** Returns true when the scale or the detail has changed. */
  frame(now: number): boolean {
    if (this.settled) return false;
    if (this.last < 0 || now - this.last > GAP_MS) {
      this.start = this.last = now;
      this.frames = 0;
      return false;
    }
    this.last = now;
    this.frames++;
    if (now - this.start < WINDOW_MS) return false;
    const fps = (this.frames * 1000) / (now - this.start);
    this.start = now;
    this.frames = 0;
    const { scale, detail } = this;
    this.judge(fps);
    return scale !== this.scale || detail !== this.detail;
  }

  private judge(fps: number): void {
    if (this.fpsBefore > 0) {
      this.useless = fps < this.fpsBefore * WORTHWHILE ? this.useless + 1 : 0;
      this.fpsBefore = 0;
      if (this.useless >= 2) {
        this.useless = 0;
        if (this.simplify) {
          // Nothing helps: give everything back and leave it there.
          this.detail = this.fallback;
          this.settled = true;
          return;
        }
        this.scale = this.ceiling = this.fallback;
        this.simplify = true;
        return;
      }
    }
    if (fps < SLOW_FPS) {
      this.good = 0;
      if (!this.simplify && this.scale <= this.min) this.simplify = true;
      const step = fps < AWFUL_FPS ? BIG_STEP : STEP;
      if (this.useless === 0) this.fallback = this.simplify ? this.detail : this.scale;
      if (!this.simplify) {
        // Whatever was just too slow is not tried again.
        this.scale = this.ceiling = Math.max(this.min, this.scale * step);
      } else if (this.detail > MIN_DETAIL) {
        this.detail = Math.max(MIN_DETAIL, this.detail * step);
      } else return;
      this.fpsBefore = fps;
      return;
    }
    this.good = fps >= FAST_FPS ? this.good + 1 : 0;
    if (this.good < PATIENCE || this.scale >= this.ceiling) return;
    this.good = 0;
    this.scale = Math.min(this.ceiling, this.scale / STEP);
  }
}

/** Share of the viewing distances in use; read it every time, it changes in flight. */
let current = 1;
export const sceneDetail = (): number => current;
export function setSceneDetail(value: number): void {
  current = value;
}
