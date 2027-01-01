import { unzlibSync } from "three/examples/jsm/libs/fflate.module.js";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { hash2D, sampleTerrainHeight } from "@/game/systems/proceduralWorld";

/**
 * Turns the building file of scripts/algiers/bake.mjs into meshes, one square
 * kilometre at a time. Runs in `city.worker.ts`.
 */
export const CITY_CELL = 1000;
/** Coordinates are stored in fifths of a metre. */
const UNIT = 0.2;

/** Building styles of the file, and facade layers of scripts/blender/facades.py. */
export const Style = { HAUSSMANN: 0, FLATS: 1, CASBAH: 2, SLAB: 3, OFFICE: 4, SHED: 5, VILLA: 6 } as const;
const Layer = { HAUSSMANN: 0, FLATS: 1, CASBAH: 2, SLAB: 3, OFFICE: 4, STREET: 5, ROOF: 6, TILES: 7, SHED: 8 } as const;
export const FACADE_LAYERS = 9;
const WALL_OF = [Layer.HAUSSMANN, Layer.FLATS, Layer.CASBAH, Layer.SLAB, Layer.OFFICE, Layer.SHED, Layer.FLATS];
const FLOOR_OF = [3.5, 3.05, 3.05, 3.05, 3.3, 3.05, 3.05];
/** No ground floor of its own. */
const NO_STREET = 255;
/** Metres of facade per texture bay. */
const BAY = 3.2;

/** Plaster colours of the white city, as sRGB multipliers of the facade sheet. */
const PLASTER = [
  [255, 253, 246], [250, 246, 236], [255, 250, 238], [244, 236, 220], [250, 240, 214],
  [240, 224, 196], [236, 214, 186], [228, 226, 220], [246, 230, 216],
] as const;

export interface CityCell {
  ix: number;
  iz: number;
  count: number;
  offset: number;
}

/** 0 = every wall and roof edge, 1 = plain boxes, 2 = large buildings only. */
export type CityLod = 0 | 1 | 2;

export interface CityMesh {
  position: Float32Array;
  normal: Int8Array;
  /** Along the wall in bays and up it in floors. */
  uv: Float32Array;
  /** Facade layer, row of the street-level sheet, paint and its parameter. */
  info: Uint8Array;
  color: Uint8Array;
  index: Uint32Array;
  minY: number;
  maxY: number;
  /** LOD 0 only: minX, minZ, maxX, maxZ, roof height, first corner, corners. */
  solids: Float32Array;
  corners: Float32Array;
}
export const SOLID_STRIDE = 7;

/** Where the builder gets its buildings from: the Algiers file, or a map tile. */
export interface CitySource {
  /** Build in earth colours instead of white plaster. */
  readonly earthen?: boolean;
  /** Visit each building: corners as x, z pairs in world metres, clockwise from above. */
  read(
    cell: CityCell,
    visit: (corners: Float64Array, style: number, second: boolean, floors: number, i: number, plaster?: readonly number[]) => void,
  ): void;
  /** Add whatever in the cell is more than walls and a roof. */
  extras?(cell: CityCell, site: Site): void;
}

/** What `CitySource.extras` builds into. */
export interface Site {
  b: Buffers;
  lod: CityLod;
  /** World position of the mesh's origin. */
  ox: number;
  oz: number;
  /** Stretch the mesh's height range. */
  grow(low: number, high: number): void;
  /** Make the area inside the corners (world x, z pairs) solid up to `top`. */
  solid(corners: ArrayLike<number>, top: number): void;
}

export class CityFile implements CitySource {
  readonly cells: CityCell[] = [];
  private readonly bytes: Uint8Array;
  private at = 0;

  constructor(packed: ArrayBuffer) {
    const all = unzlibSync(new Uint8Array(packed));
    const view = new DataView(all.buffer, all.byteOffset);
    const n = view.getInt32(0, true);
    for (let i = 0; i < n; i++) {
      const o = 4 + i * 16;
      this.cells.push({
        ix: view.getInt32(o, true),
        iz: view.getInt32(o + 4, true),
        count: view.getInt32(o + 8, true),
        offset: view.getInt32(o + 12, true),
      });
    }
    this.bytes = all.subarray(4 + n * 16);
  }

  private varint(): number {
    let v = 0;
    let scale = 1;
    let b: number;
    do {
      b = this.bytes[this.at++];
      v += (b & 127) * scale;
      scale *= 128;
    } while (b > 127);
    return v % 2 === 1 ? -(v + 1) / 2 : v / 2;
  }

  read(cell: CityCell, visit: Parameters<CitySource["read"]>[1]): void {
    this.at = cell.offset;
    let qx = (cell.ix * CITY_CELL) / UNIT;
    let qz = (cell.iz * CITY_CELL) / UNIT;
    for (let i = 0; i < cell.count; i++) {
      const n = this.bytes[this.at++];
      const style = this.bytes[this.at++];
      const floors = this.bytes[this.at++];
      const corners = new Float64Array(n * 2);
      for (let k = 0; k < n; k++) {
        qx += this.varint();
        qz += this.varint();
        corners[k * 2] = ALGIERS_X + qx * UNIT;
        corners[k * 2 + 1] = ALGIERS_Z + qz * UNIT;
      }
      visit(corners, style & 7, (style & 8) !== 0, floors, i);
    }
  }
}

/** A rectangle on the ground: centre, unit long axis, half length and half width. */
export interface Box {
  x: number;
  z: number;
  ux: number;
  uz: number;
  a: number;
  b: number;
}

/** Smallest rectangle around the corners. */
export function fitBox(c: Float64Array): Box {
  let best = { area: Infinity, x: 0, z: 0, ux: 1, uz: 0, a: 1, b: 1 };
  const n = c.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = c[j * 2] - c[i * 2];
    const dz = c[j * 2 + 1] - c[i * 2 + 1];
    const len = Math.hypot(dx, dz);
    if (len < 1) continue;
    const ux = dx / len;
    const uz = dz / len;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let k = 0; k < n; k++) {
      const a = c[k * 2] * ux + c[k * 2 + 1] * uz;
      const b = -c[k * 2] * uz + c[k * 2 + 1] * ux;
      a0 = Math.min(a0, a); a1 = Math.max(a1, a);
      b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    const area = (a1 - a0) * (b1 - b0);
    if (area < best.area) {
      const a = (a0 + a1) / 2;
      const b = (b0 + b1) / 2;
      const along = a1 - a0 >= b1 - b0;
      best = {
        area,
        x: a * ux - b * uz,
        z: a * uz + b * ux,
        ux: along ? ux : -uz,
        uz: along ? uz : ux,
        a: (along ? a1 - a0 : b1 - b0) / 2,
        b: (along ? b1 - b0 : a1 - a0) / 2,
      };
    }
  }
  return best;
}

const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number =>
  (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

/** Ear clipping for the small polygons at hand; the corners run one way round. */
export function triangulate(c: ArrayLike<number>, sign: number): number[] {
  const left = Array.from({ length: c.length / 2 }, (_, i) => i);
  const out: number[] = [];
  let guard = left.length * left.length;
  while (left.length > 3 && guard-- > 0) {
    let cut = -1;
    for (let i = 0; i < left.length; i++) {
      const p = left[(i + left.length - 1) % left.length];
      const q = left[i];
      const r = left[(i + 1) % left.length];
      const [ax, az, bx, bz, dx, dz] = [c[p * 2], c[p * 2 + 1], c[q * 2], c[q * 2 + 1], c[r * 2], c[r * 2 + 1]];
      if (cross(ax, az, bx, bz, dx, dz) * sign <= 0) continue;
      const blocked = left.some((k) => {
        if (k === p || k === q || k === r) return false;
        const x = c[k * 2], z = c[k * 2 + 1];
        // Holes are joined to their outline by a cut, which has every point twice.
        if ((x === ax && z === az) || (x === bx && z === bz) || (x === dx && z === dz)) return false;
        return cross(ax, az, bx, bz, x, z) * sign >= 0 && cross(bx, bz, dx, dz, x, z) * sign >= 0 && cross(dx, dz, ax, az, x, z) * sign >= 0;
      });
      if (!blocked) { cut = i; break; }
    }
    if (cut < 0) cut = 0;
    out.push(left[(cut + left.length - 1) % left.length], left[cut], left[(cut + 1) % left.length]);
    left.splice(cut, 1);
  }
  out.push(left[0], left[1], left[2]);
  return out;
}

/** How the facade material paints a surface that is not on the facade sheet. */
export const Paint = { SHEET: 0, PLAIN: 1, FOOTBALL: 2, COURT: 3, TRACK: 4, SEATS: 5, ARCHES: 6, WATER: 7 } as const;

export class Buffers {
  position: number[] = [];
  normal: number[] = [];
  uv: number[] = [];
  info: number[] = [];
  color: number[] = [];
  index: number[] = [];

  vertex(x: number, y: number, z: number, n: readonly number[], u: number, v: number, layer: number, street: number, tint: readonly number[]): number {
    this.position.push(x, y, z);
    this.normal.push(n[0] * 127, n[1] * 127, n[2] * 127, 0);
    this.uv.push(u, v);
    this.info.push(layer, street, 0, 0);
    this.color.push(tint[0], tint[1], tint[2], 255);
    return this.position.length / 3 - 1;
  }

  /** A vertex with a paint of its own; `a` and `b` (0..255) are its parameters. */
  paint(x: number, y: number, z: number, n: readonly number[], u: number, v: number, paint: number, tint: readonly number[], a = 0, b = 255): number {
    this.position.push(x, y, z);
    this.normal.push(n[0] * 127, n[1] * 127, n[2] * 127, 0);
    this.uv.push(u, v);
    this.info.push(Layer.ROOF, NO_STREET, paint, a);
    this.color.push(tint[0], tint[1], tint[2], b);
    return this.position.length / 3 - 1;
  }
}

const UP = [0, 1, 0] as const;
const WHITE = [1, 1, 1] as const;
const EARTH = [0.98, 0.84, 0.67] as const;

/** Build some cells as one mesh with its origin at (ox, 0, oz). */
export function buildCity(file: CitySource, cells: CityCell[], lod: CityLod, ox: number, oz: number): CityMesh {
  const b = new Buffers();
  const solids: number[] = [];
  const allCorners: number[] = [];
  let minY = Infinity;
  let maxY = -Infinity;

  const earth = file.earthen ? EARTH : WHITE;

  const solid = (c: ArrayLike<number>, top: number) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    const first = allCorners.length / 2;
    for (let k = 0; k < c.length; k += 2) {
      const x = c[k] - ox, z = c[k + 1] - oz;
      allCorners.push(x, z);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    solids.push(x0, z0, x1, z1, top, first, c.length / 2);
  };
  const site: Site = {
    b, lod, ox, oz,
    grow: (low, high) => {
      minY = Math.min(minY, low);
      maxY = Math.max(maxY, high);
    },
    solid: (c, top) => {
      if (lod === 0) solid(c, top);
    },
  };
  if (file.extras) for (const cell of cells) file.extras(cell, site);

  for (const cell of cells) file.read(cell, (raw, style, second, floors, i, own) => {
    let area = 0;
    for (let k = 0, n = raw.length / 2; k < n; k++) {
      const j = (k + 1) % n;
      area += raw[k * 2] * raw[j * 2 + 1] - raw[j * 2] * raw[k * 2 + 1];
    }
    const sign = Math.sign(area);
    area = Math.abs(area) / 2;
    const r = (salt: number) => hash2D(cell.ix * 7919 + i, cell.iz * 104729 - i * 3, salt);
    const height = floors * FLOOR_OF[style] + (style === Style.SHED ? 1 : 0.9);
    if (lod === 1 && area < 42) return;
    if (lod === 2 && area < 330 && height < 21) return;

    // From afar a building is its box.
    const box = lod > 0 || raw.length === 8 ? fitBox(raw) : null;
    let c = raw;
    let turn = sign;
    if (lod > 0 && box) {
      const fill = Math.sqrt(Math.min(1, area / (4 * box.a * box.b)));
      const ax = box.ux * box.a * fill, az = box.uz * box.a * fill;
      const bx = -box.uz * box.b * fill, bz = box.ux * box.b * fill;
      c = new Float64Array([box.x - ax - bx, box.z - az - bz, box.x + ax - bx, box.z + az - bz, box.x + ax + bx, box.z + az + bz, box.x - ax + bx, box.z - az + bz]);
      turn = 1;
    }
    const n = c.length / 2;

    let low = Infinity;
    let base = 0;
    for (let k = 0; k < n; k++) {
      const y = sampleTerrainHeight(c[k * 2], c[k * 2 + 1]);
      low = Math.min(low, y);
      base += y / n;
    }
    const top = base + height;
    minY = Math.min(minY, low);
    maxY = Math.max(maxY, top);

    const shade = 0.82 + r(3) * 0.18;
    const plaster = own ?? PLASTER[Math.floor(r(1) ** 1.5 * PLASTER.length)];
    const plain = style === Style.SHED || style === Style.OFFICE;
    const tint = (plain ? [245, 246, 246] : plaster).map((v, q) => v * shade * earth[q]);
    const layer = WALL_OF[style];
    const street =
      style === Style.HAUSSMANN ? (r(4) < 0.5 ? 1 : r(5) < 0.5 ? 0 : 2)
      : style === Style.SLAB || style === Style.FLATS ? (r(4) < 0.55 ? 3 : 0)
      : style === Style.OFFICE ? 2
      : style === Style.SHED ? NO_STREET
      : 3;
    const floor = FLOOR_OF[style];
    const shift = Math.floor(r(6) * 4);
    const pitched = second === false && (style === Style.VILLA || style === Style.HAUSSMANN) && raw.length === 8 && box !== null && box.b < 11;

    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      const x0 = c[k * 2], z0 = c[k * 2 + 1], x1 = c[j * 2], z1 = c[j * 2 + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.3) continue;
      const nx = ((z1 - z0) / len) * turn;
      const nz = (-(x1 - x0) / len) * turn;
      const bays = len < 2.2 ? len / BAY : Math.max(1, Math.round(len / BAY));
      // Narrow walls stay blank: they show the strip beside a window.
      const u0 = len < 2.2 ? 0 : shift + (k % 4);
      const v0 = (low - 1 - base) / floor;
      const v1 = (top - base) / floor;
      const normal = [nx, 0, nz];
      const a = b.vertex(x0 - ox, low - 1, z0 - oz, normal, u0, v0, layer, street, tint);
      b.vertex(x1 - ox, low - 1, z1 - oz, normal, u0 + bays, v0, layer, street, tint);
      b.vertex(x1 - ox, top, z1 - oz, normal, u0 + bays, v1, layer, street, tint);
      b.vertex(x0 - ox, top, z0 - oz, normal, u0, v1, layer, street, tint);
      if (turn > 0) b.index.push(a, a + 2, a + 1, a, a + 3, a + 2);
      else b.index.push(a, a + 1, a + 2, a, a + 2, a + 3);
    }

    const roofTint = (style === Style.SHED ? [225, 228, 230] : [235, 231, 222]).map((v, q) => v * (0.8 + r(7) * 0.24) * earth[q]);
    if (pitched && box) {
      const e = 0.35;
      const rise = Math.min(box.b * 0.55, 3.4);
      const A = box.a + e, B = box.b + e, ridge = Math.max(0, box.a - box.b * 0.9);
      const at = (s: number, t: number, y: number): [number, number, number] => [
        box.x + box.ux * s - box.uz * t - ox, y, box.z + box.uz * s + box.ux * t - oz];
      const eave = top - 0.35;
      const tile = [255, 250, 244].map((v) => v * (0.8 + r(8) * 0.2));
      const P = [at(-A, -B, eave), at(A, -B, eave), at(A, B, eave), at(-A, B, eave), at(-ridge, 0, eave + rise), at(ridge, 0, eave + rise)];
      const slope = Math.hypot(B, rise);
      const ny = B / slope, nh = rise / slope;
      const side = (ids: number[], s: number, t: number, along: number) => {
        const nn = [(box.ux * s - box.uz * t) * nh, ny, (box.uz * s + box.ux * t) * nh];
        const f = ids.map((q) => {
          const [x, y, z] = P[q];
          const lx = (x + ox - box.x) * box.ux + (z + oz - box.z) * box.uz;
          const lz = -(x + ox - box.x) * box.uz + (z + oz - box.z) * box.ux;
          return b.vertex(x, y, z, nn, (along ? lx : lz) / BAY, ((y - eave) / rise) * (slope / BAY), Layer.TILES, NO_STREET, tile);
        });
        b.index.push(f[0], f[2], f[1]);
        if (f.length > 3) b.index.push(f[0], f[3], f[2]);
      };
      side([0, 1, 5, 4], 0, -1, 1);
      side([1, 2, 5], 1, 0, 0);
      side([2, 3, 4, 5], 0, 1, 1);
      side([3, 0, 4], -1, 0, 0);
      maxY = Math.max(maxY, eave + rise);
    } else {
      // The roof lies below the wall tops, which leaves a parapet.
      const y = lod === 0 && style !== Style.SHED ? top - 0.85 : top;
      const roofLayer = style === Style.SHED ? Layer.SHED : Layer.ROOF;
      const [ux, uz] = box ? [box.ux, box.uz] : [1, 0];
      const first = b.position.length / 3;
      const su = r(9) * 4, sv = r(10) * 4;
      for (let k = 0; k < n; k++) {
        const x = c[k * 2], z = c[k * 2 + 1];
        const dx = x - c[0], dz = z - c[1];
        b.vertex(x - ox, y, z - oz, UP, (dx * ux + dz * uz) / BAY + su, (-dx * uz + dz * ux) / BAY + sv, roofLayer, NO_STREET, roofTint);
      }
      const tri = n === 4 ? [0, 1, 2, 0, 2, 3] : triangulate(c, turn);
      for (let t = 0; t < tri.length; t += 3) {
        if (turn > 0) b.index.push(first + tri[t], first + tri[t + 2], first + tri[t + 1]);
        else b.index.push(first + tri[t], first + tri[t + 1], first + tri[t + 2]);
      }
      // The stair comes out on the terrace.
      if (lod === 0 && box && style !== Style.SHED && area > 95 && box.b > 4) {
        const hx = 1.5, hz = 2, rise = 2.5;
        const s0 = (r(11) - 0.5) * (box.a - 3) * 1.4;
        const t0 = (r(12) - 0.5) * (box.b - 3) * 1.4;
        const q = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([s, t]) => [
          box.x + box.ux * (s0 + s) - box.uz * (t0 + t) - ox, box.z + box.uz * (s0 + s) + box.ux * (t0 + t) - oz]);
        for (let k = 0; k < 4; k++) {
          const [x0, z0] = q[k], [x1, z1] = q[(k + 1) % 4];
          const len = Math.hypot(x1 - x0, z1 - z0);
          const nn = [(z1 - z0) / len, 0, -(x1 - x0) / len];
          const a = b.vertex(x0, y, z0, nn, 0, 0, layer, NO_STREET, tint);
          b.vertex(x1, y, z1, nn, 0.05, 0, layer, NO_STREET, tint);
          b.vertex(x1, y + rise, z1, nn, 0.05, 0.05, layer, NO_STREET, tint);
          b.vertex(x0, y + rise, z0, nn, 0, 0.05, layer, NO_STREET, tint);
          b.index.push(a, a + 2, a + 1, a, a + 3, a + 2);
        }
        const a = b.vertex(q[0][0], y + rise, q[0][1], UP, 0.1, 0.1, Layer.ROOF, NO_STREET, roofTint);
        for (let k = 1; k < 4; k++) b.vertex(q[k][0], y + rise, q[k][1], UP, 0.2, 0.2, Layer.ROOF, NO_STREET, roofTint);
        b.index.push(a, a + 2, a + 1, a, a + 3, a + 2);
        maxY = Math.max(maxY, y + rise);
      }
    }

    if (lod === 0) solid(c, top);
  });

  if (minY === Infinity) minY = maxY = 74;
  return {
    position: new Float32Array(b.position),
    normal: new Int8Array(b.normal),
    uv: new Float32Array(b.uv),
    info: new Uint8Array(b.info),
    color: new Uint8Array(b.color),
    index: new Uint32Array(b.index),
    minY,
    maxY,
    solids: new Float32Array(solids),
    corners: new Float32Array(allCorners),
  };
}
