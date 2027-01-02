import { Vector2, Vector3 } from "three/webgpu";
import {
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  Fn,
  max,
  mix,
  normalize,
  output,
  positionWorld,
  pow,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { Node } from "three/webgpu";
import { noiseTexture, sampleNoise } from "@/game/effects/noiseTexture";
import {
  CLOUD_BASE,
  HAZE_DISTANCE,
  HAZE_SCALE_HEIGHT,
  SUN_DIRECTION,
  SUN_INTENSITY,
} from "@/lib/constants";

/**
 * Shared AAA atmosphere. The sky dome, aerial perspective, valley mist, clouds,
 * water, terrain and reflection environment all evaluate the same live uniforms
 * and `skyRadiance`, so distant ridges dissolve seamlessly into the sky behind
 * them at every hour of day or night and in every weather condition.
 */
export const sunDirection = uniform(new Vector3(...SUN_DIRECTION).normalize());
export const moonDirection = uniform(new Vector3(-0.4, -0.6, -0.69).normalize());
/** Direction used for water specular glint (sun by day, moon by night). */
export const glintDirection = uniform(new Vector3(...SUN_DIRECTION).normalize());

export const sunColor = uniform(new Vector3(1.0, 0.94, 0.85));
export const sunIntensity = uniform(SUN_INTENSITY);
export const moonColor = uniform(new Vector3(0.62, 0.76, 1.0));
export const moonIntensity = uniform(0);

export const skyZenith = uniform(new Vector3(0.045, 0.145, 0.42));
export const skyMid = uniform(new Vector3(0.16, 0.36, 0.74));
export const skyHorizon = uniform(new Vector3(0.56, 0.7, 0.86));
export const skyGlowColor = uniform(new Vector3(1.0, 0.8, 0.56));

/** 0 = full daylight, 1 = astronomical night. */
export const nightFactor = uniform(0);
/** 0 = midday, 1 = sunset/sunrise twilight. */
export const twilightFactor = uniform(0);
/** 0..1 starfield brightness before cloud occlusion. */
export const starIntensity = uniform(0);
/** 0 = clear, 1 = solid overcast/storm sky. */
export const cloudOvercast = uniform(0);
/** Shifts cloud noise thresholds: negative = fewer clouds, positive = fuller deck. */
export const cloudCoverBias = uniform(0);
/** Optical haze density multiplier (1 = 15 km clear, up to ~4.5 = heavy mist/rain). */
export const hazeDensity = uniform(1);
/** Saharan atmospheric dust warmth (0..1). */
export const dustAmount = uniform(0);
/** Live rainfall intensity (0..1) for puddle ripples & mist. */
export const rainIntensity = uniform(0);
/** Surface wetness from rain (0 = dry, 1 = soaked reflective tarmac/rock). */
export const rainWetness = uniform(0);
/** Sheet lightning flash intensity (0..1). */
export const lightningFlash = uniform(0);
/** World-space origin of the active storm lightning flash for localized cloud illumination. */
export const lightningPos = uniform(new Vector3(0, 1400, -1200));
/** Aircraft landing-light world origin, forward aim unit vector, and active intensity (0..1). */
export const aircraftLightPos = uniform(new Vector3(0, 100, 0));
export const aircraftLightDir = uniform(new Vector3(0, -0.1, -1).normalize());
export const aircraftLightPower = uniform(0);
/** Weight of static midday baked valley shadows (0..1). */
export const bakedShadowWeight = uniform(1);

/**
 * Physically-attenuated warm aircraft landing-light cone illumination at a world
 * point (used by rain streaks, wet roads, terrain, runway, and water).
 */
export const aircraftBeamFactor = Fn(([worldPos]: [Node<"vec3">]) => {
  const toPoint = worldPos.sub(aircraftLightPos).toVar();
  const dist = toPoint.length().max(0.5).toVar();
  const dir = toPoint.div(dist);
  const cosAngle = dot(dir, aircraftLightDir);
  // Inner core (~11°) + soft outer spill (~24°)
  const cone = smoothstep(0.91, 0.985, cosAngle);
  const rangeFade = smoothstep(260, 12, dist).div(dist.mul(0.022).add(1));
  return cone.mul(rangeFade).mul(aircraftLightPower);
});

/** Accumulated wind drift of the cloud deck (metres), set by <Clouds>. */
export const cloudDrift = uniform(new Vector2());
/** The cloud deck rises with the land it drifts over (metres). */
export const cloudLift = uniform(0);
/** Surface wind (x, z) in m/s, smoothed: bends trees and roughens water. */
export const groundWind = uniform(new Vector2());

/** Henyey-Greenstein Mie forward-scattering phase function (normalized peak). */
const hgPhase = (cosTheta: Node<"float">, g: number) => {
  const g2 = g * g;
  const denom = max(float(1 + g2).sub(cosTheta.mul(2 * g)), 0.02);
  return float(1 - g2).div(pow(denom, 1.5)).mul(0.08);
};

/** Clear-to-overcast sky radiance along a world direction (linear, without discs/stars). */
export const skyRadiance = Fn(([dirIn]: [Node<"vec3">]) => {
  const dir = normalize(dirIn);
  const up = clamp(dir.y, 0, 1);
  const cosSun = dot(dir, sunDirection);
  const toward = clamp(cosSun.mul(0.5).add(0.5), 0, 1);

  // Physical airmass falloff + Chappuis ozone deepening near zenith during twilight.
  const zenithT = smoothstep(0.09, 0.86, up);
  const base = mix(skyMid, skyZenith, zenithT).toVar();
  const ozone = vec3(0.015, 0.055, 0.16).mul(twilightFactor).mul(smoothstep(0.15, 0.72, up));
  base.addAssign(ozone.mul(cloudOvercast.oneMinus()));

  const low = exp(up.mul(-7.5));
  const sky = mix(base, skyHorizon, low).toVar();

  // Forward Mie scattering: rich solar corona + tight glowing aureole.
  const clearVis = cloudOvercast.mul(0.88).oneMinus();
  const sunGlowMask = smoothstep(-0.22, 0.14, sunDirection.y).mul(clearVis);
  const mieBroad = hgPhase(cosSun, 0.68).mul(low.mul(0.85).add(0.14)).mul(sunGlowMask);
  const glow = pow(toward, 9).mul(low.mul(0.58).add(0.09)).mul(sunGlowMask);
  const aureole = pow(max(cosSun, 0), 220)
    .mul(0.62)
    .mul(smoothstep(-0.04, 0.08, sunDirection.y))
    .mul(clearVis);

  // Earth's shadow arch + Belt of Venus opposite the sun at sunset/sunrise.
  const antiSun = pow(clamp(cosSun.negate().mul(0.5).add(0.5), 0, 1), 3);
  const earthShadow = smoothstep(0.09, 0.0, up).mul(antiSun).mul(twilightFactor).mul(clearVis);
  sky.assign(mix(sky, vec3(0.025, 0.038, 0.085), earthShadow.mul(0.52)));
  const venusBand = smoothstep(0.015, 0.11, up).mul(smoothstep(0.32, 0.1, up));
  const venus = vec3(0.52, 0.2, 0.28)
    .mul(antiSun)
    .mul(venusBand)
    .mul(twilightFactor)
    .mul(clearVis)
    .mul(0.48);

  // Soft lunar corona + thin 22° ice-crystal halo on clear/cirrus nights.
  const cosMoon = max(dot(dir, moonDirection), 0);
  const moonUpVis = smoothstep(-0.02, 0.12, moonDirection.y);
  const halo22 = exp(pow(cosMoon.sub(0.927).mul(42), 2).negate()).mul(0.055);
  const moonHalo = moonColor
    .mul(pow(cosMoon, 52).mul(0.32).add(pow(cosMoon, 7).mul(0.045)).add(halo22))
    .mul(moonIntensity)
    .mul(moonUpVis)
    .mul(clearVis);

  // Subtle green-teal upper-atmosphere airglow band near the horizon on clear dark nights.
  const airglowBand = smoothstep(0.0, 0.08, up).mul(smoothstep(0.28, 0.07, up));
  const airglow = vec3(0.004, 0.014, 0.012).mul(airglowBand).mul(starIntensity);

  const dirBias = mix(toward.mul(0.35).add(0.78), float(1), max(nightFactor, cloudOvercast.mul(0.7)));
  return sky
    .mul(dirBias)
    .add(skyGlowColor.mul(glow.add(mieBroad.mul(0.55)).add(aureole)))
    .add(venus)
    .add(moonHalo)
    .add(airglow);
});

/** Thin cirrus streaks, 0..1, for the upper sky. */
export const cirrus = Fn(([dir]: [Node<"vec3">]) => {
  const up = max(dir.y, 0.02);
  const p = dir.xz.div(up.add(0.12)).add(cloudDrift.mul(0.00002));
  const n = texture(noiseTexture());
  const warp = n.sample(p.mul(0.07)).rg.sub(0.5).mul(0.35);
  const streak = n.sample(p.mul(vec2(0.05, 0.19)).add(warp)).r;
  const wisps = n.sample(p.mul(vec2(0.21, 0.62)).add(warp)).g;
  return smoothstep(0.5, 0.95, streak.mul(0.72).add(wisps.mul(0.34)))
    .mul(smoothstep(0.04, 0.3, dir.y))
    .mul(0.5)
    .mul(cloudOvercast.mul(0.75).oneMinus());
});

/**
 * AAA Aerial Perspective + Low-Altitude Valley/Coastal Mist + Mie Sun In-Scatter.
 * Looking toward the low sun fills distant valleys with warm golden haze; looking
 * away keeps crisp cool depth, while low valleys hold layered morning/rain mist.
 */
export const applyHaze = Fn(([color]: [Node<"vec3">]) => {
  const ray = positionWorld.sub(cameraPosition).toVar();
  const dist = ray.length().toVar();
  const dir = ray.div(max(dist, 0.001)).toVar();

  // Primary exponential atmosphere optical depth.
  const H = float(HAZE_SCALE_HEIGHT);
  const ya = exp(cameraPosition.y.div(H).negate());
  const k = dir.y.mul(dist).div(H);
  const safeK = k.abs().lessThan(0.001).select(float(0.001), k);
  const tauBase = ya
    .mul(exp(safeK.negate()).oneMinus().div(safeK))
    .mul(dist)
    .mul(hazeDensity)
    .div(HAZE_DISTANCE)
    .toVar();

  // Low-altitude valley & coastal radiation mist (strongest at dawn, mist, and rain).
  const mistLevel = clamp(hazeDensity.sub(1.05).mul(0.45).add(twilightFactor.mul(0.25)), 0, 1);
  const mistHeight = smoothstep(380, 65, positionWorld.y.min(cameraPosition.y.add(160)));
  const mistNoise = texture(noiseTexture(), positionWorld.xz.div(1800).sub(cloudDrift.div(4200))).r;
  const tauMist = dist
    .div(5200)
    .mul(mistLevel)
    .mul(mistHeight)
    .mul(mistNoise.mul(0.55).add(0.55));
  const tau = tauBase.add(tauMist).toVar();

  // Blue scatters out first in clean air; mist/rain and Saharan dust flatten extinction.
  const cleanCoeff = vec3(-0.62, -0.95, -1.55);
  const murkCoeff = vec3(-1.05, -1.08, -1.16);
  const coeff = mix(cleanCoeff, murkCoeff, clamp(cloudOvercast.mul(0.7).add(dustAmount.mul(0.5)), 0, 1));
  const ext = exp(tau.mul(coeff));
  const view = vec3(dir.x, max(dir.y, 0.015), dir.z);
  const scatterTint = mix(
    mix(vec3(0.72, 0.88, 1.04), vec3(1.08, 0.92, 0.72), dustAmount.mul(0.72)),
    vec3(1),
    clamp(tau.mul(0.8).add(cloudOvercast.mul(0.5)), 0, 1),
  );
  // Volumetric golden Mie forward-scattering in-scatter toward the sun.
  const cosSun = max(dot(dir, sunDirection), 0);
  const sunShaft = pow(cosSun, 8)
    .mul(sunColor)
    .mul(sunIntensity.div(SUN_INTENSITY))
    .mul(cloudOvercast.mul(0.78).oneMinus())
    .mul(twilightFactor.mul(0.65).add(0.22));
  const inscatter = skyRadiance(view).mul(scatterTint).add(sunShaft.mul(0.65));
  return color.mul(ext).add(inscatter.mul(ext.oneMinus()));
});

/** `scene.fogNode`: replaces Three's single-factor fog with `applyHaze`. */
export const hazeNode = Fn(() => vec4(applyHaze(output.rgb), output.a))();

const COVER = { scaleA: 9200, scaleB: 2900, low: 0.52, high: 0.68 } as const;

/** Cloud cover 0..1 in deck space (world position minus drift), on the CPU. */
export function cloudCoverAt(x: number, z: number): number {
  const n =
    sampleNoise(x / COVER.scaleA, z / COVER.scaleA, 0) * 0.66 +
    sampleNoise(x / COVER.scaleB, z / COVER.scaleB, 1) * 0.36;
  const low = COVER.low - cloudCoverBias.value;
  const high = COVER.high - cloudCoverBias.value * 0.85;
  const t = Math.min(1, Math.max(0, (n - low) / Math.max(0.06, high - low)));
  return t * t * (3 - 2 * t);
}

/** The same field in the shader, before it is cut into clouds and gaps; `blur` is a mip level. */
export const cloudField = (p: Node<"vec2">, blur?: number) => {
  const n = texture(noiseTexture());
  const at = (scale: number) => {
    const s = n.sample(p.div(scale));
    return blur === undefined ? s : s.level(float(blur));
  };
  return at(COVER.scaleA).r.mul(0.66).add(at(COVER.scaleB).g.mul(0.36));
};

/**
 * Sunlight left after the cumulus deck (1 = clear). Traces toward the sun up to
 * the cloud base, then reads the same cover field the sprites are placed from.
 */
export const cloudShadow = Fn(([xz]: [Node<"vec2">]) => {
  const reach = float(CLOUD_BASE).add(cloudLift).sub(positionWorld.y).max(0);
  const elevSafe = max(sunDirection.y, 0.22);
  const p = xz
    .add(sunDirection.xz.div(elevSafe).mul(reach))
    .sub(cloudDrift);
  const low = float(COVER.low).sub(cloudCoverBias);
  const high = float(COVER.high).sub(cloudCoverBias.mul(0.85));
  const shade = smoothstep(low, max(high, low.add(0.06)), cloudField(p)).mul(0.68);
  const active = smoothstep(-0.02, 0.14, sunDirection.y).mul(cloudOvercast.mul(0.55).oneMinus());
  return shade.mul(active).oneMinus();
});
