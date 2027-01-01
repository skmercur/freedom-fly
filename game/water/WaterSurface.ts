import * as THREE from "three";
import { createWaterMaterial, type WaterContext } from "./WaterMaterial";
import { WATER_PRESETS, WATER_QUALITY } from "./WaterPresets";
import { blendParams, WaterSimulation, WaterUniforms } from "./WaterSimulation";
import type { WaterDebugMode, WaterParams, WaterPreset, WaterResolution, WaterSurfaceOptions, WaterWind } from "./types";

/** Radius of the innermost ring of a sheet that follows the camera (metres). */
const INNER = 1.5;

/**
 * A round sheet whose cells grow with distance, so that triangles have about the
 * same size on screen everywhere. `aSpacing` tells the shader which waves the
 * vertices can carry.
 */
export function radialSheet(radius: number, rings: number, spokes: number): THREE.BufferGeometry {
  const growth = (radius / INNER) ** (1 / (rings - 1));
  const position = new Float32Array((rings * spokes + 1) * 3);
  const spacing = new Float32Array(rings * spokes + 1);
  const index: number[] = [];
  for (let r = 0, v = 1; r < rings; r++) {
    const d = INNER * growth ** r;
    for (let s = 0; s < spokes; s++, v++) {
      const a = ((s + (r % 2) / 2) / spokes) * Math.PI * 2;
      position[v * 3] = Math.cos(a) * d;
      position[v * 3 + 2] = Math.sin(a) * d;
      spacing[v] = Math.max(d * (growth - 1), (d * Math.PI * 2) / spokes);
      const next = 1 + r * spokes + ((s + 1) % spokes);
      if (r === 0) index.push(0, next, v);
      else {
        const inner = v - spokes, innerNext = next - spokes;
        // Every other ring is turned by half a cell.
        if (r % 2) index.push(inner, innerNext, v, innerNext, next, v);
        else index.push(inner, innerNext, next, inner, next, v);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("aSpacing", new THREE.BufferAttribute(spacing, 1));
  g.setIndex(index);
  return g;
}

/** A square sheet of even cells. */
export function gridSheet(size: number, cells: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(size, size, cells, cells).rotateX(-Math.PI / 2);
  return withSpacing(g, size / cells);
}

/** What the shader needs besides positions. */
function withSpacing(g: THREE.BufferGeometry, metres: number): THREE.BufferGeometry {
  const n = g.getAttribute("position").count;
  if (!g.getAttribute("aSpacing")) g.setAttribute("aSpacing", new THREE.BufferAttribute(new Float32Array(n).fill(metres), 1));
  if (!g.getAttribute("normal")) {
    const normal = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) normal[i * 3 + 1] = 1;
    g.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  }
  return g;
}

const CELLS: Record<WaterResolution, number> = { low: 48, medium: 96, high: 160, ultra: 256 };

/** One body of water. Made by `WaterSystem.createSurface`. */
export class WaterSurface {
  readonly mesh: THREE.Mesh;
  readonly simulation: WaterSimulation;
  private readonly uniforms = new WaterUniforms();
  private readonly owned: boolean;
  private now: WaterParams;
  private from: WaterParams;
  private to: WaterParams;
  private blend = 1;
  private seconds = 0;

  constructor(private readonly ctx: WaterContext, private readonly options: WaterSurfaceOptions, debug: WaterDebugMode) {
    this.now = this.from = this.to = { ...WATER_PRESETS[options.preset ?? "lake"], ...options.params };
    this.simulation = new WaterSimulation(ctx.quality.waves);
    const size = options.size ?? 1000;
    const detail = options.resolution ? WATER_QUALITY[options.resolution] : ctx.quality;
    this.owned = !options.geometry;
    const geometry = options.geometry ?? (options.follow
      ? radialSheet(size, detail.rings, detail.spokes)
      : gridSheet(size, CELLS[options.resolution ?? "medium"]));
    withSpacing(geometry, 1e4);
    this.mesh = new THREE.Mesh(geometry, createWaterMaterial(ctx, this.simulation, this.uniforms, options, debug));
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    // Waves and lifted vertices leave the box; sheets around the camera always show.
    this.mesh.frustumCulled = !options.follow && !options.geometry;
    if (options.position) this.mesh.position.copy(options.position);
  }

  /** Settings in force now, in the middle of a transition as well. */
  get params(): Readonly<WaterParams> {
    return this.now;
  }

  /** Change single settings, over `seconds` if given. */
  configure(params: Partial<WaterParams>, seconds = 0): void {
    this.from = this.now;
    this.to = { ...this.to, ...params };
    this.seconds = seconds;
    this.blend = 0;
  }
  setPreset(preset: WaterPreset, seconds = 0): void {
    this.configure({ ...WATER_PRESETS[preset], ...this.options.params }, seconds);
  }

  /** Height of the waves above the surface's own level. */
  heightAt(x: number, z: number): number {
    return this.simulation.heightAt(x, z);
  }

  setDebug(mode: WaterDebugMode): void {
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.material = createWaterMaterial(this.ctx, this.simulation, this.uniforms, this.options, mode);
  }

  update(dt: number, wind: WaterWind, camera: THREE.Vector3): void {
    if (this.blend < 1) {
      this.blend = this.seconds > 0 ? Math.min(1, this.blend + dt / this.seconds) : 1;
      this.now = this.blend < 1 ? blendParams(this.from, this.to, this.blend * this.blend * (3 - 2 * this.blend)) : this.to;
    }
    if (this.options.follow) this.mesh.position.set(camera.x, this.mesh.position.y, camera.z);
    this.simulation.update(dt, this.now, wind, camera.x, camera.z);
    this.uniforms.update(dt, this.now, wind);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    if (this.owned) this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
