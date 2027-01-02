import * as THREE from "three";
import { clamp, lerp } from "@/lib/math";
import { SUN_DIRECTION, SUN_INTENSITY, TONE_EXPOSURE } from "@/lib/constants";
import type { TimeMode } from "@/types/game";

/**
 * Astronomical day/night simulation and physically-grounded atmosphere palette.
 *
 * Pure module state with zero React or DOM imports so it can be unit-tested in
 * Node and stepped cleanly once per frame in `FrameStage.SIM`.
 *
 * Coordinate convention matches Freedom Fly's world frame:
 *   +X = East, +Y = Up, -Z = North, +Z = South.
 * Algeria observes CET (UTC+1) year-round with no daylight saving time.
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
/** Algeria standard time offset from UTC (hours). */
export const ALGERIA_UTC_OFFSET = 1;
/** Known J2000 New Moon epoch (ms UTC) and synodic month (days). */
const NEW_MOON_EPOCH_MS = Date.UTC(2000, 0, 6, 18, 14, 0);
const SYNODIC_MONTH = 29.53058867;
/** Accelerated cycle speed: 24 simulated hours every 4 real minutes (0.1 h/s). */
const CYCLE_HOURS_PER_SECOND = 24 / 240;

export interface AlgeriaClock {
  year: number;
  month: number;
  day: number;
  dayOfYear: number;
  /** Fractional hour in [0, 24) CET (UTC+1). */
  hours: number;
  /** Formatted "HH:MM" in 24-hour Algeria time. */
  hhmm: string;
}

export interface CelestialBody {
  /** Elevation angle above horizon (radians, negative = below horizon). */
  elevation: number;
  /** Azimuth clockwise from North (radians: 0 = N, pi/2 = E, pi = S). */
  azimuth: number;
  /** Unit direction vector in world space (+X east, +Y up, -Z north). */
  x: number;
  y: number;
  z: number;
}

export interface SkyPalette {
  zenith: [number, number, number];
  mid: [number, number, number];
  horizon: [number, number, number];
  glow: [number, number, number];
  sunColor: [number, number, number];
  sunIntensity: number;
  moonColor: [number, number, number];
  moonIntensity: number;
  /** 0 = full daylight, 1 = deep night (drives stars, city lights, aircraft beams). */
  nightFactor: number;
  /** 0 = midday, 1 = golden hour / twilight glow strength. */
  twilightFactor: number;
  /** Star visibility 0..1 before cloud occlusion. */
  starIntensity: number;
  /** Skylight environment fill multiplier. */
  envIntensity: number;
  /** Adaptive tone mapping exposure. */
  exposure: number;
  /** Weight of static midday baked valley shadows (0..1). */
  bakedShadowWeight: number;
}

/** Convert a UTC timestamp (ms) to Algeria local time (CET = UTC+1, no DST). */
export function algeriaClockFromMs(nowMs: number): AlgeriaClock {
  const cet = new Date(nowMs + ALGERIA_UTC_OFFSET * 3_600_000);
  const year = cet.getUTCFullYear();
  const month = cet.getUTCMonth() + 1;
  const day = cet.getUTCDate();
  const startOfYear = Date.UTC(year, 0, 1);
  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - startOfYear) / 86_400_000) + 1;
  const hours =
    cet.getUTCHours() +
    cet.getUTCMinutes() / 60 +
    cet.getUTCSeconds() / 3600 +
    cet.getUTCMilliseconds() / 3_600_000;
  return { year, month, day, dayOfYear, hours, hhmm: formatHours(hours) };
}

export function formatHours(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const totalMin = Math.floor(wrapped * 60);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Convert elevation & azimuth (clockwise from North) into world unit vector. */
export function celestialToWorld(elevation: number, azimuth: number): CelestialBody {
  const cosE = Math.cos(elevation);
  return {
    elevation,
    azimuth,
    x: cosE * Math.sin(azimuth),
    y: Math.sin(elevation),
    z: -cosE * Math.cos(azimuth),
  };
}

/**
 * NOAA / Spencer solar position for `(lat, lon)` at Algeria local hour `hoursCet`.
 */
export function computeSolarPosition(
  dayOfYear: number,
  hoursCet: number,
  latDeg: number,
  lonDeg: number,
): CelestialBody {
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (hoursCet - 12) / 24);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const trueSolarMin = (((hoursCet * 60 + eqTime + 4 * lonDeg - 60 * ALGERIA_UTC_OFFSET) % 1440) + 1440) % 1440;
  const hourAngle = (trueSolarMin / 4 - 180) * DEG;
  const lat = latDeg * DEG;

  const sinElev = clamp(
    Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle),
    -1,
    1,
  );
  const elevation = Math.asin(sinElev);
  const cosElev = Math.max(1e-5, Math.cos(elevation));
  const cosAz = clamp(
    (Math.sin(decl) - Math.sin(lat) * sinElev) / (Math.cos(lat) * cosElev),
    -1,
    1,
  );
  let azimuth = Math.acos(cosAz);
  if (hourAngle > 0) azimuth = 2 * Math.PI - azimuth;
  return celestialToWorld(elevation, azimuth);
}

/** Solve sunrise and sunset hours (CET) for a given day and coordinate. */
export function computeSunEvents(
  dayOfYear: number,
  latDeg: number,
  lonDeg: number,
): { sunrise: number; sunset: number; noon: number } {
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const lat = latDeg * DEG;
  // -0.833° accounts for solar radius + atmospheric refraction.
  const cosH0 = clamp(
    (Math.sin(-0.833 * DEG) - Math.sin(lat) * Math.sin(decl)) /
      Math.max(1e-5, Math.cos(lat) * Math.cos(decl)),
    -1,
    1,
  );
  const halfDayHours = (Math.acos(cosH0) * RAD) / 15;
  const noon = 12 - (eqTime + 4 * lonDeg - 60 * ALGERIA_UTC_OFFSET) / 60;
  return {
    sunrise: noon - halfDayHours,
    sunset: noon + halfDayHours,
    noon,
  };
}

/**
 * Lunar phase [0..1) (0 = new, 0.5 = full) and world-space moon direction.
 */
export function computeLunarPosition(
  nowMs: number,
  dayOfYear: number,
  hoursCet: number,
  latDeg: number,
  lonDeg: number,
  scenicOverride = false,
): { body: CelestialBody; phase: number; illumination: number } {
  const daysSinceNew = (nowMs - NEW_MOON_EPOCH_MS) / 86_400_000;
  const realPhase = ((daysSinceNew / SYNODIC_MONTH) % 1 + 1) % 1;
  const phase = scenicOverride ? 0.42 : realPhase;
  // Illumination: 0 at new moon, 1 at full moon.
  const illumination = 0.5 * (1 - Math.cos(phase * 2 * Math.PI));

  if (scenicOverride) {
    // High waxing gibbous in the south-southeast sky so manual Night is scenic.
    return {
      body: celestialToWorld(36 * DEG, 152 * DEG),
      phase,
      illumination,
    };
  }

  // Moon lags behind the Sun by `phase * 24` hours and orbits close to the ecliptic
  // (plus a gentle ±5.1° inclination oscillation).
  const moonHour = ((hoursCet - phase * 24) % 24 + 24) % 24;
  const orbitalAngle = ((daysSinceNew / 27.32166) % 1 + 1) % 1;
  const lunarDecl = Math.sin(orbitalAngle * 2 * Math.PI) * 23.4 * DEG;
  const trueMin = (((moonHour * 60 + 4 * lonDeg - 60 * ALGERIA_UTC_OFFSET) % 1440) + 1440) % 1440;
  const hourAngle = (trueMin / 4 - 180) * DEG;
  const lat = latDeg * DEG;

  const sinElev = clamp(
    Math.sin(lat) * Math.sin(lunarDecl) + Math.cos(lat) * Math.cos(lunarDecl) * Math.cos(hourAngle),
    -1,
    1,
  );
  const elevation = Math.asin(sinElev);
  const cosElev = Math.max(1e-5, Math.cos(elevation));
  const cosAz = clamp(
    (Math.sin(lunarDecl) - Math.sin(lat) * sinElev) / (Math.cos(lat) * cosElev),
    -1,
    1,
  );
  let azimuth = Math.acos(cosAz);
  if (hourAngle > 0) azimuth = 2 * Math.PI - azimuth;
  return { body: celestialToWorld(elevation, azimuth), phase, illumination };
}

type RGB = [number, number, number];

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp(t, 0, 1);
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluate physically-grounded sky, sun, moon and ambient colors from solar &
 * lunar elevations plus current weather (overcast, dust, lightning).
 */
export function evaluateSkyPalette(
  sunElevRad: number,
  moonElevRad: number,
  moonIllum: number,
  overcast: number,
  dust: number,
  lightning: number,
  sunAlignment = 1,
): SkyPalette {
  const elevDeg = sunElevRad * RAD;

  // Stage weights across solar elevation (degrees).
  const dayT = smooth(4, 24, elevDeg);
  const goldenT = smooth(-2, 8, elevDeg) * (1 - smooth(12, 30, elevDeg));
  const sunsetT = smooth(-6, 1.5, elevDeg) * (1 - smooth(3.5, 13, elevDeg));
  const twilightT = smooth(-15, -3.5, elevDeg) * (1 - smooth(-2, 4, elevDeg));
  const nightFactor = 1 - smooth(-8.5, 2.5, elevDeg);
  // Heavy overcast/storm clouds completely obscure the stars and Milky Way.
  const starIntensity = (1 - smooth(-13, -3.5, elevDeg)) * (1 - smooth(0.28, 0.78, overcast));

  // Clear-sky colors (linear RGB) anchored to Freedom Fly's calibrated midday values.
  const dayZenith: RGB = [0.045, 0.145, 0.42];
  const dayMid: RGB = [0.16, 0.36, 0.74];
  const dayHorizon: RGB = [0.56, 0.7, 0.86];

  const goldZenith: RGB = [0.042, 0.11, 0.32];
  const goldMid: RGB = [0.22, 0.25, 0.46];
  const goldHorizon: RGB = [0.82, 0.44, 0.22];

  const duskZenith: RGB = [0.022, 0.042, 0.15];
  const duskMid: RGB = [0.16, 0.11, 0.24];
  const duskHorizon: RGB = [0.68, 0.24, 0.11];

  const twiZenith: RGB = [0.008, 0.016, 0.062];
  const twiMid: RGB = [0.028, 0.036, 0.105];
  const twiHorizon: RGB = [0.17, 0.085, 0.095];

  const nightZenith: RGB = [0.0014, 0.0034, 0.011];
  const nightMid: RGB = [0.0034, 0.008, 0.022];
  const nightHorizon: RGB = [0.0095, 0.017, 0.036];

  // Blend smoothly from night -> twilight -> sunset -> golden -> midday.
  let zenith = mixRgb(nightZenith, twiZenith, smooth(-16, -6, elevDeg));
  zenith = mixRgb(zenith, duskZenith, smooth(-7, 0, elevDeg));
  zenith = mixRgb(zenith, goldZenith, smooth(-1, 8, elevDeg));
  zenith = mixRgb(zenith, dayZenith, dayT);

  let mid = mixRgb(nightMid, twiMid, smooth(-16, -6, elevDeg));
  mid = mixRgb(mid, duskMid, smooth(-7, 0, elevDeg));
  mid = mixRgb(mid, goldMid, smooth(-1, 8, elevDeg));
  mid = mixRgb(mid, dayMid, dayT);

  let horizon = mixRgb(nightHorizon, twiHorizon, smooth(-16, -6, elevDeg));
  horizon = mixRgb(horizon, duskHorizon, smooth(-7, 0, elevDeg));
  horizon = mixRgb(horizon, goldHorizon, smooth(-1, 8, elevDeg));
  horizon = mixRgb(horizon, dayHorizon, dayT);

  // Forward-scattering solar glow color along the horizon.
  let glow: RGB = [1.0, 0.8, 0.56];
  glow = mixRgb(glow, [1.25, 0.48, 0.14], clamp(goldenT * 0.6 + sunsetT * 1.1, 0, 1));
  glow = mixRgb(glow, [0.45, 0.16, 0.08], twilightT);
  glow = mixRgb(glow, [0.0, 0.0, 0.0], smooth(-6, -15, elevDeg));

  // Saharan atmospheric dust warms the lower sky in daytime/golden hour.
  if (dust > 0.01) {
    const dustDay = dust * (1 - nightFactor * 0.85);
    horizon = mixRgb(horizon, [0.76, 0.58, 0.36], dustDay * 0.55);
    mid = mixRgb(mid, [0.46, 0.42, 0.38], dustDay * 0.28);
  }

  // Overcast & storm clouds desaturate and darken the sky dome.
  if (overcast > 0.01) {
    const dayScale = lerp(1, 0.04, nightFactor);
    const cloudZ: RGB = [0.16 * dayScale, 0.19 * dayScale, 0.23 * dayScale];
    const cloudM: RGB = [0.24 * dayScale, 0.27 * dayScale, 0.31 * dayScale];
    const cloudH: RGB = [0.36 * dayScale, 0.39 * dayScale, 0.43 * dayScale];
    const k = overcast * 0.82;
    zenith = mixRgb(zenith, cloudZ, k);
    mid = mixRgb(mid, cloudM, k);
    horizon = mixRgb(horizon, cloudH, k);
    glow = mixRgb(glow, [0.05 * dayScale, 0.05 * dayScale, 0.06 * dayScale], overcast * 0.88);
  }

  // Moonlit night airglow slightly lifts the night sky when a bright moon is high.
  const moonUp = smooth(-2, 18, moonElevRad * RAD);
  const moonGlow = nightFactor * moonUp * (0.25 + 0.75 * moonIllum) * (1 - overcast * 0.55);
  if (moonGlow > 0.005) {
    zenith = [zenith[0] + 0.005 * moonGlow, zenith[1] + 0.009 * moonGlow, zenith[2] + 0.02 * moonGlow];
    mid = [mid[0] + 0.009 * moonGlow, mid[1] + 0.016 * moonGlow, mid[2] + 0.032 * moonGlow];
    horizon = [horizon[0] + 0.014 * moonGlow, horizon[1] + 0.022 * moonGlow, horizon[2] + 0.038 * moonGlow];
  }

  // Lightning sheet flash lifts the sky briefly during storms.
  if (lightning > 0.005) {
    const fl = lightning * 0.65;
    zenith = [zenith[0] + 0.42 * fl, zenith[1] + 0.52 * fl, zenith[2] + 0.72 * fl];
    mid = [mid[0] + 0.5 * fl, mid[1] + 0.6 * fl, mid[2] + 0.8 * fl];
    horizon = [horizon[0] + 0.45 * fl, horizon[1] + 0.52 * fl, horizon[2] + 0.68 * fl];
  }

  // Direct sunlight color & physical airmass attenuation.
  const sunVisible = smooth(-1.2, 4.5, elevDeg);
  const highSun = smooth(6, 28, elevDeg);
  let sunColor: RGB = mixRgb([1.0, 0.42, 0.14], [1.0, 0.78, 0.52], smooth(-1, 10, elevDeg));
  sunColor = mixRgb(sunColor, [1.0, 0.94, 0.85], highSun);
  const sunIntensity =
    SUN_INTENSITY *
    sunVisible *
    lerp(0.45, 1.0, highSun) *
    (1 - overcast * 0.78) *
    (1 - dust * 0.2);

  // Moonlight color & intensity: physically restrained cool silver moonlight so
  // night terrain has dramatic shadow depth rather than looking like grey daytime.
  const moonColor: RGB = [0.58, 0.74, 1.0];
  const moonIntensity =
    (0.06 + 0.18 * moonIllum) * moonUp * (0.25 + 0.75 * nightFactor) * (1 - overcast * 0.76);

  // Skylight fill & adaptive tone exposure: true dark atmospheric night contrast
  // with smooth brightness adaptation during bright lightning flashes.
  const baseEnv = lerp(1.6, 0.14 + 0.13 * moonGlow, nightFactor);
  const envIntensity = baseEnv * (1 - overcast * 0.34) + lightning * 1.15;
  const flashAdapt = 1 - lightning * 0.14;
  const exposure = lerp(TONE_EXPOSURE, 1.06, nightFactor) * (1 - overcast * 0.06) * flashAdapt;

  // Static valley shadow bake matches `SUN_DIRECTION`; fade it when sun moves or dims.
  const bakedShadowWeight =
    clamp(sunAlignment, 0, 1) * sunVisible * (1 - overcast * 0.82) * (1 - nightFactor);

  return {
    zenith,
    mid,
    horizon,
    glow,
    sunColor,
    sunIntensity,
    moonColor,
    moonIntensity,
    nightFactor,
    twilightFactor: clamp(sunsetT + goldenT * 0.65 + twilightT * 0.8, 0, 1),
    starIntensity,
    envIntensity,
    exposure,
    bakedShadowWeight,
  };
}

// --- Live singleton state stepped each frame ---------------------------------

const DEFAULT_SUN = new THREE.Vector3(...SUN_DIRECTION).normalize();

export interface SkyState {
  /** Active mode ("live", "dawn", "day", "sunset", "night", "cycle"). */
  mode: TimeMode;
  /** True when the live Algeria clock & astronomy drive the sky. */
  isAlgeriaLive: boolean;
  /** Current simulated/live fractional hour in [0, 24) CET. */
  hours: number;
  /** Formatted "HH:MM" clock string for the HUD. */
  hhmm: string;
  dayOfYear: number;
  sunDirection: THREE.Vector3;
  sunElevation: number;
  moonDirection: THREE.Vector3;
  moonElevation: number;
  moonPhase: number;
  moonIllumination: number;
  /** Direction of the active shadow-casting key light (sun by day, moon by night). */
  keyLightDirection: THREE.Vector3;
  /** True when the directional light represents the moon instead of the sun. */
  moonIsKey: boolean;
  palette: SkyPalette;
}

export const skyState: SkyState = {
  mode: "live",
  isAlgeriaLive: false,
  hours: 10.5,
  hhmm: "10:30",
  dayOfYear: 172,
  sunDirection: DEFAULT_SUN.clone(),
  sunElevation: Math.asin(DEFAULT_SUN.y),
  moonDirection: new THREE.Vector3(-0.5, -0.5, -0.7).normalize(),
  moonElevation: -0.5,
  moonPhase: 0.42,
  moonIllumination: 0.82,
  keyLightDirection: DEFAULT_SUN.clone(),
  moonIsKey: false,
  palette: evaluateSkyPalette(Math.asin(DEFAULT_SUN.y), -0.5, 0.82, 0, 0, 0, 1),
};

let cycleHours: number | null = null;
let devHourOverride: number | null = null;

/** Dev-only hook (`window.__ff`) to pin an exact Algeria hour (0..24) or clear with null. */
export function setDevHourOverride(hour: number | null): void {
  devHourOverride = hour;
}

/**
 * Step the celestial clock & atmospheric palette once per frame.
 */
export function stepSkyTime(
  dt: number,
  mode: TimeMode,
  realWorld: boolean,
  demo: boolean,
  lat: number,
  lon: number,
  overcast: number,
  dust: number,
  lightning: number,
  nowMs: number = Date.now(),
): SkyState {
  skyState.mode = mode;
  const clock = algeriaClockFromMs(nowMs);
  skyState.dayOfYear = clock.dayOfYear;

  // Front-page demo flight stays in crisp home-valley daylight so the hero still
  // fades smoothly into the live scene regardless of local clock time.
  if (demo && devHourOverride === null) {
    skyState.isAlgeriaLive = false;
    skyState.hours = 10.5;
    skyState.hhmm = "10:30";
    skyState.sunDirection.copy(DEFAULT_SUN);
    skyState.sunElevation = Math.asin(DEFAULT_SUN.y);
    skyState.moonDirection.set(-0.4, -0.6, -0.69).normalize();
    skyState.moonElevation = -0.64;
    skyState.moonPhase = 0.42;
    skyState.moonIllumination = 0.82;
    skyState.keyLightDirection.copy(DEFAULT_SUN);
    skyState.moonIsKey = false;
    skyState.palette = evaluateSkyPalette(skyState.sunElevation, -0.64, 0.82, 0, 0, 0, 1);
    return skyState;
  }

  // Home valley in default "live" mode preserves its calibrated valley sun angle.
  if (!realWorld && mode === "live" && devHourOverride === null) {
    skyState.isAlgeriaLive = false;
    skyState.hours = clock.hours;
    skyState.hhmm = clock.hhmm;
    skyState.sunDirection.copy(DEFAULT_SUN);
    skyState.sunElevation = Math.asin(DEFAULT_SUN.y);
    skyState.moonDirection.set(-0.4, -0.6, -0.69).normalize();
    skyState.moonElevation = -0.64;
    skyState.moonPhase = 0.42;
    skyState.moonIllumination = 0.82;
    skyState.keyLightDirection.copy(DEFAULT_SUN);
    skyState.moonIsKey = false;
    skyState.palette = evaluateSkyPalette(
      skyState.sunElevation,
      skyState.moonElevation,
      skyState.moonIllumination,
      overcast,
      dust,
      lightning,
      1,
    );
    return skyState;
  }

  const events = computeSunEvents(clock.dayOfYear, lat, lon);
  let targetHours: number;
  let scenicMoon = false;

  if (devHourOverride !== null) {
    targetHours = ((devHourOverride % 24) + 24) % 24;
    scenicMoon = targetHours < events.sunrise || targetHours > events.sunset;
  } else if (mode === "live") {
    targetHours = clock.hours;
    cycleHours = null;
  } else if (mode === "cycle") {
    if (cycleHours === null) cycleHours = clock.hours;
    cycleHours = (cycleHours + dt * CYCLE_HOURS_PER_SECOND) % 24;
    targetHours = cycleHours;
    scenicMoon = true;
  } else {
    cycleHours = null;
    if (mode === "dawn") targetHours = events.sunrise + 0.18;
    else if (mode === "day") targetHours = events.noon - 1.6;
    else if (mode === "sunset") targetHours = events.sunset - 0.18;
    else {
      targetHours = 22.5;
      scenicMoon = true;
    }
  }

  skyState.isAlgeriaLive = realWorld && mode === "live" && devHourOverride === null;
  skyState.hours = targetHours;
  skyState.hhmm = formatHours(targetHours);

  const sun = computeSolarPosition(clock.dayOfYear, targetHours, lat, lon);
  const moon = computeLunarPosition(nowMs, clock.dayOfYear, targetHours, lat, lon, scenicMoon);

  skyState.sunDirection.set(sun.x, sun.y, sun.z).normalize();
  skyState.sunElevation = sun.elevation;
  skyState.moonDirection.set(moon.body.x, moon.body.y, moon.body.z).normalize();
  skyState.moonElevation = moon.body.elevation;
  skyState.moonPhase = moon.phase;
  skyState.moonIllumination = moon.illumination;

  const sunAlignment = Math.max(0, skyState.sunDirection.dot(DEFAULT_SUN));
  skyState.palette = evaluateSkyPalette(
    sun.elevation,
    moon.body.elevation,
    moon.illumination,
    overcast,
    dust,
    lightning,
    sunAlignment,
  );

  // Switch the directional key light cleanly from sun to moon below civil twilight,
  // keeping shadow elevation >= 8° so orthographic shadow frustums stay crisp.
  const useMoon = sun.elevation < -0.02;
  skyState.moonIsKey = useMoon;
  if (useMoon) {
    if (moon.body.elevation > 0.05) {
      skyState.keyLightDirection.copy(skyState.moonDirection);
    } else {
      skyState.keyLightDirection.set(0.25, 0.92, 0.3).normalize();
    }
  } else {
    skyState.keyLightDirection.copy(skyState.sunDirection);
  }
  const minY = 0.14;
  if (skyState.keyLightDirection.y < minY) {
    skyState.keyLightDirection.y = minY;
    skyState.keyLightDirection.normalize();
  }

  return skyState;
}
