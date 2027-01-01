/**
 * Trades resolution for frame rate on phones, whose speed varies tenfold.
 *
 * Feed it one timestamp per frame. It looks at windows of frames and returns a
 * new resolution scale when one is due. Two cases need care: a display capped at
 * 30 Hz (battery saver) gains nothing from fewer pixels, and a scale that was
 * too slow once must not be tried again and again.
 */
const WINDOW_MS = 1500;
/** A longer gap is a hidden tab or a loading hitch, not a slow GPU. */
const GAP_MS = 250;
const SLOW_FPS = 45;
const FAST_FPS = 57;
const STEP = 0.85;
/** Good windows in a row before a sharper picture is tried. */
const PATIENCE = 6;
/** Lowering resolution must raise the frame rate by this much to count. */
const WORTHWHILE = 1.06;

export class AdaptiveResolution {
  scale = 1;
  private ceiling = 1;
  private start = -1;
  private last = -1;
  private frames = 0;
  private good = 0;
  private useless = 0;
  private fpsBefore = 0;
  private settled = false;

  constructor(private readonly min: number) {}

  /** Returns the new scale, or null when nothing changes. */
  frame(now: number): number | null {
    if (this.settled) return null;
    if (this.last < 0 || now - this.last > GAP_MS) {
      this.start = this.last = now;
      this.frames = 0;
      return null;
    }
    this.last = now;
    this.frames++;
    if (now - this.start < WINDOW_MS) return null;
    const fps = (this.frames * 1000) / (now - this.start);
    this.start = now;
    this.frames = 0;
    return this.judge(fps);
  }

  private judge(fps: number): number | null {
    if (this.fpsBefore > 0) {
      this.useless = fps < this.fpsBefore * WORTHWHILE ? this.useless + 1 : 0;
      this.fpsBefore = 0;
      if (this.useless >= 2) {
        // Pixels are not the bottleneck: give them back and leave it there.
        this.settled = true;
        return this.set(Math.min(1, this.scale / STEP / STEP));
      }
    }
    if (fps < SLOW_FPS) {
      this.good = 0;
      if (this.scale <= this.min) return null;
      // Whatever was just too slow is not tried again.
      this.ceiling = Math.max(this.min, this.scale * STEP);
      this.fpsBefore = fps;
      return this.set(this.ceiling);
    }
    this.good = fps >= FAST_FPS ? this.good + 1 : 0;
    if (this.good < PATIENCE || this.scale >= this.ceiling) return null;
    this.good = 0;
    return this.set(Math.min(this.ceiling, this.scale / STEP));
  }

  private set(scale: number): number | null {
    if (scale === this.scale) return null;
    this.scale = scale;
    return scale;
  }
}
