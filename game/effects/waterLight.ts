import type { Node } from "three/webgpu";
import {
  abs,
  cameraPosition,
  dot,
  float,
  Fn,
  max,
  mix,
  normalize,
  positionWorld,
  reflect,
  smoothstep,
  vec3,
  vec4,
} from "three/tsl";
import {
  aircraftBeamFactor,
  cirrus,
  cloudCoverBias,
  cloudDrift,
  cloudField,
  cloudLift,
  cloudOvercast,
  cloudShadow,
  glintDirection,
  lightningFlash,
  moonColor,
  moonIntensity,
  nightFactor,
  skyHorizon,
  skyRadiance,
  sunColor,
  sunIntensity,
} from "@/game/effects/atmosphere";
import { fresnelSchlick, sunGlint } from "@/game/water/WaterShaders";
import type { WaterSky } from "@/game/water";
import { CLOUD_BASE, SUN_INTENSITY } from "@/lib/constants";

/**
 * The light that the game's water mirrors. The prefiltered environment is far too
 * coarse for that, so water looks up the same live sky, cirrus and cumulus deck
 * that stand above it — accurately calibrated for dark moonlit nights, storms,
 * golden sunsets, and clear midday.
 */

/** Height inside the cloud deck that reflections meet (metres above its base). */
const DECK = 160;
/** Clouds fade out of reflections between these distances (metres). */
const CLOUD_NEAR = 4000;
const CLOUD_FAR = 15000;

/** Sky radiance with its physically-calibrated clouds, seen from a point along a direction. */
export const skyAbove = Fn(([dirIn, from]: [Node<"vec3">, Node<"vec3">]) => {
  const dir = normalize(vec3(dirIn.x, max(dirIn.y, 0.02), dirIn.z)).toVar();
  const baseSky = skyRadiance(dir).toVar();

  // Calibrate reflected cirrus to physical radiance (very faint dark-silver at night).
  const cirrusDay = mix(skyHorizon.mul(1.15), sunColor.mul(1.06), 0.55);
  const cirrusNight = moonColor.mul(moonIntensity.mul(0.055).add(0.004));
  const cirrusCol = mix(cirrusDay, cirrusNight, nightFactor);
  const sky = mix(baseSky, cirrusCol, cirrus(dir)).toVar();

  const reach = float(CLOUD_BASE + DECK).add(cloudLift).sub(from.y).max(0).div(dir.y).toVar();
  const p = from.xz.add(dir.xz.mul(reach)).sub(cloudDrift);
  // Much softer than the clouds themselves: ripples smear them over the water.
  const low = float(0.44).sub(cloudCoverBias);
  const high = float(0.84).sub(cloudCoverBias.mul(0.85));
  const cover = smoothstep(low, max(high, low.add(0.08)), cloudField(p, 3)).toVar();

  // Day clouds reflect sunlit sky; night clouds stay moody dark slate silhouettes
  // with subtle moonlit rims + brief storm lightning flashes.
  const sunFrac = sunIntensity.div(SUN_INTENSITY);
  const dayCloud = skyHorizon.mul(1.05).add(sunColor.mul(sunFrac).mul(0.5));
  const nightCloud = skyHorizon.mul(0.75).add(moonColor.mul(moonIntensity).mul(0.045));
  const cloudBright = mix(dayCloud, nightCloud, nightFactor)
    .mul(mix(1.0, 0.48, cloudOvercast))
    .add(vec3(0.45, 0.56, 0.78).mul(lightningFlash).mul(0.35));
  const cloudShade = cloudBright.mul(vec3(0.62, 0.68, 0.76));
  const cloud = mix(cloudBright, cloudShade, cover.mul(0.8));

  // Water reflects aircraft landing beam when flying low over the river or bay at night.
  const beamGlint = vec3(1.0, 0.9, 0.72).mul(aircraftBeamFactor(from)).mul(0.42);
  return mix(sky, cloud, cover.mul(smoothstep(CLOUD_FAR, CLOUD_NEAR, reach)).mul(0.7)).add(beamGlint);
});

/** The game's sky, sun and moon for `WaterSystem`. */
export const gameSky: WaterSky = {
  radiance: (direction, from) => skyAbove(direction, from) as unknown as Node<"vec3">,
  sunDirection: glintDirection as unknown as Node<"vec3">,
  sunLight: () =>
    sunColor
      .mul(sunIntensity)
      // Subtle physical moonlight shimmer on water (restrained so it never blows out).
      .add(moonColor.mul(moonIntensity).mul(0.68))
      .mul(cloudShadow(positionWorld.xz)) as unknown as Node<"vec3">,
};

/**
 * Light mirrored to the camera (rgb) and how much of it the surface reflects (a),
 * for water that is part of the terrain's own ground texture.
 */
export const lakeReflection = Fn(([normal, roughness]: [Node<"vec3">, Node<"float">]) => {
  const V = normalize(cameraPosition.sub(positionWorld)).toVar();
  const R = reflect(V.negate(), normal).toVar();
  R.y.assign(abs(R.y));
  const fresnel = fresnelSchlick(max(dot(normal, V), 0.015), roughness).toVar();
  const glint = sunGlint(normal, V as unknown as Node<"vec3">, gameSky.sunDirection, roughness).mul(
    gameSky.sunLight(),
  );
  return vec4(skyAbove(R, positionWorld).add(glint.div(fresnel)), fresnel);
});
