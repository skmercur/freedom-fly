import { create } from "zustand";
import { loadJSON, saveJSON } from "@/lib/storage";
import { setMouseAxes } from "@/game/systems/input";
import {
  GRAPHICS_MODES,
  LIGHT_MODES,
  nextLightMode,
  nextWindLevel,
  WIND_ORDER,
} from "@/lib/options";
import type { GraphicsMode, LightMode, WindLevel } from "@/types/game";

const KEY = "freedom-fly:settings";

interface PersistedSettings {
  soundEnabled: boolean;
  musicEnabled: boolean;
  /** Steer with the cursor's offset from the screen center. */
  mouseSteering: boolean;
  /** Limit bank, angle of attack and load so the aircraft forgives mistakes. */
  flightAssist: boolean;
  /** Control tower on the radio, spoken and as captions. */
  towerRadio: boolean;
  /** Names of towns and landmarks over the landscape. */
  placeNames: boolean;
  windLevel: WindLevel;
  lights: LightMode;
  /** Takes effect when the page is loaded again. */
  graphics: GraphicsMode;
  volume: number;
}

const DEFAULTS: PersistedSettings = {
  soundEnabled: true,
  musicEnabled: true,
  mouseSteering: true,
  flightAssist: true,
  towerRadio: true,
  placeNames: true,
  windLevel: "light",
  lights: "all",
  graphics: "auto",
  volume: 0.7,
};

interface SettingsState extends PersistedSettings {
  toggleSound: () => void;
  toggleMusic: () => void;
  toggleMouseSteering: () => void;
  toggleFlightAssist: () => void;
  toggleTowerRadio: () => void;
  togglePlaceNames: () => void;
  setWindLevel: (level: WindLevel) => void;
  cycleWind: () => void;
  setLights: (mode: LightMode) => void;
  cycleLights: () => void;
  setGraphics: (mode: GraphicsMode) => void;
  setVolume: (v: number) => void;
}

const persist = (s: PersistedSettings) => saveJSON(KEY, s);

/** Saved settings, with any option this version does not know put back to default. */
function loadSettings(): PersistedSettings {
  const s = { ...DEFAULTS, ...loadJSON<Partial<PersistedSettings>>(KEY, DEFAULTS) };
  if (!WIND_ORDER.includes(s.windLevel)) s.windLevel = DEFAULTS.windLevel;
  if (!LIGHT_MODES.includes(s.lights)) s.lights = DEFAULTS.lights;
  if (!GRAPHICS_MODES.includes(s.graphics)) s.graphics = DEFAULTS.graphics;
  return s;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  // Merge over defaults so settings saved by older versions (missing newer
  // keys) still hydrate completely.
  ...loadSettings(),

  toggleSound: () => {
    const soundEnabled = !get().soundEnabled;
    set({ soundEnabled });
    persist({ ...get(), soundEnabled });
  },

  toggleMusic: () => {
    const musicEnabled = !get().musicEnabled;
    set({ musicEnabled });
    persist({ ...get(), musicEnabled });
  },

  toggleMouseSteering: () => {
    const mouseSteering = !get().mouseSteering;
    // Let go of whatever deflection the cursor was holding.
    if (!mouseSteering) setMouseAxes(0, 0);
    set({ mouseSteering });
    persist({ ...get(), mouseSteering });
  },

  toggleFlightAssist: () => {
    const flightAssist = !get().flightAssist;
    set({ flightAssist });
    persist({ ...get(), flightAssist });
  },

  toggleTowerRadio: () => {
    const towerRadio = !get().towerRadio;
    set({ towerRadio });
    persist({ ...get(), towerRadio });
  },

  togglePlaceNames: () => {
    const placeNames = !get().placeNames;
    set({ placeNames });
    persist({ ...get(), placeNames });
  },

  setWindLevel: (windLevel) => {
    set({ windLevel });
    persist({ ...get(), windLevel });
  },

  cycleWind: () => get().setWindLevel(nextWindLevel(get().windLevel)),

  setLights: (lights) => {
    set({ lights });
    persist({ ...get(), lights });
  },

  cycleLights: () => get().setLights(nextLightMode(get().lights)),

  setGraphics: (graphics) => {
    set({ graphics });
    persist({ ...get(), graphics });
  },

  setVolume: (v) => {
    const volume = Math.max(0, Math.min(1, v));
    set({ volume });
    persist({ ...get(), volume });
  },
}));
