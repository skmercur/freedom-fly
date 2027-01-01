import type { MvtFeature } from "@/lib/mvt";
import { fitBox, Style, type CityCell, type CitySource, type Site } from "@/game/systems/cityBuilder";
import { groundRect } from "@/game/systems/algiers";
import { geo, tileX, tileZ, zToLat } from "@/game/systems/geo";
import { hash2D } from "@/game/systems/proceduralWorld";
import { buildStructure } from "@/game/systems/structureBuilder";
import { Structures, type Structure } from "@/game/systems/structures";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";

/** Zoom level at which the map has every building and street. */
export const MAP_ZOOM = 14;
/** Each tile is built in quarters near the camera: about 1 km across. */
export const QUARTERS = 4;

/** Towns south of the Atlas are built low, in earth colours. */
const DESERT_LAT = 34.4;
/** The map gives buildings without a known height this many metres. */
const UNKNOWN_HEIGHT = 10;

interface Building {
  corners: Float64Array;
  style: number;
  second: boolean;
  floors: number;
  plaster?: readonly number[];
}

export interface TileRect {
  x0: number;
  z0: number;
  w: number;
  h: number;
}

export function tileRect(x: number, y: number, zoom = MAP_ZOOM): TileRect {
  const x0 = tileX(x, zoom);
  const z0 = tileZ(y, zoom);
  return { x0, z0, w: tileX(x + 1, zoom) - x0, h: tileZ(y + 1, zoom) - z0 };
}

/** What stands on a plot the map only has the outline of. */
function guess(area: number, long: number, short: number, desert: boolean, r: number, r2: number): { style: number; floors: number } {
  if (area > 1500) return long / short > 2.6 && !desert
    ? { style: Style.SLAB, floors: 4 + Math.round(r * 2) }
    : { style: r < 0.65 ? Style.SHED : Style.OFFICE, floors: 2 + Math.round(r2 * 1.4) };
  if (desert) return { style: r < 0.85 ? Style.CASBAH : Style.FLATS, floors: 1 + Math.round(r2 * (area > 250 ? 1.6 : 1.1)) };
  if (long > 32 && long / short > 2.1 && area > 300) return { style: Style.SLAB, floors: r < 0.75 ? 5 : 8 + Math.round(r2 * 4) };
  if (area > 260) return { style: r < 0.3 ? Style.HAUSSMANN : Style.FLATS, floors: 2 + Math.round(r2 * 2.6) };
  return { style: area > 70 && r < 0.4 ? Style.VILLA : Style.FLATS, floors: 1 + Math.round(r2 * 2) };
}

/** Map layers that say what the buildings are and what stands between them. */
export type Surroundings = Record<"landuse" | "poi" | "water", MvtFeature[]>;
const NOTHING: Surroundings = { landuse: [], poi: [], water: [] };

/** Buildings of one map tile, sorted into quarters. */
export class MapBuildings implements CitySource {
  readonly cells: CityCell[];
  /** South of the Atlas: earth instead of white plaster. */
  readonly earthen: boolean;
  private readonly quarters: Building[][] = Array.from({ length: QUARTERS }, () => []);
  private readonly structures: Structure[][] = Array.from({ length: QUARTERS }, () => []);

  constructor(features: MvtFeature[], tx: number, ty: number, rect: TileRect, around: Surroundings = NOTHING) {
    this.earthen = zToLat(rect.z0) < DESERT_LAT;
    const baked = (x: number, z: number) => geo.baked && insideAlgiers(x, z);
    // The home world is only real where Algiers is.
    const real = (x: number, z: number) => geo.real || insideAlgiers(x, z);
    const structures = new Structures(around, rect, this.earthen, baked, real);
    const sx = rect.w / 4096;
    const sz = rect.h / 4096;
    let id = 0;
    for (const f of features) {
      if (f.type !== 3 || f.tags.hide_3d === true) continue;
      const height = Number(f.tags.render_height ?? 0);
      if (Number(f.tags.render_min_height ?? 0) > 3) continue;
      for (const ring of f.parts) {
        id++;
        // Outlines run clockwise on the map; courtyards the other way round.
        let twice = 0, cx = 0, cz = 0;
        const n = ring.length / 2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          twice += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
          cx += ring[i * 2] / n;
          cz += ring[i * 2 + 1] / n;
        }
        const area = (twice / 2) * sx * sz;
        // Neighbouring tiles repeat what crosses their edge: its centre decides.
        if (area < 14 || cx < 0 || cz < 0 || cx >= 4096 || cz >= 4096) continue;
        const x = rect.x0 + cx * sx;
        const z = rect.z0 + cz * sz;
        if (!real(x, z)) continue;
        const standing = baked(x, z);
        if (standing && around.poi.length === 0) continue;
        let corners = new Float64Array(ring.length);
        for (let i = 0; i < n; i++) {
          corners[i * 2] = rect.x0 + ring[i * 2] * sx;
          corners[i * 2 + 1] = rect.z0 + ring[i * 2 + 1] * sz;
        }
        const box = fitBox(corners);
        if (n > 60) {
          const ax = box.ux * box.a, az = box.uz * box.a, bx = -box.uz * box.b, bz = box.ux * box.b;
          corners = Float64Array.of(box.x - ax - bx, box.z - az - bz, box.x + ax - bx, box.z + az - bz, box.x + ax + bx, box.z + az + bz, box.x - ax + bx, box.z - az + bz);
        }
        const role = structures.role(ring, cx, cz, corners, box, area);
        if (role?.structure) structures.list.push(role.structure);
        if (!role || role.replaces || standing) continue;
        const r = (salt: number) => hash2D(tx * 131 + id, ty * 977 - id * 3, salt);
        const look = guess(area, box.a * 2, box.b * 2, this.earthen, r(41), r(42));
        if (height > UNKNOWN_HEIGHT) {
          look.floors = Math.min(60, Math.round(height / 3.1));
          if (look.style === Style.SHED && look.floors > 5) look.style = Style.OFFICE;
          if (look.style === Style.VILLA && look.floors > 3) look.style = Style.FLATS;
        }
        if (role.style !== undefined) look.style = role.style;
        if (role.floors) look.floors = Math.min(Math.max(look.floors, role.floors[0]), Math.max(role.floors[1], height > UNKNOWN_HEIGHT ? look.floors : 0));
        if (area < 45) look.floors = Math.min(look.floors, 2);
        const quarter = (cx >= 2048 ? 1 : 0) + (cz >= 2048 ? 2 : 0);
        this.quarters[quarter].push({ corners, ...look, second: r(43) > 0.55, plaster: this.earthen ? undefined : role.plaster });
      }
    }
    structures.finish();
    for (const s of structures.list) {
      const quarter = (s.box.x >= rect.x0 + rect.w / 2 ? 1 : 0) + (s.box.z >= rect.z0 + rect.h / 2 ? 2 : 0);
      this.structures[quarter].push(s);
    }
    this.cells = this.quarters.map((q, i) => ({
      ix: tx * 2 + (i & 1), iz: ty * 2 + (i >> 1), count: q.length + this.structures[i].length, offset: i,
    }));
  }

  read(cell: CityCell, visit: Parameters<CitySource["read"]>[1]): void {
    this.quarters[cell.offset].forEach((b, i) => visit(b.corners, b.style, b.second, b.floors, i, b.plaster));
  }

  extras(cell: CityCell, site: Site): void {
    for (const s of this.structures[cell.offset]) buildStructure(s, site);
  }
}

/** True where scripts/algiers/ has already put the buildings. */
function insideAlgiers(x: number, z: number): boolean {
  const u = x - ALGIERS_X - groundRect.x;
  const v = z - ALGIERS_Z - groundRect.z;
  return u > 30 && v > 30 && u < groundRect.w - 30 && v < groundRect.h - 30;
}
