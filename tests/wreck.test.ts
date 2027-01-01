import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { WRECK_PARTS, partIndex, SUBTREES } from "@/game/systems/wreckParts";
import { initPhysics } from "@/game/systems/physics";
import { setTreeLookup } from "@/game/systems/obstacles";
import { getRiverCenterX, RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { endWreck, startWreck, stepWreck, wreck, wreckPieceCount } from "@/game/systems/wreckage";
import { RUNWAY_START } from "@/lib/constants";
import type { CrashReason } from "@/types/game";

/** Crashes on the real terrain. The home field is flat and runs along z. */
const X = RUNWAY_START.x + 40;
const Z = RUNWAY_START.z + 100;

function crash(
  at: [number, number, number], velocity: [number, number, number],
  reason: CrashReason = "terrain", euler: [number, number, number] = [0, Math.PI, 0], gear = 0,
) {
  return startWreck({
    position: new THREE.Vector3(...at),
    quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(...euler, "YXZ")),
    velocity: new THREE.Vector3(...velocity),
    angularVelocity: new THREE.Vector3(),
    gear,
  }, reason);
}

function run(seconds: number) {
  for (let i = 0; i < seconds * 60; i++) stepWreck(1 / 60);
}

const attached = (name: string) => wreck.pieces[partIndex(name)].attached;
const flat = () => sampleTerrainHeight(X, Z);

beforeAll(() => initPhysics({ x: 0, y: 1500, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }));
beforeEach(() => setTreeLookup(null));
afterEach(endWreck);

describe("Crash breakup", () => {
  it("lists parents before children and gives every branch a root", () => {
    WRECK_PARTS.forEach((p, i) => expect(p.parent).toBeLessThan(i));
    expect(SUBTREES[0]).toHaveLength(WRECK_PARTS.length);
    expect(SUBTREES[partIndex("WingInL")].map((i) => WRECK_PARTS[i].name)).toEqual(
      expect.arrayContaining(["WingInL", "WingOutL", "FlapL", "AileronL"]),
    );
  });

  it("a gentle belly landing slides to a stop mostly whole and does not burn", () => {
    crash([X, flat() + 0.9, Z], [0, -1.2, 32], "gear");
    run(8);
    for (const n of ["Nose", "Tail", "WingInL", "WingInR"]) expect(attached(n), n).toBe(true);
    expect(wreck.burning).toBe(0);
    const c = wreck.pieces[0];
    expect(c.velocity.length()).toBeLessThan(0.5);
    expect(c.centre.z - Z).toBeGreaterThan(25);
    expect(c.centre.z - Z).toBeLessThan(220);
  });

  it("diving into the ground tears the aircraft apart and burns", () => {
    crash([X, flat() + 6, Z], [0, -45, 50], "terrain", [-0.7, Math.PI, 0]);
    run(8);
    expect(wreckPieceCount()).toBeGreaterThanOrEqual(7);
    expect(attached("Nose")).toBe(false);
    expect(wreck.burning).toBeGreaterThan(0.5);
    expect(wreck.pieces[partIndex("Nose")].crumple).toBeGreaterThan(0.6);
  });

  it("every piece ends up at rest on the ground, none below it or far away", () => {
    crash([X, flat() + 4, Z], [6, -22, 60], "terrain", [-0.25, Math.PI, 0.4]);
    run(14);
    wreck.pieces.forEach((p, i) => {
      if (!p.present) return;
      const h = p.centre.y - sampleTerrainHeight(p.centre.x, p.centre.z);
      expect(h, WRECK_PARTS[i].name).toBeGreaterThan(-0.6);
      expect(h, WRECK_PARTS[i].name).toBeLessThan(6);
      expect(p.velocity.length(), WRECK_PARTS[i].name).toBeLessThan(2);
      expect(Math.hypot(p.centre.x - X, p.centre.z - Z)).toBeLessThan(300);
    });
  });

  it("a tree takes the wing that hits it and the rest flies on", () => {
    const y = flat();
    const tree = new Float32Array([X - 3.9, y, Z + 12, 100]);
    setTreeLookup((cx, cz) =>
      cx === Math.floor((X - 3.9) / 320) && cz === Math.floor((Z + 12) / 320) ? tree : null);
    crash([X, y + 9, Z], [0, 0, 55], "terrain");
    run(0.5);
    expect(attached("WingOutR")).toBe(false);
    expect(attached("WingOutL")).toBe(true);
    expect(wreck.pieces[0].centre.z - Z).toBeGreaterThan(20);
    expect(wreck.pieces[partIndex("WingOutR")].centre.z).toBeLessThan(wreck.pieces[0].centre.z - 4);
  });

  it("sheds its wings in the air when overstressed", () => {
    crash([X, flat() + 400, Z], [0, -20, 90], "overstress");
    expect(wreckPieceCount()).toBe(3);
    run(3);
    expect(wreck.pieces[0].centre.y).toBeLessThan(flat() + 390);
  });

  it("in the river, pieces slow down in the water and do not burn", () => {
    const x = getRiverCenterX(900);
    crash([x, RIVER_WATER_Y + 1.3, 900], [0, -8, -50], "water", [0, 0, 0]);
    run(5);
    expect(wreck.burning).toBe(0);
    expect(wreck.pieces.some((p) => p.wet)).toBe(true);
    expect(wreck.pieces[0].velocity.length()).toBeLessThan(6);
  });

  it("repeats exactly, and respawning leaves nothing behind", () => {
    const once = () => {
      crash([X, flat() + 4, Z], [6, -22, 60], "terrain", [-0.25, Math.PI, 0.4]);
      run(3);
      return wreck.pieces.map((p) => p.centre.toArray().map((v) => v.toFixed(3)).join());
    };
    const first = once();
    endWreck();
    expect(wreck.active).toBe(false);
    expect(wreckPieceCount()).toBe(0);
    expect(once()).toEqual(first);
  });
});
