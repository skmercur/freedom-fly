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
} from "@/lib/constants";

/**
 * Shared atmosphere. The sky dome, the haze on every surface and the reflection
 * environment all evaluate the same `skyRadiance`, so distant ridges dissolve
 * into exactly the sky behind them and no horizon seam is possible.
 */
export const sunDirection = uniform(new Vector3(...SUN_DIRECTION));
/** Accumulated wind drift of the cloud deck (metres), set by <Clouds>. */
export const cloudDrift = uniform(new Vector2());
/** The cloud deck rises with the land it drifts over (metres). */
export const cloudLift = uniform(0);
/** Surface wind (x, z) in m/s, smoothed: bends trees and roughens water. */
export const groundWind = uniform(new Vector2());

/** Clear-sky radiance along a world direction (linear, without the disc). */
export const skyRadiance = Fn(([dirIn]: [Node<"vec3">]) => {
  const dir = normalize(dirIn);
  const up = clamp(dir.y, 0, 1);
  const cosSun = dot(dir, sunDirection);
  const toward = clamp(cosSun.mul(0.5).add(0.5), 0, 1);

  const zenith = vec3(0.045, 0.145, 0.42);
  const mid = vec3(0.16, 0.36, 0.74);
  const horizon = vec3(0.56, 0.7, 0.86);
  const base = mix(mid, zenith, smoothstep(0.12, 0.85, up));
  const low = exp(up.mul(-7.5));
  const sky = mix(base, horizon, low);

  // Forward scattering: the horizon warms and brightens toward the sun.
  const warm = vec3(1.0, 0.8, 0.56);
  const glow = pow(toward, 9).mul(low.mul(0.55).add(0.1));
  const aureole = pow(max(cosSun, 0), 220).mul(0.55);
  return sky
    .mul(toward.mul(0.35).add(0.78))
    .add(warm.mul(glow.add(aureole)));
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
    .mul(0.5);
});

/** Haze applied after lighting: per-channel extinction plus sky in-scatter. */
export const applyHaze = Fn(([color]: [Node<"vec3">]) => {
  const ray = positionWorld.sub(cameraPosition).toVar();
  const dist = ray.length().toVar();
  const dir = ray.div(max(dist, 0.001)).toVar();

  // Optical depth through an exponential atmosphere, integrated along the ray.
  const H = float(HAZE_SCALE_HEIGHT);
  const ya = exp(cameraPosition.y.div(H).negate());
  const k = dir.y.mul(dist).div(H);
  const safeK = k.abs().lessThan(0.001).select(float(0.001), k);
  const tau = ya
    .mul(exp(safeK.negate()).oneMinus().div(safeK))
    .mul(dist)
    .div(HAZE_DISTANCE)
    .toVar();

  // Blue light scatters out first: near ridges go cool before they go pale.
  const ext = exp(tau.mul(vec3(-0.62, -0.95, -1.55)));
  const view = vec3(dir.x, max(dir.y, 0.015), dir.z);
  const inscatter = skyRadiance(view).mul(
    mix(vec3(0.72, 0.88, 1.04), vec3(1), clamp(tau.mul(0.8), 0, 1)),
  );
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
  const t = Math.min(1, Math.max(0, (n - COVER.low) / (COVER.high - COVER.low)));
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
  const p = xz
    .add(sunDirection.xz.div(sunDirection.y).mul(reach))
    .sub(cloudDrift);
  return smoothstep(COVER.low, COVER.high, cloudField(p)).mul(0.68).oneMinus();
});
