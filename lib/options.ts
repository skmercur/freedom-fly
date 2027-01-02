import type {
  GraphicsMode,
  LightMode,
  TimeMode,
  WeatherKind,
  WeatherMode,
  WeatherQualityMode,
  WindLevel,
} from "@/types/game";

/** Cyclic player options, shared by the keyboard, gamepad, touch and menus. */
export const WIND_ORDER: readonly WindLevel[] = ["calm", "light", "moderate", "strong"];
/** All lights, then position and anti-collision lights only, then dark. */
export const LIGHT_MODES: readonly LightMode[] = ["all", "nav", "off"];
export const TIME_MODES: readonly TimeMode[] = ["live", "dawn", "day", "sunset", "night", "cycle"];
export const WEATHER_MODES: readonly WeatherMode[] = ["live", "clear", "cloudy", "rain", "storm"];

const next = <T>(order: readonly T[], value: T): T =>
  order[(order.indexOf(value) + 1) % order.length];

export const nextWindLevel = (level: WindLevel): WindLevel => next(WIND_ORDER, level);
export const nextLightMode = (mode: LightMode): LightMode => next(LIGHT_MODES, mode);
export const nextTimeMode = (mode: TimeMode): TimeMode => next(TIME_MODES, mode);
export const nextWeatherMode = (mode: WeatherMode): WeatherMode => next(WEATHER_MODES, mode);

export const WIND_LABELS: Record<WindLevel, string> = {
  calm: "Calm",
  light: "Light",
  moderate: "Moderate",
  strong: "Strong",
};
export const TIME_LABELS: Record<TimeMode, string> = {
  live: "Live",
  dawn: "Dawn",
  day: "Day",
  sunset: "Dusk",
  night: "Night",
  cycle: "Cycle",
};
export const WEATHER_LABELS: Record<WeatherMode, string> = {
  live: "Live",
  clear: "Clear",
  cloudy: "Cloudy",
  rain: "Rain",
  storm: "Storm",
};
export const WEATHER_KIND_LABELS: Record<WeatherKind, string> = {
  clear: "Clear",
  "partly-cloudy": "Scattered",
  overcast: "Overcast",
  mist: "Mist",
  dust: "Desert haze",
  rain: "Rain",
  storm: "Storm",
};
export const GRAPHICS_MODES: readonly GraphicsMode[] = ["auto", "light", "full"];
export const GRAPHICS_LABELS: Record<GraphicsMode, string> = {
  auto: "Auto",
  light: "Phone",
  full: "Full",
};
export const WEATHER_QUALITY_MODES: readonly WeatherQualityMode[] = [
  "auto",
  "low",
  "medium",
  "high",
  "ultra",
];
export const WEATHER_QUALITY_LABELS: Record<WeatherQualityMode, string> = {
  auto: "Auto",
  low: "Low",
  medium: "Med",
  high: "High",
  ultra: "Ultra",
};
export const LIGHT_LABELS: Record<LightMode, string> = {
  all: "All",
  nav: "Nav",
  off: "Off",
};
