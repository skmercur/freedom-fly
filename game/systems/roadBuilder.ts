import type { MvtFeature } from "@/lib/mvt";
import { triangulate } from "@/game/systems/cityBuilder";

/**
 * Turns the roads, railways and runways of one map tile into flat ribbons.
 *
 * Nothing here is drawn in the scene: `liveGround.ts` paints the ribbons into
 * textures that the terrain samples, so roads follow the ground exactly. Each
 * vertex carries its distance across and along the road, from which the
 * material draws kerbs, lanes and crossings at any resolution.
 */
export const RoadStyle = { PLAIN: 0, STREET: 1, HIGHWAY: 2, RUNWAY: 3, TAXIWAY: 4, RAIL: 5, WATER: 6 } as const;
type Style = (typeof RoadStyle)[keyof typeof RoadStyle];

interface Kind {
  /** Width in metres, and lanes across it. */
  width: number;
  lanes: number;
  style: Style;
  /** Surface: below 0.3 dirt and ballast, above it asphalt, darker when higher. */
  tone: number;
  /** Markings stop where a road of the same or higher rank crosses. */
  rank: number;
  walk: boolean;
}

interface Way {
  /** x, z pairs in metres from the tile's north-west corner. */
  p: number[];
  kind: Kind;
  oneway: boolean;
}

export interface RoadMesh {
  /** x, z from the tile's corner. */
  position: Float32Array;
  /** Metres to the right of the centreline, along it, and to where the markings
   *  start at either end. */
  lane: Float32Array;
  /** Half width in quarter metres, style, lanes, 1 = one-way. */
  kind: Uint8Array;
  /** Tone, 1 = round cap, 1 = pavement beside it, 1 = crossings at its ends. */
  look: Uint8Array;
  index: Uint32Array;
}

/** Pavement, and room for soft edges, beside every road (metres). */
export const ROAD_MARGIN = 3.4;
const NO_END = 1e5;
/** Two points closer than this are the same junction (metres). */
const SNAP = 1.2;

const road = (width: number, lanes: number, style: Style, tone: number, rank: number, walk: boolean): Kind =>
  ({ width, lanes, style, tone, rank, walk });

/** What a map feature looks like on the ground, or null to leave it out. */
export function roadKind(tags: MvtFeature["tags"]): { kind: Kind; oneway: boolean } | null {
  if (tags.brunnel === "tunnel") return null;
  const oneway = tags.oneway === 1 || tags.oneway === -1;
  let kind: Kind;
  if (tags.ramp === 1) kind = road(6, 1, RoadStyle.HIGHWAY, 0.8, 5, false);
  else {
    switch (tags.class) {
      case "motorway": kind = road(12.6, 3, RoadStyle.HIGHWAY, 0.95, 9, false); break;
      case "trunk": kind = road(oneway ? 9.4 : 10, 2, RoadStyle.HIGHWAY, 0.9, 8, false); break;
      case "primary": kind = road(oneway ? 8.4 : 10, 2, RoadStyle.STREET, 0.85, 7, true); break;
      case "secondary": kind = road(oneway ? 7.6 : 9, 2, RoadStyle.STREET, 0.78, 6, true); break;
      case "tertiary": kind = road(oneway ? 6.6 : 8, oneway ? 1 : 2, RoadStyle.STREET, 0.7, 5, true); break;
      case "minor": kind = road(6.2, 1, RoadStyle.PLAIN, 0.6, 3, true); break;
      case "service": kind = road(4, 1, RoadStyle.PLAIN, 0.52, 2, false); break;
      case "track": kind = road(3, 1, RoadStyle.PLAIN, 0.14, 1, false); break;
      case "rail": kind = road(3.4, 1, RoadStyle.RAIL, 0.2, 0, false); break;
      case "path":
        if (tags.subclass !== "pedestrian") return null;
        kind = road(4, 1, RoadStyle.PLAIN, 0.38, 1, false);
        break;
      default: return null;
    }
    if (tags.surface === "unpaved" && kind.rank <= 5) kind = { ...kind, style: RoadStyle.PLAIN, tone: 0.16, walk: false };
  }
  return { kind, oneway };
}

const RUNWAY = road(45, 1, RoadStyle.RUNWAY, 0.72, 10, false);
const TAXIWAY = road(20, 1, RoadStyle.TAXIWAY, 0.66, 4, false);

/** Parts of a line inside the square 0..4096, so tiles meet without overlap. */
export function clipLine(line: ArrayLike<number>, size = 4096): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  for (let i = 2; i < line.length; i += 2) {
    const ax = line[i - 2], ay = line[i - 1];
    const dx = line[i] - ax, dy = line[i + 1] - ay;
    let t0 = 0, t1 = 1;
    for (const [d, room] of [[-dx, ax], [dx, size - ax], [-dy, ay], [dy, size - ay]]) {
      if (d === 0) { if (room < 0) t1 = -1; }
      else if (d < 0) t0 = Math.max(t0, room / d);
      else t1 = Math.min(t1, room / d);
    }
    if (t0 >= t1) {
      if (run.length > 2) out.push(run);
      run = [];
      continue;
    }
    if (run.length === 0 || t0 > 0) {
      if (run.length > 2) out.push(run);
      run = [ax + dx * t0, ay + dy * t0];
    }
    run.push(ax + dx * t1, ay + dy * t1);
    if (t1 < 1) {
      out.push(run);
      run = [];
    }
  }
  if (run.length > 2) out.push(run);
  return out;
}

interface Arm {
  way: Way;
  /** Point of the way at the junction, and the direction it leaves in. */
  at: number;
  step: 1 | -1;
  x: number;
  z: number;
}

const nodeKey = (x: number, z: number): number => Math.round(x / 0.4) * 65536 + Math.round(z / 0.4);

/** Give side roads that end on another road's edge a shared point with it. */
function meet(ways: Way[]): void {
  const CELL = 60;
  const grid = new Map<number, [Way, number][]>();
  const points = new Map<number, number>();
  const cell = (x: number, z: number) => Math.floor(x / CELL) * 4096 + Math.floor(z / CELL);
  for (const w of ways) {
    for (let i = 0; i < w.p.length; i += 2) {
      const k = nodeKey(w.p[i], w.p[i + 1]);
      points.set(k, (points.get(k) ?? 0) + 1);
      if (i === 0) continue;
      const [x0, x1] = [w.p[i - 2], w.p[i]].sort((a, b) => a - b);
      const [z0, z1] = [w.p[i - 1], w.p[i + 1]].sort((a, b) => a - b);
      for (let a = Math.floor(x0 / CELL); a <= Math.floor(x1 / CELL); a++) {
        for (let b = Math.floor(z0 / CELL); b <= Math.floor(z1 / CELL); b++) {
          const c = a * 4096 + b;
          const list = grid.get(c);
          if (list) list.push([w, i]);
          else grid.set(c, [[w, i]]);
        }
      }
    }
  }
  const inserts = new Map<Way, { i: number; t: number; x: number; z: number }[]>();
  for (const w of ways) {
    for (const end of [0, w.p.length - 2]) {
      const x = w.p[end], z = w.p[end + 1];
      if ((points.get(nodeKey(x, z)) ?? 0) > 1) continue;
      for (const [o, i] of grid.get(cell(x, z)) ?? []) {
        if (o === w) continue;
        const ax = o.p[i - 2], az = o.p[i - 1];
        const dx = o.p[i] - ax, dz = o.p[i + 1] - az;
        const t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1);
        if (t <= 0 || t >= 1 || Math.hypot(ax + dx * t - x, az + dz * t - z) > SNAP) continue;
        const list = inserts.get(o) ?? [];
        list.push({ i, t, x, z });
        inserts.set(o, list);
        break;
      }
    }
  }
  for (const [w, list] of inserts) {
    list.sort((a, b) => b.i - a.i || b.t - a.t);
    for (const { i, x, z } of list) w.p.splice(i, 0, x, z);
  }
}

interface Chain {
  way: Way;
  p: number[];
  /** Metres without markings at the start and end, or null where a road just runs on. */
  trim: [number | null, number | null];
}

/** Cut ways where their markings stop, and join the ones that simply continue. */
function chains(ways: Way[]): Chain[] {
  const nodes = new Map<number, Arm[]>();
  for (const way of ways) {
    const n = way.p.length;
    for (let at = 0; at < n; at += 2) {
      const k = nodeKey(way.p[at], way.p[at + 1]);
      const arms = nodes.get(k) ?? [];
      if (arms.length === 0) nodes.set(k, arms);
      for (const step of [1, -1] as const) {
        const to = at + step * 2;
        if (to < 0 || to >= n) continue;
        const dx = way.p[to] - way.p[at], dz = way.p[to + 1] - way.p[at + 1];
        const l = Math.hypot(dx, dz) || 1;
        arms.push({ way, at, step, x: dx / l, z: dz / l });
      }
    }
  }

  /** Road clear of markings around a junction, seen from one arm of it. */
  const clear = (arm: Arm, arms: Arm[]): number | null => {
    let on: Arm | null = null;
    let best = -0.6;
    for (const o of arms) {
      if (o === arm || o.way.kind.rank !== arm.way.kind.rank) continue;
      const dot = o.x * arm.x + o.z * arm.z;
      const same = o.way === arm.way && o.at === arm.at;
      if (dot < best || same) {
        best = same ? -2 : dot;
        on = o;
      }
    }
    let half = 0;
    for (const o of arms) {
      if (o !== arm && o !== on && o.way.kind.rank >= arm.way.kind.rank && o.way.kind.rank > 0) half = Math.max(half, o.way.kind.width / 2);
    }
    return half > 0 ? half + 1 : null;
  };

  const out: Chain[] = [];
  for (const way of ways) {
    let run: number[] = [way.p[0], way.p[1]];
    let start: number | null = null;
    for (let at = 0; at < way.p.length; at += 2) {
      const arms = nodes.get(nodeKey(way.p[at], way.p[at + 1]))!;
      const mine = (step: 1 | -1) => arms.find((a) => a.way === way && a.at === at && a.step === step);
      if (at > 0) run.push(way.p[at], way.p[at + 1]);
      const before = mine(-1);
      const after = mine(1);
      const cut = arms.length > 2 ? clear((before ?? after)!, arms) : null;
      if (at === 0) start = cut;
      else if (cut !== null || !after) {
        out.push({ way, p: run, trim: [start, cut] });
        run = [way.p[at], way.p[at + 1]];
        start = cut;
      }
    }
  }

  // Map tiles split roads at every change of a tag: join them again, so dashes run on.
  const ends = new Map<number, Chain[]>();
  for (const c of out) {
    for (const i of [0, c.p.length - 2]) {
      const k = nodeKey(c.p[i], c.p[i + 1]);
      const list = ends.get(k);
      if (list) list.push(c);
      else ends.set(k, [c]);
    }
  }
  const gone = new Set<Chain>();
  for (const c of out) {
    if (gone.has(c)) continue;
    for (;;) {
      const k = nodeKey(c.p[c.p.length - 2], c.p[c.p.length - 1]);
      if (c.trim[1] !== null || nodes.get(k)!.length !== 2) break;
      const next = ends.get(k)!.find((o) => o !== c && !gone.has(o));
      if (!next || next.way.kind !== c.way.kind || next.way.oneway !== c.way.oneway || nodeKey(next.p[0], next.p[1]) !== k) break;
      c.p.push(...next.p.slice(2));
      c.trim[1] = next.trim[1];
      gone.add(next);
      const far = ends.get(nodeKey(next.p[next.p.length - 2], next.p[next.p.length - 1]))!;
      far[far.indexOf(next)] = c;
    }
  }
  return out.filter((c) => !gone.has(c));
}

/** Round the corners that map data leaves in curves. */
function soften(p: number[]): number[] {
  const out = [p[0], p[1]];
  for (let i = 2; i < p.length - 2; i += 2) {
    const ax = p[i - 2] - p[i], az = p[i - 1] - p[i + 1];
    const bx = p[i + 2] - p[i], bz = p[i + 3] - p[i + 1];
    const a = Math.hypot(ax, az), b = Math.hypot(bx, bz);
    if (a < 0.05 || b < 0.05) continue;
    const dot = -(ax * bx + az * bz) / (a * b);
    if (dot > 0.99 || dot < 0.3) {
      out.push(p[i], p[i + 1]);
      continue;
    }
    const ca = Math.min(a * 0.3, 9) / a, cb = Math.min(b * 0.3, 9) / b;
    out.push(p[i] + ax * ca, p[i + 1] + az * ca);
    // The middle of the curve, a little inside the old corner.
    out.push(p[i] + (ax * ca + bx * cb) * 0.25, p[i + 1] + (az * ca + bz * cb) * 0.25);
    out.push(p[i] + bx * cb, p[i + 1] + bz * cb);
  }
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

class Ribbons {
  position: number[] = [];
  lane: number[] = [];
  kind: number[] = [];
  look: number[] = [];
  index: number[] = [];

  quad(corners: readonly (readonly [number, number, number, number, number, number])[], k: Kind, oneway: boolean, cap: boolean, crossing: boolean): void {
    const first = this.position.length / 2;
    for (const [x, z, lat, along, d0, d1] of corners) {
      this.position.push(x, z);
      this.lane.push(lat, along, d0, d1);
      this.kind.push(Math.min(255, Math.round(k.width * 2)), k.style, k.lanes, oneway ? 1 : 0);
      this.look.push(Math.round(k.tone * 255), cap ? 255 : 0, k.walk ? 255 : 0, crossing ? 255 : 0);
    }
    this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** A lake or a river, marked by its style alone. */
  water(c: number[]): void {
    const first = this.position.length / 2;
    for (let i = 0; i < c.length; i += 2) {
      this.position.push(c[i], c[i + 1]);
      this.lane.push(0, 0, 0, 0);
      this.kind.push(0, RoadStyle.WATER, 1, 0);
      this.look.push(0, 0, 0, 0);
    }
    for (const i of triangulate(c, Math.sign(turn(c)))) this.index.push(first + i);
  }

  cap(x: number, z: number, k: Kind): void {
    const r = k.width / 2 + ROAD_MARGIN;
    this.quad([[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => [x + a, z + b, a, b, -1, -1] as const), k, false, true, false);
  }

  strip({ way, p: raw, trim }: Chain, capStart: boolean, capEnd: boolean): void {
    const k = way.kind;
    const p = k.style === RoadStyle.RUNWAY ? raw : soften(raw);
    const R = k.width / 2 + ROAD_MARGIN;
    const n = p.length / 2 - 1;
    const dir: [number, number, number][] = [];
    let length = 0;
    for (let i = 0; i < n; i++) {
      const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1];
      const l = Math.hypot(dx, dz) || 1e-6;
      dir.push([dx / l, dz / l, l]);
      length += l;
    }
    /** Slant of the joint after segment i: metres along per metre across. */
    const slant = (i: number): number => {
      if (i < 0 || i >= n - 1) return 0;
      const [ax, az, la] = dir[i], [bx, bz, lb] = dir[i + 1];
      const dot = ax * bx + az * bz, turn = ax * bz - az * bx;
      if (dot < 0.25) {
        this.cap(p[i * 2 + 2], p[i * 2 + 3], k);
        return 0;
      }
      const t = turn / (1 + dot);
      const most = (Math.min(la, lb) * 0.48) / R;
      if (Math.abs(t) > most) this.cap(p[i * 2 + 2], p[i * 2 + 3], k);
      return Math.max(-most, Math.min(most, t));
    };
    const crossing = k.style === RoadStyle.STREET && k.walk && length > 45;
    let at = 0;
    let before = 0;
    for (let i = 0; i < n; i++) {
      const [dx, dz, l] = dir[i];
      const after = slant(i);
      const corner = (end: number, side: number) => {
        // The right-hand side is the inside of a right-hand bend.
        const lat = side * R;
        const s = end ? l - lat * after : lat * before;
        const along = at + s;
        return [
          p[i * 2] + dx * s - dz * lat, p[i * 2 + 1] + dz * s + dx * lat, lat, along,
          trim[0] === null ? NO_END : along - trim[0],
          trim[1] === null ? NO_END : length - along - trim[1],
        ] as const;
      };
      this.quad([corner(0, -1), corner(0, 1), corner(1, 1), corner(1, -1)], k, way.oneway, false, crossing);
      at += l;
      before = after;
    }
    if (capStart) this.cap(p[0], p[1], k);
    if (capEnd) this.cap(p[n * 2], p[n * 2 + 1], k);
  }
}

/** Water that is there all year, apart from the sea and swimming pools. */
const INLAND = new Set(["lake", "river", "pond"]);

const turn = (r: ArrayLike<number>): number => {
  let twice = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) twice += r[j] * r[i + 1] - r[i] * r[j + 1];
  return twice;
};

/** One outline from a shape and its islands, which follow it: each is joined by a cut. */
function withIslands(outline: number[], islands: number[][]): number[] {
  let out = outline;
  for (const hole of islands) {
    let best = [0, 0], least = Infinity;
    for (let i = 0; i < out.length; i += 2) {
      for (let j = 0; j < hole.length; j += 2) {
        const d = (out[i] - hole[j]) ** 2 + (out[i + 1] - hole[j + 1]) ** 2;
        if (d < least) { least = d; best = [i, j]; }
      }
    }
    const [i, j] = best;
    out = [...out.slice(0, i + 2), ...hole.slice(j), ...hole.slice(0, j + 2), ...out.slice(i)];
  }
  return out;
}

/** Build a tile that measures `w` by `h` metres from its roads, aeroways and inland water. */
export function buildRoads(transport: MvtFeature[], aeroways: MvtFeature[], w: number, h: number, water: MvtFeature[] = []): RoadMesh {
  const sx = w / 4096;
  const sz = h / 4096;
  const ways: Way[] = [];
  const add = (f: MvtFeature, kind: Kind, oneway: boolean, back: boolean) => {
    for (const part of f.parts) {
      for (const line of clipLine(part)) {
        const p: number[] = [];
        for (let i = 0; i < line.length; i += 2) {
          const x = line[i] * sx, z = line[i + 1] * sz;
          const n = p.length;
          if (n === 0 || Math.hypot(p[n - 2] - x, p[n - 1] - z) > 0.3) p.push(x, z);
        }
        if (p.length < 4) continue;
        if (back) for (let i = 0, j = p.length - 2; i < j; i += 2, j -= 2) {
          [p[i], p[j]] = [p[j], p[i]];
          [p[i + 1], p[j + 1]] = [p[j + 1], p[i + 1]];
        }
        ways.push({ p, kind, oneway });
      }
    }
  };
  // One object per kind: joining compares them by identity.
  const kinds = new Map<string, Kind>();
  for (const f of transport) {
    const r = f.type === 2 ? roadKind(f.tags) : null;
    if (!r) continue;
    const id = JSON.stringify(r.kind);
    if (!kinds.has(id)) kinds.set(id, r.kind);
    add(f, kinds.get(id)!, r.oneway, f.tags.oneway === -1);
  }
  meet(ways);
  const out = new Ribbons();
  for (const f of water) {
    if (f.type !== 3 || f.tags.intermittent === 1 || !INLAND.has(String(f.tags.class))) continue;
    const rings = f.parts.map((p) => Array.from(p, (v, i) => v * (i & 1 ? sz : sx)));
    for (let i = 0; i < rings.length; i++) {
      if (turn(rings[i]) <= 0) continue;
      const islands: number[][] = [];
      while (i + 1 < rings.length && turn(rings[i + 1]) <= 0) islands.push(rings[++i]);
      if (rings[i - islands.length].length >= 6) out.water(withIslands(rings[i - islands.length], islands));
    }
  }
  const edge = (x: number, z: number) => x < 0.5 || z < 0.5 || x > w - 0.5 || z > h - 0.5;
  for (const c of chains(ways)) {
    const n = c.p.length;
    out.strip(c, !edge(c.p[0], c.p[1]), !edge(c.p[n - 2], c.p[n - 1]));
  }

  ways.length = 0;
  for (const f of aeroways) {
    if (f.type !== 2) continue;
    if (f.tags.class === "runway") add(f, RUNWAY, false, false);
    else if (f.tags.class === "taxiway") add(f, TAXIWAY, false, false);
  }
  for (const c of chains(ways)) {
    const n = c.p.length;
    const a = !edge(c.p[0], c.p[1]), b = !edge(c.p[n - 2], c.p[n - 1]);
    // A runway's markings start at its ends and ignore the taxiways that join it.
    const runway = c.way.kind === RUNWAY;
    out.strip(runway ? { ...c, trim: [a ? 0 : null, b ? 0 : null] } : c, a && !runway, b && !runway);
  }
  return {
    position: new Float32Array(out.position),
    lane: new Float32Array(out.lane),
    kind: new Uint8Array(out.kind),
    look: new Uint8Array(out.look),
    index: new Uint32Array(out.index),
  };
}
