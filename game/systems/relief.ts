import { tileU, tileV } from "@/game/systems/geo";

/**
 * Streamed relief of Algeria: elevation, woods and open sea per map tile.
 * `relief.worker.ts` makes the tiles, `reliefStream.ts` hands them to every
 * thread that samples the ground. No DOM or Three.js in here.
 */
export const RELIEF_ZOOM = 11;
export const RELIEF_SIZE = 256;

export interface ReliefTile {
  x: number;
  y: number;
  /** (metres + 1000) * 8, row by row from the north-west corner. */
  elevation: Uint16Array;
  /** Woods in the high half of each byte, sea in the low half. */
  cover: Uint8Array;
}

const S = RELIEF_SIZE;
const tiles = new Map<number, ReliefTile>();
const key = (x: number, y: number) => y * 2 ** RELIEF_ZOOM + x;
let last: ReliefTile | undefined;

export function addReliefTile(t: ReliefTile): void {
  tiles.set(key(t.x, t.y), t);
}
export function clearRelief(): void {
  tiles.clear();
  last = undefined;
}
export const hasReliefTile = (x: number, y: number): boolean => tiles.has(key(x, y));
export const reliefTiles = (): Iterable<ReliefTile> => tiles.values();

/** Raw elevation used where nothing has loaded: flat land just above the sea. */
const FLAT = (2 + 1000) * 8;

/** Results of the last `sampleRelief`, which would otherwise allocate. */
export const reliefAt = {
  /** Metres above the sea. */
  elevation: 0,
  /** Share of woods and of sea, 0..1. */
  wood: 0,
  sea: 0,
  /** Height range of the surrounding samples: how rugged the place is. */
  spread: 0,
};

const _e = new Float64Array(9);
const _c = new Uint8Array(9);
const _w = new Float64Array(3);

/** Quadratic B-spline over the nearest 3 x 3 samples, about 60 m apart. */
export function sampleRelief(x: number, z: number): typeof reliefAt {
  const u = tileU(x, RELIEF_ZOOM) * S - 0.5;
  const v = tileV(z, RELIEF_ZOOM) * S - 0.5;
  const i = Math.round(u);
  const j = Math.round(v);
  const px = i & (S - 1);
  const py = j & (S - 1);
  const tx = i >> 8;
  const ty = j >> 8;

  if (px > 0 && py > 0 && px < S - 1 && py < S - 1) {
    if (!last || last.x !== tx || last.y !== ty) last = tiles.get(key(tx, ty));
    const t = last;
    for (let b = 0, n = 0; b < 3; b++) {
      const row = (py + b - 1) * S + px - 1;
      for (let a = 0; a < 3; a++, n++) {
        _e[n] = t ? t.elevation[row + a] : FLAT;
        _c[n] = t ? t.cover[row + a] : 0;
      }
    }
  } else {
    for (let b = 0, n = 0; b < 3; b++) {
      for (let a = 0; a < 3; a++, n++) {
        const gi = i + a - 1;
        const gj = j + b - 1;
        const t = tiles.get(key(gi >> 8, gj >> 8));
        const at = (gj & (S - 1)) * S + (gi & (S - 1));
        _e[n] = t ? t.elevation[at] : FLAT;
        _c[n] = t ? t.cover[at] : 0;
      }
    }
  }

  const fx = u - i;
  const fy = v - j;
  const ax = 0.5 * (0.5 - fx) ** 2;
  const bx = 0.75 - fx * fx;
  const cx = 0.5 * (0.5 + fx) ** 2;
  _w[0] = 0.5 * (0.5 - fy) ** 2;
  _w[1] = 0.75 - fy * fy;
  _w[2] = 0.5 * (0.5 + fy) ** 2;
  let e = 0;
  let wood = 0;
  let sea = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let b = 0; b < 3; b++) {
    for (let a = 0; a < 3; a++) {
      const n = b * 3 + a;
      const w = _w[b] * (a === 0 ? ax : a === 1 ? bx : cx);
      e += _e[n] * w;
      wood += (_c[n] >> 4) * w;
      sea += (_c[n] & 15) * w;
      if (_e[n] < lo) lo = _e[n];
      if (_e[n] > hi) hi = _e[n];
    }
  }
  reliefAt.elevation = e / 8 - 1000;
  reliefAt.wood = wood / 15;
  reliefAt.sea = sea / 15;
  reliefAt.spread = (hi - lo) / 8;
  return reliefAt;
}
