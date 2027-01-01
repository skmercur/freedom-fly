import type { MvtFeature } from "@/lib/mvt";
import { fitBox, Style, type Box } from "@/game/systems/cityBuilder";
import { latToZ, lonToX } from "@/game/systems/geo";
import { LANDMARK_LIST } from "@/game/systems/landmarkList";
import { hash2D } from "@/game/systems/proceduralWorld";
import type { TileRect } from "@/game/systems/mapTile";

/**
 * Finds what a map tile has besides plain buildings: stadiums and pitches,
 * mosques, petrol stations, forts and so on. The map only gives outlines and
 * points, so sizes are typical ones; `structureBuilder.ts` makes the meshes.
 */
export type Structure =
  | { kind: "stadium"; box: Box; track: boolean; seats: number; tone: number }
  | { kind: "pitch"; box: Box; football: boolean; track: boolean; tone: number }
  | { kind: "mosque"; box: Box; corners: Float64Array; area: number; earthen: boolean; towerOnly: boolean; tone: number }
  | { kind: "church" | "arena" | "fuel" | "belfry"; box: Box; tone: number }
  | { kind: "fort"; box: Box; corners: Float64Array }
  | { kind: "lighthouse"; box: Box }
  | { kind: "pool"; box: Box; corners: Float64Array };

/** What a building is for, where the map says so. */
export interface Role {
  style?: number;
  /** Fewest and most floors. */
  floors?: readonly [number, number];
  plaster?: readonly number[];
  /** Takes the place of the building, or joins it. */
  structure?: Structure;
  replaces?: boolean;
}

type Layers = Record<"landuse" | "poi" | "water", MvtFeature[]>;

interface Zone {
  ring: Int32Array;
  cls: string;
  box: readonly [number, number, number, number];
}
interface Point {
  x: number;
  y: number;
  cls: string;
  sub: string;
}

const HALF_FIELD = { a: 52.5, b: 34 } as const;
/** Half sizes of a 400 m running track around a pitch. */
const TRACK = { a: 88, b: 46 } as const;
/** A known stadium belongs to the field closest to it, at most this far (metres). */
const SAME_PLACE = 260;
/** Map tiles reach a little further than this over their edge (tile units). */
const TILE_MARGIN = 60;
/** Seats of a ground the lists know nothing about. */
const SMALL_GROUND = 2500;

const ZONES = new Set(["hospital", "school", "kindergarten", "college", "university", "industrial", "commercial", "retail"]);
const POINTS = new Set(["place_of_worship", "castle", "sports_centre", "railway", "fuel", "lodging", "hospital", "museum", "theatre", "town_hall"]);

function bounds(p: ArrayLike<number>): readonly [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
    y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
  }
  return [x0, y0, x1, y1];
}

export function inside(ring: ArrayLike<number>, x: number, y: number): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > y !== ring[j + 1] > y && x < ((ring[j] - ring[i]) * (y - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) odd = !odd;
  }
  return odd;
}

/** Position in the axes of a box: along and across. */
function within(box: Box, x: number, z: number): [number, number] {
  const dx = x - box.x, dz = z - box.z;
  return [dx * box.ux + dz * box.uz, -dx * box.uz + dz * box.ux];
}

/** Depth of the stands all round (metres): about five seats to two square metres. */
export const standDepth = (seats: number, a: number, b: number): number =>
  Math.min(36, Math.max(7, seats / (2.5 * 4 * (a + b) * 0.9)));
/** Below this many seats there are stands along the sides only. */
export const BOWL_SEATS = 9000;

export class Structures {
  readonly list: Structure[] = [];
  private readonly zones: Zone[] = [];
  private readonly points: Point[] = [];
  /** Ground that no ordinary building may stand on. */
  private readonly cleared: { box: Box; margin: number }[] = [];

  constructor(
    layers: Layers,
    private readonly rect: TileRect,
    private readonly earthen: boolean,
    /** The baked city has the buildings already: leave those, add the rest. */
    private readonly baked: (x: number, z: number) => boolean,
    private readonly wanted: (x: number, z: number) => boolean,
  ) {
    for (const f of layers.landuse) {
      const cls = String(f.tags.class);
      if (ZONES.has(cls)) for (const ring of f.parts) this.zones.push({ ring, cls, box: bounds(ring) });
    }
    for (const f of layers.poi) {
      const cls = String(f.tags.class);
      if (f.type !== 1 || !POINTS.has(cls)) continue;
      for (const p of f.parts) this.points.push({ x: p[0], y: p[1], cls, sub: String(f.tags.subclass ?? "") });
    }
    this.sports(layers.landuse);
    this.pools(layers.water);
    this.lighthouses();
  }

  private toWorld(ring: ArrayLike<number>): Float64Array {
    const out = new Float64Array(ring.length);
    for (let i = 0; i < ring.length; i += 2) {
      out[i] = this.rect.x0 + (ring[i] / 4096) * this.rect.w;
      out[i + 1] = this.rect.z0 + (ring[i + 1] / 4096) * this.rect.h;
    }
    return out;
  }
  /** Neighbouring tiles repeat what crosses their edge: its centre decides. */
  private mine(x: number, z: number): boolean {
    const { x0, z0, w, h } = this.rect;
    return x >= x0 && z >= z0 && x < x0 + w && z < z0 + h && this.wanted(x, z);
  }
  private tone(x: number, z: number): number {
    return hash2D(Math.round(x / 7), Math.round(z / 7), 91);
  }

  private sports(landuse: MvtFeature[]): void {
    const boxes = (cls: string) =>
      landuse.filter((f) => f.tags.class === cls && f.type === 3).flatMap((f) => f.parts).filter((r) => r.length >= 8).map((ring) => {
        const corners = this.toWorld(ring);
        // Cut off at the edge of the map tile: its size says nothing.
        return { box: fitBox(corners), corners, cut: ring.some((v) => v <= -TILE_MARGIN || v >= 4096 + TILE_MARGIN) };
      });
    const pitches = boxes("pitch").sort((p, q) => q.box.a * q.box.b - p.box.a * p.box.b);
    const tracks = boxes("track").filter(({ box }) => box.a > 60 && box.a < 112 && box.b > 27 && box.b < 64);
    const grounds = boxes("stadium");

    interface Field { box: Box; track: boolean }
    const fields: Field[] = [];
    const near = (box: Box, d: number) => fields.find((f) => Math.hypot(f.box.x - box.x, f.box.z - box.z) < d);
    for (const { box } of tracks) {
      if (near(box, 40)) continue;
      // Tracks are mapped as their kerb or their outline: the real size is fixed.
      const k = Math.min(1, Math.max(0.62, Math.max(box.a / TRACK.a, box.b / TRACK.b)));
      fields.push({ box: { ...box, a: TRACK.a * k, b: TRACK.b * k }, track: true });
    }
    for (const { box } of pitches) {
      if (box.a < 40 || box.a > 75 || box.b < 20 || box.b > 48 || near(box, 45)) continue;
      fields.push({ box: { ...box, a: Math.min(box.a, 55), b: Math.min(box.b, 36) }, track: false });
    }
    for (const { box, cut } of grounds) {
      if (cut || near(box, 90) || box.a < 50 || box.b < 30) continue;
      const k = Math.min(1, (box.a - 4) / HALF_FIELD.a, (box.b - 3) / HALF_FIELD.b);
      fields.push({ box: { ...box, a: HALF_FIELD.a * k, b: HALF_FIELD.b * k }, track: false });
    }

    // Seats: from the list of stadiums, each given to the closest field.
    const seats = new Map<Field, number>();
    for (const l of LANDMARK_LIST) {
      if (l.kind !== "stadium" || /arena|palace|hall/i.test(l.name)) continue;
      const x = lonToX(l.lon), z = latToZ(l.lat);
      let best: Field | null = null;
      let least = SAME_PLACE;
      for (const f of fields) {
        const d = Math.hypot(f.box.x - x, f.box.z - z);
        if (d < least) { least = d; best = f; }
      }
      const count = l.capacity || 8000;
      if (best) seats.set(best, Math.max(seats.get(best) ?? 0, count));
      else if (this.mine(x, z) && l.capacity > 0) {
        // Listed but not drawn on the map.
        const field = { box: { x, z, ux: 0, uz: 1, ...HALF_FIELD }, track: false };
        fields.push(field);
        seats.set(field, count);
      }
    }
    for (const f of fields) {
      const { box } = f;
      if (!this.mine(box.x, box.z)) continue;
      const enclosed = grounds.some((g) => inside(g.corners, box.x, box.z));
      const count = seats.get(f) ?? (enclosed ? SMALL_GROUND : 0);
      const tone = this.tone(box.x, box.z);
      if (count > 0) {
        this.list.push({ kind: "stadium", box, track: f.track, seats: count, tone });
        this.cleared.push({ box, margin: count < BOWL_SEATS ? 6 : 8 + standDepth(count, box.a, box.b) });
      } else {
        this.list.push({ kind: "pitch", box, football: true, track: f.track, tone });
        this.cleared.push({ box, margin: 0 });
      }
    }
    for (const { box } of pitches) {
      if (box.a >= 40 || box.a < 7 || box.b < 4 || !this.mine(box.x, box.z)) continue;
      if (this.cleared.some((c) => this.covers(c, box.x, box.z))) continue;
      this.list.push({ kind: "pitch", box, football: box.a > 17, track: false, tone: this.tone(box.x, box.z) });
    }
  }

  private pools(water: MvtFeature[]): void {
    for (const f of water) {
      if (f.tags.class !== "swimming_pool") continue;
      for (const ring of f.parts) {
        const corners = this.toWorld(ring);
        const box = fitBox(corners);
        if (this.mine(box.x, box.z) && box.a > 3) this.list.push({ kind: "pool", box, corners });
      }
    }
  }

  private lighthouses(): void {
    for (const l of LANDMARK_LIST) {
      if (l.kind !== "lighthouse") continue;
      const x = lonToX(l.lon), z = latToZ(l.lat);
      if (this.mine(x, z)) this.list.push({ kind: "lighthouse", box: { x, z, ux: 1, uz: 0, a: 4, b: 4 } });
    }
  }

  private covers({ box, margin }: { box: Box; margin: number }, x: number, z: number): boolean {
    const [s, t] = within(box, x, z);
    return Math.abs(s) < box.a + margin && Math.abs(t) < box.b + margin;
  }

  /**
   * What the building with this outline is, null if it has to make way.
   * (cx, cy) is its centre in tile units; the corners are world metres.
   */
  role(ring: Int32Array, cx: number, cy: number, corners: Float64Array, box: Box, area: number): Role | null {
    const baked = this.baked(box.x, box.z);
    if (!baked && this.cleared.some((c) => this.covers(c, box.x, box.z))) return null;
    const tone = this.tone(box.x, box.z);
    const b = bounds(ring);
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i];
      if (p.x < b[0] || p.x > b[2] || p.y < b[1] || p.y > b[3] || !inside(ring, p.x, p.y)) continue;
      const role = this.byPoint(p, corners, box, area, baked, tone);
      if (role) {
        // One building per point, and the other way round.
        this.points.splice(i, 1);
        return role;
      }
    }
    for (const z of this.zones) {
      if (cx < z.box[0] || cx > z.box[2] || cy < z.box[1] || cy > z.box[3] || !inside(z.ring, cx, cy)) continue;
      switch (z.cls) {
        case "hospital": return { style: area > 260 ? Style.OFFICE : Style.FLATS, floors: [2, 6], plaster: [246, 250, 252] };
        case "university":
        case "college": return { style: area > 500 ? Style.OFFICE : Style.FLATS, floors: [2, 5], plaster: [248, 236, 214] };
        case "school":
        case "kindergarten": return { style: box.a > 14 ? Style.SLAB : Style.FLATS, floors: [1, 3], plaster: tone < 0.5 ? [250, 216, 160] : [236, 206, 190] };
        case "industrial": return area > 150 ? { style: Style.SHED, floors: [2, 4] } : {};
        default: return area > 400 ? { style: Style.OFFICE, floors: [2, 5] } : {};
      }
    }
    return {};
  }

  private byPoint(p: Point, corners: Float64Array, box: Box, area: number, baked: boolean, tone: number): Role | null {
    const own = (structure: Structure): Role | null => (baked ? null : { structure, replaces: true });
    switch (p.cls) {
      case "place_of_worship":
        if (area < 40) return null;
        if (p.sub === "christian") return own({ kind: "church", box, tone });
        if (p.sub !== "" && p.sub !== "muslim" && p.sub !== "undefined" && p.sub !== "place_of_worship") return null;
        return {
          structure: { kind: "mosque", box, corners, area, earthen: this.earthen, towerOnly: baked, tone },
          replaces: !baked,
        };
      case "castle": return area > 200 ? own({ kind: "fort", box, corners }) : null;
      case "sports_centre": return area > 500 ? own({ kind: "arena", box, tone }) : null;
      case "fuel": return area < 900 ? own({ kind: "fuel", box, tone }) : null;
      case "railway":
        return p.sub === "station" && area > 120 && !baked
          ? { style: Style.HAUSSMANN, floors: [1, 2], structure: { kind: "belfry", box, tone }, plaster: [255, 246, 224] }
          : null;
      case "lodging": return area > 250 ? { style: Style.FLATS, floors: [4, 9], plaster: [255, 250, 240] } : null;
      case "hospital": return p.sub === "hospital" && area > 260 ? { style: Style.OFFICE, floors: [3, 7], plaster: [246, 250, 252] } : null;
      case "museum":
      case "theatre":
      case "town_hall":
        return area > 200 && !this.earthen ? { style: Style.HAUSSMANN, floors: [2, 3], plaster: [255, 250, 236] } : null;
      default: return null;
    }
  }

  /** Call once every building has asked for its role: what is left stands alone. */
  finish(): void {
    for (const p of this.points) {
      if (p.cls !== "fuel") continue;
      const x = this.rect.x0 + (p.x / 4096) * this.rect.w;
      const z = this.rect.z0 + (p.y / 4096) * this.rect.h;
      if (!this.mine(x, z)) continue;
      const turn = this.tone(x, z) * Math.PI;
      this.list.push({ kind: "fuel", box: { x, z, ux: Math.cos(turn), uz: Math.sin(turn), a: 8, b: 5 }, tone: 0.5 });
    }
  }
}
