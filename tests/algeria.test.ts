import { afterEach, describe, expect, it } from "vitest";
import { readTile, type MvtFeature } from "@/lib/mvt";
import { ALGIERS_FRAME, geo, latToZ, lonToX, setGeoFrame, tileU, tileV, tileX, tileZ, xToLon, zToLat } from "@/game/systems/geo";
import { addReliefTile, clearRelief, RELIEF_SIZE, RELIEF_ZOOM, sampleRelief } from "@/game/systems/relief";
import { buildCity, Style } from "@/game/systems/cityBuilder";
import { roofHeightAt, setLiveSolids } from "@/game/systems/cityState";
import { MAP_ZOOM, MapBuildings, tileRect } from "@/game/systems/mapTile";
import { AIRPORTS, between, frameAround, nearestAirport, TOWNS } from "@/game/systems/places";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { buildRoads, clipLine, RoadStyle } from "@/game/systems/roadBuilder";

const HOME = { real: false, ...ALGIERS_FRAME };
afterEach(() => {
  setGeoFrame(HOME);
  clearRelief();
});

/** Relief around a position, from a function of fractional tile coordinates. */
function relief(lat: number, lon: number, height: (x: number, y: number) => number, sea = 0): void {
  const cx = Math.floor(((lon + 180) / 360) * 2 ** RELIEF_ZOOM);
  const cy = Math.floor(tileV(latToZ(lat), RELIEF_ZOOM));
  for (let y = cy - 1; y <= cy + 1; y++) {
    for (let x = cx - 1; x <= cx + 1; x++) {
      const elevation = new Uint16Array(RELIEF_SIZE ** 2);
      for (let i = 0; i < elevation.length; i++) {
        elevation[i] = (height(x * RELIEF_SIZE + (i % RELIEF_SIZE), y * RELIEF_SIZE + Math.floor(i / RELIEF_SIZE)) + 1000) * 8;
      }
      addReliefTile({ x, y, elevation, cover: new Uint8Array(RELIEF_SIZE ** 2).fill(sea) });
    }
  }
}

describe("places", () => {
  it("has the civil airports, each with a runway of a sensible length", () => {
    expect(AIRPORTS.length).toBeGreaterThanOrEqual(40);
    for (const a of AIRPORTS) {
      const length = between(a.runway[0], a.runway[1], a.runway[2], a.runway[3]);
      expect(length, a.name).toBeGreaterThan(900);
      expect(length, a.name).toBeLessThan(5000);
      expect(between(a.lat, a.lon, a.runway[0], a.runway[1]), a.name).toBeLessThan(6000);
    }
  });
  it("leaves out military fields", () => {
    for (const code of ["DABO", "DAAQ", "DAAK", "DAOE", "DAAY", "DAOL", "DAAM", "DAAB"]) {
      expect(AIRPORTS.some((a) => a.icao === code), code).toBe(false);
    }
    expect(AIRPORTS.some((a) => /air ?base|military/i.test(a.note))).toBe(false);
  });
  it("identifies every place only once and keeps it inside Algeria", () => {
    const all = [...AIRPORTS, ...TOWNS];
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    for (const p of all) {
      expect(p.lat).toBeGreaterThan(18.9);
      expect(p.lat).toBeLessThan(37.2);
      expect(p.lon).toBeGreaterThan(-8.8);
      expect(p.lon).toBeLessThan(12.1);
    }
  });
  it("keeps the modelled city for flights that start near Algiers", () => {
    setGeoFrame(frameAround(36.694, 3.217));
    expect(geo.baked).toBe(true);
    setGeoFrame(frameAround(35.62, -0.62));
    expect(geo.baked).toBe(false);
    expect(nearestAirport(lonToX(-0.62), latToZ(35.62)).airport.icao).toBe("DAOO");
  });
});

describe("map frame", () => {
  it("converts both ways", () => {
    setGeoFrame({ real: true, lat: 22.8, lon: 5.5 });
    expect(xToLon(lonToX(5.9))).toBeCloseTo(5.9, 9);
    expect(zToLat(latToZ(22.1))).toBeCloseTo(22.1, 9);
    expect(tileX(tileU(1234, 14), 14)).toBeCloseTo(1234, 3);
    expect(tileZ(tileV(-4321, 14), 14)).toBeCloseTo(-4321, 3);
  });
});

describe("real ground", () => {
  const at = { lat: 32.49, lon: 3.67 };
  it("interpolates relief across tile borders", () => {
    setGeoFrame({ real: true, ...at });
    relief(at.lat, at.lon, (x, y) => (x % 400) * 0 + 500 + (x - y) * 0);
    for (let x = -12000; x < 12000; x += 700) expect(sampleRelief(lonToX(at.lon) + x, latToZ(at.lat)).elevation).toBeCloseTo(500, 1);
    expect(sampleTerrainHeight(lonToX(at.lon), latToZ(at.lat))).toBeCloseTo(RIVER_WATER_Y + 500, 0);
  });
  it("puts the sea bed under water and dry basins above it", () => {
    setGeoFrame({ real: true, ...at });
    relief(at.lat, at.lon, () => 0, 15);
    expect(sampleTerrainHeight(lonToX(at.lon), latToZ(at.lat))).toBeLessThan(RIVER_WATER_Y - 5);
    clearRelief();
    relief(at.lat, at.lon, () => -35);
    expect(sampleTerrainHeight(lonToX(at.lon), latToZ(at.lat))).toBeGreaterThan(RIVER_WATER_Y + 1);
  });
  it("levels the bumps of a runway", () => {
    const oran = AIRPORTS.find((a) => a.icao === "DAOO")!;
    const frame = frameAround(oran.lat, oran.lon);
    setGeoFrame(frame);
    // Bumps of 12 m from one sample to the next, which a wheel would not survive.
    relief(oran.lat, oran.lon, (x, y) => 90 + ((x * 7 + y * 13) % 5) * 3);
    const step = (strips: boolean) => {
      setGeoFrame(strips ? frame : { ...frame, strips: [] });
      const [a, b, c, d] = oran.runway;
      let worst = 0;
      let last = NaN;
      for (let t = 0.02; t < 0.98; t += 0.002) {
        const h = sampleTerrainHeight(lonToX(b + (d - b) * t), latToZ(a + (c - a) * t));
        if (Number.isFinite(last)) worst = Math.max(worst, Math.abs(h - last));
        last = h;
      }
      return worst;
    };
    expect(step(true)).toBeLessThan(0.35);
    expect(step(true)).toBeLessThan(step(false) / 2);
  });
});

const line = (cls: string, points: number[], tags: MvtFeature["tags"] = {}): MvtFeature => ({
  type: 2, tags: { class: cls, ...tags }, parts: [Int32Array.from(points)],
});

describe("roads", () => {
  // One unit is a metre here.
  const build = (roads: MvtFeature[], air: MvtFeature[] = []) => buildRoads(roads, air, 4096, 4096);

  it("cuts lines at the tile edge", () => {
    expect(clipLine([-100, 50, 100, 50])).toEqual([[0, 50, 100, 50]]);
    expect(clipLine([-100, 50, -20, 50])).toEqual([]);
    expect(clipLine([10, 10, 10, 5000, 90, 5000, 90, 10])).toHaveLength(2);
  });
  it("builds finite ribbons of the right width", () => {
    const m = build([line("primary", [500, 1000, 1500, 1000, 1700, 1300, 1700, 2000])]);
    expect(m.index.length).toBeGreaterThan(0);
    expect(m.position.every(Number.isFinite) && m.lane.every(Number.isFinite)).toBe(true);
    expect(Math.max(...m.index)).toBeLessThan(m.position.length / 2);
    expect(m.kind[0] / 4).toBeCloseTo(5, 1);
    expect(m.kind[1]).toBe(RoadStyle.STREET);
  });
  it("leaves out tunnels, footpaths and ferries", () => {
    const m = build([line("primary", [0, 9, 900, 9], { brunnel: "tunnel" }), line("path", [0, 99, 900, 99]), line("ferry", [0, 500, 900, 500])]);
    expect(m.index.length).toBe(0);
  });
  it("stops the markings at a junction, for a side road that only touches as well", () => {
    /** Markings count from here at both ends of the strip through (x, z). */
    const gaps = (m: ReturnType<typeof build>) => {
      let n = 0;
      for (let i = 0; i < m.lane.length; i += 4) if (m.look[i + 1] === 0 && m.lane[i + 2] < 1e4) n++;
      return n;
    };
    const main = line("secondary", [500, 1000, 2500, 1000]);
    expect(gaps(build([main]))).toBe(0);
    expect(gaps(build([main, line("secondary", [1500, 1000, 1500, 2000])]))).toBeGreaterThan(0);
    // A lane joining a large road does not interrupt the large road's lines.
    const withLane = build([main, line("service", [1500, 1000, 1500, 2000])]);
    for (let i = 0; i < withLane.lane.length; i += 4) {
      if (withLane.look[i + 1] === 0 && withLane.kind[i + 1] === RoadStyle.STREET) expect(withLane.lane[i + 2]).toBeGreaterThan(1e4);
    }
  });
  it("joins pieces of one road, so its dashes run on", () => {
    const m = build([line("tertiary", [500, 1000, 1000, 1000]), line("tertiary", [1000, 1000, 1500, 1000])]);
    let most = 0;
    for (let i = 0; i < m.lane.length; i += 4) if (m.look[i + 1] === 0) most = Math.max(most, m.lane[i + 1]);
    expect(most).toBeCloseTo(1000, 0);
  });
  it("starts runway markings at the runway's ends", () => {
    const m = build([], [line("runway", [500, 1000, 3500, 1000])]);
    expect(m.kind[1]).toBe(RoadStyle.RUNWAY);
    expect(Math.min(...Array.from(m.lane).filter((_, i) => i % 4 === 2))).toBeCloseTo(0, 1);
  });
});

describe("live buildings", () => {
  const ring = (x: number, y: number, w: number, h: number) => Int32Array.of(x, y, x + w, y, x + w, y + h, x, y + h);
  const house = (x: number, y: number, tags: MvtFeature["tags"] = {}): MvtFeature => ({ type: 3, tags, parts: [ring(x, y, 30, 24)] });

  it("gives each building to one quarter of one tile, with its height if known", () => {
    setGeoFrame({ real: true, lat: 36.36, lon: 6.61 });
    const tx = Math.floor(tileU(lonToX(6.61), MAP_ZOOM)), ty = Math.floor(tileV(latToZ(36.36), MAP_ZOOM));
    const rect = tileRect(tx, ty);
    const b = new MapBuildings([house(100, 100), house(3000, 100, { render_height: 62 }), house(-28, 500), house(4090, 500)], tx, ty, rect);
    expect(b.cells.map((c) => c.count)).toEqual([1, 1, 0, 0]);
    let floors = 0;
    b.read(b.cells[1], (_c, _s, _t, n) => (floors = n));
    expect(floors).toBe(20);

    const mesh = buildCity(b, b.cells, 0, rect.x0, rect.z0);
    expect(mesh.index.length).toBeGreaterThan(0);
    expect(mesh.position.every(Number.isFinite)).toBe(true);
    // The roof counts as ground, but only above the building.
    const at = { x: rect.x0 + (3015 / 4096) * rect.w, z: rect.z0 + (112 / 4096) * rect.h };
    setLiveSolids("test", { x: rect.x0, z: rect.z0, size: rect.w, solids: mesh.solids, corners: mesh.corners });
    expect(roofHeightAt(at.x, at.z) - sampleTerrainHeight(at.x, at.z)).toBeGreaterThan(50);
    expect(roofHeightAt(at.x + 60, at.z)).toBe(-Infinity);
    setLiveSolids("test", null);
  });
  it("builds low and in earth colours in the south", () => {
    setGeoFrame({ real: true, lat: 32.49, lon: 3.67 });
    const rect = tileRect(8359, 6632);
    const b = new MapBuildings(Array.from({ length: 40 }, (_, i) => house(100 + i * 40, 100)), 8359, 6632, rect);
    expect(b.earthen).toBe(true);
    b.read(b.cells[0], (_c, style, _t, floors) => {
      expect([Style.CASBAH, Style.FLATS]).toContain(style);
      expect(floors).toBeLessThanOrEqual(2);
    });
  });
});

describe("vector tiles", () => {
  it("decodes a hand-made tile", () => {
    const str = (s: string) => [s.length, ...new TextEncoder().encode(s)];
    const msg = (field: number, body: number[]) => [(field << 3) | 2, body.length, ...body];
    // MoveTo(5, 7), then LineTo(+10, 0).
    const geometry = [9, 10, 14, 10, 20, 0];
    const feature = [...msg(2, [0, 0]), (3 << 3) | 0, 2, ...msg(4, geometry)];
    const layer = [
      ...[(1 << 3) | 2, ...str("transportation")], ...msg(2, feature),
      ...[(3 << 3) | 2, ...str("class")], ...msg(4, [(1 << 3) | 2, ...str("primary")]),
      (5 << 3) | 0, 0x80, 0x20, (15 << 3) | 0, 2,
    ];
    const out = readTile(Uint8Array.from(msg(3, layer)), ["transportation", "water"]);
    expect(out.water).toEqual([]);
    expect(out.transportation).toHaveLength(1);
    expect(out.transportation[0].tags).toEqual({ class: "primary" });
    expect([...out.transportation[0].parts[0]]).toEqual([5, 7, 15, 7]);
  });
});
