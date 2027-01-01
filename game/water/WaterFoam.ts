import { clamp, Fn, max, smoothstep, texture, vec2 } from "three/tsl";
import { noiseTexture } from "@/game/effects/noiseTexture";
import type { Float, Vec2, WaterUniforms } from "./WaterSimulation";

export interface FoamInput {
  at: Vec2;
  time: Float;
  dist: Float;
  /** Metres of water below the surface. */
  depth: Float;
  /** How far crests fold over, from `gerstnerSlope`. */
  squeeze: Float;
  /** Foam left by objects, 0..1. */
  stirred: Float;
  wind: Float;
}

/** Share of the surface that foam covers: broken crests, surf and wakes. */
export function foamMask(u: WaterUniforms, f: FoamInput): Float {
  return Fn(() => {
    const noise = texture(noiseTexture());
    const bubbles = noise.sample(f.at.div(9.1).add(vec2(f.time.mul(0.05), f.time.mul(-0.03)))).b.toVar();
    const streaks = noise.sample(f.at.div(vec2(31, 23)).add(f.time.mul(0.012))).g;
    const lace = bubbles.mul(0.6).add(streaks.mul(0.55)).toVar();

    // Crests: where the surface folds, torn into lace, and only in wind.
    const patches = noise.sample(f.at.div(410).add(f.time.mul(0.003))).r;
    const crest = smoothstep(0.34, 0.85, f.squeeze.add(patches.sub(0.5).mul(0.5)).add(f.wind.mul(0.008))).mul(u.crestFoam).mul(smoothstep(200, 1400, f.dist).mul(0.45).oneMinus());
    // Surf: runs up and back, in bands that follow the depth.
    const shallow = f.depth.div(u.shoreDepth).toVar();
    const swash = f.time.mul(0.55).add(streaks.mul(5)).sin().mul(0.18);
    const line = smoothstep(1, 0.05, shallow.add(swash));
    const surf = max(line.mul(0.95), smoothstep(0.35, 0, shallow.sub(1.9).add(swash.mul(2)).abs()).mul(0.5)).mul(u.shoreFoam);
    const amount = clamp(max(max(crest, surf), f.stirred), 0, 1).toVar();
    return smoothstep(amount.oneMinus(), amount.oneMinus().add(0.34), lace).mul(smoothstep(0.02, 0.2, amount)).mul(smoothstep(9000, 2500, f.dist));
  })() as unknown as Float;
}
