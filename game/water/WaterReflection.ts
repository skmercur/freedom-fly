import * as THREE from "three";
import { RenderTarget, type Renderer } from "three/webgpu";
import {
  Break, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, float, Fn, fract, If, Loop, max, mix, positionView, positionWorld, pow, screenCoordinate, screenUV,
  sin, smoothstep, texture, uniform, vec2, vec3, vec4, dot,
} from "three/tsl";
import { sceneColour, sceneDistance } from "./WaterRefraction";
import type { Float, Vec2, Vec3, Vec4 } from "./WaterSimulation";

/** Farthest point a screen-space reflection looks at (metres). */
const SSR_REACH = 14000;
/** First step, as a share of the distance to the water. */
const SSR_START = 0.012;

/**
 * Screen-space reflection: follow the mirrored ray through the depth of the
 * scene, in steps that grow with distance, and close in on the first hit.
 * Returns the colour found and how far to trust it.
 */
export function screenReflection(direction: Vec3, steps: number): Vec4 {
  return Fn(() => {
    const from = positionView.toVar();
    const ray = cameraViewMatrix.mul(vec4(direction, 0)).xyz.toVar();
    const first = max(from.z.negate().mul(SSR_START), 0.25).toVar();
    const growth = pow(float(SSR_REACH).div(first), 1 / steps).toVar();
    // Starting points differ from pixel to pixel: noise instead of bands.
    const dither = fract(sin(dot(screenCoordinate.xy, vec2(12.9898, 78.233))).mul(43758.5453));
    const t = first.mul(mix(float(1), growth, dither)).toVar();
    const before = float(0).toVar();
    const hit = float(0).toVar();
    const at = vec2(0).toVar();

    const project = (d: Float): Vec2 => {
      const clip = cameraProjectionMatrix.mul(vec4(from.add(ray.mul(d)), 1)).toVar();
      const ndc = clip.xy.div(max(clip.w, 0.001));
      // Past the sides, the last column stands in: closer to the truth than open sky.
      return vec2(ndc.x.mul(0.5).add(0.5).clamp(0.002, 0.998), ndc.y.mul(-0.5).add(0.5)) as unknown as Vec2;
    };
    /** Metres the ray has passed behind what is on screen. */
    const behind = (d: Float): Float => from.z.add(ray.z.mul(d)).negate().sub(sceneDistance(at)) as unknown as Float;

    Loop(steps, () => {
      at.assign(project(t));
      If(at.y.lessThan(0).or(at.y.greaterThan(1)).or(from.z.add(ray.z.mul(t)).greaterThan(-0.5)), () => {
        Break();
      });
      const gap = behind(t).toVar();
      // What the depth buffer shows below the surface is the bed: water hides it from the ray.
      const reach = from.z.add(ray.z.mul(t)).negate();
      const seen = cameraPosition.y.add(positionWorld.y.add(direction.y.mul(t)).sub(cameraPosition.y).mul(reach.sub(gap).div(reach)));
      // Far behind something means above it or past it, not in it.
      If(gap.greaterThan(0).and(gap.lessThan(t.sub(before).mul(1.3).add(2))).and(seen.greaterThan(positionWorld.y.sub(0.05))), () => {
        hit.assign(1);
        Break();
      });
      before.assign(t);
      t.mulAssign(growth);
    });
    If(hit.greaterThan(0.5), () => {
      const low = before.toVar(), high = t.toVar();
      Loop(5, () => {
        const middle = low.add(high).mul(0.5).toVar();
        at.assign(project(middle));
        If(behind(middle).greaterThan(0), () => {
          high.assign(middle);
        }).Else(() => {
          low.assign(middle);
        });
      });
      at.assign(project(high));
    });
    const edge = smoothstep(1, 0.9, at.y.sub(0.5).abs().mul(2));
    return vec4(sceneColour(clamp(at, 0.001, 0.999) as unknown as Vec2), hit.mul(edge));
  })() as unknown as Vec4;
}

/** Shift of a planar reflection per unit of wave slope, in screen heights. */
const RIPPLE = 0.55;
/** The mirror cuts a little below the water, to leave no gap along the bank (metres). */
const SUNK = 0.4;

const _clear = new THREE.Color();
const _black = new THREE.Color(0, 0, 0);
const _size = new THREE.Vector2();
const _plane = new THREE.Plane();
const _clip = new THREE.Vector4();
const _q = new THREE.Vector4();
const _look = new THREE.Vector3();
const _up = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Planar reflection: everything on one layer, drawn again from below the water.
 * It also shows what is off screen, at the price of drawing the scene twice. The
 * sky is left out; the surface reflects that by itself.
 */
export class PlanarReflection {
  private readonly blank = new RenderTarget(1, 1, { depthBuffer: false });
  private readonly map = texture(this.blank.texture);
  private readonly shown = uniform(0);
  private target: RenderTarget | null = null;
  private readonly camera = new THREE.PerspectiveCamera();

  constructor(private readonly layer: number, private readonly scale: number) {
    this.camera.layers.set(layer);
  }

  /** Make an object, and everything in it, appear in the reflection. */
  include(object: THREE.Object3D): void {
    object.traverse((o) => o.layers.enable(this.layer));
  }

  /** Colour and coverage at this pixel. */
  sample(normal: Vec3): Vec4 {
    const tilt = cameraViewMatrix.mul(vec4(normal.sub(vec3(0, 1, 0)), 0)).xy.mul(RIPPLE);
    const at = clamp(vec2(screenUV.x.oneMinus().add(tilt.x), screenUV.y.add(tilt.y.abs())), 0.002, 0.998);
    return this.map.sample(at).mul(this.shown) as unknown as Vec4;
  }

  /** Draw it for water at `level`; `strength` 0 skips the work. */
  render(renderer: Renderer, scene: THREE.Scene, from: THREE.PerspectiveCamera, level: number, strength: number): void {
    const visible = from.position.y > level + 0.5 ? strength : 0;
    this.shown.value = visible;
    if (visible <= 0) return;
    renderer.getDrawingBufferSize(_size);
    const w = Math.max(1, Math.round(_size.x * this.scale)), h = Math.max(1, Math.round(_size.y * this.scale));
    if (!this.target) {
      this.target = new RenderTarget(w, h, { type: THREE.HalfFloatType, samples: 0 });
      this.map.value = this.target.texture;
    } else if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    this.aim(from, level, renderer.coordinateSystem === THREE.WebGPUCoordinateSystem);
    const before = renderer.getRenderTarget();
    renderer.getClearColor(_clear as never);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(_black, 0);
    renderer.setRenderTarget(this.target);
    renderer.render(scene, this.camera);
    renderer.setRenderTarget(before);
    renderer.setClearColor(_clear, alpha);
  }

  /** The same view from below the surface, with the near plane laid on the water. */
  private aim(from: THREE.PerspectiveCamera, level: number, webgpu: boolean): void {
    const c = this.camera;
    from.updateMatrixWorld();
    c.position.copy(from.position);
    c.position.y = 2 * level - c.position.y;
    from.getWorldDirection(_look);
    _look.y = -_look.y;
    _look.add(c.position);
    _up.setFromMatrixColumn(from.matrixWorld, 1);
    // Upside down rather than left-handed: the picture comes out flipped sideways.
    c.up.set(_up.x, -_up.y, _up.z);
    c.lookAt(_look);
    c.coordinateSystem = from.coordinateSystem;
    c.near = from.near;
    c.far = from.far;
    c.updateMatrixWorld();
    c.projectionMatrix.copy(from.projectionMatrix);

    // Oblique near plane, after Lengyel (http://www.terathon.com/code/oblique.html).
    _plane.set(UP, SUNK - level).applyMatrix4(c.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const e = c.projectionMatrix.elements;
    _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    _clip.multiplyScalar(1 / _clip.dot(_q));
    e[2] = _clip.x;
    e[6] = _clip.y;
    e[10] = webgpu ? _clip.z : _clip.z + 1;
    e[14] = _clip.w;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
  }

  dispose(): void {
    this.shown.value = 0;
    this.map.value = this.blank.texture;
    this.target?.dispose();
    this.target = null;
    // Never drawn into, so the target does not count its texture as its own.
    this.blank.texture.dispose();
    this.blank.dispose();
  }
}
