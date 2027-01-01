import * as THREE from "three";
import type { Node } from "three/webgpu";
import { uniform, uniformArray } from "three/tsl";
import type { WaterParams, WaterWind } from "./types";

const G = 9.81;
/** The presets' amplitudes are meant for this wind (m/s). */
const REFERENCE_WIND = 8;
/** How fast the sea follows a change of wind or settings (1/s). */
const RESPONSE = 0.6;
/** Each wave is shorter than the one before it by about this much. */
const RATIO = 0.74;

/** Fixed irregularities, so that no two waves march in step. */
const jitter = (i: number, salt: number): number => {
  const s = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/**
 * The waves of one surface: a wind-driven sum of Gerstner waves that obey the
 * deep-water dispersion relation. The CPU owns their state and the shader draws
 * them, so `heightAt` agrees with what is on screen.
 *
 * Phases belong to a moving origin near the camera. That keeps them exact in 32
 * bits, and lets the wind turn without distant waves racing around the world.
 */
export class WaterSimulation {
  /** Direction x and z, wave number, amplitude. */
  readonly shape: THREE.Vector4[];
  /** Phase at the origin, horizontal amplitude. */
  readonly motion: THREE.Vector4[];
  readonly shapeNode: ReturnType<typeof uniformArray<"vec4">>;
  readonly motionNode: ReturnType<typeof uniformArray<"vec4">>;
  readonly origin = uniform(new THREE.Vector2());
  /** Amplitude after wind and settings, for the shader's colours (metres). */
  readonly amplitude = uniform(0);
  private direction = 0;
  private settled = false;

  constructor(readonly count: number) {
    this.shape = Array.from({ length: count }, () => new THREE.Vector4(1, 0, 1, 0));
    this.motion = Array.from({ length: count }, (_, i) => new THREE.Vector4(jitter(i, 1) * Math.PI * 2, 0, 0, 0));
    this.shapeNode = uniformArray<"vec4">(this.shape, "vec4");
    this.motionNode = uniformArray<"vec4">(this.motion, "vec4");
  }

  update(dt: number, p: WaterParams, wind: WaterWind, x: number, z: number): void {
    const ease = this.settled ? 1 - Math.exp(-RESPONSE * dt) : 1;
    this.settled = true;
    const towards = Math.atan2(wind.direction.y, wind.direction.x);
    this.direction += Math.atan2(Math.sin(towards - this.direction), Math.cos(towards - this.direction)) * ease;
    const force = 1 + p.windResponse * (wind.speed / REFERENCE_WIND - 1);
    const height = Math.max(0, p.amplitude * force);
    this.amplitude.value += (height - this.amplitude.value) * ease;

    // Longer waves carry most of the height.
    let sum = 0;
    for (let i = 0; i < this.count; i++) sum += RATIO ** (i * 1.15);
    const dx = x - this.origin.value.x, dz = z - this.origin.value.y;
    this.origin.value.set(x, z);
    for (let i = 0; i < this.count; i++) {
      const s = this.shape[i], m = this.motion[i];
      const length = Math.max(0.3, p.wavelength * RATIO ** i * (0.88 + jitter(i, 2) * 0.24));
      const k = (Math.PI * 2) / length;
      const angle = this.direction + (jitter(i, 3) * 2 - 1) * p.spread * (0.35 + (0.65 * i) / this.count);
      // The phase at the origin stays continuous while it, or the waves, change.
      m.x = (m.x + s.z * (s.x * dx + s.y * dz) - Math.sqrt(G * k) * p.speed * dt) % (Math.PI * 2);
      const a = (this.amplitude.value * 1.6 * RATIO ** (i * 1.15)) / sum;
      s.set(Math.cos(angle), Math.sin(angle), k, a);
      // Crests loop over themselves once the sum of k times this passes one.
      m.y = Math.min((p.steepness * 0.95) / (k * this.count), a * 1.4);
    }
  }

  /** Height of the surface above its mean level. */
  heightAt(x: number, z: number): number {
    let px = x - this.origin.value.x, pz = z - this.origin.value.y;
    const gx = px, gz = pz;
    let y = 0;
    // Waves also move water sideways: look for the point that ended up here.
    for (let pass = 0; pass < 3; pass++) {
      let ox = 0, oz = 0;
      y = 0;
      for (let i = 0; i < this.count; i++) {
        const s = this.shape[i], m = this.motion[i];
        const t = s.z * (s.x * px + s.y * pz) + m.x;
        ox += s.x * m.y * Math.cos(t);
        oz += s.y * m.y * Math.cos(t);
        y += s.w * Math.sin(t);
      }
      px = gx - ox;
      pz = gz - oz;
    }
    return y;
  }
}

/** A surface's parameters as uniforms. */
export class WaterUniforms {
  readonly ripple = uniform(0);
  readonly micro = uniform(0);
  readonly roughness = uniform(0);
  readonly absorption = uniform(new THREE.Vector3());
  readonly scatter = uniform(new THREE.Vector3());
  readonly refraction = uniform(0);
  readonly minDepth = uniform(0);
  readonly crestFoam = uniform(0);
  readonly shoreFoam = uniform(0);
  readonly shoreDepth = uniform(1);
  readonly caustics = uniform(0);
  /** Distance the current has carried the surface. */
  readonly drift = uniform(new THREE.Vector2());

  update(dt: number, p: WaterParams, wind: WaterWind): void {
    const breeze = 1 + p.windResponse * 0.5 * (wind.speed / REFERENCE_WIND - 1);
    this.ripple.value = p.ripple * Math.max(0.25, breeze);
    this.micro.value = p.micro * Math.max(0.25, breeze);
    this.roughness.value = p.roughness;
    this.absorption.value.fromArray(p.absorption);
    this.scatter.value.fromArray(p.scatter);
    this.refraction.value = p.refraction;
    this.minDepth.value = p.minDepth;
    this.crestFoam.value = p.crestFoam * THREE.MathUtils.clamp(wind.speed / REFERENCE_WIND - 0.3, 0, 1.6);
    this.shoreFoam.value = p.shoreFoam;
    this.shoreDepth.value = Math.max(0.01, p.shoreDepth);
    this.caustics.value = p.caustics;
    this.drift.value.x += p.flow[0] * dt;
    this.drift.value.y += p.flow[1] * dt;
  }
}

/** Blend two sets of parameters; `t` = 1 gives `b`. */
export function blendParams(a: WaterParams, b: WaterParams, t: number): WaterParams {
  const out: Record<string, number | number[]> = {};
  for (const key of Object.keys(a) as (keyof WaterParams)[]) {
    const from = a[key], to = b[key];
    out[key] = typeof from === "number"
      ? from + ((to as number) - from) * t
      : from.map((v, i) => v + ((to as readonly number[])[i] - v) * t);
  }
  return out as unknown as WaterParams;
}

export type Float = Node<"float">;
export type Vec2 = Node<"vec2">;
export type Vec3 = Node<"vec3">;
export type Vec4 = Node<"vec4">;
