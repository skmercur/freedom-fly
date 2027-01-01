import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MvtFeature } from "@/lib/mvt";
import { buildCity, type CityMesh } from "@/game/systems/cityBuilder";
import { ALGIERS_FRAME, latToZ, lonToX, setGeoFrame, tileU, tileV } from "@/game/systems/geo";
import { MAP_ZOOM, MapBuildings, tileRect, type TileRect } from "@/game/systems/mapTile";

const AT = { lat: 36.1, lon: 4.2 };
let tx = 0, ty = 0;
let rect: TileRect;
beforeAll(() => {
  setGeoFrame({ real: true, ...AT });
  tx = Math.floor(tileU(lonToX(AT.lon), MAP_ZOOM));
  ty = Math.floor(tileV(latToZ(AT.lat), MAP_ZOOM));
  rect = tileRect(tx, ty);
});
afterAll(() => setGeoFrame({ real: false, ...ALGIERS_FRAME }));

/** A rectangle of a x b metres around a point of the tile (0..4096). */
const box = (x: number, y: number, a: number, b: number): Int32Array => {
  const u = (a / 2 / rect.w) * 4096, v = (b / 2 / rect.h) * 4096;
  return Int32Array.of(x - u, y - v, x + u, y - v, x + u, y + v, x - u, y + v);
};
const area = (cls: string, ring: Int32Array): MvtFeature => ({ type: 3, tags: { class: cls }, parts: [ring] });
const point = (cls: string, sub: string, x: number, y: number): MvtFeature => ({ type: 1, tags: { class: cls, subclass: sub }, parts: [Int32Array.of(x, y)] });
const build = (around: { buildings?: MvtFeature[]; landuse?: MvtFeature[]; poi?: MvtFeature[]; water?: MvtFeature[] }, x = tx, y = ty) => {
  const r = tileRect(x, y);
  const m = new MapBuildings(around.buildings ?? [], x, y, r, { landuse: around.landuse ?? [], poi: around.poi ?? [], water: around.water ?? [] });
  return { count: m.cells.reduce((n, c) => n + c.count, 0), mesh: buildCity(m, m.cells, 0, r.x0, r.z0) };
};
const sound = (m: CityMesh) => {
  expect(m.index.length).toBeGreaterThan(0);
  expect(m.position.every(Number.isFinite)).toBe(true);
  expect(m.normal.every(Number.isFinite)).toBe(true);
  expect(Math.max(...m.index)).toBeLessThan(m.position.length / 3);
};

describe("structures from the map", () => {
  it("a track inside a stadium gets its field and stands", () => {
    const { count, mesh } = build({ landuse: [area("stadium", box(1000, 1000, 240, 180)), area("track", box(1000, 1000, 176, 92))] });
    expect(count).toBe(1);
    sound(mesh);
    expect(mesh.maxY - mesh.minY).toBeGreaterThan(2);
  });
  it("a stadium on the edge of two tiles is built once", () => {
    const edge = (x: number) => ({ landuse: [area("stadium", box(x, 1000, 240, 180)), area("track", box(x, 1000, 176, 92))] });
    expect(build(edge(4090)).count + build(edge(-6), tx + 1).count).toBe(1);
  });
  it("small courts are drawn without stands", () => {
    const { count, mesh } = build({ landuse: [area("pitch", box(600, 600, 28, 15)), area("pitch", box(900, 600, 24, 11))] });
    expect(count).toBe(2);
    sound(mesh);
  });
  it("a place of worship decides what a building looks like", () => {
    const house = area("", box(2000, 2000, 30, 24));
    const plain = build({ buildings: [house] }).mesh;
    const mosque = build({ buildings: [house], poi: [point("place_of_worship", "muslim", 2000, 2000)] }).mesh;
    const church = build({ buildings: [house], poi: [point("place_of_worship", "christian", 2000, 2000)] }).mesh;
    for (const m of [plain, mosque, church]) sound(m);
    expect(mosque.index.length).toBeGreaterThan(plain.index.length * 3);
    expect(church.index.length).not.toBe(mosque.index.length);
  });
  it("swimming pools hold water at ground level", () => {
    const { count, mesh } = build({ water: [area("swimming_pool", box(3000, 3000, 25, 12))] });
    expect(count).toBe(1);
    sound(mesh);
    expect(mesh.maxY - mesh.minY).toBeLessThan(3);
  });
});
