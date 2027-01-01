import type { WaterParams, WaterPreset, WaterQuality, WaterResolution } from "./types";

const BASE: WaterParams = {
  amplitude: 0.5, wavelength: 46, steepness: 0.55, speed: 1, spread: 0.9, windResponse: 0.8,
  ripple: 0.06, micro: 0.05, roughness: 0.1,
  // Clear sea water, a little above the values of Pope and Fry (1997).
  absorption: [0.36, 0.062, 0.034], scatter: [0.006, 0.05, 0.085],
  refraction: 1, minDepth: 0, crestFoam: 0.35, shoreFoam: 0.8, shoreDepth: 0.8, flow: [0, 0], caustics: 0.5,
};

export const WATER_PRESETS: Readonly<Record<WaterPreset, WaterParams>> = {
  "tropical-ocean": {
    ...BASE, amplitude: 0.35, wavelength: 34, absorption: [0.32, 0.045, 0.032], scatter: [0.01, 0.16, 0.17],
    shoreDepth: 1, caustics: 0.9, crestFoam: 0.2,
  },
  "deep-ocean": {
    ...BASE, amplitude: 1.4, wavelength: 95, steepness: 0.7, ripple: 0.08, scatter: [0.004, 0.026, 0.06],
    minDepth: 60, crestFoam: 0.5, caustics: 0,
  },
  lake: {
    ...BASE, amplitude: 0.03, wavelength: 7, steepness: 0.25, ripple: 0.022, micro: 0.02, roughness: 0.055,
    absorption: [0.52, 0.2, 0.24], scatter: [0.012, 0.05, 0.045], crestFoam: 0, shoreFoam: 0.12, shoreDepth: 0.15, caustics: 0.35,
  },
  river: {
    ...BASE, amplitude: 0.05, wavelength: 6, steepness: 0.4, windResponse: 0.2, ripple: 0.085, micro: 0.07,
    absorption: [0.5, 0.17, 0.18], scatter: [0.02, 0.105, 0.1], crestFoam: 0.25, shoreFoam: 0.9, shoreDepth: 0.7, flow: [0, 2.6],
  },
  "swimming-pool": {
    ...BASE, amplitude: 0.012, wavelength: 2.6, steepness: 0.2, windResponse: 0.3, ripple: 0.03, micro: 0.015, roughness: 0.04,
    absorption: [0.3, 0.05, 0.022], scatter: [0.01, 0.12, 0.17], crestFoam: 0, shoreFoam: 0, caustics: 1.4,
  },
  "shallow-water": {
    ...BASE, amplitude: 0.06, wavelength: 9, steepness: 0.4, ripple: 0.035, absorption: [0.28, 0.05, 0.045],
    scatter: [0.02, 0.15, 0.15], crestFoam: 0, shoreFoam: 0.5, shoreDepth: 0.3, caustics: 1.1,
  },
  "stormy-sea": {
    ...BASE, amplitude: 3.2, wavelength: 130, steepness: 0.95, spread: 1.15, ripple: 0.17, micro: 0.09, roughness: 0.2,
    absorption: [0.42, 0.13, 0.11], scatter: [0.016, 0.055, 0.062], minDepth: 60, crestFoam: 1, shoreFoam: 1, shoreDepth: 2.5, caustics: 0,
  },
};

export const WATER_QUALITY: Readonly<Record<WaterResolution, WaterQuality>> = {
  low: { waves: 4, reflection: "environment", steps: 0, refraction: false, interaction: 0, reflectionScale: 0, rings: 84, spokes: 64, detail: false },
  medium: { waves: 6, reflection: "screen", steps: 12, refraction: true, interaction: 128, reflectionScale: 0, rings: 120, spokes: 96, detail: true },
  high: { waves: 9, reflection: "screen", steps: 20, refraction: true, interaction: 256, reflectionScale: 0, rings: 170, spokes: 128, detail: true },
  ultra: { waves: 12, reflection: "planar", steps: 0, refraction: true, interaction: 256, reflectionScale: 0.5, rings: 220, spokes: 176, detail: true },
};
