import {
  abs, clamp, cos, dot, exp, float, floor, Fn, fract, length, max, mix, normalize, pow, sin, smoothstep, texture, vec2, vec3, vec4,
} from "three/tsl";
import { noiseTexture } from "@/game/effects/noiseTexture";
import type { Float, Vec2, Vec3, Vec4, WaterSimulation } from "./WaterSimulation";

/**
 * Building blocks of the water shader. They are written in TSL because Three's
 * WebGPURenderer cannot run GLSL: TSL becomes WGSL on WebGPU and GLSL on WebGL2.
 */

/** Reflectance of water at normal incidence, from its refractive index of 1.333. */
export const F0 = ((1.333 - 1) / (1.333 + 1)) ** 2;

/** Waves shorter than a few samples would flicker: fade them out first. */
const resolved = (k: Float, spacing: Float) => smoothstep(2.4, 1.1, k.mul(spacing));

/** Gerstner displacement of a point; `spacing` is the distance between vertices. */
export function gerstnerOffset(sim: WaterSimulation, at: Vec2, spacing: Float, exposure: Float): Vec3 {
  return Fn(() => {
    const p = at.sub(sim.origin).toVar();
    const out = vec3(0).toVar();
    for (let i = 0; i < sim.count; i++) {
      const s = sim.shapeNode.element(i) as unknown as Vec4;
      const m = sim.motionNode.element(i) as unknown as Vec4;
      const t = s.z.mul(dot(s.xy, p)).add(m.x).toVar();
      const fade = resolved(s.z, spacing);
      const side = m.y.mul(cos(t)).mul(fade);
      out.addAssign(vec3(s.x.mul(side), s.w.mul(sin(t)).mul(fade), s.y.mul(side)));
    }
    return out.mul(exposure);
  })() as unknown as Vec3;
}

/**
 * Slope of the same waves (xy), how far the surface is squeezed together (z, 1 =
 * folding over) and its height (w). `spacing` is the size of a pixel on the water.
 */
export function gerstnerSlope(sim: WaterSimulation, at: Vec2, spacing: Float, exposure: Float): Vec4 {
  return Fn(() => {
    const p = at.sub(sim.origin).toVar();
    const out = vec4(0).toVar();
    for (let i = 0; i < sim.count; i++) {
      const s = sim.shapeNode.element(i) as unknown as Vec4;
      const m = sim.motionNode.element(i) as unknown as Vec4;
      const t = s.z.mul(dot(s.xy, p)).add(m.x).toVar();
      const fade = resolved(s.z, spacing).toVar();
      const steep = s.z.mul(s.w).mul(cos(t)).mul(fade);
      const wave = sin(t).mul(fade).toVar();
      out.addAssign(vec4(s.x.mul(steep), s.y.mul(steep), s.z.mul(m.y).mul(wave), s.w.mul(wave)));
    }
    // Squeezed crests are steeper than the sum of their parts.
    const tight = max(float(1).sub(out.z), 0.35);
    return vec4(out.xy.div(tight).mul(exposure), out.z.mul(exposure), out.w.mul(exposure));
  })() as unknown as Vec4;
}

/** One scrolling layer of procedural slopes, about -1..1. */
const layer = (p: Vec2, size: number, turn: number, move: Vec2): Vec2 => {
  const c = Math.cos(turn), s = Math.sin(turn);
  const q = vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)));
  return texture(noiseTexture()).sample(q.div(vec2(size * 1.35, size)).add(move.div(size))).rg.sub(0.5).mul(2) as unknown as Vec2;
};

/**
 * Ripples too small for geometry: independent layers from swell down to
 * capillary waves, each fading once it would be smaller than a pixel.
 */
export const rippleSlope = (p: Vec2, time: Float, dist: Float, ripple: Float, micro: Float, detail: boolean): Vec2 => {
  const t = (x: number, z: number) => vec2(time.mul(x), time.mul(z)) as unknown as Vec2;
  let sum = layer(p, 173, 0.5, t(0.6, 5)).mul(0.45)
    .add(layer(p, 57, -0.9, t(-1.1, 3.4)).mul(0.9).mul(smoothstep(6000, 300, dist)))
    .add(layer(p, 17, 0.2, t(0.9, 2.2)).mul(1.25).mul(smoothstep(1700, 80, dist)))
    .mul(ripple);
  sum = sum.add(layer(p, 5.3, 1.7, t(0.5, 1.4)).mul(smoothstep(480, 30, dist)).mul(micro));
  if (detail) sum = sum.add(layer(p, 1.35, -0.4, t(-0.25, 0.55)).mul(smoothstep(110, 8, dist)).mul(micro).mul(0.8));
  return sum as unknown as Vec2;
};

/** Rings of raindrops: one drop at a time per cell of two offset grids. */
export const rainSlope = Fn(([p, time, rain]: [Vec2, Float, Float]) => {
  const out = vec2(0).toVar();
  for (const [size, salt] of [[0.55, 0.0], [0.83, 0.37]] as const) {
    const q = p.div(size).add(salt);
    const cell = floor(q);
    const seed = fract(sin(dot(cell, vec2(127.1, 311.7))).mul(43758.5453)).toVar();
    const turn = time.mul(1.7).add(seed.mul(17)).toVar();
    const spot = fract(vec2(seed.mul(91.7), seed.mul(57.3)).add(floor(turn).mul(0.379))).mul(0.5).add(0.25);
    const d = fract(q).sub(spot).toVar();
    const r = length(d).toVar();
    const age = fract(turn).toVar();
    const ring = sin(r.sub(age.mul(0.5)).mul(60)).mul(smoothstep(0.07, 0, abs(r.sub(age.mul(0.45))))).mul(age.oneMinus());
    out.addAssign(d.div(max(r, 0.01)).mul(ring).mul(smoothstep(seed, seed.add(0.1), rain)));
  }
  return out.mul(0.5);
});

/**
 * Schlick's approximation, averaged over the slopes that roughness stands for
 * (Bruneton et al. 2010): a choppy sea mirrors less near the horizon.
 */
export const fresnelSchlick = Fn(([facing, roughness]: [Float, Float]) => {
  const sigma = roughness.mul(0.55).toVar();
  return pow(facing.oneMinus(), exp(sigma.mul(-2.69)).mul(5)).div(pow(sigma, 1.5).mul(22.7).add(1)).mul(1 - F0).add(F0);
});

/** Light left after `metres` of water, per channel. */
export const beerLambert = (absorption: Vec3, metres: Float): Vec3 => exp(absorption.mul(metres).negate()) as unknown as Vec3;

/** GGX highlight of the sun with Smith masking, for light of unit strength. */
export const sunGlint = Fn(([N, V, L, roughness]: [Vec3, Vec3, Vec3, Float]) => {
  const H = normalize(V.add(L)).toVar();
  const a = max(roughness, 0.035).pow(2).toVar();
  const a2 = a.mul(a).toVar();
  const nh = clamp(dot(N, H), 0, 1).toVar();
  const nl = clamp(dot(N, L), 0, 1).toVar();
  const nv = clamp(dot(N, V), 0.02, 1).toVar();
  const d = a2.div(nh.mul(nh).mul(a2.sub(1)).add(1).pow(2).mul(Math.PI));
  const masking = float(0.5).div(mix(nl.mul(nv).mul(2), nl.add(nv), a).max(0.001));
  const f = pow(clamp(dot(V, H), 0, 1).oneMinus(), 5).mul(1 - F0).add(F0);
  // A pixel cannot be brighter than the part of the sun's disc it mirrors.
  return d.mul(masking).mul(f).mul(nl).min(6);
});

/**
 * Light focused on the bed by the waves above it, 0 = average. The zero lines of
 * sin x + sin y form a net of closed cells; bending its coordinates twice makes the
 * net swim like caustics, and a second, finer net breaks up the repetition.
 */
export const causticLight = Fn(([at, time]: [Vec2, Float]) => {
  const net = (size: number, turn: number, speed: number): Float => {
    const c = Math.cos(turn) / size, s = Math.sin(turn) / size;
    const t = time.mul(speed);
    const q = vec2(at.x.mul(c).sub(at.y.mul(s)), at.x.mul(s).add(at.y.mul(c))).toVar();
    q.addAssign(vec2(sin(q.y.mul(0.83).add(t)), cos(q.x.mul(0.71).sub(t.mul(0.8)))).mul(0.95));
    q.addAssign(vec2(sin(q.y.mul(1.9).sub(t.mul(1.3))), cos(q.x.mul(2.2).add(t.mul(1.1)))).mul(0.42));
    const off = abs(sin(q.x).add(sin(q.y)));
    // Thin bright lines with a soft glow on both sides.
    return exp(off.mul(-9)).add(exp(off.mul(-2.6)).mul(0.35)) as unknown as Float;
  };
  return net(0.62, 0.4, 0.9).mul(0.75).add(net(0.39, 1.7, 1.2).mul(0.5)).sub(0.32).mul(1.3);
});

/** A direction kept above the horizon, for looking up the sky. */
export const upward = (d: Vec3): Vec3 => normalize(vec3(d.x, max(d.y, 0.02), d.z)) as unknown as Vec3;
