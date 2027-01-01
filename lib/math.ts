/** Small, dependency-free math helpers shared across systems. */

export const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export const lerp = (a: number, b: number, t: number): number =>
  a + (b - a) * t;

/**
 * Frame-rate independent smoothing. `smooth` is the responsiveness constant;
 * higher = snappier. Derived from an exponential decay so it behaves the same
 * at 30 or 144 FPS.
 */
export const damp = (
  current: number,
  target: number,
  smooth: number,
  dt: number,
): number => lerp(current, target, 1 - Math.exp(-smooth * dt));

export const randRange = (min: number, max: number): number =>
  min + Math.random() * (max - min);
