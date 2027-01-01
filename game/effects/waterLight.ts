import type { Node } from "three/webgpu";
import {
  abs, cameraPosition, dot, float, Fn, max, mix, normalize, positionWorld, reflect, smoothstep, vec3, vec4,
} from "three/tsl";
import { cirrus, cloudField, cloudDrift, cloudLift, cloudShadow, skyRadiance, sunDirection } from "@/game/effects/atmosphere";
import { fresnelSchlick, sunGlint } from "@/game/water/WaterShaders";
import type { WaterSky } from "@/game/water";
import { CLOUD_BASE, SUN_INTENSITY } from "@/lib/constants";

/**
 * The light that the game's water mirrors. The prefiltered environment is far too
 * coarse for that, so water looks up the same sky, cirrus and cumulus deck that
 * stand above it. `game/water` adds the surroundings.
 */

/** Height inside the cloud deck that reflections meet (metres above its base). */
const DECK = 160;
/** Clouds fade out of reflections between these distances (metres). */
const CLOUD_NEAR = 4000;
const CLOUD_FAR = 15000;

/** Sky radiance with its clouds, seen from a point along a direction. */
export const skyAbove = Fn(([dirIn, from]: [Node<"vec3">, Node<"vec3">]) => {
  const dir = normalize(vec3(dirIn.x, max(dirIn.y, 0.02), dirIn.z)).toVar();
  const sky = mix(skyRadiance(dir), vec3(1, 1.02, 1.05), cirrus(dir)).toVar();
  const reach = float(CLOUD_BASE + DECK).add(cloudLift).sub(from.y).max(0).div(dir.y).toVar();
  const p = from.xz.add(dir.xz.mul(reach)).sub(cloudDrift);
  // Much softer than the clouds themselves: ripples smear them over the water.
  const cover = smoothstep(0.44, 0.84, cloudField(p, 3)).toVar();
  const cloud = mix(vec3(1.05, 1.04, 1.02), vec3(0.72, 0.77, 0.85), cover.mul(0.8));
  return mix(sky, cloud, cover.mul(smoothstep(CLOUD_FAR, CLOUD_NEAR, reach)).mul(0.7));
});

/** The game's sky and sun for `WaterSystem`. Its own functions are smooth enough for any roughness. */
export const gameSky: WaterSky = {
  radiance: (direction, from) => skyAbove(direction, from) as unknown as Node<"vec3">,
  sunDirection: sunDirection as unknown as Node<"vec3">,
  sunLight: () => vec3(1, 0.9, 0.72).mul(cloudShadow(positionWorld.xz)).mul(SUN_INTENSITY) as unknown as Node<"vec3">,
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
  const glint = sunGlint(normal, V as unknown as Node<"vec3">, gameSky.sunDirection, roughness).mul(gameSky.sunLight());
  return vec4(skyAbove(R, positionWorld).add(glint.div(fresnel)), fresnel);
});
