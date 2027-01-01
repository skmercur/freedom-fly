import { Paint, triangulate, type Box, type Site } from "@/game/systems/cityBuilder";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { BOWL_SEATS, standDepth, type Structure } from "@/game/systems/structures";

/** Meshes for what `structures.ts` finds, in the format of the city's buildings. */
type Rgb = readonly [number, number, number];
type P3 = readonly [number, number, number];

const WHITE: Rgb = [244, 241, 232];
const CONCRETE: Rgb = [188, 184, 174];
const STONE: Rgb = [196, 168, 126];
const EARTH: Rgb = [226, 190, 142];
const GRASS: Rgb = [62, 104, 40];
const TARTAN: Rgb = [156, 66, 46];
const GREEN: Rgb = [38, 112, 78];
const TILE: Rgb = [176, 92, 60];
const DARK: Rgb = [58, 60, 64];
/** Fabric of the seats; one colour per stadium. */
const SEATS: readonly Rgb[] = [[40, 92, 166], [36, 126, 76], [178, 44, 40], [214, 206, 190], [206, 116, 34]];
/** Flat surfaces lie this far above the highest ground below them (metres). */
const LIFT = 0.18;

/** World position `s` along, `t` across a box. */
const at = (b: Box, s: number, t: number): [number, number] => [b.x + b.ux * s - b.uz * t, b.z + b.uz * s + b.ux * t];
const rectangle = (b: Box, a = b.a, w = b.b, s = 0, t = 0): number[] =>
  [[-a, -w], [a, -w], [a, w], [-a, w]].flatMap(([p, q]) => at(b, s + p, t + q));

function ground(corners: ArrayLike<number>): { low: number; high: number } {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < corners.length; i += 2) {
    const y = sampleTerrainHeight(corners[i], corners[i + 1]);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  return { low, high };
}

/** Height range of the ground below a whole box, not just its corners. */
function groundBelow(b: Box): { low: number; high: number } {
  const points: number[] = [];
  for (let i = -3; i <= 3; i++) for (let j = -2; j <= 2; j++) points.push(...at(b, (b.a * i) / 3, (b.b * j) / 2));
  return ground(points);
}

class Kit {
  constructor(readonly site: Site) {}

  /** A flat or nearly flat polygon that faces along `n`. */
  face(points: readonly P3[], n: P3, tint: Rgb, paint: number = Paint.PLAIN, uv?: readonly (readonly [number, number])[], a = 0, b = 255): void {
    const { b: out, ox, oz } = this.site;
    const first = points.map((p, i) => out.paint(p[0] - ox, p[1], p[2] - oz, n, uv ? uv[i][0] : 0, uv ? uv[i][1] : 4, paint, tint, a, b))[0];
    const [p, q, r] = points;
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const facing = (u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2];
    for (let i = 2; i < points.length; i++) {
      if (facing > 0) out.index.push(first, first + i - 1, first + i);
      else out.index.push(first, first + i, first + i - 1);
    }
  }

  /** Walls around corners, leaning to `shrink` of their width at the top, and a lid. */
  prism(c: ArrayLike<number>, y0: number, y1: number, tint: Rgb, { paint = Paint.PLAIN as number, shrink = 1, lid = tint as Rgb | null } = {}): void {
    const n = c.length / 2;
    let area = 0, cx = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      area += c[i * 2] * c[j * 2 + 1] - c[j * 2] * c[i * 2 + 1];
      cx += c[i * 2] / n;
      cz += c[i * 2 + 1] / n;
    }
    const sign = Math.sign(area);
    const up = (i: number): P3 => [cx + (c[i * 2] - cx) * shrink, y1, cz + (c[i * 2 + 1] - cz) * shrink];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dx = c[j * 2] - c[i * 2], dz = c[j * 2 + 1] - c[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const bays = Math.max(1, Math.round(len / 3.4));
      this.face(
        [[c[i * 2], y0, c[i * 2 + 1]], [c[j * 2], y0, c[j * 2 + 1]], up(j), up(i)],
        [(dz / len) * sign, 0, (-dx / len) * sign], tint, paint,
        paint === Paint.PLAIN ? undefined : [[0, 0], [bays, 0], [bays, y1 - y0], [0, y1 - y0]],
      );
    }
    if (lid) this.cover(Array.from({ length: n }, (_, i) => up(i)).flatMap((p) => [p[0], p[2]]), y1, lid);
  }

  /** A level polygon of any shape. */
  cover(c: ArrayLike<number>, y: number, tint: Rgb, paint: number = Paint.PLAIN, uv?: (x: number, z: number) => readonly [number, number], a = 0, b = 255): void {
    const { b: out, ox, oz } = this.site;
    const n = c.length / 2;
    let first = -1;
    let area = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      area += c[i * 2] * c[j * 2 + 1] - c[j * 2] * c[i * 2 + 1];
      const [u, v] = uv ? uv(c[i * 2], c[i * 2 + 1]) : [0, 4];
      const k = out.paint(c[i * 2] - ox, y, c[i * 2 + 1] - oz, [0, 1, 0], u, v, paint, tint, a, b);
      if (i === 0) first = k;
    }
    const sign = Math.sign(area);
    const tri = triangulate(c, sign);
    for (let i = 0; i < tri.length; i += 3) {
      out.index.push(first + tri[i], first + tri[sign > 0 ? i + 2 : i + 1], first + tri[sign > 0 ? i + 1 : i + 2]);
    }
  }

  block(b: Box, s: number, t: number, a: number, w: number, y0: number, y1: number, tint: Rgb, options?: Parameters<Kit["prism"]>[4]): void {
    this.prism(rectangle(b, a, w, s, t), y0, y1, tint, options);
  }

  round(x: number, z: number, r0: number, r1: number, y0: number, y1: number, tint: Rgb, sides: number, options?: Parameters<Kit["prism"]>[4]): void {
    const c: number[] = [];
    for (let i = 0; i < sides; i++) c.push(x + Math.cos((i / sides) * Math.PI * 2) * r0, z + Math.sin((i / sides) * Math.PI * 2) * r0);
    this.prism(c, y0, y1, tint, { ...options, shrink: r1 / r0 });
  }

  /** Half a ball, `tall` times as high as wide, with a spike on top. */
  dome(x: number, z: number, r: number, y: number, tint: Rgb, tall = 1): void {
    const { b: out, ox, oz, lod } = this.site;
    const sides = lod === 0 ? 14 : 8, rings = lod === 0 ? 5 : 3;
    const first = out.position.length / 3;
    for (let j = 0; j <= rings; j++) {
      const v = (j / rings) * (Math.PI / 2);
      for (let i = 0; i <= sides; i++) {
        const u = (i / sides) * Math.PI * 2;
        const n: P3 = [Math.cos(u) * Math.cos(v), Math.sin(v), Math.sin(u) * Math.cos(v)];
        out.paint(x + n[0] * r - ox, y + n[1] * r * tall, z + n[2] * r - oz, n, 0, 4, Paint.PLAIN, tint);
      }
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < sides; i++) {
        const a = first + j * (sides + 1) + i, c = a + sides + 1;
        out.index.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
    if (lod === 0) this.round(x, z, 0.14, 0.04, y + r * tall - 0.1, y + r * tall + 0.6 + r * 0.45, [196, 160, 70], 4);
  }

  /** A pitched roof over a box: hipped to a point, or a gable along it. */
  spire(b: Box, s: number, t: number, a: number, y0: number, y1: number, tint: Rgb): void {
    const [x, z] = at(b, s, t);
    const c = rectangle(b, a, a, s, t);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const mx = (c[i * 2] + c[j * 2]) / 2 - x, mz = (c[i * 2 + 1] + c[j * 2 + 1]) / 2 - z;
      const slope = Math.hypot(a, y1 - y0);
      this.face([[c[i * 2], y0, c[i * 2 + 1]], [c[j * 2], y0, c[j * 2 + 1]], [x, y1, z]],
        [(mx / a) * ((y1 - y0) / slope), a / slope, (mz / a) * ((y1 - y0) / slope)], tint);
    }
  }

  /** A roof bent along the box: two flat slopes, or a barrel of more. */
  vault(b: Box, a: number, w: number, y: number, rise: number, tint: Rgb, slices: number, end: Rgb): void {
    const point = (i: number): [number, number] => {
      const u = (i / slices) * Math.PI;
      return slices === 2 ? [(i - 1) * w, i === 1 ? rise : 0] : [-Math.cos(u) * w, Math.sin(u) * rise];
    };
    for (let i = 0; i < slices; i++) {
      const [t0, h0] = point(i), [t1, h1] = point(i + 1);
      const len = Math.hypot(t1 - t0, h1 - h0);
      const nt = -(h1 - h0) / len, ny = (t1 - t0) / len;
      const [p, q, r, s] = [at(b, -a, t0), at(b, a, t0), at(b, a, t1), at(b, -a, t1)];
      this.face([[p[0], y + h0, p[1]], [q[0], y + h0, q[1]], [r[0], y + h1, r[1]], [s[0], y + h1, s[1]]], [-b.uz * nt, ny, b.ux * nt], tint);
    }
    for (const side of [-1, 1]) {
      const outline: P3[] = [];
      for (let i = 0; i <= slices; i++) {
        const [t, h] = point(i);
        const [x, z] = at(b, a * side, t);
        outline.push([x, y + h, z]);
      }
      this.face(outline, [b.ux * side, 0, b.uz * side], end);
    }
  }
}

/** Points of a rounded rectangle; `grow` moves all of it outward. */
function rounded(b: Box, a: number, w: number, radius: number, steps: number, grow: number): { x: number; z: number; nx: number; nz: number; along: number }[] {
  const out: { x: number; z: number; nx: number; nz: number; along: number }[] = [];
  let along = 0;
  for (let q = 0; q < 4; q++) {
    const sa = q === 0 || q === 3 ? 1 : -1, sw = q < 2 ? 1 : -1;
    for (let i = 0; i <= steps; i++) {
      const u = (q + i / steps) * (Math.PI / 2);
      const cu = Math.cos(u), su = Math.sin(u);
      const s = sa * (a - radius) + cu * (radius + grow), t = sw * (w - radius) + su * (radius + grow);
      const [x, z] = at(b, s, t);
      const last = out[out.length - 1];
      if (last) along += Math.hypot(x - last.x, z - last.z);
      out.push({ x, z, nx: b.ux * cu - b.uz * su, nz: b.uz * cu + b.ux * su, along });
    }
  }
  out.push({ ...out[0], along: along + Math.hypot(out[0].x - out[out.length - 1].x, out[0].z - out[out.length - 1].z) });
  return out;
}

/** Grass, markings and running track on a level platform. Returns its height. */
function field(k: Kit, box: Box, track: boolean, football: boolean, tint: Rgb, margin: number): number {
  const outer: Box = { ...box, a: box.a + margin, b: box.b + margin };
  const { low, high } = groundBelow(outer);
  const y = high + LIFT;
  const radius = track ? box.b : Math.min(margin + 0.01, 6);
  const steps = track ? (k.site.lod === 0 ? 8 : 4) : 2;
  const edge = rounded(box, outer.a, outer.b, track ? radius + margin : radius, steps, 0).slice(0, -1);
  const flat = edge.flatMap((p) => [p.x, p.z]);
  const local = (x: number, z: number): [number, number] => {
    const dx = x - box.x, dz = z - box.z;
    return [dx * box.ux + dz * box.uz, -dx * box.uz + dz * box.ux];
  };
  const lanes = track ? 9.8 : 0;
  const halfA = track ? Math.min(52.5, box.a - 36) : box.a;
  const halfB = track ? Math.min(34, box.b - lanes - 1.5) : box.b;
  if (track) {
    const inner = rounded(box, box.a, box.b, box.b, steps, -lanes);
    const rim = rounded(box, box.a, box.b, box.b, steps, 0);
    for (let i = 0; i + 1 < rim.length; i++) {
      k.face([[inner[i].x, y, inner[i].z], [rim[i].x, y, rim[i].z], [rim[i + 1].x, y, rim[i + 1].z], [inner[i + 1].x, y, inner[i + 1].z]],
        [0, 1, 0], TARTAN, Paint.TRACK, [[0, 4], [8, 4], [8, 4], [0, 4]]);
    }
    k.cover(inner.slice(0, -1).flatMap((p) => [p.x, p.z]), y, GRASS, Paint.FOOTBALL, local, halfA * 2, halfB * 2);
  } else {
    k.cover(flat, y, tint, football ? Paint.FOOTBALL : Paint.COURT, local, halfA * 2, halfB * 2);
  }
  k.prism(flat, low - 1, y, CONCRETE, { lid: null });
  k.site.grow(low - 1, y);
  k.site.solid(flat, y);
  return y;
}

function stadium(k: Kit, s: Extract<Structure, { kind: "stadium" }>): void {
  const { box, seats, track } = s;
  const margin = track ? 3 : 6;
  const y = field(k, box, track, true, GRASS, margin);
  const depth = standDepth(seats, box.a, box.b);
  const tint = SEATS[Math.floor(s.tone * SEATS.length)];
  const fine = k.site.lod === 0;
  let top = y;

  if (seats < BOWL_SEATS) {
    // A covered stand on one side, and a low one opposite where there are more seats.
    for (const side of seats < 5000 ? [1] : [1, -1]) {
      const a = box.a * (side > 0 ? 0.62 : 0.8), d = side > 0 ? 9 : 6, h = d * 0.55;
      const t0 = (box.b + margin + 1) * side, t1 = t0 + d * side;
      const [p, q, r, u] = [at(box, -a, t0), at(box, a, t0), at(box, a, t1), at(box, -a, t1)];
      const low = ground([...p, ...q, ...r, ...u]).low - 1;
      const slope = Math.hypot(d, h);
      k.face([[p[0], y + 1, p[1]], [q[0], y + 1, q[1]], [r[0], y + 1 + h, r[1]], [u[0], y + 1 + h, u[1]]],
        [(box.uz * side * h) / slope, d / slope, (-box.ux * side * h) / slope], tint, Paint.SEATS, [[0, 4], [a / 4, 4], [a / 4, 4 + d / 0.8], [0, 4 + d / 0.8]]);
      const mid = (t0 + t1) / 2;
      k.block(box, 0, mid, a, d / 2, low, y + 1, CONCRETE, { lid: null });
      k.block(box, 0, t1, a, 0.3, low, y + 1 + h + 1, CONCRETE);
      for (const e of [-1, 1]) k.face([[...at(box, a * e, t0)], [...at(box, a * e, t1)], [...at(box, a * e, t1)]].map(([x, z], i): P3 => [x, i === 2 ? y + 1 + h : y + 1, z]), [box.ux * e, 0, box.uz * e], CONCRETE);
      if (side > 0) {
        k.block(box, 0, mid + 0.6 * side, a, d / 2 + 0.4, y + h + 4.2, y + h + 4.5, WHITE);
        if (fine) for (let i = -2; i <= 2; i++) k.block(box, (a * i) / 2.05, t1, 0.2, 0.2, y + h, y + h + 4.2, WHITE, { lid: null });
      }
      k.site.solid(rectangle(box, a, d / 2, 0, mid), y + h + 4.5);
      top = Math.max(top, y + h + 5);
    }
  } else {
    const steps = fine ? 7 : 3;
    const radius = track ? box.b : 10;
    const ring = (d: number) => rounded(box, box.a, box.b, radius, steps, margin + 1 + d);
    const inner = ring(0), outer = ring(depth);
    const h = depth * 0.62;
    const low = ground(outer.flatMap((p) => [p.x, p.z])).low - 1;
    const roofed = seats >= 35000;
    const slope = Math.hypot(depth, h);
    const rows = depth / 0.8;
    const lip = ring(depth * 0.42), rim = ring(depth + 2.5);
    for (let i = 0; i + 1 < inner.length; i++) {
      const [p, q, r, u] = [inner[i], inner[i + 1], outer[i + 1], outer[i]];
      const nx = p.nx + q.nx, nz = p.nz + q.nz, nl = Math.hypot(nx, nz) || 1;
      const n: P3 = [nx / nl, 0, nz / nl], back: P3 = [-n[0], 0, -n[2]];
      const u0 = u.along / 9, u1 = r.along / 9;
      k.face([[p.x, y - 0.1, p.z], [q.x, y - 0.1, q.z], [q.x, y + 1.3, q.z], [p.x, y + 1.3, p.z]], back, WHITE);
      k.face([[p.x, y + 1.3, p.z], [q.x, y + 1.3, q.z], [r.x, y + 1.3 + h, r.z], [u.x, y + 1.3 + h, u.z]],
        [(back[0] * h) / slope, depth / slope, (back[2] * h) / slope], tint, Paint.SEATS, [[u0, 4], [u1, 4], [u1, 4 + rows], [u0, 4 + rows]]);
      k.face([[u.x, low, u.z], [r.x, low, r.z], [r.x, y + 2.3 + h, r.z], [u.x, y + 2.3 + h, u.z]],
        n, CONCRETE, Paint.ARCHES, [[u0 * 2, 0], [u1 * 2, 0], [u1 * 2, y + 2.3 + h - low], [u0 * 2, y + 2.3 + h - low]]);
      if (roofed) {
        const y0 = y + h + 9.5, y1 = y + h + 6.5;
        const [e, f, g, o] = [lip[i], lip[i + 1], rim[i + 1], rim[i]];
        const sheet: P3[] = [[e.x, y0, e.z], [f.x, y0, f.z], [g.x, y1, g.z], [o.x, y1, o.z]];
        k.face(sheet, [0, 1, 0], WHITE);
        k.face(sheet.map(([a, b, c]): P3 => [a, b - 0.5, c]), [0, -1, 0], CONCRETE);
        k.face([[e.x, y0 - 0.5, e.z], [f.x, y0 - 0.5, f.z], [f.x, y0, f.z], [e.x, y0, e.z]], back, WHITE);
        k.face([[o.x, y1 - 0.5, o.z], [g.x, y1 - 0.5, g.z], [g.x, y1, g.z], [o.x, y1, o.z]], n, WHITE);
        if (fine) k.round(u.x, u.z, 0.45, 0.35, y + h, y1, WHITE, 4, { lid: null });
      }
      const middle = ring(depth / 2);
      const edge = roofed ? rim : outer, high = y + h + (roofed ? 9.5 : 2.3);
      k.site.solid([p.x, p.z, q.x, q.z, middle[i + 1].x, middle[i + 1].z, middle[i].x, middle[i].z], y + 1.3 + h / 2);
      k.site.solid([middle[i].x, middle[i].z, middle[i + 1].x, middle[i + 1].z, edge[i + 1].x, edge[i + 1].z, edge[i].x, edge[i].z], high);
    }
    top = y + h + (roofed ? 9.5 : 2.3);
    k.site.grow(low, top);
  }

  // Floodlights, where the roof does not carry them.
  if (seats >= 7000 && seats < 35000) {
    for (const i of [-1, 1]) for (const j of [-1, 1]) {
      const s0 = (box.a * 0.72 + margin) * i, t0 = (box.b + margin + depth + 5) * j;
      const [x, z] = at(box, s0, t0);
      const g = sampleTerrainHeight(x, z), h = 34;
      k.round(x, z, 0.7, 0.35, g - 1, g + h, CONCRETE, fine ? 6 : 3, { lid: null });
      k.block(box, s0, t0, 3, 0.35, g + h - 1, g + h + 3.4, [236, 238, 240]);
      k.site.solid(rectangle(box, 1, 1, s0, t0), g + h + 3.4);
      top = Math.max(top, g + h + 3.4);
    }
  }
  k.site.grow(y - 1, top);
}

function mosque(k: Kit, m: Extract<Structure, { kind: "mosque" }>): void {
  const { box, corners, area } = m;
  const { low, high } = ground(corners);
  const wall = m.earthen ? EARTH : m.tone < 0.7 ? WHITE : ([236, 220, 190] as const);
  const size = Math.sqrt(area);
  const hall = high + (area < 150 ? 5 : area < 700 ? 7.5 : 11);
  const fine = k.site.lod === 0;
  let top = hall;

  if (!m.towerOnly) {
    k.prism(corners, low - 1, hall, wall, { paint: Paint.ARCHES });
    k.site.solid(corners, hall);
    const r = Math.min(box.b * 0.5, Math.max(1.8, Math.min(12, size * 0.2)));
    const cap: Rgb = m.earthen ? wall : m.tone < 0.35 ? GREEN : m.tone < 0.45 ? [198, 158, 62] : WHITE;
    k.round(box.x, box.z, r * 1.06, r * 1.06, hall - 0.1, hall + r * 0.45, wall, fine ? 12 : 8);
    k.dome(box.x, box.z, r, hall + r * 0.45, cap, 1.05);
    top = hall + r * 2;
    if (fine && area > 500 && box.b > r * 1.9) {
      for (const i of [-1, 1]) {
        const [x, z] = at(box, Math.min(box.a - r * 0.6, r * 1.9) * i, 0);
        k.dome(x, z, r * 0.45, hall, cap, 1.05);
      }
    }
  }

  // The square tower of the Maghreb; in the south it tapers.
  const w = Math.min(5.5, Math.max(1.8, size * 0.11)) / 2;
  const h = Math.min(46, 11 + size * 0.85);
  const s = Math.max(0, box.a - w * 1.3), t = Math.max(0, box.b - w * 1.3);
  const base = high;
  if (m.earthen) {
    k.block(box, s, t, w * 1.5, w * 1.5, low - 1, base + h, wall, { shrink: 0.5 });
    for (const i of [-1, 1]) for (const j of [-1, 1]) {
      k.block(box, s + i * w * 0.6, t + j * w * 0.6, w * 0.16, w * 0.16, base + h - 0.2, base + h + 1.3, wall, { shrink: 0.2 });
    }
    top = Math.max(top, base + h + 1.3);
  } else {
    const shaft = base + h * 0.8;
    k.block(box, s, t, w, w, low - 1, shaft, wall);
    if (fine) {
      k.block(box, s, t, w * 1.05, w * 1.05, shaft - h * 0.16, shaft - h * 0.05, GREEN, { lid: null });
      for (let i = 1; i < 4; i++) k.block(box, s, t, w * 0.16, w * 1.02, base + h * 0.16 * i, base + h * 0.16 * i + 1.6, DARK, { lid: null });
    }
    k.block(box, s, t, w * 1.22, w * 1.22, shaft, shaft + 0.9, wall);
    k.block(box, s, t, w * 0.56, w * 0.56, shaft + 0.9, base + h, wall);
    const [x, z] = at(box, s, t);
    k.dome(x, z, w * 0.6, base + h, m.tone < 0.35 ? GREEN : wall, 1.2);
    top = Math.max(top, base + h + w * 2);
  }
  k.site.solid(rectangle(box, w * 1.3, w * 1.3, s, t), top);
  k.site.grow(low - 1, top + 2);
}

function church(k: Kit, box: Box): void {
  const { low, high } = groundBelow(box);
  const y = high + Math.min(13, 6 + box.b * 0.5), rise = box.b * 0.8;
  const w = Math.min(3.4, box.b * 0.45), tower = y + rise + 9;
  k.block(box, 0, 0, box.a, box.b, low - 1, y, STONE, { paint: Paint.ARCHES, lid: null });
  k.vault(box, box.a, box.b + 0.4, y, rise, TILE, 2, STONE);
  k.block(box, box.a - w, 0, w, w, low - 1, tower, STONE);
  k.spire(box, box.a - w, 0, w, tower, tower + w * 2.4, DARK);
  k.site.solid(rectangle(box), y + rise);
  k.site.solid(rectangle(box, w, w, box.a - w), tower + w * 2);
  k.site.grow(low - 1, tower + w * 2.4);
}

function arena(k: Kit, box: Box): void {
  const { low, high } = groundBelow(box);
  const y = high + 8, rise = Math.min(9, box.b * 0.4);
  k.block(box, 0, 0, box.a, box.b, low - 1, y, [214, 218, 220], { paint: Paint.ARCHES, lid: null });
  k.vault(box, box.a, box.b, y, rise, [206, 214, 222], k.site.lod === 0 ? 8 : 4, WHITE);
  k.site.solid(rectangle(box), y + rise * 0.9);
  k.site.grow(low - 1, y + rise);
}

function fuel(k: Kit, box: Box): void {
  const a = Math.min(12, Math.max(7, box.a)), w = Math.min(7, Math.max(4.5, box.b));
  const { low, high } = groundBelow({ ...box, a, b: w });
  const y = high + 5;
  k.block(box, 0, 0, a, w, y, y + 0.75, [30, 84, 158], { lid: WHITE });
  k.face([...Array(4).keys()].map((i): P3 => {
    const c = rectangle(box, a, w);
    return [c[i * 2], y, c[i * 2 + 1]];
  }), [0, -1, 0], WHITE);
  for (const i of [-1, 1]) {
    k.block(box, a * 0.55 * i, 0, 0.25, 0.25, low - 1, y, WHITE, { lid: null });
    k.block(box, a * 0.55 * i, 0, 0.5, 1.9, low - 1, high + 1.7, [238, 172, 44]);
  }
  k.site.solid(rectangle(box, a, w), y + 0.75);
  k.site.grow(low - 1, y + 1);
}

function fort(k: Kit, f: Extract<Structure, { kind: "fort" }>): void {
  const { corners, box } = f;
  const { low, high } = ground(corners);
  const y = high + 8;
  k.prism(corners, low - 1, y, STONE, { lid: [178, 152, 116] });
  k.site.solid(corners, y);
  const n = corners.length / 2;
  if (k.site.lod === 0) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dx = corners[j * 2] - corners[i * 2], dz = corners[j * 2 + 1] - corners[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      const count = Math.min(40, Math.floor(len / 3));
      for (let q = 0; q < count; q++) {
        const u = (q + 0.5) / count;
        k.block({ x: corners[i * 2] + dx * u, z: corners[i * 2 + 1] + dz * u, ux: dx / len, uz: dz / len, a: 1, b: 1 }, 0, 0, 0.8, 0.4, y - 0.1, y + 1.2, STONE);
      }
    }
  }
  const r = Math.min(5, Math.max(2.4, box.b * 0.16));
  for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const [x, z] = at(box, s * box.a, t * box.b);
    k.round(x, z, r * 1.1, r, Math.min(low, sampleTerrainHeight(x, z)) - 1, y + 3.5, STONE, k.site.lod === 0 ? 10 : 6);
  }
  k.site.grow(low - 1, y + 3.5);
}

function belfry(k: Kit, box: Box): void {
  const y = sampleTerrainHeight(box.x, box.z), w = Math.min(2.6, box.b * 0.5), top = y + 17;
  k.block(box, 0, 0, w, w, y - 1, top, [250, 238, 212]);
  if (k.site.lod === 0) k.block(box, 0, 0, w * 0.55, w * 1.03, top - 3.4, top - 1, WHITE, { lid: null });
  k.spire(box, 0, 0, w * 1.15, top, top + 4, TILE);
  k.site.solid(rectangle(box, w, w), top + 3);
  k.site.grow(y - 1, top + 4);
}

function lighthouse(k: Kit, box: Box): void {
  const y = sampleTerrainHeight(box.x, box.z), h = 21, sides = k.site.lod === 0 ? 12 : 6;
  k.block(box, 6, 0, 5, 4, y - 2, y + 4, WHITE, { lid: TILE });
  k.round(box.x, box.z, 2.9, 2, y - 2, y + h, WHITE, sides);
  k.round(box.x, box.z, 2.94, 2.66, y + 5, y + 9, [178, 44, 40], sides, { lid: null });
  k.round(box.x, box.z, 2.7, 2.7, y + h, y + h + 0.5, DARK, sides);
  k.round(box.x, box.z, 1.4, 1.4, y + h + 0.5, y + h + 3, [222, 232, 236], sides);
  k.dome(box.x, box.z, 1.6, y + h + 3, [178, 44, 40]);
  k.site.solid(rectangle(box, 3, 3), y + h + 4.6);
  k.site.grow(y - 2, y + h + 6);
}

export function buildStructure(s: Structure, site: Site): void {
  const k = new Kit(site);
  switch (s.kind) {
    case "stadium": return stadium(k, s);
    case "pitch": {
      // Small ones disappear with distance.
      if (site.lod > 0 && !s.football) return;
      const tint: Rgb = s.football ? GRASS : s.tone < 0.45 ? [150, 78, 52] : s.tone < 0.75 ? [48, 92, 138] : [66, 116, 84];
      field(k, s.box, s.track, s.football, tint, s.track ? 2 : Math.min(3, s.box.b * 0.2));
      return;
    }
    case "mosque": return mosque(k, s);
    case "church": return church(k, s.box);
    case "arena": return arena(k, s.box);
    case "fuel": return fuel(k, s.box);
    case "fort": return fort(k, s);
    case "belfry": return belfry(k, s.box);
    case "lighthouse": return lighthouse(k, s.box);
    case "pool": {
      if (site.lod > 0) return;
      const { low, high } = groundBelow(s.box);
      k.prism(s.corners, low - 1, high + LIFT, [214, 226, 228], { lid: null });
      k.cover(s.corners, high + LIFT, [60, 170, 196], Paint.WATER);
      site.grow(low - 1, high + LIFT);
    }
  }
}
