import * as THREE from "three";

/**
 * One tileable 256² RGBA noise texture shared by every procedural material.
 *   R: broad fbm     G: second, independent fbm
 *   B: cellular bumps (tree canopy, scree)     A: fine fbm
 * Sampling it costs one fetch where in-shader noise would cost dozens of ops.
 */
const SIZE = 256;

function lattice(period: number, seed: number): Float32Array {
  const out = new Float32Array(period * period);
  let s = seed >>> 0;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s / 4294967296;
  }
  return out;
}

function addValueOctave(
  dst: Float32Array,
  period: number,
  amp: number,
  seed: number,
): void {
  const lat = lattice(period, seed);
  for (let y = 0; y < SIZE; y++) {
    const fy = (y / SIZE) * period;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const v = ty * ty * (3 - 2 * ty);
    const r0 = (y0 % period) * period;
    const r1 = ((y0 + 1) % period) * period;
    for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * period;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const u = tx * tx * (3 - 2 * tx);
      const c0 = x0 % period;
      const c1 = (x0 + 1) % period;
      const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * u;
      const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * u;
      dst[y * SIZE + x] += (a + (b - a) * v) * amp;
    }
  }
}

/** Distance to the nearest jittered lattice point, inverted to round bumps. */
function cellular(period: number, seed: number): Float32Array {
  const jx = lattice(period, seed);
  const jy = lattice(period, seed ^ 0x5bd1e995);
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * period;
      const fy = (y / SIZE) * period;
      const cx = Math.floor(fx);
      const cy = Math.floor(fy);
      let best = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k =
            ((cy + j + period) % period) * period + ((cx + i + period) % period);
          const dx = cx + i + jx[k] - fx;
          const dy = cy + j + jy[k] - fy;
          const d = dx * dx + dy * dy;
          if (d < best) best = d;
        }
      }
      out[y * SIZE + x] = Math.max(0, 1 - best * 1.2);
    }
  }
  return out;
}

function normalise(f: Float32Array): void {
  let min = Infinity;
  let max = -Infinity;
  for (const v of f) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  for (let i = 0; i < f.length; i++) f[i] = (f[i] - min) / (max - min);
}

function build(): THREE.DataTexture {
  const channels = [
    new Float32Array(SIZE * SIZE),
    new Float32Array(SIZE * SIZE),
    cellular(28, 77),
    new Float32Array(SIZE * SIZE),
  ];
  for (let o = 0; o < 5; o++) {
    addValueOctave(channels[0], 4 << o, 0.5 ** o, 11 + o);
    addValueOctave(channels[1], 5 << o, 0.5 ** o, 91 + o);
  }
  for (let o = 0; o < 3; o++) {
    addValueOctave(channels[3], 32 << o, 0.6 ** o, 191 + o);
  }
  const data = new Uint8Array(SIZE * SIZE * 4);
  channels.forEach((c, k) => {
    normalise(c);
    for (let i = 0; i < c.length; i++) data[i * 4 + k] = c[i] * 255;
  });
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Bilinear CPU lookup matching the GPU's (u, v in tiles, channel 0..3). */
export function sampleNoise(u: number, v: number, channel: number): number {
  const data = noiseTexture().image.data as Uint8Array;
  const x = (u - Math.floor(u)) * SIZE - 0.5;
  const y = (v - Math.floor(v)) * SIZE - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (i: number, j: number) =>
    data[(((j + SIZE) % SIZE) * SIZE + ((i + SIZE) % SIZE)) * 4 + channel];
  const a = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const b = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return (a * (1 - fy) + b * fy) / 255;
}

let shared: THREE.DataTexture | null = null;

/** Lazily built and kept for the page's lifetime (256 KB, app-wide owner). */
export function noiseTexture(): THREE.DataTexture {
  shared ??= build();
  return shared;
}
