import { QUALITY } from "@/lib/constants";
import { useSettingsStore } from "@/stores/settingsStore";
import type { GraphicsMode } from "@/types/game";

export type Tier = keyof typeof QUALITY;
export type Quality = (typeof QUALITY)[Tier];

/** What the browser says about the device. */
export interface DeviceTraits {
  /** The main pointer is a finger (phones and tablets, not touch laptops). */
  coarsePointer: boolean;
  /** `navigator.userAgentData.mobile`, where the browser has it. */
  mobile: boolean;
}

/** The player's choice, or for "auto" whatever suits the device. */
export function pickTier(mode: GraphicsMode, device: DeviceTraits): Tier {
  if (mode !== "auto") return mode;
  return device.coarsePointer || device.mobile ? "light" : "full";
}

export function readDevice(): DeviceTraits {
  if (typeof window === "undefined") return { coarsePointer: false, mobile: false };
  const hints = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  return {
    coarsePointer: window.matchMedia("(pointer: coarse)").matches,
    mobile: hints?.mobile === true,
  };
}

let current: Quality | null = null;

/**
 * Graphics profile of this page load. Buffer sizes and shaders are built from
 * it, so it stays fixed until the page is loaded again.
 */
export function quality(): Quality {
  current ??= QUALITY[pickTier(useSettingsStore.getState().graphics, readDevice())];
  return current;
}
