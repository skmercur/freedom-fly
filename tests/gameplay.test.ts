import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { AIR_START, GROUND_CLEARANCE, RUNWAY_START } from "@/lib/constants";
import { initPhysics, teleportBody } from "@/game/systems/physics";
import { flight, resetFlight, stepFlight } from "@/game/systems/flight";
import { resolveGroundContact, type ContactEvent } from "@/game/systems/groundContact";
import { resetInput, setKeyboardAxes, setThrottleTarget } from "@/game/systems/input";
import { setWindLevel } from "@/game/systems/wind";
import { hitsTree, setTreeLookup } from "@/game/systems/obstacles";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";

/** Whole-flight scenarios on the real Rapier body, terrain and contact rules. */
const DT = 1 / 60 + 1e-7;
const DEG = Math.PI / 180;
const _euler = new THREE.Euler();

const bank = () => -_euler.setFromQuaternion(flight.quaternion, "YXZ").z / DEG;
const keys = (pitch = 0, roll = 0) =>
  setKeyboardAxes({ pitch, roll, yaw: 0, throttle: 0 });

function place(x: number, height: number, z: number, heading: number, speed: number) {
  resetFlight(
    new THREE.Vector3(x, sampleTerrainHeight(x, z) + height, z),
    heading,
    speed,
  );
  teleportBody(flight.position, flight.quaternion, flight.velocity);
}

/** Fly for `seconds`, or until contact; `control` runs before every step. */
function fly(seconds: number, control?: (t: number) => void): ContactEvent {
  for (let i = 0; i < seconds * 60; i++) {
    control?.(i / 60);
    stepFlight(DT);
    const contact = resolveGroundContact(DT);
    if (contact !== "none") return contact;
  }
  return "none";
}

beforeAll(async () => {
  await initPhysics({ x: 0, y: 1500, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
});

beforeEach(() => {
  resetInput();
  setTreeLookup(null);
  flight.assist = true;
  setWindLevel("light");
});

describe("Handling", () => {
  it("flies hands-off from the air start for a minute without hitting anything", () => {
    place(AIR_START.x, AIR_START.altitude, AIR_START.z, AIR_START.heading, AIR_START.speed);
    expect(fly(60)).toBe("none");
    expect(Math.abs(bank())).toBeLessThan(5);
    expect(flight.airspeed).toBeGreaterThan(65);
  });

  it("climbs at full throttle and glides at idle without stalling", () => {
    place(0, 1400, 700, 0, 80);
    setThrottleTarget(1);
    fly(15);
    expect(flight.velocity.y).toBeGreaterThan(8);
    setThrottleTarget(0);
    fly(20);
    expect(flight.velocity.y).toBeLessThan(-5);
    expect(flight.stalling).toBe(false);
  });

  it("with assist, full stick never stalls, overloads or rolls past the bank limit", () => {
    place(0, 1400, 700, 0, 80);
    let maxBank = 0;
    let maxG = 0;
    fly(12, (t) => {
      keys(t < 4 ? 1 : 0, t > 5 ? 1 : 0);
      maxBank = Math.max(maxBank, Math.abs(bank()));
      maxG = Math.max(maxG, flight.gForce);
      expect(flight.stalling).toBe(false);
    });
    expect(maxBank).toBeGreaterThan(50);
    expect(maxBank).toBeLessThan(68);
    expect(maxG).toBeLessThan(4);
    keys();
    fly(4);
    expect(Math.abs(bank())).toBeLessThan(5);
  });

  it("rides out every wind setting hands-off, more roughly as it strengthens", () => {
    let calmer = 0;
    for (const level of ["calm", "light", "moderate", "strong"] as const) {
      setWindLevel(level);
      place(0, 900, 700, 0, 80);
      let roughness = 0;
      let maxBank = 0;
      fly(45, (t) => {
        if (t < 5) return;
        roughness += (flight.gForce - 1) ** 2;
        maxBank = Math.max(maxBank, Math.abs(bank()));
        expect(flight.stalling).toBe(false);
      });
      expect(roughness).toBeGreaterThanOrEqual(calmer);
      expect(maxBank).toBeLessThan(12);
      expect(flight.stress).toBe(0);
      calmer = roughness;
    }
  });

  it("without assist, held aileron rolls through inverted", () => {
    place(0, 1400, 700, 0, 80);
    flight.assist = false;
    let inverted = false;
    fly(3, () => {
      keys(0, 1);
      if (Math.abs(bank()) > 150) inverted = true;
    });
    expect(inverted).toBe(true);
  });
});

describe("Ground operations", () => {
  it("takes off from the runway and clears the valley ahead", () => {
    place(RUNWAY_START.x, GROUND_CLEARANCE, RUNWAY_START.z, RUNWAY_START.heading, 0);
    expect(flight.grounded).toBe(true);
    setThrottleTarget(1);
    const contact = fly(30, () => keys(flight.airspeed > 39 && flight.altitude < 30 ? 0.6 : 0));
    expect(contact).toBe("none");
    expect(flight.grounded).toBe(false);
    expect(flight.altitude).toBeGreaterThan(60);
  });

  it("lands, brakes to a stop at idle, and stays put", () => {
    place(0, GROUND_CLEARANCE + 1.5, 900, 0, 45);
    flight.gear = 1;
    flight.gearDown = true;
    setThrottleTarget(0);
    expect(fly(6)).toBe("touchdown");
    expect(fly(20)).toBe("none");
    expect(Math.hypot(flight.velocity.x, flight.velocity.z)).toBeLessThan(0.5);
    expect(flight.position.z).toBeGreaterThan(420);
  });

  it("takes off and lands in strong wind", () => {
    setWindLevel("strong");
    place(RUNWAY_START.x, GROUND_CLEARANCE, RUNWAY_START.z, RUNWAY_START.heading, 0);
    setThrottleTarget(1);
    expect(
      fly(30, () => keys(flight.airspeed > 39 && flight.altitude < 30 ? 0.6 : 0)),
    ).toBe("none");
    expect(flight.altitude).toBeGreaterThan(60);

    place(0, GROUND_CLEARANCE + 1.5, 900, 0, 45);
    flight.gear = 1;
    flight.gearDown = true;
    setThrottleTarget(0);
    expect(fly(8)).toBe("touchdown");
    expect(fly(20)).toBe("none");
  });

  it("reports a belly landing, a dive and a ditching by cause", () => {
    place(0, GROUND_CLEARANCE + 1.5, 900, 0, 45);
    setThrottleTarget(0);
    expect(fly(6)).toBe("gear");

    place(0, 120, 900, 0, 80);
    expect(fly(10, () => keys(-1))).toBe("terrain");

    // Find the middle of the river rather than hard-coding its course.
    let riverX = 0;
    for (let x = -1400; x < 0; x += 5) {
      if (sampleTerrainHeight(x, -900) < sampleTerrainHeight(riverX, -900)) riverX = x;
    }
    resetFlight(new THREE.Vector3(riverX, RIVER_WATER_Y + 3, -900), 0, 50);
    teleportBody(flight.position, flight.quaternion, flight.velocity);
    setThrottleTarget(0);
    expect(fly(5, () => keys(-0.5))).toBe("water");
  });

  it("collides with tree crowns but not with shrubs or the air above", () => {
    // [x, y, z, species * 1000 + scale * 100]: a full spruce and a tiny shrub.
    setTreeLookup(() => new Float32Array([10, 0, 10, 100, 40, 0, 10, 2020]));
    expect(hitsTree(11, 5, 10, 1)).toBe(true);
    expect(hitsTree(11, 30, 10, 1)).toBe(false);
    expect(hitsTree(20, 5, 10, 1)).toBe(false);
    expect(hitsTree(40, 1, 10, 1)).toBe(false);
  });
});
