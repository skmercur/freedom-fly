import type { GraphicsMode, LightMode, WindLevel } from "@/types/game";

/** Cyclic player options, shared by the keyboard, gamepad, touch and menus. */
export const WIND_ORDER: readonly WindLevel[] = ["calm", "light", "moderate", "strong"];
/** All lights, then position and anti-collision lights only, then dark. */
export const LIGHT_MODES: readonly LightMode[] = ["all", "nav", "off"];

const next = <T>(order: readonly T[], value: T): T =>
  order[(order.indexOf(value) + 1) % order.length];

export const nextWindLevel = (level: WindLevel): WindLevel => next(WIND_ORDER, level);
export const nextLightMode = (mode: LightMode): LightMode => next(LIGHT_MODES, mode);

export const WIND_LABELS: Record<WindLevel, string> = {
  calm: "Calm",
  light: "Light",
  moderate: "Moderate",
  strong: "Strong",
};
export const GRAPHICS_MODES: readonly GraphicsMode[] = ["auto", "light", "full"];
export const GRAPHICS_LABELS: Record<GraphicsMode, string> = {
  auto: "Auto",
  light: "Phone",
  full: "Full",
};
export const LIGHT_LABELS: Record<LightMode, string> = {
  all: "All",
  nav: "Nav",
  off: "Off",
};
