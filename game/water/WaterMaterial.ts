import { MeshPhysicalNodeMaterial, type Node } from "three/webgpu";
import {
  attribute, cameraPosition, cameraViewMatrix, clamp, dFdx, dFdy, dot, float, Fn, max, mix, normalize, positionLocal, positionView, positionWorld, pow,
  reflect, screenUV, smoothstep, varying, vec3, vec4, modelWorldMatrix,
} from "three/tsl";
import { debugColour } from "./WaterDebug";
import { foamMask } from "./WaterFoam";
import type { WaterInteraction } from "./WaterInteraction";
import { screenReflection, type PlanarReflection } from "./WaterReflection";
import { bedPoint, refracted, sceneColour, sceneDistance } from "./WaterRefraction";
import {
  beerLambert, causticLight, fresnelSchlick, gerstnerOffset, gerstnerSlope, rainSlope, rippleSlope, sunGlint,
} from "./WaterShaders";
import type { Float, Vec2, Vec3, WaterSimulation, WaterUniforms } from "./WaterSimulation";
import type { WaterDebugMode, WaterQuality, WaterSky, WaterSurfaceOptions } from "./types";

/** Past this distance depth comes from `depth` alone: the depth buffer gets too coarse (metres). */
const SEE_THROUGH = 2600;
/** Used where neither the scene nor the options tell how deep the water is (metres). */
const ASSUMED_DEPTH = 5;
const FOAM = vec3(0.8, 0.84, 0.86);

export interface WaterContext {
  quality: WaterQuality;
  sky: WaterSky;
  time: Float;
  rain: Float;
  wind: Float;
  planar: PlanarReflection | null;
  interaction: WaterInteraction | null;
}

/**
 * Water as light sees it. Of the light that arrives, Fresnel sends a part back:
 * sky, surroundings and sun. The rest goes in: water absorbs it along the way
 * (Beer-Lambert), scatters some back in its own colour, and the bed shows through.
 *
 * With refraction the surface is opaque and carries the bed's picture itself, so
 * nothing depends on the order of transparent objects. Without, it blends.
 */
export function createWaterMaterial(
  ctx: WaterContext, sim: WaterSimulation, u: WaterUniforms, o: WaterSurfaceOptions, debug: WaterDebugMode,
): MeshPhysicalNodeMaterial {
  const { quality: q, time } = ctx;
  const mat = new MeshPhysicalNodeMaterial({ transparent: true, metalness: 0, ior: 1.333 });

  // --- Vertices: Gerstner waves ------------------------------------------------
  const base = o.lift ?? positionLocal;
  const spot = modelWorldMatrix.mul(vec4(base, 1)).xz;
  const rest = varying(spot) as unknown as Vec2;
  const exposure = (o.exposure?.(spot as unknown as Vec2) ?? float(1)) as Float;
  const calm = varying(exposure) as unknown as Float;
  const offset = gerstnerOffset(sim, spot as unknown as Vec2, attribute<"float">("aSpacing", "float"), exposure).toVar();
  mat.positionNode = base.add(offset);
  const raised = varying(offset) as unknown as Vec3;

  // --- Surface -----------------------------------------------------------------
  const wp = positionWorld;
  const dist = wp.distance(cameraPosition).toVar();
  const pixel = max(dFdx(rest).length(), dFdy(rest).length()).toVar();
  const waves = gerstnerSlope(sim, rest, pixel as unknown as Float, calm).toVar();
  const drifting = (o.course ?? rest).sub(u.drift) as unknown as Vec2;
  const small = rippleSlope(drifting, time, dist, u.ripple, u.micro, q.detail);
  const touched = (ctx.interaction ? ctx.interaction.sample(rest) : vec4(0)).toVar();
  const normal = Fn(() => {
    const slope = waves.xy.add(small.mul(calm.mul(0.6).add(0.4))).add(touched.xy).toVar();
    if (q.detail) slope.addAssign(rainSlope(rest, time, ctx.rain).mul(smoothstep(90, 15, dist)));
    return normalize(vec3(slope.x.negate(), 1, slope.y.negate()));
  })().toVar() as unknown as Vec3;
  const V = normalize(cameraPosition.sub(wp)).toVar() as unknown as Vec3;
  const facing = max(dot(normal, V), 0.015).toVar() as unknown as Float;
  // Waves that are too small to see widen the highlights instead.
  const roughness = clamp(u.roughness.add(smoothstep(80, 5000, dist).mul(0.22)).add(ctx.rain.mul(0.12)), 0.03, 0.6).toVar() as unknown as Float;
  const fresnel = fresnelSchlick(facing, roughness).toVar() as unknown as Float;

  const sun = ctx.sky.sunLight();
  // Caustics and wave-crest sunlight scatter scale down cleanly when direct sun fades at night.
  const sunLevel = clamp(sun.dot(vec3(0.3, 0.5, 0.2)).div(1.2), 0, 1).toVar();

  // --- What lies below ---------------------------------------------------------
  const hint = max(o.depth?.(rest) ?? float(q.refraction ? 0 : ASSUMED_DEPTH), u.minDepth);
  const view = q.refraction ? refracted(normal, u.refraction) : null;
  const far = smoothstep(SEE_THROUGH * 0.5, SEE_THROUGH, dist);
  // Metres of water the eye looks through, and below the surface.
  const through = view ? max(view.z, hint.div(max(V.y, 0.12))).toVar() : hint.div(max(V.y, 0.25)).toVar();
  const depth = (view ? max(view.z.mul(V.y), hint) : hint).toVar() as unknown as Float;
  // Light came down through the water before it travels up to the eye.
  const left = beerLambert(u.absorption as unknown as Vec3, through.add(depth) as unknown as Float).toVar();
  const bed = Fn(() => {
    if (!view) return vec3(0);
    const below = bedPoint(view.z as unknown as Float);
    const light = causticLight(below.xz as unknown as Vec2, time).mul(u.caustics).mul(sunLevel)
      .mul(smoothstep(0.1, 1, depth)).mul(smoothstep(14, 3, depth)).mul(smoothstep(350, 60, dist));
    return sceneColour(view.xy as unknown as Vec2).mul(light.add(1)).mul(left);
  })().toVar();

  // Surf runs up a beach, not up a wall: across the front of a post or quay the scene
  // keeps its distance while the water in front of it comes closer.
  const wall = Fn(() => {
    if (!view) return float(0);
    const scene = sceneDistance(screenUV as unknown as Vec2).toVar(), here = positionView.z.negate();
    const ratio = dFdx(scene).abs().add(dFdy(scene).abs()).div(max(dFdx(here).abs().add(dFdy(here).abs()), 0.0001));
    return smoothstep(0.55, 0.2, ratio);
  })().toVar();
  const foam = foamMask(u, {
    at: drifting, time, dist: dist as unknown as Float,
    // Along a shore that only `depth` knows, foam must not wait for the depth buffer.
    depth: (view ? mix(view.w.mul(V.y).max(u.minDepth).add(wall.mul(u.shoreDepth).mul(2)), hint, far) : hint) as unknown as Float,
    squeeze: waves.z as unknown as Float, stirred: touched.z as unknown as Float, wind: ctx.wind,
  }).toVar() as unknown as Float;

  // --- What lies above ---------------------------------------------------------
  const reflection = Fn(() => {
    const R = reflect(V.negate(), normal).toVar();
    R.y.assign(R.y.abs().max(0.004));
    const light = ctx.sky.radiance(R, wp, roughness).toVar();
    if (q.reflection === "screen") {
      const found = screenReflection(normalize(R), q.steps).toVar();
      light.assign(mix(light, found.rgb, found.a));
    } else if (q.reflection === "planar" && ctx.planar) {
      const found = ctx.planar.sample(normal).toVar();
      light.assign(light.mul(found.a.oneMinus()).add(found.rgb));
    }
    return light;
  })().toVar() as unknown as Vec3;
  const glint = sunGlint(normal, V, ctx.sky.sunDirection, roughness).mul(sun);

  // --- Together ----------------------------------------------------------------
  const clear = foam.oneMinus().toVar();
  const enters = fresnel.mul(clear).oneMinus().toVar();
  // Thin crests in front of the sun let its light through (fades cleanly at night).
  const glow = pow(clamp(dot(V, ctx.sky.sunDirection.negate()), 0, 1), 3)
    .mul(smoothstep(0, 1.5, waves.w)).mul(u.scatter).mul(sun).mul(sunLevel).mul(0.35);
  // Foam keeps natural contrast at night instead of glowing bright white.
  const foamCol = FOAM.mul(mix(float(0.32), float(1), sunLevel));
  const body = mix(u.scatter.mul(left.oneMinus()), foamCol, foam).toVar();
  const shine = reflection.mul(fresnel).add(glint).mul(clear).toVar();
  const coverage = o.coverage?.(rest) ?? float(1);

  if (view) {
    mat.colorNode = vec4(body.mul(enters), 1);
    mat.emissiveNode = bed.mul(enters).mul(clear).add(shine).add(glow.mul(clear)) as unknown as Node<"vec3">;
    mat.opacityNode = coverage;
  } else {
    // Blending scales everything by the opacity; reflected light must arrive in full.
    const hidden = max(left.dot(vec3(1 / 3)).oneMinus(), foam);
    const alpha = max(hidden.oneMinus().mul(enters).oneMinus(), 0.02).toVar();
    mat.colorNode = vec4(mix(u.scatter, FOAM, foam).mul(hidden).mul(enters).div(alpha), 1);
    mat.emissiveNode = shine.add(glow.mul(clear)).div(alpha) as unknown as Node<"vec3">;
    mat.opacityNode = alpha.mul(coverage);
  }
  mat.alphaTest = 0.01;
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz);
  mat.roughnessNode = float(0.9);
  // Highlights come from `sunGlint` and `reflection` instead of the built-in ones.
  mat.specularIntensityNode = float(0);
  const shadow = o.shadow;
  if (shadow) mat.receivedShadowNode = Fn(([light]: [Node<"float">]) => shadow(light)) as unknown as typeof mat.receivedShadowNode;

  if (debug !== "off") {
    mat.fragmentNode = vec4(debugColour(debug, {
      normal, displacement: raised, fresnel, reflection, foam, depth,
      refraction: (view ? sceneColour(view.xy as unknown as Vec2) : vec3(0)) as unknown as Vec3,
      buffer: (view ? sceneDistance(screenUV as unknown as Vec2) : positionView.z.negate()) as unknown as Float,
      amplitude: sim.amplitude as unknown as Float,
    }), 1);
  }
  return mat;
}

