import type { Renderer } from "three/webgpu";
import { float, Fn, fract, log2, mix, smoothstep, vec3 } from "three/tsl";
import type { Float, Vec3 } from "./WaterSimulation";
import type { WaterDebugMode } from "./types";

export const WATER_DEBUG_MODES: readonly WaterDebugMode[] = [
  "off", "normals", "displacement", "fresnel", "reflection", "refraction", "depth-buffer", "foam", "water-depth",
];

interface DebugInput {
  normal: Vec3;
  displacement: Vec3;
  fresnel: Float;
  reflection: Vec3;
  refraction: Vec3;
  /** Distance of the scene behind the water (metres). */
  buffer: Float;
  foam: Float;
  depth: Float;
  amplitude: Float;
}

/** One intermediate result of the water shader as a picture. */
export function debugColour(mode: WaterDebugMode, d: DebugInput): Vec3 {
  return Fn(() => {
    switch (mode) {
      case "normals": return vec3(d.normal.x.mul(2), d.normal.y, d.normal.z.mul(2)).mul(0.5).add(0.5);
      // Blue troughs, red crests, green for sideways motion.
      case "displacement": {
        const h = d.displacement.y.div(d.amplitude.max(0.01)).mul(0.5).add(0.5);
        return vec3(h, d.displacement.xz.length().div(d.amplitude.max(0.01)).mul(0.5), h.oneMinus());
      }
      case "fresnel": return vec3(d.fresnel);
      case "reflection": return d.reflection;
      case "refraction": return d.refraction;
      // Bands at every doubling of the distance.
      case "depth-buffer": return vec3(fract(log2(d.buffer.max(0.1)))).mul(vec3(0.5, 0.8, 1));
      case "foam": return vec3(d.foam);
      case "water-depth": return mix(
        mix(vec3(0.95, 0.85, 0.45), vec3(0.1, 0.7, 0.6), smoothstep(0, 2, d.depth)),
        vec3(0.02, 0.05, 0.35), smoothstep(2, 15, d.depth),
      );
      default: return vec3(float(0));
    }
  })() as unknown as Vec3;
}

export interface WaterStats {
  surfaces: number;
  drawCalls: number;
  triangles: number;
  /** Time `WaterSystem.update` took on the CPU, smoothed (milliseconds). */
  updateMs: number;
  frameMs: number;
  textures: number;
  geometries: number;
}

/** Running averages for `WaterSystem.stats`. */
export class WaterMeter {
  private update = 0;
  private frame = 0;

  measure(updateMs: number, frameMs: number): void {
    this.update += (updateMs - this.update) * 0.05;
    this.frame += (frameMs - this.frame) * 0.05;
  }
  read(renderer: Renderer, surfaces: number): WaterStats {
    const { render, memory } = renderer.info;
    return {
      surfaces, updateMs: this.update, frameMs: this.frame,
      drawCalls: render.drawCalls, triangles: render.triangles, textures: memory.textures, geometries: memory.geometries,
    };
  }
}
