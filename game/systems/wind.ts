import * as THREE from "three";
import {
  CLOUD_BASE,
  WIND_LEVELS,
  WIND_REFERENCE_HEIGHT,
  WIND_ROUGHNESS,
} from "@/lib/constants";
import { WING_SPAN } from "@/game/systems/c182";
import {
  resetTurbulence,
  stepGust,
  stepTurbulence,
  turbulence,
} from "@/game/systems/turbulence";
import type { WindLevel } from "@/types/game";

/**
 * Live wind field, stepped once per physics substep.
 *
 * Mean wind grows with height through the boundary layer and wanders slowly in
 * direction. Gusts and turbulence after MIL-F-8785C ride on top (see
 * turbulence.ts). The aero model subtracts `wind` from ground velocity, and the
 * clouds, trees and windsock read the same field, so what you see is what you
 * feel.
 */
/** Total air motion at the aircraft, turbulence included (m/s). */
export const wind = new THREE.Vector3();
/** Mean wind plus gust at the aircraft: what the HUD reports (m/s). */
export const steadyWind = new THREE.Vector3();
/** Mean wind plus gust near the ground: windsock and trees (m/s). */
export const surfaceWind = new THREE.Vector3();
/** Mean wind at the cloud deck (m/s). */
export const deckWind = new THREE.Vector3();
/** Turbulent rotation of the air in body axes [pitch, yaw, roll] (rad/s). */
export const gustRates = new THREE.Vector3();

let level: WindLevel = "light";
let t = 0;
let liveSpeed: number | null = null;
let liveDir: number | null = null;
let liveGust: number | null = null;
let stormBoost = 0;

export function setWindLevel(next: WindLevel): void {
  level = next;
}

/** Optional live regional wind (used in Algeria live weather; null restores manual wind). */
export function setWeatherWind(
  speedMs: number | null,
  dirRad: number | null,
  gustMs: number | null,
  storm = 0,
): void {
  liveSpeed = speedMs;
  liveDir = dirRad;
  liveGust = gustMs;
  stormBoost = Math.max(0, Math.min(1, storm));
}

export function windLevel(): WindLevel {
  return level;
}

/** Log-law boundary layer: 1 at the 20 ft reference height. */
export function windProfile(height: number): number {
  const h = Math.min(305, Math.max(WIND_REFERENCE_HEIGHT / 2, height));
  return (
    Math.log(h / WIND_ROUGHNESS) /
    Math.log(WIND_REFERENCE_HEIGHT / WIND_ROUGHNESS)
  );
}

/**
 * @param height    height above ground (m)
 * @param airspeed  airspeed without turbulence (m/s)
 */
export function stepWind(dt: number, height: number, airspeed: number): void {
  t += dt;
  const preset = WIND_LEVELS[level];
  const useLive = liveSpeed !== null && liveDir !== null;
  const speed = useLive ? liveSpeed! : preset.speed + stormBoost * 5.5;
  const gust = useLive ? (liveGust ?? 1.5) : preset.gust + stormBoost * 4.5;
  const severity = useLive
    ? (speed > 10 || stormBoost > 0.4 ? 4 : speed > 6 ? 3 : speed > 2 ? 1 : 0)
    : Math.min(4, preset.severity + (stormBoost > 0.35 ? 2 : 0));

  // Home valley blows up the valley (-Z) and wanders ±45°; Algeria live weather
  // uses real wind heading with a slow natural meander.
  const baseDir = useLive ? liveDir! : -Math.PI / 2;
  const dir =
    baseDir + 0.5 * Math.sin(t * 0.021) + 0.3 * Math.sin(t * 0.0057 + 2.1);
  const dx = Math.cos(dir);
  const dz = Math.sin(dir);
  const mean = speed * (1 + 0.15 * Math.sin(t * 0.043 + 1));
  const burst = stepGust(dt, gust);

  const here = mean * windProfile(height) + burst;
  steadyWind.set(dx * here, 0, dz * here);
  const surface = mean + burst;
  surfaceWind.set(dx * surface, 0, dz * surface);
  const deck = mean * windProfile(CLOUD_BASE);
  deckWind.set(dx * deck, 0, dz * deck);

  if (speed === 0) {
    resetTurbulence();
  } else {
    stepTurbulence(dt, height, airspeed, WING_SPAN, mean, severity);
  }
  const { u, v, w } = turbulence;
  wind.set(
    steadyWind.x + dx * u - dz * v,
    w,
    steadyWind.z + dz * u + dx * v,
  );
  gustRates.set(turbulence.q, turbulence.r, turbulence.p);
}
