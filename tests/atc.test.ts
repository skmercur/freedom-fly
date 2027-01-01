import { existsSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { ATC_PHRASES } from "@/lib/atcPhrases";
import voice from "@/lib/atcVoice.json";
import { GROUND_CLEARANCE, RUNWAY_START } from "@/lib/constants";
import { atc, atcCrash, callTower, onAtc, resetAtc, stepAtc, windCall } from "@/game/systems/atc";
import { flight, resetFlight } from "@/game/systems/flight";
import { homeBase, resolveHomeBase } from "@/game/systems/homeBase";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { setWindLevel, steadyWind, stepWind } from "@/game/systems/wind";

let calls: string[] = [];
const said = (id: string) => calls.some((c) => c.split(" ").includes(id));

/** Put the aircraft `up` metres above the airfield elevation, compass `course`. */
function fly(x: number, up: number, z: number, course: number, speed: number, climb = 0) {
  const y = homeBase.ground + up;
  resetFlight(new THREE.Vector3(x, y, z), (-course * Math.PI) / 180, speed);
  const a = (course * Math.PI) / 180;
  flight.velocity.set(Math.sin(a) * speed, climb, -Math.cos(a) * speed);
  flight.altitude = y - sampleTerrainHeight(x, z);
}
/** Let `seconds` pass; `move` also carries the aircraft along its velocity. */
function wait(seconds: number, move = false) {
  for (let t = 0; t < seconds; t += 1 / 30) {
    if (move) {
      flight.position.addScaledVector(flight.velocity, 1 / 30);
      flight.altitude = flight.position.y - sampleTerrainHeight(flight.position.x, flight.position.z);
    }
    stepAtc(1 / 30);
  }
}

beforeEach(() => {
  resolveHomeBase();
  setWindLevel("light");
  for (let i = 0; i < 60; i++) stepWind(1 / 60, 10, 0);
  calls = [];
  onAtc((c) => calls.push(c.join(" ")));
});

describe("tower recordings", () => {
  it("has a voice file for every phrase", () => {
    const recorded = voice as Record<string, string>;
    for (const id of Object.keys(ATC_PHRASES)) {
      expect(recorded[id], id).toBeTruthy();
      expect(existsSync(path.resolve(__dirname, `../public/audio/atc/${id}.mp3`)), id).toBe(true);
    }
  });

  it("only ever asks for phrases that exist, whatever the wind", () => {
    for (let deg = 0; deg < 360; deg += 7) {
      for (const speed of [0, 0.5, 2, 9, 40]) {
        steadyWind.set(Math.sin(deg) * speed, 0, Math.cos(deg) * speed);
        for (const id of windCall()) expect(ATC_PHRASES[id], id).toBeDefined();
      }
    }
  });
});

describe("tower", () => {
  it("clears a parked aircraft for take-off and sees it leave", () => {
    resetFlight(
      new THREE.Vector3(homeBase.x, homeBase.ground + GROUND_CLEARANCE, RUNWAY_START.z),
      RUNWAY_START.heading, 0,
    );
    resetAtc();
    wait(4);
    expect(calls[0]).toMatch(/^callsign hello (calm|wind-\d+ knots-\d+) takeoff$/);
    wait(12);
    flight.grounded = false;
    flight.velocity.set(0, 4, 50);
    flight.altitude = 60;
    flight.position.y = homeBase.ground + 60;
    wait(3);
    expect(said("airborne")).toBe(true);
    expect(atc.stage).toBe("enroute");
  });

  /** Obey every heading at an ordinary rate of turn until cleared to land. */
  function obey(x: number, z: number, heading: number, up = 260) {
    fly(x, up, z, heading, 55);
    flight.gearDown = true;
    resetAtc();
    wait(9);
    callTower();
    let want = heading;
    let now = heading;
    let lowest = Infinity;
    let heard = calls.length;
    for (let t = 0; t < 420 && atc.stage !== "cleared"; t += 1 / 30) {
      for (; heard < calls.length; heard++) {
        const h = /heading-(\d+)/.exec(calls[heard]);
        if (h) want = Number(h[1]);
      }
      const off = ((want - now + 540) % 360) - 180;
      now = (now + Math.max(-9 / 30, Math.min(9 / 30, off)) + 360) % 360;
      const a = (now * Math.PI) / 180;
      flight.velocity.set(Math.sin(a) * 55, 0, -Math.cos(a) * 55);
      wait(1 / 30, true);
      lowest = Math.min(lowest, flight.altitude);
    }
    return lowest;
  }

  it.each([
    ["over the river, north", -1000, -2000, 0],
    ["far up the valley", -680, -5000, 180],
    ["beside the field", -500, 700, 90],
    ["just after take-off", 0, 1600, 180],
    ["far south", -200, 6000, 200],
    ["behind the turning point", 300, 3900, 90],
  ])("brings a pilot home from %s without hitting a hill", (_, x, z, heading) => {
    const lowest = obey(x, z, heading);
    expect(atc.stage, calls.join("\n")).toBe("cleared");
    expect(lowest).toBeGreaterThan(60);
    wait(8);
    expect(said("land")).toBe(true);
    expect(flight.position.z).toBeGreaterThan(homeBase.z + 280);
    expect(calls.length).toBeLessThan(24);
  });

  it("never clears a landing from the mountain side", () => {
    fly(homeBase.x, 300, homeBase.z - 1500, 180, 50, -2);
    flight.gearDown = true;
    resetAtc();
    wait(12);
    expect(said("land")).toBe(false);
  });

  it("warns about the gear and sends a high approach around", () => {
    fly(homeBase.x, 200, homeBase.z + 2000, 0, 50, 0);
    flight.gearDown = false;
    resetAtc();
    wait(8);
    callTower();
    wait(30, true);
    expect(said("gear")).toBe(true);
    expect(said("around")).toBe(true);
    expect(atc.stage).toBe("arrival");
  });

  it("lands an unannounced approach and welcomes it back", () => {
    fly(homeBase.x, 90, homeBase.z + 1500, 0, 45, -2.5);
    flight.gearDown = true;
    resetAtc();
    wait(10);
    expect(said("land")).toBe(true);
    flight.position.set(homeBase.x, homeBase.ground + GROUND_CLEARANCE, homeBase.z);
    flight.grounded = true;
    wait(12);
    expect(said("welcome")).toBe(true);
    expect(calls.filter((c) => c.includes("welcome"))).toHaveLength(1);
  });

  it("warns of rising ground but not of the valley floor", () => {
    fly(homeBase.x, 60, homeBase.z + 600, 180, 60, 0);
    resetAtc();
    wait(5);
    expect(said("terrain")).toBe(false);
    // Point it at the nearest slope that stands above the flight path.
    let x = homeBase.x;
    while (sampleTerrainHeight(x, homeBase.z) < homeBase.ground + 90) x += 10;
    fly(x - 200, 60, homeBase.z, 90, 60, 0);
    wait(1);
    expect(said("terrain")).toBe(true);
  });

  it("calls a lost aircraft and then stays off the air", () => {
    fly(homeBase.x, 300, homeBase.z, 0, 60);
    resetAtc();
    wait(10);
    atcCrash();
    atcCrash();
    wait(20);
    expect(calls.slice(-2)).toEqual(["callsign lost", "emergency"]);
    const n = calls.length;
    callTower();
    wait(10);
    expect(calls).toHaveLength(n);
  });
});
