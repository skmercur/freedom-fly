import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ALGIERS_START, ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { buildCity, CityFile, SOLID_STRIDE } from "@/game/systems/cityBuilder";
import { roofHeightAt, setCitySolids } from "@/game/systems/cityState";
import { place, SEA_Y } from "@/game/systems/cityLayout";
import { getRiverCenterX, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { groundHeightAt } from "@/game/systems/terrain";

const elevation = (lat: number, lon: number) => {
  const [x, z] = place(lat, lon);
  return sampleTerrainHeight(x, z) - SEA_Y;
};

describe("Algiers: relief", () => {
  it("has its hills, its waterfront and its sea where they are", () => {
    expect(elevation(36.8011, 3.0429)).toBeGreaterThan(80); // Notre-Dame d'Afrique, 124 m
    expect(elevation(36.7458, 3.0699)).toBeGreaterThan(70); // Maqam Echahid
    expect(elevation(36.7355, 3.1385)).toBeLessThan(25); // Djamaa el Djazair
    expect(elevation(36.7729, 3.0588)).toBeGreaterThan(5); // Grande Poste
    expect(elevation(36.79, 3.12)).toBeLessThan(-10); // the bay
    expect(elevation(36.86, 3.06)).toBeLessThan(-10); // open sea
  });

  it("joins the generated mountains without a step", () => {
    for (let x = ALGIERS_X - 12000; x < ALGIERS_X + 13000; x += 1700) {
      let last = sampleTerrainHeight(x, ALGIERS_Z + 4000);
      for (let z = ALGIERS_Z + 4010; z < ALGIERS_Z + 16000; z += 10) {
        const h = sampleTerrainHeight(x, z);
        expect(Math.abs(h - last)).toBeLessThan(45);
        last = h;
      }
    }
  });

  it("lets the river reach the bay", () => {
    for (let z = -4000; z > ALGIERS_Z + 2800; z -= 150) {
      expect(sampleTerrainHeight(getRiverCenterX(z), z)).toBeLessThan(SEA_Y);
    }
  });

  it("starts flights over water", () => {
    expect(sampleTerrainHeight(ALGIERS_START.x, ALGIERS_START.z)).toBeLessThan(SEA_Y - 5);
  });
});

describe("Algiers: buildings", () => {
  let file: CityFile;
  beforeAll(() => {
    const bytes = readFileSync("public/data/algiers.bin");
    file = new CityFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer);
  });
  const centre = () => file.cells.find((c) => c.ix === -2 && c.iz === -2)!;

  it("holds the whole city", () => {
    expect(file.cells.reduce((n, c) => n + c.count, 0)).toBeGreaterThan(100000);
  });

  it("builds sound geometry with walls facing out", () => {
    const cell = centre();
    for (const lod of [0, 1, 2] as const) {
      const m = buildCity(file, [cell], lod, 0, 0);
      const vertices = m.position.length / 3;
      expect(m.index.length).toBeGreaterThan(0);
      expect(m.position.every(Number.isFinite)).toBe(true);
      let wrong = 0;
      for (let i = 0; i < m.index.length; i += 3) {
        const [a, b, c] = [m.index[i], m.index[i + 1], m.index[i + 2]];
        expect(Math.max(a, b, c)).toBeLessThan(vertices);
        const p = m.position;
        const e = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]);
        const f = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]);
        const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
        const dot = n[0] * m.normal[a * 4] + n[1] * m.normal[a * 4 + 1] + n[2] * m.normal[a * 4 + 2];
        if (dot < -1) wrong++;
      }
      expect(wrong / (m.index.length / 3)).toBeLessThan(0.002);
    }
  });

  it("gets lighter with distance", () => {
    const size = (lod: 0 | 1 | 2) => buildCity(file, [centre()], lod, 0, 0).index.length;
    expect(size(1)).toBeLessThan(size(0) * 0.8);
    expect(size(2)).toBeLessThan(size(1));
  });

  it("makes roofs part of the ground", () => {
    const cell = centre();
    const ox = ALGIERS_X + cell.ix * 1000;
    const oz = ALGIERS_Z + cell.iz * 1000;
    const m = buildCity(file, [cell], 0, ox, oz);
    setCitySolids(cell.ix, cell.iz, m);
    let found = 0;
    for (let i = 0; i < m.solids.length; i += SOLID_STRIDE) {
      const x = ox + (m.solids[i] + m.solids[i + 2]) / 2;
      const z = oz + (m.solids[i + 1] + m.solids[i + 3]) / 2;
      const roof = roofHeightAt(x, z);
      if (roof === -Infinity) continue; // a courtyard
      found++;
      expect(groundHeightAt(x, z)).toBeGreaterThanOrEqual(roof);
      expect(roof).toBeGreaterThan(sampleTerrainHeight(x, z));
    }
    expect(found / (m.solids.length / SOLID_STRIDE)).toBeGreaterThan(0.9);
    setCitySolids(cell.ix, cell.iz, null);
    expect(roofHeightAt(ox + 500, oz + 500)).toBe(-Infinity);
  });
});
