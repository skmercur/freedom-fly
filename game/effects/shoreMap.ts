import * as THREE from "three";
import type { Node } from "three/webgpu";
import { float, max, mix, smoothstep, texture, uniform } from "three/tsl";
import { sampleRelief } from "@/game/systems/relief";
import { addReliefSink } from "@/game/systems/reliefStream";

/**
 * Distance to the shore around the camera, for shallows and surf along the
 * whole coast. Filled a few rows a frame.
 */
const N = 192;
/** Rows sampled per frame. */
const ROWS = 12;
/** Start again once the camera is this far from the centre, as a share of the map. */
const DRIFT = 0.16;
/** Metres per step of the stored bytes: they reach 508 m either way. */
const UNIT = 4;
/** The relief blurs the shore over about this distance (metres). */
const BLUR = 110;

export interface ShoreSource {
  /** Distance between samples (metres). */
  step: number;
  /** Metres to the shore at a place, positive at sea. */
  sample: (x: number, z: number) => number;
  /** The sample is only right this close to the shore (metres). */
  known: number;
}
/** The streamed relief of Algeria. */
export const reliefShore: ShoreSource = { step: 50, sample: (x, z) => (sampleRelief(x, z).sea - 0.5) * BLUR, known: BLUR * 0.45 };

export class ShoreMap {
  /** True if any of the area is sea. */
  hasSea = false;
  private readonly bytes = new Uint8Array(N * N).fill(255);
  private readonly distance = new Float32Array(N * N);
  private readonly map: THREE.DataTexture;
  private readonly corner = uniform(new THREE.Vector2(1e9, 1e9));
  private readonly next = new THREE.Vector2();
  private row = -1;
  private stale = true;
  private readonly off: () => void;

  private readonly size: number;

  constructor(private readonly source: ShoreSource) {
    this.size = N * source.step;
    this.map = new THREE.DataTexture(this.bytes, N, N, THREE.RedFormat);
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    this.map.unpackAlignment = 1;
    this.map.needsUpdate = true;
    this.off = addReliefSink(() => {
      this.stale = true;
    });
  }

  /** Metres to the shore, positive at sea; `open` outside the map. */
  metres(xz: Node<"vec2">, open: number): Node<"float"> {
    const at = xz.sub(this.corner).div(this.size);
    const d = at.sub(0.5).abs();
    const inside = smoothstep(0.5, 0.42, max(d.x, d.y));
    const here = texture(this.map, at).r.mul(255).sub(128).mul(UNIT);
    return mix(float(open), here, inside);
  }

  reset(): void {
    this.corner.value.set(1e9, 1e9);
    this.hasSea = false;
    this.stale = true;
    this.row = -1;
  }

  update(x: number, z: number): void {
    const { step, sample, known } = this.source, half = this.size / 2;
    if (this.row < 0) {
      const c = this.corner.value;
      if (!this.stale && Math.max(Math.abs(c.x + half - x), Math.abs(c.y + half - z)) < this.size * DRIFT) return;
      this.stale = false;
      this.next.set(Math.round(x / step) * step - half, Math.round(z / step) * step - half);
      this.row = 0;
    }
    const end = Math.min(N, this.row + ROWS);
    for (; this.row < end; this.row++) {
      const wz = this.next.y + (this.row + 0.5) * step;
      for (let i = 0; i < N; i++) {
        this.distance[this.row * N + i] = sample(this.next.x + (i + 0.5) * step, wz);
      }
    }
    if (this.row < N) return;
    this.row = -1;
    this.hasSea = spread(this.distance, N, step, known);
    for (let i = 0; i < this.bytes.length; i++) this.bytes[i] = Math.max(0, Math.min(255, Math.round(this.distance[i] / UNIT) + 128));
    this.corner.value.copy(this.next);
    this.map.needsUpdate = true;
  }

  dispose(): void {
    this.off();
    this.map.dispose();
  }
}

/**
 * Extend distances that are only known within `known` of the shore to the whole
 * grid (two-pass chamfer). Positive is sea; returns whether there is any.
 */
export function spread(d: Float32Array, n: number, step: number, known: number): boolean {
  let sea = false;
  for (let i = 0; i < d.length; i++) {
    sea ||= d[i] > 0;
    if (Math.abs(d[i]) >= known) d[i] = d[i] > 0 ? 1e6 : -1e6;
  }
  const diagonal = step * Math.SQRT2;
  const pull = (i: number, j: number, cost: number) => {
    const a = d[i], b = d[j];
    const reach = Math.abs(b) + cost;
    if (Math.abs(a) >= known && Math.abs(a) > reach) d[i] = a > 0 ? reach : -reach;
  };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    if (x > 0) pull(i, i - 1, step);
    if (y > 0) pull(i, i - n, step);
    if (x > 0 && y > 0) pull(i, i - n - 1, diagonal);
    if (x < n - 1 && y > 0) pull(i, i - n + 1, diagonal);
  }
  for (let y = n - 1; y >= 0; y--) for (let x = n - 1; x >= 0; x--) {
    const i = y * n + x;
    if (x < n - 1) pull(i, i + 1, step);
    if (y < n - 1) pull(i, i + n, step);
    if (x < n - 1 && y < n - 1) pull(i, i + n + 1, diagonal);
    if (x > 0 && y < n - 1) pull(i, i + n - 1, diagonal);
  }
  return sea;
}
