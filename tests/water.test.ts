import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { spread } from "@/game/effects/shoreMap";
import { WATER_PRESETS, WATER_QUALITY } from "@/game/water/WaterPresets";
import { blendParams, WaterSimulation } from "@/game/water/WaterSimulation";
import { gridSheet, radialSheet } from "@/game/water/WaterSurface";
import type { WaterPreset } from "@/game/water/types";

const PRESETS = Object.keys(WATER_PRESETS) as WaterPreset[];
const wind = (speed: number, x = 1, y = 0) => ({ direction: new THREE.Vector2(x, y), speed });

describe("waves", () => {
  it.each(PRESETS)("%s: stay within the height they promise, and never loop over", (name) => {
    const sim = new WaterSimulation(9);
    const p = WATER_PRESETS[name];
    for (let i = 0; i < 600; i++) sim.update(1 / 60, p, wind(8), 0, 0);
    let top = 0;
    for (let i = 0; i < 900; i++) top = Math.max(top, Math.abs(sim.heightAt(i * 1.7, i * 0.9)));
    expect(top).toBeGreaterThan(p.amplitude * 0.3);
    expect(top).toBeLessThanOrEqual(p.amplitude * 1.61);
    expect(sim.shape.reduce((sum, s, i) => sum + s.z * sim.motion[i].y, 0)).toBeLessThan(1);
  });

  it("do not jump when the camera, and with it the origin, moves", () => {
    const sim = new WaterSimulation(9);
    const p = WATER_PRESETS["deep-ocean"];
    sim.update(0, p, wind(8), 0, 0);
    const before = sim.heightAt(140, -60);
    sim.update(0, p, wind(8), 90, -40);
    expect(sim.heightAt(140, -60)).toBeCloseTo(before, 4);
  });

  it("run with the wind and grow with it", () => {
    const sim = new WaterSimulation(9);
    for (let i = 0; i < 900; i++) sim.update(1 / 60, WATER_PRESETS["deep-ocean"], wind(16, 0, 1), 0, 0);
    expect(sim.shape[0].y).toBeGreaterThan(0.7);
    expect(sim.amplitude.value).toBeGreaterThan(WATER_PRESETS["deep-ocean"].amplitude * 1.5);
  });
});

describe("water settings", () => {
  it("blend between presets", () => {
    const a = WATER_PRESETS.lake, b = WATER_PRESETS["stormy-sea"];
    expect(blendParams(a, b, 0)).toEqual(a);
    const half = blendParams(a, b, 0.5);
    expect(half.amplitude).toBeCloseTo((a.amplitude + b.amplitude) / 2);
    expect(half.absorption[1]).toBeCloseTo((a.absorption[1] + b.absorption[1]) / 2);
  });
  it("absorb red light first", () => {
    for (const n of PRESETS) expect(WATER_PRESETS[n].absorption[0]).toBeGreaterThan(WATER_PRESETS[n].absorption[2]);
  });
});

describe("water sheets", () => {
  it.each(Object.keys(WATER_QUALITY) as (keyof typeof WATER_QUALITY)[])("%s: closed and facing up", (q) => {
    const { rings, spokes } = WATER_QUALITY[q];
    for (const g of [radialSheet(20000, rings, spokes), gridSheet(100, 20)]) {
      const p = g.getAttribute("position"), index = g.getIndex()!;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      let area = 0;
      for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(p, index.getX(i));
        b.fromBufferAttribute(p, index.getX(i + 1)).sub(a);
        c.fromBufferAttribute(p, index.getX(i + 2)).sub(a);
        const up = b.cross(c).y;
        if (up <= 0) throw new Error(`triangle ${i / 3} faces down`);
        area += up / 2;
      }
      const whole = g.getAttribute("position").count > 441 ? Math.PI * 20000 ** 2 : 100 ** 2;
      expect(area / whole).toBeGreaterThan(0.99);
      expect(area / whole).toBeLessThan(1.001);
      expect(g.getAttribute("aSpacing").count).toBe(p.count);
      g.dispose();
    }
  });
});

describe("distance to the shore", () => {
  it("reaches across the whole map from what is known beside the coast", () => {
    const n = 40, step = 50;
    const d = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) d[y * n + x] = Math.max(-55, Math.min(55, (x - 9.5) * step));
    expect(spread(d, n, step, 50)).toBe(true);
    expect(d[20 * n + 30]).toBeCloseTo(20.5 * step, 0);
    expect(d[20 * n]).toBeCloseTo(-9.5 * step, 0);
    expect(spread(new Float32Array(n * n).fill(-55), n, step, 50)).toBe(false);
  });
});
