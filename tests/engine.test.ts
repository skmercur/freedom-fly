import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { ObjectPool } from "@/game/systems/pool";
import {
  airfieldFlattenFactor,
  getRiverCenterX,
  hash2D,
  RIVER_WATER_Y,
  occlusionFromRings,
  sampleBiome,
  sampleSunVisibility,
  sampleTerrainHeight,
  sampleTerrainNormal,
} from "@/game/systems/proceduralWorld";
import {
  cullingStats,
  VisibilityResult,
  worldCuller,
} from "@/game/systems/culling";
import {
  flight,
  toggleGear,
} from "@/game/systems/flight";
import {
  consumeThrottleTarget,
  input,
  resetInput,
  setGamepadAxes,
  setKeyboardAxes,
  setMouseAxes,
  setStickAxis,
  setThrottleTarget,
} from "@/game/systems/input";
import { setWindLevel, steadyWind, stepWind, wind, windProfile } from "@/game/systems/wind";
import { resetTurbulence, stepGust, stepTurbulence, turbulence } from "@/game/systems/turbulence";
import { ALPHA_STALL, alphaForLift, liftCoefficient, propellerThrust } from "@/game/systems/c182";
import { propellerSmear, propellerStep } from "@/game/entities/propeller";
import { nextLightMode, nextWindLevel } from "@/lib/options";
import { AIR_DENSITY, AIRCRAFT_MASS, PROP_RPM_IDLE, PROP_RPM_MAX } from "@/lib/constants";
import { homeBase, resolveHomeBase } from "@/game/systems/homeBase";
import {
  evaluateBeaconPulse,
  evaluateStrobePulse,
} from "@/game/effects/AircraftLights";
import {
  HOME_BASE_ELEVATION,
  RUNWAY_X,
  RUNWAY_Z,
  TERRAIN_TILE_SEGS,
  TERRAIN_TILE_SIZE,
} from "@/lib/constants";
import {
  buildScatterCell,
  buildTerrainTile,
  buildTileIndices,
  TILE_VERTEX_COUNT,
  TREE_STRIDE,
} from "@/game/systems/worldTiles";

describe("ObjectPool", () => {
  it("reuses released instances without extra allocations", () => {
    let created = 0;
    const pool = new ObjectPool<{ id: number; active: boolean }>({
      initialSize: 3,
      factory: () => ({ id: ++created, active: false }),
      onAcquire: (item) => {
        item.active = true;
      },
      onRelease: (item) => {
        item.active = false;
      },
    });

    expect(created).toBe(3);
    expect(pool.stats()).toEqual({ total: 3, active: 0, free: 3 });

    const a = pool.acquire();
    const b = pool.acquire();
    expect(a.active).toBe(true);
    expect(pool.stats()).toEqual({ total: 3, active: 2, free: 1 });

    pool.release(a);
    expect(a.active).toBe(false);
    const c = pool.acquire();
    expect(c).toBe(a);
    expect(created).toBe(3);

    pool.releaseAll();
    expect(pool.stats()).toEqual({ total: 3, active: 0, free: 3 });
    expect(b.active).toBe(false);

    let disposed = 0;
    const disposablePool = new ObjectPool<number>({
      initialSize: 2,
      factory: () => 1,
      onDispose: () => {
        disposed++;
      },
    });
    disposablePool.disposeAll();
    expect(disposed).toBe(2);
    expect(disposablePool.stats()).toEqual({ total: 0, active: 0, free: 0 });
  });
});

describe("Procedural World Generator", () => {
  it("is 100% deterministic across repeated calls", () => {
    expect(hash2D(12, -34, 7)).toBe(hash2D(12, -34, 7));
    const h1 = sampleTerrainHeight(1234.5, -678.9);
    const h2 = sampleTerrainHeight(1234.5, -678.9);
    expect(h1).toBe(h2);
    expect(Number.isFinite(h1)).toBe(true);
  });

  it("carves a flat valley plateau at HOME_BASE_ELEVATION under the home runway", () => {
    expect(airfieldFlattenFactor(RUNWAY_X, RUNWAY_Z)).toBe(1);
    const center = sampleTerrainHeight(RUNWAY_X, RUNWAY_Z);
    const northEnd = sampleTerrainHeight(RUNWAY_X, RUNWAY_Z - 180);
    const southEnd = sampleTerrainHeight(RUNWAY_X, RUNWAY_Z + 180);
    expect(Math.abs(center - HOME_BASE_ELEVATION)).toBeLessThan(0.01);
    expect(Math.abs(northEnd - HOME_BASE_ELEVATION)).toBeLessThan(0.5);
    expect(Math.abs(southEnd - HOME_BASE_ELEVATION)).toBeLessThan(0.5);

    expect(resolveHomeBase()).toBe(true);
    expect(Math.abs(homeBase.ground - HOME_BASE_ELEVATION)).toBeLessThan(0.01);
  });

  it("produces unit surface normals, bounded baked light, and a river below water level", () => {
    const n = sampleTerrainNormal(950, -400, new THREE.Vector3());
    expect(n.length()).toBeCloseTo(1, 4);
    expect(n.y).toBeGreaterThan(0);

    const h = sampleTerrainHeight(950, -400);
    // Flat ground is open to the sky; a pit surrounded by higher ground is not.
    const open = occlusionFromRings(100, 100, 60, 100, 260);
    const pit = occlusionFromRings(100, 150, 60, 300, 260);
    expect(open).toBeGreaterThan(pit);
    expect(open).toBeLessThanOrEqual(1);
    expect(pit).toBeGreaterThanOrEqual(0.4);
    const sun = sampleSunVisibility(950, -400, h);
    expect(sun).toBeGreaterThanOrEqual(0);
    expect(sun).toBeLessThanOrEqual(1);

    // River channel carves below RIVER_WATER_Y along the gorge centerline
    const riverX = getRiverCenterX(-1200);
    expect(sampleTerrainHeight(riverX, -1200)).toBeLessThan(RIVER_WATER_Y);

    const biome = sampleBiome(RUNWAY_X, RUNWAY_Z);
    expect(biome.kind).toBe("airfield");
    expect(biome.treeDensity).toBe(0);
  });
});

describe("Streaming tile & scatter builders", () => {
  const S = TERRAIN_TILE_SIZE;
  const V = TERRAIN_TILE_SEGS + 1;

  it("builds tiles that sit exactly on the physics heightfield", () => {
    const t = buildTerrainTile(640, -960, S);
    expect(t.position.length).toBe(TILE_VERTEX_COUNT * 3);
    for (let i = 0; i < V * V; i += 97) {
      const x = 640 + t.position[i * 3];
      const z = -960 + t.position[i * 3 + 2];
      expect(t.position[i * 3 + 1]).toBeCloseTo(sampleTerrainHeight(x, z), 1);
    }
    expect(t.minY).toBeLessThanOrEqual(t.maxY);
  });

  it("shares identical border heights between neighbouring tiles", () => {
    const a = buildTerrainTile(0, 0, S);
    const b = buildTerrainTile(S, 0, S);
    for (let j = 0; j < V; j++) {
      const right = a.position[(j * V + V - 1) * 3 + 1];
      const left = b.position[j * V * 3 + 1];
      expect(right).toBeCloseTo(left, 3);
    }
  });

  it("only references existing vertices in the shared index buffer", () => {
    let max = 0;
    for (const i of buildTileIndices()) max = Math.max(max, i);
    expect(max).toBe(TILE_VERTEX_COUNT - 1);
  });

  it("scatters trees deterministically, on the ground and off the runway", () => {
    let total = 0;
    for (let c = -4; c < 4; c++) {
      const { trees } = buildScatterCell(c, 2);
      expect(Array.from(buildScatterCell(c, 2).trees)).toEqual(Array.from(trees));
      total += trees.length / TREE_STRIDE;
      for (let i = 0; i < trees.length; i += TREE_STRIDE) {
        const [x, y, z, code] = trees.subarray(i, i + TREE_STRIDE);
        expect(Math.abs(y - sampleTerrainHeight(x, z))).toBeLessThan(3);
        expect(Math.floor(code / 1000)).toBeLessThan(3);
        const onRunway =
          Math.abs(x - RUNWAY_X) < 14 && Math.abs(z - RUNWAY_Z) < 285;
        expect(onRunway).toBe(false);
      }
    }
    expect(total).toBeGreaterThan(50);
  });
});

describe("Frustum & Horizon Occlusion Culling", () => {
  it("culls spheres behind the camera via frustum culling", () => {
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 8000);
    cam.position.set(0, 500, 0);
    cam.lookAt(0, 500, -1000);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    worldCuller.beginFrame(cam);

    const inFront = worldCuller.testSphere(0, 500, -600, 30, false);
    const behind = worldCuller.testSphere(0, 500, 400, 30, false);

    expect(inFront).toBe(VisibilityResult.VISIBLE);
    expect(behind).toBe(VisibilityResult.FRUSTUM_CULLED);
    expect(cullingStats.visible).toBe(1);
    expect(cullingStats.frustumCulled).toBe(1);
  });

  it("occlusion-culls targets buried deep below an intervening terrain ridge", () => {
    const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.5, 8000);
    const groundAtCam = sampleTerrainHeight(0, 0);
    cam.position.set(0, groundAtCam + 10, 0);
    cam.lookAt(0, groundAtCam - 400, -2500);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    worldCuller.beginFrame(cam);
    // Point deep underground 2km away is guaranteed occluded by terrain along the sightline
    const hidden = worldCuller.testSphere(0, -300, -2000, 10, true);
    expect(hidden).toBe(VisibilityResult.OCCLUSION_CULLED);
    expect(cullingStats.occlusionCulled).toBe(1);
  });
});

describe("Aerodynamics, Wind & Input Bus", () => {
  it("models lift increase with AoA, stall drop past critical AoA, and flap camber boost", () => {
    const clCruise = liftCoefficient(THREE.MathUtils.degToRad(5), 0);
    const clPeak = liftCoefficient(THREE.MathUtils.degToRad(13), 0);
    const clDeepStall = liftCoefficient(THREE.MathUtils.degToRad(26), 0);
    const clWithFlaps = liftCoefficient(THREE.MathUtils.degToRad(5), 30);

    expect(clPeak).toBeGreaterThan(clCruise);
    expect(clDeepStall).toBeLessThan(clPeak);
    expect(clWithFlaps).toBeGreaterThan(clCruise);
  });

  it("clamps fused multi-source inputs to [-1, 1] and consumes one-shot throttle targets", () => {
    resetInput();
    setKeyboardAxes({ pitch: 1, roll: 1, yaw: 0.5, throttle: 1 });
    setGamepadAxes({ pitch: 0.8, roll: 0.5, yaw: 0.8, throttle: 0.5 });
    setStickAxis(0.5, 0.5);
    setMouseAxes(0.5, 0.5);

    expect(input.pitch).toBe(1);
    expect(input.roll).toBe(1);
    expect(input.yaw).toBe(1);
    expect(input.throttle).toBe(1);

    setThrottleTarget(0.75);
    expect(consumeThrottleTarget()).toBe(0.75);
    expect(consumeThrottleTarget()).toBeNull();

    resetInput();
    expect(input).toEqual({ pitch: 0, roll: 0, yaw: 0, throttle: 0 });
  });

  it("matches the published figures of the Cessna 182 the data describes", () => {
    // Stall, clean, at gross weight: the 182S handbook gives about 56 kt.
    const clMax = liftCoefficient(ALPHA_STALL, 0);
    const stall = Math.sqrt((2 * AIRCRAFT_MASS * 9.8) / (AIR_DENSITY * 16.165 * clMax)) * 1.944;
    expect(stall).toBeGreaterThan(52);
    expect(stall).toBeLessThan(63);
    // Propeller efficiency in the cruise, and no thrust without power.
    const v = 72;
    expect((propellerThrust(1, v) * v) / 171_500).toBeGreaterThan(0.72);
    expect((propellerThrust(1, v) * v) / 171_500).toBeLessThan(0.9);
    expect(propellerThrust(0, v)).toBe(0);
    expect(propellerThrust(1, 0)).toBeGreaterThan(propellerThrust(1, v));
  });

  it("inverts the lift curve up to the stall", () => {
    for (const flap of [0, 10, 30]) {
      for (let a = -0.08; a < 0.27; a += 0.03) {
        expect(alphaForLift(liftCoefficient(a, flap), flap)).toBeCloseTo(a, 5);
      }
      expect(alphaForLift(9, flap)).toBe(ALPHA_STALL);
    }
  });

  it("is still when calm and grows with height and setting otherwise", () => {
    setWindLevel("calm");
    stepWind(1 / 60, 100, 80);
    expect(wind.length()).toBe(0);
    let last = 0;
    for (const level of ["light", "moderate", "strong"] as const) {
      setWindLevel(level);
      stepWind(1 / 60, 100, 80);
      expect(steadyWind.length()).toBeGreaterThan(last);
      last = steadyWind.length();
    }
    expect(windProfile(300)).toBeGreaterThan(windProfile(10));
    expect(windProfile(6.1)).toBeCloseTo(1, 5);
    setWindLevel("light");
  });

  it("makes turbulence with the specified intensity, and the same every time", () => {
    // Low altitude: vertical RMS is a tenth of the wind at 20 ft.
    const run = () => {
      resetTurbulence();
      let sum = 0;
      const n = 60 * 1200;
      for (let i = 0; i < n; i++) {
        stepTurbulence(1 / 60, 150, 70, 10.9, 10, 3);
        sum += turbulence.w ** 2;
      }
      return Math.sqrt(sum / n);
    };
    const rms = run();
    expect(rms).toBeGreaterThan(0.8);
    expect(rms).toBeLessThan(1.25);
    expect(run()).toBe(rms);
  });

  it("shapes gusts that rise, hold and die away within their limit", () => {
    resetTurbulence();
    let peak = 0;
    let previous = 0;
    for (let i = 0; i < 60 * 60; i++) {
      const g = stepGust(1 / 60, 5);
      expect(Math.abs(g - previous)).toBeLessThan(0.15);
      previous = g;
      peak = Math.max(peak, g);
    }
    expect(peak).toBeGreaterThan(2);
    expect(peak).toBeLessThanOrEqual(5);
  });
});

describe("Propeller", () => {
  it("turns clockwise from the cockpit and never far enough to look reversed", () => {
    for (const fps of [30, 60, 144]) {
      for (let rpm = 50; rpm <= PROP_RPM_MAX; rpm += 50) {
        const step = propellerStep(rpm, 1 / fps);
        expect(step).toBeLessThan(0);
        // Three blades repeat every 120°: below 60° the eye follows correctly.
        expect(-step).toBeLessThan(Math.PI / 3);
      }
    }
    expect(propellerStep(0, 1 / 60)).toBeCloseTo(0);
  });

  it("smears from separate blades at idle to an even disc at power", () => {
    expect(propellerSmear(0)).toBe(0);
    expect(propellerSmear(PROP_RPM_IDLE)).toBeLessThan(Math.PI / 4);
    expect(propellerSmear(PROP_RPM_MAX)).toBeCloseTo((2 * Math.PI) / 3);
  });
});

describe("Aircraft Aviation Lighting", () => {
  it("produces an authentic FAA double-flash strobe cycle and smooth rotating beacon", () => {
    // First pulse peak (~27ms), gap (~90ms), second pulse peak (~157ms), dark pause (~600ms)
    expect(evaluateStrobePulse(0.0275)).toBeGreaterThan(0.95);
    expect(evaluateStrobePulse(0.09)).toBe(0);
    expect(evaluateStrobePulse(0.1575)).toBeGreaterThan(0.95);
    expect(evaluateStrobePulse(0.6)).toBe(0);

    // Beacon stays bounded in [0, 1] and oscillates smoothly
    const bLow = evaluateBeaconPulse(0.714);
    const bHigh = evaluateBeaconPulse(0.238);
    expect(bLow).toBeGreaterThanOrEqual(0);
    expect(bLow).toBeLessThan(0.05);
    expect(bHigh).toBeGreaterThan(0.9);
    expect(bHigh).toBeLessThanOrEqual(1);
  });

  it("steps through every light and wind setting and back", () => {
    expect(nextLightMode("all")).toBe("nav");
    expect(nextLightMode("nav")).toBe("off");
    expect(nextLightMode("off")).toBe("all");
    expect(nextWindLevel("calm")).toBe("light");
    expect(nextWindLevel("strong")).toBe("calm");
  });

  it("toggles retractable landing gear in flight and locks it down on the ground", () => {
    flight.grounded = false;
    flight.gearDown = true;
    expect(toggleGear()).toBe(false);
    expect(toggleGear()).toBe(true);

    // Squat-switch safety: never retract landing gear while rolling on ground
    flight.grounded = true;
    expect(toggleGear()).toBe(true);
    flight.grounded = false;
  });
});
