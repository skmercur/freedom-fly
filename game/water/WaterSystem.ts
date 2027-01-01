import * as THREE from "three";
import type { Renderer } from "three/webgpu";
import { pmremTexture, uniform, vec3 } from "three/tsl";
import { WaterMeter, type WaterStats } from "./WaterDebug";
import { WaterFall, type WaterFallOptions } from "./WaterFall";
import { WaterInteraction } from "./WaterInteraction";
import type { WaterContext } from "./WaterMaterial";
import { WATER_QUALITY } from "./WaterPresets";
import { PlanarReflection } from "./WaterReflection";
import { upward } from "./WaterShaders";
import { WaterSurface } from "./WaterSurface";
import type { Float, Vec3 } from "./WaterSimulation";
import type {
  WaterDebugMode, WaterQuality, WaterResolution, WaterRipple, WaterSky, WaterSurfaceOptions, WaterWake, WaterWind,
} from "./types";

/**
 * A sky from an HDR image: an equirectangular panorama, or the cube texture that a
 * `CubeCamera` renders of the scene. The renderer prefilters it (PMREM), so rough
 * water reflects it blurred.
 */
export function environmentSky(map: THREE.Texture, direction: THREE.Vector3, light: THREE.Color): WaterSky {
  const sun = uniform(direction), colour = uniform(new THREE.Vector3(light.r, light.g, light.b));
  return {
    radiance: (d, _, roughness) => pmremTexture(map, upward(d), roughness) as unknown as Vec3,
    sunDirection: sun as unknown as Vec3,
    sunLight: () => vec3(colour) as unknown as Vec3,
  };
}

export interface WaterSystemOptions {
  /** What the water reflects: `environmentSky` or your own. */
  sky: WaterSky;
  quality?: WaterResolution | WaterQuality;
  /** Layer for objects that planar reflections show; lights need it as well. */
  reflectionLayer?: number;
}

/** Planar reflections fade out between these camera heights above the water (metres). */
const PLANAR_FADE = [450, 700] as const;

/**
 * Water for a scene. Create surfaces, call `update` once per frame before the
 * scene is drawn, and `dispose` at the end.
 */
export class WaterSystem {
  readonly quality: WaterQuality;
  readonly reflection: PlanarReflection | null;
  private readonly interaction: WaterInteraction | null;
  private readonly ctx: WaterContext;
  private readonly surfaces = new Set<WaterSurface>();
  private readonly falls = new Set<WaterFall>();
  private readonly time = uniform(0);
  private readonly rain = uniform(0);
  private readonly breeze = uniform(0);
  private readonly wind: WaterWind = { direction: new THREE.Vector2(1, 0), speed: 6 };
  private readonly meter = new WaterMeter();
  private debug: WaterDebugMode = "off";
  private dropIn = 0;

  constructor(
    private readonly renderer: Renderer, private readonly scene: THREE.Scene, private readonly camera: THREE.PerspectiveCamera,
    { sky, quality = "high", reflectionLayer = 4 }: WaterSystemOptions,
  ) {
    const q = (this.quality = typeof quality === "string" ? WATER_QUALITY[quality] : quality);
    this.reflection = q.reflection === "planar" ? new PlanarReflection(reflectionLayer, q.reflectionScale) : null;
    this.interaction = q.interaction > 0 ? new WaterInteraction(q.interaction) : null;
    this.ctx = {
      quality: q, sky, planar: this.reflection, interaction: this.interaction,
      time: this.time as unknown as Float, rain: this.rain as unknown as Float, wind: this.breeze as unknown as Float,
    };
  }

  /** The surface is added to the scene; move its `mesh` elsewhere if need be. */
  createSurface(options: WaterSurfaceOptions = {}): WaterSurface {
    const s = new WaterSurface(this.ctx, options, this.debug);
    this.surfaces.add(s);
    this.scene.add(s.mesh);
    return s;
  }
  removeSurface(s: WaterSurface): void {
    if (this.surfaces.delete(s)) s.dispose();
  }
  createWaterfall(options: WaterFallOptions): WaterFall {
    const f = new WaterFall(options, this.time as unknown as Float);
    this.falls.add(f);
    this.scene.add(f.mesh);
    return f;
  }

  setWind({ direction, speed }: WaterWind): void {
    if (direction.lengthSq() > 1e-6) this.wind.direction.copy(direction).normalize();
    this.wind.speed = Math.max(0, speed);
    this.breeze.value = this.wind.speed;
  }
  /** 0 dry .. 1 downpour. */
  setRain(intensity: number): void {
    this.rain.value = THREE.MathUtils.clamp(intensity, 0, 1);
  }
  addRipple(ripple: WaterRipple): void {
    this.interaction?.add(ripple);
  }
  /** Call every frame for each moving hull. */
  addWake(wake: WaterWake, dt: number): void {
    this.interaction?.addWake(wake, dt);
  }
  setDebug(mode: WaterDebugMode): void {
    if (mode === this.debug) return;
    this.debug = mode;
    for (const s of this.surfaces) s.setDebug(mode);
  }
  stats(): WaterStats {
    return this.meter.read(this.renderer, this.surfaces.size);
  }

  /** `focus` is where ripples are simulated; the point below the camera by default. */
  update(dt: number, focus: THREE.Vector3 = this.camera.position): void {
    const t0 = performance.now();
    this.time.value += dt;
    const eye = this.camera.position;
    let level: number | null = null;
    for (const s of this.surfaces) {
      s.update(dt, this.wind, eye);
      if (s.mesh.visible && (level === null || Math.abs(eye.y - s.mesh.position.y) < Math.abs(eye.y - level))) level = s.mesh.position.y;
    }
    for (const f of this.falls) f.update(dt, this.interaction);
    if (this.interaction) {
      if (this.rain.value > 0 && level !== null) {
        this.dropIn -= dt;
        if (this.dropIn <= 0) {
          this.dropIn = 0.02 / this.rain.value;
          this.interaction.add({ position: _drop.set(focus.x + (Math.random() - 0.5) * 60, 0, focus.z + (Math.random() - 0.5) * 60), strength: -0.03, radius: 0.5 });
        }
      }
      this.interaction.update(this.renderer, dt, focus);
    }
    if (this.reflection && level !== null) {
      const above = eye.y - level;
      this.reflection.render(this.renderer, this.scene, this.camera, level, 1 - THREE.MathUtils.smoothstep(above, ...PLANAR_FADE));
    }
    this.meter.measure(performance.now() - t0, dt * 1000);
  }

  dispose(): void {
    for (const s of this.surfaces) s.dispose();
    for (const f of this.falls) f.dispose();
    this.surfaces.clear();
    this.falls.clear();
    this.interaction?.dispose();
    this.reflection?.dispose();
  }
}
const _drop = new THREE.Vector3();
