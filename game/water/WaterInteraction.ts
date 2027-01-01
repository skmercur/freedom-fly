import * as THREE from "three";
import { MeshBasicNodeMaterial, QuadMesh, RenderTarget, type Renderer } from "three/webgpu";
import { clamp, exp, float, Fn, length, max, smoothstep, texture, uniform, uniformArray, uv, vec2, vec4 } from "three/tsl";
import type { Vec2, Vec4 } from "./WaterSimulation";
import type { WaterRipple, WaterWake } from "./types";

/** Width of the simulated square around the focus (metres). */
const SIZE = 160;
const STEP = 1 / 60;
const MAX_STEPS = 2;
/** Disturbances taken in per step; more wait for the next one. */
const MAX_DROPS = 16;
const MAX_WAITING = 128;
/** The square moves along in jumps of this many texels. */
const SNAP = 8;
/** Waves have died down this long after the last disturbance (seconds). */
const REST = 14;

/**
 * Waves made by things that touch the water: a height field on the graphics
 * card that solves the wave equation on a square around the focus.
 * R height, G height one step ago, B foam.
 */
export class WaterInteraction {
  private readonly targets: [RenderTarget, RenderTarget];
  private readonly previous;
  private readonly current;
  /** North-west corner in the world. */
  private readonly corner = uniform(new THREE.Vector2(1e7, 1e7));
  /** Movement of the square since the last step, as texture coordinates. */
  private readonly moved = uniform(new THREE.Vector2());
  private readonly active = uniform(0);
  private readonly drops = Array.from({ length: MAX_DROPS }, () => new THREE.Vector4());
  private readonly foams = Array.from({ length: MAX_DROPS }, () => new THREE.Vector4());
  private readonly count = uniform(0);
  private readonly quad: QuadMesh;
  private readonly waiting: { x: number; z: number; radius: number; strength: number; foam: number }[] = [];
  private time = 0;
  private idle = REST;
  private wake = 0;
  private cleared = false;

  constructor(private readonly pixels: number) {
    const make = () => new RenderTarget(pixels, pixels, {
      type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter,
    });
    this.targets = [make(), make()];
    this.previous = texture(this.targets[0].texture);
    this.current = texture(this.targets[0].texture);

    const drops = uniformArray<"vec4">(this.drops, "vec4");
    const foams = uniformArray<"vec4">(this.foams, "vec4");
    const mat = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
    const texel = 1 / pixels;
    // 7 m/s: short gravity waves. Stable while c * dt is below 0.7 texels.
    const courant = Math.min(0.45, ((7 * STEP) / (SIZE / pixels)) ** 2);
    mat.fragmentNode = Fn(() => {
      const here = uv();
      const at = here.add(this.moved).toVar();
      const inside = smoothstep(0, 0.04, at.x).mul(smoothstep(1, 0.96, at.x)).mul(smoothstep(0, 0.04, at.y)).mul(smoothstep(1, 0.96, at.y));
      const s = this.previous.sample(at).toVar();
      const around = this.previous.sample(at.add(vec2(texel, 0))).r.add(this.previous.sample(at.sub(vec2(texel, 0))).r)
        .add(this.previous.sample(at.add(vec2(0, texel))).r).add(this.previous.sample(at.sub(vec2(0, texel))).r);
      const h = s.r.mul(2).sub(s.g).add(around.sub(s.r.mul(4)).mul(courant)).mul(0.992).toVar();
      const foam = s.b.mul(0.992).toVar();
      const metres = here.mul(SIZE).toVar();
      for (let i = 0; i < MAX_DROPS; i++) {
        const d = drops.element(i) as unknown as Vec4;
        const r = length(metres.sub(d.xy)).div(max(d.z, 0.01)).toVar();
        const used = smoothstep(float(i).add(0.4), float(i).add(0.6), this.count);
        // A dent with a raised rim: no water appears or vanishes.
        h.addAssign(exp(r.mul(r).negate()).mul(r.mul(r).oneMinus()).mul(d.w).mul(used));
        foam.assign(max(foam, smoothstep(1.3, 0.3, r).mul((foams.element(i) as unknown as Vec4).x).mul(used)));
      }
      return vec4(clamp(h, -3, 3).mul(inside), s.r.mul(inside), foam.mul(inside), 1);
    })();
    this.quad = new QuadMesh(mat);
  }

  add({ position, strength, radius, foam = 0 }: WaterRipple): void {
    if (this.waiting.length >= MAX_WAITING) this.waiting.shift();
    this.waiting.push({ x: position.x, z: position.z, radius: Math.max(radius, (SIZE / this.pixels) * 1.5), strength, foam });
    this.idle = 0;
  }

  /** Call every frame while a hull moves: bow waves, and a foaming trail. */
  addWake({ position, heading, speed, width, length: hull }: WaterWake, dt: number): void {
    this.wake += Math.abs(speed) * dt;
    const spacing = Math.max(width * 0.3, 0.5);
    if (this.wake < spacing) return;
    this.wake %= spacing;
    const fx = -Math.sin(heading), fz = -Math.cos(heading);
    const push = Math.min(1, Math.abs(speed) / 8);
    const at = (along: number, side: number, strength: number, radius: number, foam: number) => {
      _p.set(position.x + fx * along - fz * side, 0, position.z + fz * along + fx * side);
      this.add({ position: _p, strength, radius, foam });
    };
    at(hull, 0, 0.16 * push, width * 0.45, 0.35 * push);
    for (const side of [-1, 1]) at(hull * 0.75, side * width * 0.55, 0.12 * push, width * 0.35, 0.5 * push);
    at(0, 0, -0.14 * push, width * 0.55, 0.95 * push);
  }

  /** Slope (xy), foam (z) and height (w) at a place. */
  sample(at: Vec2): Vec4 {
    return Fn(() => {
      const u = at.sub(this.corner).div(SIZE).toVar();
      const e = 1 / this.pixels;
      const metres = (SIZE / this.pixels) * 2;
      const d = u.sub(0.5).abs();
      const fade = smoothstep(0.49, 0.42, max(d.x, d.y)).mul(this.active);
      const get = (x: number, y: number) => this.current.sample(u.add(vec2(x * e, y * e))).r;
      const c = this.current.sample(u).toVar();
      return vec4(get(1, 0).sub(get(-1, 0)).div(metres), get(0, 1).sub(get(0, -1)).div(metres), c.b, c.r).mul(fade);
    })() as unknown as Vec4;
  }

  update(renderer: Renderer, dt: number, focus: THREE.Vector3): void {
    this.idle += dt;
    this.active.value = Math.min(1, Math.max(0, (REST - this.idle) / 3));
    if (this.idle >= REST) {
      // Nothing moves: no work, and a clean start next time.
      this.cleared = false;
      this.corner.value.set(1e7, 1e7);
      return;
    }
    this.time = Math.min(this.time + dt, STEP * MAX_STEPS);
    while (this.time >= STEP) {
      this.time -= STEP;
      this.step(renderer, focus);
    }
  }

  private step(renderer: Renderer, focus: THREE.Vector3): void {
    const jump = (SIZE / this.pixels) * SNAP;
    const x = Math.round(focus.x / jump) * jump - SIZE / 2, z = Math.round(focus.z / jump) * jump - SIZE / 2;
    const c = this.corner.value;
    const before = renderer.getRenderTarget();
    const [from, to] = this.targets;
    if (!this.cleared || Math.abs(x - c.x) > SIZE || Math.abs(z - c.y) > SIZE) {
      renderer.getClearColor(_clear as never);
      const alpha = renderer.getClearAlpha();
      renderer.setClearColor(_black, 0);
      renderer.setRenderTarget(from);
      renderer.clear();
      renderer.setClearColor(_clear, alpha);
      this.cleared = true;
      this.moved.value.set(0, 0);
    } else this.moved.value.set((x - c.x) / SIZE, (z - c.y) / SIZE);
    c.set(x, z);

    const n = Math.min(MAX_DROPS, this.waiting.length);
    for (let i = 0; i < n; i++) {
      const d = this.waiting[i];
      this.drops[i].set(d.x - x, d.z - z, d.radius, d.strength);
      this.foams[i].x = d.foam;
    }
    this.waiting.splice(0, n);
    this.count.value = n;

    this.previous.value = from.texture;
    renderer.setRenderTarget(to);
    this.quad.render(renderer);
    renderer.setRenderTarget(before);
    this.current.value = to.texture;
    this.targets[0] = to;
    this.targets[1] = from;
  }

  dispose(): void {
    for (const t of this.targets) {
      // Sampled before its first step, a texture is not yet counted as the target's own.
      t.texture.dispose();
      t.dispose();
    }
    (this.quad.material as THREE.Material).dispose();
  }
}

const _p = new THREE.Vector3();
const _clear = new THREE.Color();
const _black = new THREE.Color(0, 0, 0);
