import {
  HOME_BASE_ELEVATION,
  RUNWAY_X,
  RUNWAY_Z,
  SUN_DIRECTION,
  WORLD_SEED,
} from "@/lib/constants";
import { clamp } from "@/lib/math";
import {
  algiersElevation,
  algiersGreen,
  algiersRiverX,
  algiersShore,
  algiersWeight,
  nearAlgiers,
  outerShore,
  riverStrength,
} from "@/game/systems/algiers";
import { geo } from "@/game/systems/geo";
import { sampleRelief } from "@/game/systems/relief";

/**
 * Deterministic alpine world generator (pure math, no Three.js / DOM imports so
 * the exact same code runs on the main thread, in `world.worker.ts` and in Node
 * tests).
 *
 * Structure, large to small:
 *   1. A glacial trunk valley follows `getRiverCenterX(z)`; its floor carries the
 *      river, gravel bars, meadows and the home airfield terrace.
 *   2. Mountain massifs rise away from the valley. Their crests come from ridged
 *      gradient noise and their flanks from derivative-damped fbm, which starves
 *      detail on steep slopes and so reproduces eroded spurs and gullies.
 *   3. Biome masks (forest, snow, gravel, dry grass) derive from elevation, slope,
 *      aspect and moisture, and drive both the terrain material and tree scatter.
 */

export const RIVER_WATER_Y = 74;
/** Elevation around which forest gives way to alpine grass. */
export const TREE_LINE = 760;
/** Elevation around which permanent snow begins. */
export const SNOW_LINE = 930;

export type BiomeKind =
  | "airfield"
  | "river"
  | "shingle"
  | "meadow"
  | "forest"
  | "rock"
  | "snow";

export interface BiomeSample {
  kind: BiomeKind;
  height: number;
  /** Rise over run. */
  slope: number;
  moisture: number;
  treeDensity: number;
  rockDensity: number;
}

interface Vec3Out {
  set(x: number, y: number, z: number): unknown;
}

// --- Noise -----------------------------------------------------------------

/** Fast deterministic 2D integer hash → [0, 1). */
export function hash2D(ix: number, iz: number, salt = 0): number {
  let h =
    Math.imul(ix | 0, 374761393) +
    Math.imul(iz | 0, 668265263) +
    Math.imul((salt ^ WORLD_SEED) | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const GRAD_X = new Float64Array(256);
const GRAD_Z = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const a = (i / 256) * Math.PI * 2;
  GRAD_X[i] = Math.cos(a);
  GRAD_Z[i] = Math.sin(a);
}

function gradIndex(ix: number, iz: number, salt: number): number {
  let h =
    Math.imul(ix, 374761393) +
    Math.imul(iz, 668265263) +
    Math.imul(salt ^ WORLD_SEED, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) & 255;
}

// Derivative outputs of the last `gradNoise` call (avoids allocating a tuple).
let _ndx = 0;
let _ndz = 0;

/** Gradient noise in roughly [-1, 1]; writes its derivative to `_ndx/_ndz`. */
function gradNoise(x: number, z: number, salt: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const du = 30 * fx * fx * (fx * (fx - 2) + 1);
  const dv = 30 * fz * fz * (fz * (fz - 2) + 1);

  const ga = gradIndex(ix, iz, salt);
  const gb = gradIndex(ix + 1, iz, salt);
  const gc = gradIndex(ix, iz + 1, salt);
  const gd = gradIndex(ix + 1, iz + 1, salt);

  const ax = GRAD_X[ga];
  const az = GRAD_Z[ga];
  const bx = GRAD_X[gb];
  const bz = GRAD_Z[gb];
  const cx = GRAD_X[gc];
  const cz = GRAD_Z[gc];
  const dx = GRAD_X[gd];
  const dz = GRAD_Z[gd];

  const va = ax * fx + az * fz;
  const vb = bx * (fx - 1) + bz * fz;
  const vc = cx * fx + cz * (fz - 1);
  const vd = dx * (fx - 1) + dz * (fz - 1);

  const k = va - vb - vc + vd;
  const uv = u * v;
  _ndx =
    1.5 *
    (ax + u * (bx - ax) + v * (cx - ax) + uv * (ax - bx - cx + dx) +
      du * (vb - va + v * k));
  _ndz =
    1.5 *
    (az + u * (bz - az) + v * (cz - az) + uv * (az - bz - cz + dz) +
      dv * (vc - va + u * k));
  return 1.5 * (va + u * (vb - va) + v * (vc - va) + uv * k);
}

function fbm(x: number, z: number, octaves: number, salt: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += gradNoise(x, z, salt + i * 31) * amp;
    norm += amp;
    x = x * 2.03 + 17.1;
    z = z * 2.03 - 9.7;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Derivative-damped fbm: each octave is attenuated by the slope accumulated so
 * far, leaving smooth fans on flats and sharp spurs on the flanks.
 */
function erodedFbm(x: number, z: number, octaves: number, salt: number): number {
  let sum = 0;
  let amp = 1;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i < octaves; i++) {
    const n = gradNoise(x, z, salt + i * 57);
    dx += _ndx * amp * 0.9;
    dz += _ndz * amp * 0.9;
    sum += (n * amp) / (1 + dx * dx + dz * dz);
    // Rotate ~37° per octave to hide the lattice directions.
    const rx = x * 1.6 - z * 1.2;
    z = x * 1.2 + z * 1.6;
    x = rx;
    amp *= 0.5;
  }
  return sum;
}

/** Ridged multifractal in [0, 1]: sharp crests, broad valleys. */
function ridged(x: number, z: number, octaves: number, salt: number): number {
  let sum = 0;
  let amp = 0.6;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(gradNoise(x, z, salt + i * 47));
    n *= n * weight;
    weight = clamp(n * 1.6, 0.1, 1);
    sum += n * amp;
    norm += amp;
    x = x * 2.09 + 5.3;
    z = z * 2.09 + 2.9;
    amp *= 0.45;
  }
  return sum / norm;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// --- River & airfield --------------------------------------------------------

/** Centerline X of the meandering river at world z. */
export function getRiverCenterX(z: number): number {
  const x =
    -520 +
    Math.sin((z - 700) * 0.00052) * 430 +
    Math.sin((z - 700) * 0.0013) * 150 +
    Math.sin((z - 700) * 0.0031) * 95 +
    Math.sin((z - 700) * 0.0069) * 34;
  return nearAlgiers(z) ? algiersRiverX(z, x) : x;
}

/** Half-width of the wetted channel at z (metres). */
export function getRiverHalfWidth(z: number): number {
  return 40 + Math.sin(z * 0.0023 + 0.4) * 13 + Math.sin(z * 0.0083) * 8;
}

/** How strongly (0..1) a point lies on the levelled home airfield terrace. */
export function airfieldFlattenFactor(x: number, z: number): number {
  const dx = (x - (RUNWAY_X + 30)) / 150;
  const dz = (z - RUNWAY_Z) / 300;
  return 1 - smoothstep(1.0, 1.9, Math.hypot(dx, dz));
}

// --- Height --------------------------------------------------------------------

/**
 * Exact terrain elevation at world (x, z). `detail` < 1 drops the smallest
 * octaves, for occlusion marches and sun-shadow rays that only need the massif.
 */
export function sampleTerrainHeight(x: number, z: number, detail = 1): number {
  if (geo.real) return realHeight(x, z, detail);
  if (!nearAlgiers(z)) return generatedHeight(x, z, detail);

  // Real relief inside Algiers, generated mountains around it, sea to the north.
  const real = algiersWeight(x, z);
  let h = 0;
  if (real < 1) {
    const s = outerShore(x, z);
    if (s > 0) {
      const inland = smoothstep(-400, 5200, s);
      h = (generatedHeight(x, z, detail) - RIVER_WATER_Y) * inland;
      h = Math.max(h, Math.min(2.5, s * 0.03));
    } else {
      h = Math.max(-45, s * 0.1);
    }
  }
  if (real > 0) h += (algiersElevation(x, z) - h) * real;
  return carveRiver(x, z, h + RIVER_WATER_Y);
}

const _strip = { height: 0 };
/** Apron beside a runway that is level with it, and the slope beyond (metres). */
const STRIP_APRON = 70;
const STRIP_SLOPE = 220;

/**
 * Elevation data has bumps that no runway has. Near one, returns how much the
 * ground follows it, and its height in `_strip`: the mean along the centreline.
 */
function stripHeight(x: number, z: number): number {
  for (const s of geo.ground) {
    const rx = x - s.x;
    const rz = z - s.z;
    const along = rx * s.dx + rz * s.dz;
    const off = Math.max(Math.abs(rz * s.dx - rx * s.dz) - s.half, 0);
    const past = Math.max(-along, along - s.length, 0);
    const d = Math.hypot(off, past);
    if (d >= STRIP_APRON + STRIP_SLOPE) continue;
    const at = Math.min(Math.max(along, 0), s.length);
    let sum = 0;
    for (let k = -4; k <= 4; k++) {
      sum += sampleRelief(s.x + s.dx * (at + k * 90), s.z + s.dz * (at + k * 90)).elevation;
    }
    _strip.height = Math.max(sum / 9, 1.5);
    return 1 - smoothstep(STRIP_APRON, STRIP_APRON + STRIP_SLOPE, d);
  }
  return 0;
}

/** Algeria as it is: streamed relief, with the finer Algiers data where it fits. */
function realHeight(x: number, z: number, detail: number): number {
  const fine = geo.baked ? algiersWeight(x, z) : 0;
  let h = 0;
  if (fine < 1) {
    const level = stripHeight(x, z);
    const r = sampleRelief(x, z);
    // The coast is where the sea covers half of a sample. Salt lakes lie below
    // sea level, but there is no water in them: keep them just above it.
    h = Math.max(r.elevation, 1.5) * smoothstep(0.5, 0.15, r.sea) - 14 * smoothstep(0.5, 1, r.sea);
    if (detail >= 1 && r.spread > 25) {
      // Elevation data is 60 m apart: steep ground gets its crags back.
      const rough = smoothstep(25, 110, r.spread) * Math.min(r.spread, 220) * 0.07;
      h += rough * erodedFbm(x * 0.0052, z * 0.0052, 5, 1301) * (1 - smoothstep(0, 0.2, r.sea)) * (1 - level);
    }
    if (level > 0) h += (_strip.height - h) * level;
  }
  if (fine > 0) h += (algiersElevation(x, z) - h) * fine;
  h += RIVER_WATER_Y;
  return geo.baked ? carveRiver(x, z, h) : h;
}

function carveRiver(x: number, z: number, h: number): number {
  const river = riverStrength(z);
  if (river > 0) {
    const d = Math.abs(x - getRiverCenterX(z)) / getRiverHalfWidth(z);
    if (d < 2.4) {
      const bed = RIVER_WATER_Y - 2.9 + smoothstep(0.7, 2, d) * 4;
      h += (Math.min(h, bed) - h) * (1 - smoothstep(1.1, 2.4, d)) * river;
    }
  }
  return h;
}

function generatedHeight(x: number, z: number, detail: number): number {
  const full = detail >= 1;

  const warpX = gradNoise(x * 0.00021, z * 0.00021, 101) * 520;
  const warpZ = gradNoise(x * 0.00021 + 13.7, z * 0.00021 - 9.2, 211) * 520;
  const wx = x + warpX;
  const wz = z + warpZ;

  const dist = Math.abs(x - getRiverCenterX(z));
  const halfW = getRiverHalfWidth(z);

  // Massif envelope: low near the trunk valley, with side valleys elsewhere.
  const macro = 0.5 + 0.5 * fbm(wx * 0.00016, wz * 0.00016, 2, 307);
  const away = smoothstep(260, 2300, dist + warpX * 0.35);
  const massif = away * (0.42 + 0.58 * smoothstep(0.28, 0.66, macro));

  const crest = ridged(wx * 0.00036, wz * 0.00036, full ? 5 : 3, 419);
  const flank = erodedFbm(wx * 0.00085, wz * 0.00085, full ? 9 : 4, 521);

  const mountains =
    massif * (Math.pow(crest, 1.45) * 1180 + 110 + flank * 430) +
    away * flank * 60;

  // Valley floor: gentle terraces and alluvial fans.
  const floorRoll = gradNoise(x * 0.0017, z * 0.0017, 613);
  const floor =
    RIVER_WATER_Y +
    6 +
    smoothstep(halfW * 1.6, 620, dist) * (34 + floorRoll * 16) +
    (full ? gradNoise(x * 0.011, z * 0.011, 733) * 1.4 : 0);

  let h = floor + Math.max(mountains, -12);

  // River channel with braided gravel bars.
  const bar = full
    ? gradNoise(x * 0.0125, z * 0.0048, 877) * 3.1 +
      gradNoise(x * 0.041, z * 0.021, 881) * 0.9
    : 0;
  const bed =
    RIVER_WATER_Y - 2.9 + bar * 0.85 + smoothstep(0.7, 2.5, dist / halfW) * 3.6;
  h = bed + (h - bed) * smoothstep(halfW * 1.15, halfW * 3.1, dist);

  const flat = airfieldFlattenFactor(x, z);
  if (flat > 0) h += (HOME_BASE_ELEVATION - h) * flat;
  return h;
}

/** Terrain normal by central differences. */
export function sampleTerrainNormal<T extends Vec3Out>(
  x: number,
  z: number,
  out: T,
  eps = 6,
): T {
  const nx = sampleTerrainHeight(x - eps, z) - sampleTerrainHeight(x + eps, z);
  const nz = sampleTerrainHeight(x, z - eps) - sampleTerrainHeight(x, z + eps);
  const ny = 2 * eps;
  const inv = 1 / Math.hypot(nx, ny, nz);
  out.set(nx * inv, ny * inv, nz * inv);
  return out;
}

/** Concavity-based ambient occlusion in [0.4, 1] from averaged ring heights. */
export function occlusionFromRings(
  h: number,
  avgNear: number,
  nearR: number,
  avgFar: number,
  farR: number,
): number {
  const near = Math.max(0, (avgNear - h) / nearR);
  const far = Math.max(0, (avgFar - h) / farR);
  return clamp(1 - near * 1.1 - far * 0.9, 0.4, 1);
}

/**
 * Soft sun visibility (0 = in mountain shadow, 1 = lit) at a point `lift` metres
 * above height `h`, marched through the massif-scale heightfield.
 */
export function sampleSunVisibility(
  x: number,
  z: number,
  h: number,
  lift = 3,
): number {
  const [sx, sy, sz] = SUN_DIRECTION;
  const horiz = Math.hypot(sx, sz);
  const ux = sx / horiz;
  const uz = sz / horiz;
  const rise = sy / horiz;
  let vis = 1;
  let t = 60;
  for (let i = 0; i < 11; i++) {
    const ray = h + lift + rise * t;
    if (ray > (geo.real ? 3100 : 1900)) break;
    const gap = ray - sampleTerrainHeight(x + ux * t, z + uz * t, 0);
    // Penumbra widens with distance to the occluder.
    const v = 0.5 + gap / (t * 0.09 + 14);
    if (v < vis) vis = v;
    if (vis <= 0) return 0;
    t *= 1.42;
  }
  return smoothstep(0, 1, clamp(vis, 0, 1));
}

// --- Biomes ----------------------------------------------------------------------

export interface SurfaceMasks {
  forest: number;
  snow: number;
  gravel: number;
  /** 0 = lush valley grass, 1 = dry alpine grass. */
  dry: number;
}

const _masks: SurfaceMasks = { forest: 0, snow: 0, gravel: 0, dry: 0 };

/**
 * Surface cover at a point. `slope` is rise over run and `nz` the normal's z
 * (sun side is +x/+z, so shaded aspects hold snow lower). Returns a shared
 * object: copy the fields out before calling again.
 */
export function surfaceMasks(
  x: number,
  z: number,
  h: number,
  slope: number,
  nz: number,
): SurfaceMasks {
  const real = (geo.real ? geo.baked : nearAlgiers(z)) ? algiersWeight(x, z) : 0;
  if (real > 0.5) {
    const s = algiersShore(x, z);
    _masks.forest = smoothstep(0.28, 0.7, algiersGreen(x, z)) * smoothstep(15, 40, s);
    _masks.snow = 0;
    _masks.gravel = 1 - smoothstep(4, 22, s);
    _masks.dry = 0.6;
    return _masks;
  }
  if (geo.real) {
    const r = sampleRelief(x, z);
    _masks.forest = smoothstep(0.3, 0.7, r.wood) * (1 - smoothstep(0.9, 1.3, slope));
    _masks.snow = 0;
    _masks.gravel = smoothstep(0.1, 0.4, r.sea);
    _masks.dry = 0.7;
    return _masks;
  }
  const patch = gradNoise(x * 0.0021, z * 0.0021, 941);
  const fine = gradNoise(x * 0.012, z * 0.012, 977);
  const flat = airfieldFlattenFactor(x, z);
  const aboveWater = h - RIVER_WATER_Y;
  const riverDist =
    Math.abs(x - getRiverCenterX(z)) / getRiverHalfWidth(z);

  _masks.gravel =
    (1 - smoothstep(1.9, 2.7, riverDist + fine * 0.5)) *
    (1 - smoothstep(4, 8, aboveWater)) *
    (1 - flat);

  _masks.snow =
    smoothstep(-90, 130, h - SNOW_LINE + patch * 130 + fine * 60 - nz * 190) *
    (1 - smoothstep(1.0, 1.6, slope));

  const treeLine = TREE_LINE + patch * 120 + fine * 40;
  const clearing = smoothstep(
    -0.34,
    -0.06,
    gradNoise(x * 0.0034 + 7.7, z * 0.0034, 829) + fine * 0.22,
  );
  // Open pasture along the valley floor, closed forest on the slopes.
  const pasture = smoothstep(0.1, 0.26, slope + patch * 0.1 + fine * 0.05);
  _masks.forest =
    smoothstep(10, 20, aboveWater) *
    (1 - smoothstep(-150, 30, h - treeLine)) *
    (1 - smoothstep(0.82, 1.08, slope + fine * 0.1)) *
    clearing *
    pasture *
    (1 - smoothstep(0.0, 0.12, flat));

  _masks.dry = clamp(
    smoothstep(320, 900, h + patch * 160) + 0.22 + patch * 0.25,
    0,
    1,
  );
  return _masks;
}

/** Classify a point and report scatter densities. */
export function sampleBiome(x: number, z: number): BiomeSample {
  const height = sampleTerrainHeight(x, z);
  const gx = (sampleTerrainHeight(x + 6, z) - height) / 6;
  const gz = (sampleTerrainHeight(x, z + 6) - height) / 6;
  const slope = Math.hypot(gx, gz);
  const nz = -gz / Math.hypot(gx, 1, gz);
  const m = surfaceMasks(x, z, height, slope, nz);
  const moisture = 1 - m.dry;

  let kind: BiomeKind = "meadow";
  if (airfieldFlattenFactor(x, z) > 0.5) kind = "airfield";
  else if (height < RIVER_WATER_Y) kind = "river";
  else if (m.gravel > 0.5) kind = "shingle";
  else if (m.snow > 0.5) kind = "snow";
  else if (slope > 0.95) kind = "rock";
  else if (m.forest > 0.35) kind = "forest";

  const treeDensity =
    kind === "airfield" || kind === "river" ? 0 : m.forest;
  const rockDensity =
    kind === "airfield"
      ? 0
      : clamp(0.06 + m.gravel * 0.5 + smoothstep(0.5, 1, slope) * 0.5, 0, 1);
  return { kind, height, slope, moisture, treeDensity, rockDensity };
}
