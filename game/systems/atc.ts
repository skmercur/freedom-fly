import { geo } from "@/game/systems/geo";
import { ATC_PHRASES, DISTANCES, WIND_FROM, WIND_SPEEDS } from "@/lib/atcPhrases";
import {
  ATC_AIRFIELD_LENGTH,
  ATC_AIRFIELD_WIDTH,
  ATC_AIRSPACE,
  ATC_FINAL_FIX,
  ATC_GEAR_CHECK,
  ATC_GO_AROUND,
  ATC_RIVER_LEAD,
  ATC_VECTOR_EVERY,
} from "@/lib/constants";
import { flight } from "@/game/systems/flight";
import { homeBase } from "@/game/systems/homeBase";
import { groundHeightAt } from "@/game/systems/terrain";
import { getRiverCenterX } from "@/game/systems/proceduralWorld";
import { steadyWind, windLevel } from "@/game/systems/wind";
import type { WindLevel } from "@/types/game";

/**
 * Freedom Tower: decides what the controller says and when.
 *
 * Reads the flight, never changes it. Compass: -Z is north and +X is east, so
 * the home strip is runway 18/36. It is one-way: mountains close in on its north
 * end, so everyone takes off southbound (18) and lands northbound (36), and
 * arrivals are led down the river valley, never straight across the ridges.
 */
const DEG = 180 / Math.PI;
const MS_TO_KT = 1.94384;

/** Phrase ids of one radio call. */
export type Transmission = readonly string[];

export interface AtcState {
  /** Where the tower thinks this flight is. */
  stage: "ground" | "enroute" | "arrival" | "cleared" | "outside" | "down";
  /** Arrivals: past the turning point and heading back to the runway. */
  inbound: boolean;
}
export const atc: AtcState = { stage: "ground", inbound: false };

let send: (call: Transmission, urgent: boolean) => void = () => {};
/** One receiver (the radio) hears every call; `urgent` cuts off the last one. */
export function onAtc(fn: typeof send): () => void {
  send = fn;
  return () => {
    send = () => {};
  };
}

const queue: { call: Transmission; at: number; urgent: boolean }[] = [];
let clock = 0;
let busyUntil = 0;
let nextVector = 0;
let nextTerrain = 0;
let gearWarned = false;
let wasGrounded = false;
let wind: WindLevel = "light";

/** About how long a call takes to say (seconds). */
function spokenTime(call: Transmission): number {
  let n = 0;
  for (const id of call) n += ATC_PHRASES[id].say.length;
  return 0.8 + n * 0.062;
}

function say(call: Transmission, delay = 0): void {
  queue.push({ call, at: clock + delay, urgent: false });
}

/** Warnings replace whatever was waiting to be said. */
function warn(call: Transmission): void {
  queue.length = 0;
  queue.push({ call, at: clock, urgent: true });
}

const nearest = (options: readonly number[], v: number): number =>
  options.reduce((best, o) => (Math.abs(o - v) < Math.abs(best - v) ? o : best));
/** Compass course of a ground vector, 0..360. */
const course = (x: number, z: number): number => (Math.atan2(x, -z) * DEG + 360) % 360;
/** Signed turn from a to b, -180..180 (positive = right). */
const turn = (a: number, b: number): number => ((b - a + 540) % 360) - 180;
const headingId = (deg: number): string =>
  `heading-${String(((Math.round(deg / 10) + 35) % 36 + 1) * 10).padStart(3, "0")}`;

/** "Wind one eight zero degrees, at five knots." */
export function windCall(): Transmission {
  const knots = steadyWind.length() * MS_TO_KT;
  if (knots < 2) return ["calm"];
  const from = nearest(WIND_FROM, course(-steadyWind.x, -steadyWind.z));
  return [`wind-${from}`, `knots-${nearest(WIND_SPEEDS, knots)}`];
}

/** Distance still to fly to the threshold of runway 36, positive south of it. */
const toThreshold = (): number =>
  flight.position.z - homeBase.z - ATC_AIRFIELD_LENGTH / 2;
const track = (): number => course(flight.velocity.x, flight.velocity.z);
const fieldDistance = (): number =>
  Math.hypot(homeBase.x - flight.position.x, homeBase.z - flight.position.z);

function onAirfield(): boolean {
  return Math.abs(flight.position.x - homeBase.x) < ATC_AIRFIELD_WIDTH &&
    Math.abs(flight.position.z - homeBase.z) < ATC_AIRFIELD_LENGTH / 2 + 60;
}

/** Lined up with the runway and close enough to be cleared to land. */
function onFinal(): boolean {
  const out = toThreshold();
  return out > 150 && out < ATC_FINAL_FIX * 1.5 &&
    Math.abs(flight.position.x - homeBase.x) < 60 + out * 0.12 &&
    Math.abs(turn(track(), 0)) < 25;
}

/** Course to fly now: down the valley to the turning point, then to the runway. */
function guide(): number {
  const { x, z } = flight.position;
  const out = toThreshold();
  if (out > ATC_FINAL_FIX) atc.inbound = true;
  else if (out < 400) atc.inbound = false;
  if (atc.inbound) {
    // Aim part of the way up the centreline, so the last turn is a small one.
    return course(homeBase.x - x, -Math.max(300, Math.min(out * 0.45, 1400)));
  }
  const ahead = z + ATC_RIVER_LEAD;
  return course(getRiverCenterX(ahead) - x, ahead - z);
}

function vector(opening: boolean): void {
  const before = atc.inbound;
  const want = guide();
  const off = turn(track(), want);
  nextVector = clock + ATC_VECTOR_EVERY;
  if (!opening && before === atc.inbound && Math.abs(off) < 10) return;
  const steer = Math.abs(off) < 12 ? "continue" : off > 0 ? "turn-right" : "turn-left";
  if (!opening) {
    say(["callsign", steer, headingId(want)]);
    return;
  }
  const far = `field-${nearest(DISTANCES, fieldDistance() / 1000)}`;
  say(["callsign", far, steer, headingId(want), atc.inbound ? "expect" : "river"]);
}

function clearToLand(): void {
  atc.stage = "cleared";
  gearWarned = false;
  queue.length = 0;
  say(["callsign", ...windCall(), "land"]);
}

/** A new flight: forget the old one and greet the pilot. */
export function resetAtc(): void {
  queue.length = 0;
  clock = busyUntil = nextVector = nextTerrain = 0;
  gearWarned = false;
  wasGrounded = flight.grounded;
  wind = windLevel();
  atc.inbound = false;
  atc.stage = flight.grounded ? "ground" : "enroute";
  // Flights that start over Algiers are out of radio range.
  if (fieldDistance() > ATC_AIRSPACE) {
    atc.stage = "outside";
    return;
  }
  // The wind needs a moment to settle before it can be read out.
  queue.push({ call: [], at: 1.5, urgent: false });
}

function greet(): void {
  if (flight.grounded) say(["callsign", "hello", ...windCall(), "takeoff"]);
  else say(["callsign", "radar"]);
}

/** The pilot keys the microphone: answer with whatever helps most now. */
export function callTower(): void {
  // The recorded controller only knows the home field.
  if (geo.real) return;
  if (atc.stage === "down" || queue.some((q) => q.call.length === 0)) return;
  queue.length = 0;
  if (flight.grounded) {
    if (onAirfield()) say(["callsign", ...windCall(), "takeoff"]);
    else say(["callsign", "outlanding"]);
  } else if (atc.stage === "cleared") {
    say(["callsign", ...windCall(), "land"]);
  } else {
    atc.stage = "arrival";
    if (onFinal()) clearToLand();
    else vector(true);
  }
}

/** The aircraft is gone: call once, then raise the alarm. */
export function atcCrash(): void {
  if (geo.real) return;
  if (atc.stage === "down") return;
  atc.stage = "down";
  queue.length = 0;
  say(["callsign", "lost"], 1.2);
  say(["emergency"], 1.3);
}

/** Rising ground ahead that the present path does not clear. */
function terrainAhead(): boolean {
  const { position: p, velocity: v } = flight;
  for (let t = 2; t <= 6; t += 1) {
    const ground = groundHeightAt(p.x + v.x * t, p.z + v.z * t);
    // Only hills count: descending to land on level ground is the pilot's choice.
    if (ground > p.y + v.y * t && ground > p.y - flight.altitude + 35) return true;
  }
  return false;
}

function watchFlight(): void {
  if (flight.grounded) {
    if (!wasGrounded) {
      queue.length = 0;
      say(["callsign", onAirfield() ? "welcome" : "outlanding"], 1.5);
      atc.stage = "ground";
    }
    wasGrounded = true;
    return;
  }
  if (atc.stage === "ground") {
    if (flight.altitude < 45) return;
    wasGrounded = false;
    atc.stage = "enroute";
    if (fieldDistance() < 2500) say(["callsign", "airborne"]);
    return;
  }
  wasGrounded = false;

  const landing = flight.gearDown && flight.altitude < 30 && onAirfield();
  if (atc.stage !== "outside" && clock > nextTerrain && flight.altitude > 15 && !landing && terrainAhead()) {
    nextTerrain = clock + 20;
    warn(["callsign", "terrain"]);
    return;
  }

  const away = fieldDistance();
  if (atc.stage === "outside") {
    if (away < ATC_AIRSPACE * 0.9) {
      atc.stage = "enroute";
      say(["callsign", "returning"]);
    }
    return;
  }
  if (away > ATC_AIRSPACE) {
    atc.stage = "outside";
    say(["callsign", "leaving"]);
    return;
  }

  if (atc.stage === "enroute") {
    // Lined up, wheels down and descending speaks for itself.
    if (flight.gearDown && flight.velocity.y < -0.5 && flight.altitude < 350) {
      if (onFinal()) clearToLand();
    }
  } else if (atc.stage === "arrival") {
    const turning = !atc.inbound && toThreshold() > ATC_FINAL_FIX;
    // Not again on the approach that was just sent around.
    if (onFinal() && toThreshold() > 700) clearToLand();
    else if (clock > nextVector || turning) vector(false);
  } else if (atc.stage === "cleared") {
    const out = toThreshold();
    if (!gearWarned && !flight.gearDown && out < ATC_GEAR_CHECK && queue.length === 0 && clock > busyUntil) {
      gearWarned = true;
      warn(["callsign", "gear"]);
    } else if (out < ATC_GO_AROUND.distance) {
      const height = flight.position.y - homeBase.ground;
      const missed = height > ATC_GO_AROUND.height ||
        flight.airspeed > ATC_GO_AROUND.speed ||
        Math.abs(flight.position.x - homeBase.x) > ATC_GO_AROUND.side ||
        out < -ATC_AIRFIELD_LENGTH;
      if (missed) {
        warn(["callsign", "around"]);
        atc.stage = "arrival";
        atc.inbound = false;
        nextVector = clock + 9;
      }
    }
  }
}

/** Advance the tower by one frame of flight (or of watching a wreck). */
export function stepAtc(dt: number): void {
  if (geo.real) return;
  clock += dt;
  if (atc.stage !== "down") watchFlight();

  if (wind !== windLevel()) {
    wind = windLevel();
    if (atc.stage !== "down") say(["callsign", "wind-check", ...windCall()], 2.5);
  }

  const next = queue[0];
  if (!next || clock < next.at || (clock < busyUntil && !next.urgent)) return;
  queue.shift();
  if (next.call.length === 0) {
    greet();
    return;
  }
  busyUntil = clock + spokenTime(next.call) + 0.6;
  send(next.call, next.urgent);
}
