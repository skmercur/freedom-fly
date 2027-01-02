/**
 * Core domain types for Freedom Fly.
 * Kept framework-agnostic so game logic, stores and rendering can share them.
 */

/** Top-level flow of the application / sim. */
export type GamePhase =
  | "loading"
  | "menu"
  | "settings"
  | "flying"
  | "paused"
  | "crashed";

/** Why the flight ended — picks the crash overlay's message. */
export type CrashReason =
  | "terrain"
  | "trees"
  | "building"
  | "water"
  | "gear"
  | "overstress";

/** How much the air moves. */
export type WindLevel = "calm" | "light" | "moderate" | "strong";

/** Time-of-day selector: real Algeria clock, fixed time, or accelerated cycle. */
export type TimeMode = "live" | "dawn" | "day" | "sunset" | "night" | "cycle";

/** Weather selector: real Algeria weather, or a chosen condition. */
export type WeatherMode = "live" | "clear" | "cloudy" | "rain" | "storm";

/** Resolved atmospheric condition reported by the weather system and HUD. */
export type WeatherKind =
  | "clear"
  | "partly-cloudy"
  | "overcast"
  | "mist"
  | "dust"
  | "rain"
  | "storm";

/** Aircraft lights: everything, position lights only, or dark. */
export type LightMode = "all" | "nav" | "off";

/** Graphics profile: chosen for the device, or forced. */
export type GraphicsMode = "auto" | "light" | "full";

/** Weather & atmospheric detail tier: low, medium, high, ultra (or auto). */
export type WeatherQualityTier = "low" | "medium" | "high" | "ultra";
export type WeatherQualityMode = "auto" | WeatherQualityTier;

/** Where a flight begins. */
export type SpawnPoint = "runway" | "air" | "place";

/** A real place in Algeria. */
export interface Place {
  id: string;
  name: string;
  /** Airport name, or the Arabic name of a town. */
  note: string;
  lat: number;
  lon: number;
}
