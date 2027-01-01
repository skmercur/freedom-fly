import { unzlibSync } from "three/examples/jsm/libs/fflate.module.js";
import data from "@/lib/algiers.json";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { geo } from "@/game/systems/geo";

/**
 * The real relief and coastline of Algiers, as grids decoded once per thread.
 *
 * `lib/algiers.json` is made by scripts/algiers/bake.mjs. Local coordinates are
 * metres east (u) and south (v) of 36.765° N, 3.075° E, which lies at
 * (ALGIERS_X, ALGIERS_Z) in the world.
 */
interface PackedGrid {
  x0: number;
  z0: number;
  step: number;
  w: number;
  h: number;
  scale: number;
  offset: number;
  data: string;
}

interface Grid {
  x0: number;
  z0: number;
  step: number;
  w: number;
  h: number;
  values: Float32Array;
}

function unpack(g: PackedGrid, wide: boolean): Grid {
  const text = atob(g.data);
  const packed = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) packed[i] = text.charCodeAt(i);
  const bytes = unzlibSync(packed);
  const n = g.w * g.h;
  const values = new Float32Array(n);
  for (let j = 0; j < g.h; j++) {
    let v = 0;
    for (let i = 0; i < g.w; i++) {
      const k = j * g.w + i;
      if (wide) {
        const z = bytes[k] | (bytes[n + k] << 8);
        v += (z >>> 1) ^ -(z & 1);
      } else {
        v = (v + bytes[k]) & 255;
      }
      values[k] = (v - g.offset) / g.scale;
    }
  }
  return { x0: g.x0, z0: g.z0, step: g.step, w: g.w, h: g.h, values };
}

const relief = unpack(data.relief, true);
const shore = unpack(data.shore, false);
const green = unpack(data.green, false);

export const shoreGrid: Grid = shore;
/** Rectangle covered by the ground textures and buildings (local metres). */
export const groundRect = data.ground;

function linear(g: Grid, u: number, v: number): number {
  const x = Math.min(Math.max((u - g.x0) / g.step, 0), g.w - 1.001);
  const y = Math.min(Math.max((v - g.z0) / g.step, 0), g.h - 1.001);
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const k = j * g.w + i;
  const f = g.values;
  return (
    (f[k] * (1 - fx) + f[k + 1] * fx) * (1 - fy) +
    (f[k + g.w] * (1 - fx) + f[k + g.w + 1] * fx) * fy
  );
}

/** Quadratic B-spline: hillsides stay smooth between samples 40 m apart. */
function smooth(g: Grid, u: number, v: number): number {
  const x = Math.min(Math.max((u - g.x0) / g.step, 1), g.w - 2);
  const y = Math.min(Math.max((v - g.z0) / g.step, 1), g.h - 2);
  const i = Math.round(x);
  const j = Math.round(y);
  const fx = x - i;
  const fy = y - j;
  const ax = 0.5 * (0.5 - fx) ** 2;
  const bx = 0.75 - fx * fx;
  const cx = 0.5 * (0.5 + fx) ** 2;
  const f = g.values;
  const row = (r: number) => {
    const k = Math.min(r, g.h - 1) * g.w + i;
    return f[k - 1] * ax + f[k] * bx + f[k + 1] * cx;
  };
  return (
    row(j - 1) * 0.5 * (0.5 - fy) ** 2 + row(j) * (0.75 - fy * fy) + row(j + 1) * 0.5 * (0.5 + fy) ** 2
  );
}

const ramp = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Width over which the real land gives way to the generated one (metres). */
const BLEND = 2600;
const EAST = groundRect.x + groundRect.w;
const SOUTH = groundRect.z + groundRect.h;

/** How much of the real place there is at a world position, 0..1. */
export function algiersWeight(x: number, z: number): number {
  const u = x - ALGIERS_X;
  const v = z - ALGIERS_Z;
  const out = Math.hypot(Math.max(groundRect.x - u, 0, u - EAST), Math.max(0, v - SOUTH));
  return out >= BLEND ? 0 : 1 - ramp(0, BLEND, out);
}

/** True anywhere the city or its sea can change the generated world. */
export function nearAlgiers(z: number): boolean {
  return z < ALGIERS_Z + SOUTH + BLEND + 3500;
}

/** Distance to the shore in metres, positive on land, clamped to ±127. */
export function algiersShore(x: number, z: number): number {
  return linear(shore, x - ALGIERS_X, z - ALGIERS_Z);
}

/** Real elevation above the sea, negative for the sea bed. */
export function algiersElevation(x: number, z: number): number {
  const u = x - ALGIERS_X;
  const v = z - ALGIERS_Z;
  const s = linear(shore, u, v);
  if (s < 0) return Math.max(-45, 0.25 + s * (s < -120 ? 0.3 : 0.1 + s * s * 1.4e-5));
  // The ground climbs from the waterline; past 70 m inland the relief is free.
  const limit = 0.25 + s * 0.24 + 600 * ramp(70, 126, s);
  return Math.min(Math.max(smooth(relief, u, v), 1.7), limit);
}

/** Share of ground under trees, 0..1. */
export function algiersGreen(x: number, z: number): number {
  return linear(green, x - ALGIERS_X, z - ALGIERS_Z);
}

/**
 * Distance from the made-up coast west and east of the real one, positive on
 * land. North of it there is only sea.
 */
export function outerShore(x: number, z: number): number {
  const u = x - ALGIERS_X;
  const v = z - ALGIERS_Z;
  const bays =
    Math.sin(u * 0.00071) * 420 + Math.sin(u * 0.0019 + 1.3) * 190 + Math.sin(u * 0.0053) * 60;
  const west = -5400 + Math.min(7000, Math.max(0, -8000 - u) * 0.28);
  const east = 2050 - Math.min(4500, Math.max(0, u - EAST) * 0.25);
  const t = ramp(-8000, EAST, u);
  const away = ramp(0, 3000, Math.max(groundRect.x - u, u - EAST));
  return v - (west * (1 - t) + east * t) + bays * away;
}

const course = data.river;
const MOUTH = ALGIERS_Z + course.z0 + course.step * (course.x.length - 1);

/** The generated river becomes the El Harrach on its way to the bay. */
export function algiersRiverX(z: number, generated: number): number {
  const v = z - ALGIERS_Z;
  if (v > course.z0 + 5000) return generated;
  const t = Math.min(Math.max((v - course.z0) / course.step, 0), course.x.length - 1.001);
  const i = Math.floor(t);
  const real = ALGIERS_X + course.x[i] + (course.x[i + 1] - course.x[i]) * (t - i);
  return real + (generated - real) * ramp(course.z0, course.z0 + 5000, v);
}

/** 1 along the river, falling to 0 where it meets the sea. */
export function riverStrength(z: number): number {
  const flowing = ramp(MOUTH - 250, MOUTH + 100, z);
  if (!geo.real) return flowing;
  // The mapped course ends south of the city; past it the relief has the valley.
  return geo.baked ? flowing * (1 - ramp(SOUTH + 50, course.z0, z - ALGIERS_Z)) : 0;
}
