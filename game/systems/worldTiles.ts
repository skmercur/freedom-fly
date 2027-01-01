import {
  SCENERY_CELL_SIZE,
  TERRAIN_TILE_SEGS,
  TREE_SPACING,
} from "@/lib/constants";
import { algiersWeight, nearAlgiers } from "@/game/systems/algiers";
import { geo } from "@/game/systems/geo";
import {
  hash2D,
  occlusionFromRings,
  sampleSunVisibility,
  sampleTerrainHeight,
  surfaceMasks,
} from "@/game/systems/proceduralWorld";

/**
 * Pure builders for terrain tiles and scatter cells. They run inside
 * `world.worker.ts`; everything returned is a transferable typed array.
 */

const N = TERRAIN_TILE_SEGS;
const ROW = N + 1;
/** Grid vertices plus one skirt vertex per border vertex. */
export const TILE_VERTEX_COUNT = ROW * ROW + 4 * ROW;

export interface TileData {
  position: Float32Array;
  /** xyz = normal. */
  normal: Float32Array;
  /** Parent-LOD normal x/z, height delta to parent surface, tile size. */
  morph: Float32Array;
  /** Forest, snow, gravel, dry grass (unorm8). */
  mask: Uint8Array;
  /** Ambient occlusion, sun visibility, unused, unused (unorm8). */
  bake: Uint8Array;
  minY: number;
  maxY: number;
}

const BORDER = 2;
const GRID = ROW + BORDER * 2;
const _grid = new Float64Array(GRID * GRID);
/** Light is baked at every second vertex, or every fourth on the finest tiles,
 *  where it changes over far longer distances than the ground does. */
const FINE_TILE = 640;
const _ao = new Float32Array((N / 2 + 1) ** 2);
const _sun = new Float32Array((N / 2 + 1) ** 2);

const RING: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Baked AO + sun visibility at one point, from massif-scale heights. */
function bakeLight(x: number, z: number, out: { ao: number; sun: number }): void {
  const h = sampleTerrainHeight(x, z, 0);
  let near = 0;
  let far = 0;
  for (const [rx, rz] of RING) {
    near += sampleTerrainHeight(x + rx * 60, z + rz * 60, 0);
    far += sampleTerrainHeight(x + rx * 260, z + rz * 260, 0);
  }
  out.ao = occlusionFromRings(h, near / 4, 60, far / 4, 260);
  out.sun = sampleSunVisibility(x, z, h);
}

const _light = { ao: 1, sun: 1 };

/** Build one terrain tile with its min corner at (x0, z0). */
export function buildTerrainTile(x0: number, z0: number, size: number): TileData {
  const step = size / N;
  const position = new Float32Array(TILE_VERTEX_COUNT * 3);
  const normal = new Float32Array(TILE_VERTEX_COUNT * 3);
  const morph = new Float32Array(TILE_VERTEX_COUNT * 4);
  const mask = new Uint8Array(TILE_VERTEX_COUNT * 4);
  const bake = new Uint8Array(TILE_VERTEX_COUNT * 4);

  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      _grid[j * GRID + i] = sampleTerrainHeight(
        x0 + (i - BORDER) * step,
        z0 + (j - BORDER) * step,
      );
    }
  }
  const H = (i: number, j: number) => _grid[(j + BORDER) * GRID + i + BORDER];

  const stride = size <= FINE_TILE ? 4 : 2;
  const BROW = N / stride + 1;
  for (let j = 0; j < BROW; j++) {
    for (let i = 0; i < BROW; i++) {
      bakeLight(x0 + i * stride * step, z0 + j * stride * step, _light);
      _ao[j * BROW + i] = _light.ao;
      _sun[j * BROW + i] = _light.sun;
    }
  }
  const lightAt = (f: Float32Array, i: number, j: number) => {
    const i0 = Math.min(Math.floor(i / stride), BROW - 2);
    const j0 = Math.min(Math.floor(j / stride), BROW - 2);
    const u = i / stride - i0;
    const v = j / stride - j0;
    const a = f[j0 * BROW + i0] * (1 - u) + f[j0 * BROW + i0 + 1] * u;
    const b = f[(j0 + 1) * BROW + i0] * (1 - u) + f[(j0 + 1) * BROW + i0 + 1] * u;
    return a * (1 - v) + b * v;
  };

  let minY = Infinity;
  let maxY = -Infinity;

  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const v = j * ROW + i;
      const h = H(i, j);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;

      const gx = (H(i + 1, j) - H(i - 1, j)) / (2 * step);
      const gz = (H(i, j + 1) - H(i, j - 1)) / (2 * step);
      const inv = 1 / Math.hypot(gx, 1, gz);

      // Parent surface under this vertex. Triangles split along the
      // (+x, 0)–(0, +z) diagonal, so odd/odd vertices sit on that edge.
      const oi = i & 1;
      const oj = j & 1;
      let parentH = h;
      if (oi && oj) parentH = (H(i + 1, j - 1) + H(i - 1, j + 1)) / 2;
      else if (oi) parentH = (H(i - 1, j) + H(i + 1, j)) / 2;
      else if (oj) parentH = (H(i, j - 1) + H(i, j + 1)) / 2;
      const pgx = (H(i + 2, j) - H(i - 2, j)) / (4 * step);
      const pgz = (H(i, j + 2) - H(i, j - 2)) / (4 * step);
      const pinv = 1 / Math.hypot(pgx, 1, pgz);

      position[v * 3] = i * step;
      position[v * 3 + 1] = h;
      position[v * 3 + 2] = j * step;
      normal[v * 3] = -gx * inv;
      normal[v * 3 + 1] = inv;
      normal[v * 3 + 2] = -gz * inv;
      morph[v * 4] = -pgx * pinv;
      morph[v * 4 + 1] = -pgz * pinv;
      morph[v * 4 + 2] = parentH - h;
      morph[v * 4 + 3] = size;

      const m = surfaceMasks(
        x0 + i * step,
        z0 + j * step,
        h,
        Math.hypot(gx, gz),
        -gz * inv,
      );
      mask[v * 4] = m.forest * 255;
      mask[v * 4 + 1] = m.snow * 255;
      mask[v * 4 + 2] = m.gravel * 255;
      mask[v * 4 + 3] = m.dry * 255;
      bake[v * 4] = lightAt(_ao, i, j) * 255;
      bake[v * 4 + 1] = lightAt(_sun, i, j) * 255;
    }
  }

  // Skirts: border vertices repeated below the surface hide LOD seams.
  const drop = size * 0.05;
  for (let side = 0; side < 4; side++) {
    for (let k = 0; k <= N; k++) {
      const i = side === 0 || side === 1 ? k : side === 2 ? 0 : N;
      const j = side === 0 ? 0 : side === 1 ? N : k;
      const src = j * ROW + i;
      const dst = ROW * ROW + side * ROW + k;
      position.copyWithin(dst * 3, src * 3, src * 3 + 3);
      position[dst * 3 + 1] -= drop;
      normal.copyWithin(dst * 3, src * 3, src * 3 + 3);
      morph.copyWithin(dst * 4, src * 4, src * 4 + 4);
      mask.copyWithin(dst * 4, src * 4, src * 4 + 4);
      bake.copyWithin(dst * 4, src * 4, src * 4 + 4);
    }
  }
  return { position, normal, morph, mask, bake, minY, maxY };
}

/** Index buffer shared by every tile (surface + four skirts). */
export function buildTileIndices(): Uint16Array {
  const out = new Uint16Array((N * N + 4 * N) * 6);
  let p = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * ROW + i;
      const b = a + 1;
      const c = a + ROW;
      const d = c + 1;
      out.set([a, c, b, b, c, d], p);
      p += 6;
    }
  }
  for (let side = 0; side < 4; side++) {
    for (let k = 0; k < N; k++) {
      const at = (q: number) =>
        side === 0 ? q : side === 1 ? N * ROW + q : side === 2 ? q * ROW : q * ROW + N;
      const a = at(k);
      const b = at(k + 1);
      const c = ROW * ROW + side * ROW + k;
      const d = c + 1;
      // Wind outward: north (-z) and east (+x) skirts share one order.
      if (side === 0 || side === 3) out.set([a, b, c, b, d, c], p);
      else out.set([a, c, b, b, c, d], p);
      p += 6;
    }
  }
  return out;
}

// --- Scatter -----------------------------------------------------------------

export interface ScatterData {
  /**
   * Trees as (x, y, z, code), in random order so any prefix is an even
   * thinning. code = species * 1000 + scale * 100 (integer part) + sun * 0.99.
   */
  trees: Float32Array;
  /** Rocks as (x, y, z, scale, yaw, variant). */
  rocks: Float32Array;
  minY: number;
  maxY: number;
}

export const TREE_STRIDE = 4;
export const ROCK_STRIDE = 6;

const LIGHT_N = 8;
const _cellSun = new Float32Array((LIGHT_N + 1) * (LIGHT_N + 1));

/** Deterministic tree and rock placement for scatter cell (cx, cz). */
export function buildScatterCell(cx: number, cz: number): ScatterData {
  const S = SCENERY_CELL_SIZE;
  const x0 = cx * S;
  const z0 = cz * S;
  const per = Math.floor(S / TREE_SPACING);
  const pitch = S / per;
  const trees: number[][] = [];
  // In real places trees only stand where the map has woods and parks.
  const city = geo.real || (nearAlgiers(z0) && algiersWeight(x0 + S / 2, z0 + S / 2) > 0.3);
  let minY = Infinity;
  let maxY = -Infinity;

  for (let j = 0; j <= LIGHT_N; j++) {
    for (let i = 0; i <= LIGHT_N; i++) {
      const x = x0 + (i / LIGHT_N) * S;
      const z = z0 + (j / LIGHT_N) * S;
      _cellSun[j * (LIGHT_N + 1) + i] = sampleSunVisibility(
        x,
        z,
        sampleTerrainHeight(x, z, 0),
        12,
      );
    }
  }
  const sunAt = (x: number, z: number) => {
    const u = Math.min(((x - x0) / S) * LIGHT_N, LIGHT_N - 1e-4);
    const v = Math.min(((z - z0) / S) * LIGHT_N, LIGHT_N - 1e-4);
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    const w = LIGHT_N + 1;
    const a = _cellSun[j * w + i] * (1 - fu) + _cellSun[j * w + i + 1] * fu;
    const b =
      _cellSun[(j + 1) * w + i] * (1 - fu) + _cellSun[(j + 1) * w + i + 1] * fu;
    return a * (1 - fv) + b * fv;
  };

  for (let j = 0; j < per; j++) {
    for (let i = 0; i < per; i++) {
      const gi = cx * per + i;
      const gj = cz * per + j;
      const x = x0 + (i + hash2D(gi, gj, 10)) * pitch;
      const z = z0 + (j + hash2D(gi, gj, 11)) * pitch;
      const h = sampleTerrainHeight(x, z);
      const gx = (sampleTerrainHeight(x + 5, z) - h) / 5;
      const gz = (sampleTerrainHeight(x, z + 5) - h) / 5;
      const inv = 1 / Math.hypot(gx, 1, gz);
      const slope = Math.hypot(gx, gz);
      const m = surfaceMasks(x, z, h, slope, -gz * inv);
      // A few lone trees stand in open pasture outside closed forest.
      const lone = !city && m.gravel < 0.1 && slope < 0.5 && h > 84 && h < 700 ? 0.012 : 0;
      // Shrubs gather in drifts along the meadows and up to the forest edge.
      const shrub =
        !city && m.gravel < 0.2 && slope < 0.75 && h > 82 && h < 820
          ? 0.16 * Math.max(0, hash2D(gi >> 2, gj >> 2, 18) - 0.55) * 2.2
          : 0;
      const roll = hash2D(gi, gj, 12);
      const density = Math.max(m.forest, lone);
      if (roll > density + shrub || density + shrub < 0.01) continue;
      if (!geo.real && Math.abs(x - 30) < 190 && Math.abs(z - 700) < 420) continue;
      // Keep the approach from the valley clear, widening with distance.
      if (!geo.real && z > 900 && z < 2600 && Math.abs(x) < 50 + (z - 900) * 0.1) continue;
      if (roll > density) {
        const s = 0.1 + hash2D(gi, gj, 13) * 0.14;
        const c = 2000 + Math.round(s * 100) + sunAt(x, z) * 0.99;
        trees.push([x, h - s * 4.5, z, c, hash2D(gi, gj, 17)]);
        continue;
      }

      // Broadleaf on low ground, spruce above; two spruce shapes.
      const leafy = hash2D(gi, gj, 15) < (city ? (geo.real ? 0.7 : 0.86) : 0.55) * (city ? 1 : Math.max(0, 1 - (h - 90) / 260));
      const species = leafy ? 2 : hash2D(gi, gj, 16) < 0.55 ? 0 : 1;
      // Trees shrink toward the timberline and at forest edges.
      const vigour = 0.55 + 0.45 * Math.min(1, m.forest * 1.3);
      const alt = geo.real ? 1 : Math.max(0.45, 1 - Math.max(0, h - 450) / 700);
      const scale = (0.62 + hash2D(gi, gj, 13) * 0.66) * vigour * alt;
      const code =
        species * 1000 + Math.round(scale * 100) + sunAt(x, z) * 0.99;
      trees.push([x, h - 0.35, z, code, hash2D(gi, gj, 17)]);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }
  trees.sort((a, b) => a[4] - b[4]);

  const rocks: number[] = [];
  for (let i = 0; i < (city ? 0 : 26); i++) {
    const x = x0 + hash2D(cx * 31 + i, cz * 17, 20) * S;
    const z = z0 + hash2D(cx * 19, cz * 29 + i, 21) * S;
    if (Math.abs(x - 30) < 210 && Math.abs(z - 700) < 440) continue;
    const h = sampleTerrainHeight(x, z);
    const gx = (sampleTerrainHeight(x + 5, z) - h) / 5;
    const gz = (sampleTerrainHeight(x, z + 5) - h) / 5;
    const slope = Math.hypot(gx, gz);
    const m = surfaceMasks(x, z, h, slope, 0);
    const density = Math.min(1, 0.08 + m.gravel * 0.8 + Math.max(0, slope - 0.45));
    if (hash2D(cx + i * 5, cz + i * 9, 22) > density || slope > 1.1) continue;
    const r = hash2D(cx + i * 3, cz - i * 7, 23);
    // Many small boulders, few large ones; river stones stay small.
    const scale = (0.5 + r * r * r * 5) * (m.gravel > 0.3 ? 0.55 : 1);
    rocks.push(
      x,
      h - scale * 0.25,
      z,
      scale,
      hash2D(cx - i * 11, cz + i, 24) * Math.PI * 2,
      Math.floor(hash2D(cx, cz + i, 25) * 3),
    );
    if (h < minY) minY = h;
    if (h > maxY) maxY = h;
  }

  const treeArr = new Float32Array(trees.length * TREE_STRIDE);
  for (let i = 0; i < trees.length; i++) {
    for (let k = 0; k < TREE_STRIDE; k++) treeArr[i * TREE_STRIDE + k] = trees[i][k];
  }
  if (minY === Infinity) {
    minY = maxY = sampleTerrainHeight(x0 + S / 2, z0 + S / 2);
  }
  return { trees: treeArr, rocks: new Float32Array(rocks), minY, maxY };
}
