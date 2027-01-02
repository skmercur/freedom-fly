import * as THREE from "three";
import { clamp, damp, lerp } from "@/lib/math";
import { fetchWeather, type LiveWeatherSample } from "@/game/systems/openMap";
import type { WeatherKind, WeatherMode } from "@/types/game";

/**
 * Dynamic weather simulation for Algeria and the home valley.
 *
 * In Algeria ("live" weather mode):
 *   - Fetches real-time meteorological observations from Open-Meteo for the
 *     aircraft's current region (cached per ~25 km cell for 10 minutes), AND
 *   - Runs a realistic diurnal & regional Algerian climate model keyed to
 *     Algeria local time (CET), season, and latitude (Mediterranean coast,
 *     Tell/Saharan Atlas mountains, and Sahara desert).
 *
 * When offline, before a fetch settles, or while cycling time of day, the
 * Algeria diurnal model seamlessly drives clouds, haze, rain, desert dust,
 * wind, and thunderstorms with smooth transitions.
 */

export interface WeatherState {
  kind: WeatherKind;
  /** Cloud cover fraction: 0 = cloudless, 0.35 = scattered, 0.72 = cloudy, 1 = overcast. */
  cloudCover: number;
  /** Rain rate: 0 = dry, 1 = heavy downpour. */
  rain: number;
  /** Ground/tarmac surface wetness 0..1 (builds during rain, dries gradually). */
  wetness: number;
  /** Thunderstorm activity 0..1. */
  storm: number;
  /** Instantaneous sheet-lightning brightness 0..1. */
  lightning: number;
  /** World-space origin of the active lightning bolt (cloud base). */
  lightningPos: THREE.Vector3;
  /** Distance from aircraft to the active strike (metres) for speed-of-sound thunder. */
  lightningDistanceM: number;
  /** Monotonically increasing strike counter so 3D bolts rebuild geometry per strike. */
  lightningId: number;
  /** Atmospheric haze density multiplier (1 = clear 15 km, up to 4.5 = heavy mist/rain). */
  haze: number;
  /** Saharan atmospheric dust warmth 0..1. */
  dust: number;
  /** Air temperature (°C). */
  temperatureC: number;
  /** Live Algeria wind overrides (null when player's manual wind level governs). */
  liveWindSpeedMs: number | null;
  liveWindDirRad: number | null;
  liveWindGustMs: number | null;
  /** True when backed by a live Open-Meteo reading. */
  liveSource: boolean;
}

interface WeatherTarget {
  kind: WeatherKind;
  cloudCover: number;
  rain: number;
  storm: number;
  haze: number;
  dust: number;
  temperatureC: number;
  windSpeedMs: number | null;
  windDirRad: number | null;
  windGustMs: number | null;
  liveSource: boolean;
}

const TRANSITION_RATE = 0.65;
const FETCH_TTL_MS = 10 * 60 * 1000;

export const weather: WeatherState = {
  kind: "partly-cloudy",
  cloudCover: 0.35,
  rain: 0,
  wetness: 0,
  storm: 0,
  lightning: 0,
  lightningPos: new THREE.Vector3(0, 1400, -1200),
  lightningDistanceM: 1200,
  lightningId: 0,
  haze: 1,
  dust: 0,
  temperatureC: 20,
  liveWindSpeedMs: null,
  liveWindDirRad: null,
  liveWindGustMs: null,
  liveSource: false,
};

/** Listeners invoked when a lightning strike's thunder reaches the aircraft. */
type ThunderListener = (distance01: number) => void;
const thunderListeners = new Set<ThunderListener>();

export function onThunder(fn: ThunderListener): () => void {
  thunderListeners.add(fn);
  return () => {
    thunderListeners.delete(fn);
  };
}

// --- Open-Meteo regional cache ----------------------------------------------

interface CacheEntry {
  sample: LiveWeatherSample | null;
  fetchedAt: number;
  pending: boolean;
}

const cache = new Map<string, CacheEntry>();

function cellKey(lat: number, lon: number): string {
  return `${Math.round(lat * 4) / 4},${Math.round(lon * 4) / 4}`;
}

function requestLiveWeather(lat: number, lon: number, nowMs: number): LiveWeatherSample | null {
  const key = cellKey(lat, lon);
  const existing = cache.get(key);
  if (existing) {
    if (existing.pending || nowMs - existing.fetchedAt < FETCH_TTL_MS) {
      return existing.sample;
    }
  }
  const entry: CacheEntry = {
    sample: existing?.sample ?? null,
    fetchedAt: nowMs,
    pending: true,
  };
  cache.set(key, entry);
  void fetchWeather(lat, lon).then((sample) => {
    entry.sample = sample;
    entry.fetchedAt = Date.now();
    entry.pending = false;
  });
  return entry.sample;
}

/** Reset weather cache and lightning timers (for tests). */
export function resetWeatherState(): void {
  cache.clear();
  nextStrikeIn = 4.5;
  strikeTimer = -1;
  pendingThunder = -1;
  pendingThunderDist = 0.5;
  weather.kind = "partly-cloudy";
  weather.cloudCover = 0.35;
  weather.rain = 0;
  weather.wetness = 0;
  weather.storm = 0;
  weather.lightning = 0;
  weather.lightningPos.set(0, 1400, -1200);
  weather.lightningDistanceM = 1200;
  weather.lightningId = 0;
  weather.haze = 1;
  weather.dust = 0;
  weather.temperatureC = 20;
  weather.liveWindSpeedMs = null;
  weather.liveWindDirRad = null;
  weather.liveWindGustMs = null;
  weather.liveSource = false;
}

/** Map Open-Meteo meteorological direction (deg FROM north) to world flow angle (rad in XZ). */
export function meteoWindToWorldRad(fromDeg: number): number {
  // Wind blowing FROM `fromDeg` travels TOWARD `(fromDeg + 180)°`.
  // World frame: +X = East (90°), -Z = North (0°), +Z = South (180°).
  // `dx = cos(dir)`, `dz = sin(dir)` in `wind.ts`:
  //   toward North (0°): dx = 0, dz = -1 → -PI/2
  //   toward East (90°): dx = 1, dz = 0  → 0
  const toRad = ((fromDeg + 180) * Math.PI) / 180;
  return Math.atan2(-Math.cos(toRad), Math.sin(toRad));
}

/** Translate a WMO weather code + live sample into a WeatherTarget. */
export function interpretOpenMeteo(
  sample: LiveWeatherSample,
  lat: number,
  hourCet: number,
): WeatherTarget {
  const code = sample.weatherCode;
  let kind: WeatherKind = "clear";
  let rain = clamp(sample.rainMm / 6, 0, 1);
  let storm = 0;
  let haze = 1 + sample.humidity * 0.45;
  let dust = 0;

  if (code >= 95) {
    kind = "storm";
    rain = Math.max(rain, 0.78);
    storm = code >= 96 ? 1 : 0.85;
    haze = Math.max(haze, 2.7);
  } else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    kind = "rain";
    const heavy = code === 65 || code === 82;
    const light = code <= 55 || code === 80;
    rain = Math.max(rain, heavy ? 0.9 : light ? 0.35 : 0.62);
    haze = Math.max(haze, 1.8 + rain * 1.4);
  } else if (code === 45 || code === 48) {
    kind = "mist";
    haze = 3.4;
  } else if (code >= 71 && code <= 86) {
    kind = "rain";
    rain = Math.max(rain, 0.45);
    haze = 2.4;
  } else if (sample.cloudCover > 0.75 || code === 3) {
    kind = "overcast";
    haze = Math.max(haze, 1.55);
  } else if (sample.cloudCover > 0.25 || code === 1 || code === 2) {
    kind = "partly-cloudy";
  }

  // Subtle Algeria diurnal refinement on top of live readings:
  // early morning coastal mist and warm afternoon Saharan dust when dry.
  const dawnMist = Math.exp(-Math.pow((hourCet - 6.5) / 2.2, 2));
  const sahara = clamp((33.5 - lat) / 4.5, 0, 1);
  if (rain < 0.05 && sahara > 0.15) {
    const afternoon = Math.exp(-Math.pow((hourCet - 15) / 3.5, 2));
    dust = sahara * (0.2 + 0.45 * afternoon + clamp(sample.windSpeedMs / 16, 0, 0.35));
    haze += dust * 1.1;
    if (dust > 0.55 && kind === "clear") kind = "dust";
  } else if (lat > 35 && sample.humidity > 0.72) {
    haze += dawnMist * 0.75;
  }

  return {
    kind,
    cloudCover: clamp(
      Math.max(sample.cloudCover, storm > 0 ? 0.92 : rain > 0.3 ? 0.8 : 0),
      0,
      1,
    ),
    rain,
    storm,
    haze: clamp(haze, 0.9, 4.5),
    dust: clamp(dust, 0, 1),
    temperatureC: sample.temperatureC,
    windSpeedMs: sample.windSpeedMs,
    windDirRad: meteoWindToWorldRad(sample.windDirectionDeg),
    windGustMs: Math.max(0, sample.windGustMs - sample.windSpeedMs),
    liveSource: true,
  };
}

/**
 * Realistic Algerian diurnal & regional weather model keyed to Algeria time,
 * day of year, and coordinates (Mediterranean coast, Atlas plateaus, Sahara).
 */
export function evaluateAlgeriaClimatology(
  lat: number,
  lon: number,
  dayOfYear: number,
  hourCet: number,
): WeatherTarget {
  // Regional weights across Algeria.
  const coast = clamp((lat - 35.2) / 1.6, 0, 1);
  const sahara = clamp((33.8 - lat) / 4.0, 0, 1);
  const atlas = clamp(1 - coast - sahara, 0, 1);

  // Seasonality: 1 in mid-winter (Jan), 0 in mid-summer (Jul).
  const winter = 0.5 + 0.5 * Math.cos(((dayOfYear - 15) / 365) * 2 * Math.PI);

  // Smooth synoptic wave evolving over Algeria hours & geography so weather
  // visibly shifts with time of day and across flights.
  const phase = dayOfYear * 0.71 + hourCet * 0.14 + lat * 0.27 + lon * 0.19;
  const front = 0.5 + 0.5 * Math.sin(phase) * 0.65 + 0.5 * Math.cos(phase * 0.43 + 1.2) * 0.35;

  // Diurnal curves (CET).
  const dawnMist = Math.exp(-Math.pow((hourCet - 6.3) / 2.1, 2));
  const afternoonBuild = Math.exp(-Math.pow((hourCet - 15.2) / 3.2, 2));
  const nightClear = Math.exp(-Math.pow((((hourCet + 24 - 1.5) % 24) - 12 + 12) / 4.5, 2));
  const tempSwing = -Math.cos(((hourCet - 4.5) / 24) * 2 * Math.PI); // min ~04:30, max ~16:30

  // Temperature (°C).
  const meanTemp =
    coast * lerp(26, 13, winter) +
    atlas * lerp(27, 8, winter) +
    sahara * lerp(36, 16, winter);
  const ampTemp = coast * 4.5 + atlas * 8 + sahara * 11;
  const temperatureC = meanTemp + ampTemp * tempSwing;

  // Cloud cover builds in coastal/mountain afternoons and winter fronts; scarce in Sahara.
  let cloudCover =
    (coast * (0.28 + 0.34 * winter + 0.18 * afternoonBuild) +
      atlas * (0.22 + 0.28 * winter + 0.25 * afternoonBuild) +
      sahara * (0.06 + 0.1 * winter)) *
      (0.55 + 0.9 * front) -
    nightClear * 0.08;
  cloudCover = clamp(cloudCover, 0.04, 0.98);

  // Rain & occasional thunderstorms in humid northern/Atlas afternoon or winter fronts.
  const wetPotential = (coast * 0.85 + atlas * 0.72 + sahara * 0.05) * (0.38 + 0.62 * winter);
  const rainTrigger = cloudCover * 0.65 + front * 0.45 + afternoonBuild * 0.18 - 0.86;
  const rain = clamp(rainTrigger * 3.4 * wetPotential, 0, 0.95);
  const storm = rain > 0.62 && afternoonBuild > 0.35 ? clamp((rain - 0.58) * 2.2, 0, 0.9) : 0;

  // Saharan afternoon dust haze.
  const dust = clamp(
    sahara * (0.18 + 0.5 * afternoonBuild) * (1 - rain) * (0.65 + 0.55 * front),
    0,
    0.85,
  );

  // Atmospheric haze: coastal dawn mist, rain murk, or desert dust.
  const mist = coast * dawnMist * (0.55 + 0.45 * winter) * (1 - rain * 0.5);
  const haze = clamp(1.0 + mist * 1.65 + rain * 1.9 + dust * 1.45 + cloudCover * 0.25, 0.95, 4.2);

  let kind: WeatherKind = "clear";
  if (storm > 0.3) kind = "storm";
  else if (rain > 0.12) kind = "rain";
  else if (mist > 0.55) kind = "mist";
  else if (dust > 0.48) kind = "dust";
  else if (cloudCover > 0.72) kind = "overcast";
  else if (cloudCover > 0.26) kind = "partly-cloudy";

  // Diurnal sea breeze on the coast (onshore from North/NE by afternoon, gentle offshore at night).
  const baseWind =
    coast * (2.6 + 3.4 * afternoonBuild + rain * 5.5) +
    atlas * (3.2 + 3.8 * afternoonBuild + rain * 6.0) +
    sahara * (2.2 + 4.5 * afternoonBuild);
  const windDirDeg = coast > 0.4 ? lerp(170, 25, afternoonBuild) : 290 + 40 * Math.sin(phase);

  return {
    kind,
    cloudCover,
    rain,
    storm,
    haze,
    dust,
    temperatureC,
    windSpeedMs: baseWind + storm * 4.5,
    windDirRad: meteoWindToWorldRad(windDirDeg),
    windGustMs: 1 + rain * 3.5 + storm * 5.5 + afternoonBuild * 1.2,
    liveSource: false,
  };
}

function presetTarget(mode: Exclude<WeatherMode, "live">): WeatherTarget {
  switch (mode) {
    case "clear":
      return {
        kind: "clear",
        cloudCover: 0.1,
        rain: 0,
        storm: 0,
        haze: 0.95,
        dust: 0,
        temperatureC: 23,
        windSpeedMs: null,
        windDirRad: null,
        windGustMs: null,
        liveSource: false,
      };
    case "cloudy":
      return {
        kind: "overcast",
        cloudCover: 0.82,
        rain: 0,
        storm: 0,
        haze: 1.75,
        dust: 0,
        temperatureC: 17,
        windSpeedMs: null,
        windDirRad: null,
        windGustMs: null,
        liveSource: false,
      };
    case "rain":
      return {
        kind: "rain",
        cloudCover: 0.9,
        rain: 0.72,
        storm: 0,
        haze: 2.7,
        dust: 0,
        temperatureC: 14,
        windSpeedMs: null,
        windDirRad: null,
        windGustMs: null,
        liveSource: false,
      };
    case "storm":
      return {
        kind: "storm",
        cloudCover: 0.98,
        rain: 1.0,
        storm: 0.95,
        haze: 3.3,
        dust: 0,
        temperatureC: 13,
        windSpeedMs: null,
        windDirRad: null,
        windGustMs: null,
        liveSource: false,
      };
  }
}

// --- Lightning & thunder timing ---------------------------------------------

let nextStrikeIn = 4.5;
let strikeTimer = -1;
let pendingThunder = -1;
let pendingThunderDist = 0.5;

function stepLightning(
  dt: number,
  storm: number,
  allowAudio: boolean,
  focusX: number,
  focusZ: number,
  headingRad: number,
  cloudBaseY: number,
): number {
  if (pendingThunder >= 0) {
    pendingThunder -= dt;
    if (pendingThunder <= 0) {
      pendingThunder = -1;
      if (allowAudio) {
        for (const fn of thunderListeners) fn(pendingThunderDist);
      }
    }
  }

  if (storm < 0.25) {
    strikeTimer = -1;
    nextStrikeIn = 3.5;
    return 0;
  }

  if (strikeTimer >= 0) {
    strikeTimer += dt;
    // Realistic multi-stroke return flash + gradual ionized afterglow decay (~0.58 s).
    const t = strikeTimer;
    if (t > 0.58) {
      strikeTimer = -1;
      return 0;
    }
    const pulse1 = Math.exp(-Math.pow((t - 0.028) / 0.026, 2));
    const pulse2 = 0.92 * Math.exp(-Math.pow((t - 0.13) / 0.042, 2));
    const pulse3 = 0.45 * Math.exp(-Math.pow((t - 0.24) / 0.055, 2));
    const decay = 0.32 * Math.exp(-Math.max(0, t - 0.15) * 5.2);
    return clamp(Math.max(pulse1, pulse2, pulse3) + decay, 0, 1) * storm;
  }

  nextStrikeIn -= dt;
  if (nextStrikeIn <= 0) {
    strikeTimer = 0;
    const dist01 = 0.12 + Math.random() * 0.88;
    // Strikes span close dramatic bolts (480 m) to distant horizon flashes (2800 m).
    const distM = lerp(480, 2800, dist01);
    const spread = (Math.random() - 0.5) * 2.1;
    const angle = headingRad + spread;
    weather.lightningPos.set(
      focusX - Math.sin(angle) * distM,
      cloudBaseY,
      focusZ - Math.cos(angle) * distM,
    );
    weather.lightningDistanceM = distM;
    weather.lightningId++;
    pendingThunderDist = dist01;
    // Physical speed of sound in air (~343 m/s), capped cleanly for gameplay pacing.
    pendingThunder = Math.min(6.0, distM / 343);
    nextStrikeIn = lerp(11.0, 3.8, storm) * (0.6 + Math.random() * 0.8);
  }
  return 0;
}

/**
 * Step the weather system once per frame (in `FrameStage.SIM`).
 */
export function stepWeather(
  dt: number,
  weatherMode: WeatherMode,
  isAlgeriaLiveClock: boolean,
  realWorld: boolean,
  demo: boolean,
  lat: number,
  lon: number,
  dayOfYear: number,
  hourCet: number,
  allowAudio: boolean,
  nowMs: number = Date.now(),
  focusX = 0,
  focusZ = 0,
  headingRad = 0,
  altitudeM = 0,
  cloudBaseY = 1350,
): WeatherState {
  let target: WeatherTarget;

  if (demo) {
    target = {
      kind: "partly-cloudy",
      cloudCover: 0.35,
      rain: 0,
      storm: 0,
      haze: 1,
      dust: 0,
      temperatureC: 20,
      windSpeedMs: null,
      windDirRad: null,
      windGustMs: null,
      liveSource: false,
    };
  } else if (weatherMode !== "live") {
    target = presetTarget(weatherMode);
  } else if (realWorld) {
    const live = isAlgeriaLiveClock ? requestLiveWeather(lat, lon, nowMs) : null;
    target = live
      ? interpretOpenMeteo(live, lat, hourCet)
      : evaluateAlgeriaClimatology(lat, lon, dayOfYear, hourCet);
  } else {
    // Home valley in "live" weather stays classic clear-cumulus mountain weather.
    target = {
      kind: "partly-cloudy",
      cloudCover: 0.35,
      rain: 0,
      storm: 0,
      haze: 1,
      dust: 0,
      temperatureC: 19,
      windSpeedMs: null,
      windDirRad: null,
      windGustMs: null,
      liveSource: false,
    };
  }

  weather.kind = target.kind;
  weather.cloudCover = damp(weather.cloudCover, target.cloudCover, TRANSITION_RATE, dt);
  weather.rain = damp(weather.rain, target.rain, TRANSITION_RATE * 1.3, dt);
  weather.storm = damp(weather.storm, target.storm, TRANSITION_RATE, dt);
  weather.haze = damp(weather.haze, target.haze, TRANSITION_RATE, dt);
  weather.dust = damp(weather.dust, target.dust, TRANSITION_RATE, dt);
  // Standard atmospheric temperature lapse rate (-6.5°C per 1000 m altitude).
  const targetOat = target.temperatureC - Math.max(0, altitudeM) * 0.0065;
  weather.temperatureC = damp(weather.temperatureC, targetOat, TRANSITION_RATE, dt);
  weather.liveSource = target.liveSource;

  // Wetness builds during rain and dries slowly afterward.
  const wetTarget = weather.rain > 0.05 ? clamp(0.45 + weather.rain * 0.55, 0, 1) : 0;
  const wetRate = wetTarget > weather.wetness ? 0.25 : 0.05;
  weather.wetness = damp(weather.wetness, wetTarget, wetRate, dt);

  weather.liveWindSpeedMs = target.windSpeedMs;
  weather.liveWindDirRad = target.windDirRad;
  weather.liveWindGustMs = target.windGustMs;
  weather.lightning = stepLightning(
    dt,
    weather.storm,
    allowAudio,
    focusX,
    focusZ,
    headingRad,
    cloudBaseY,
  );

  return weather;
}
