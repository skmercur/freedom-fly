import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { cameraViewMatrix, clamp, float, normalize, positionGeometry, smoothstep, texture, uv, vec2, vec3, vec4 } from "three/tsl";
import { noiseTexture } from "@/game/effects/noiseTexture";
import type { Float } from "./WaterSimulation";
import type { WaterInteraction } from "./WaterInteraction";

export interface WaterFallOptions {
  /** Middle of the lip that the water runs over. */
  position: THREE.Vector3;
  /** Direction it falls toward, in radians from -Z, turning left. */
  heading: number;
  width: number;
  height: number;
  /** Speed of the water at the lip (m/s). */
  speed?: number;
}

/** A sheet of falling water that stirs up the pool it lands in. */
export class WaterFall {
  readonly mesh: THREE.Mesh;
  private next = 0;
  private readonly land = new THREE.Vector3();

  constructor(private readonly o: WaterFallOptions, time: Float) {
    const rows = 24, cols = 12, speed = o.speed ?? 2;
    const g = new THREE.PlaneGeometry(o.width, 1, cols, rows);
    const p = g.getAttribute("position") as THREE.BufferAttribute;
    const fall = Math.sqrt((2 * o.height) / 9.81);
    for (let i = 0; i < p.count; i++) {
      const t = (0.5 - p.getY(i)) * fall;
      p.setXYZ(i, p.getX(i), -0.5 * 9.81 * t * t, -speed * t);
    }
    g.computeVertexNormals();
    const mat = new MeshStandardNodeMaterial({ transparent: true, side: THREE.DoubleSide, metalness: 0, roughness: 0.35, depthWrite: false });
    const noise = texture(noiseTexture());
    // Strands stretch as the water speeds up: scroll in time since the lip.
    const since = uv().y.oneMinus().mul(fall);
    const across = positionGeometry.x;
    // Lit from all sides, as a cloud of drops is.
    mat.normalNode = normalize(cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz);
    const strands = noise.sample(vec2(across.div(3.1), since.sub(time).mul(0.55))).g.mul(0.6)
      .add(noise.sample(vec2(across.div(0.9), since.sub(time).mul(1.3))).r.mul(0.5)).toVar();
    const edge = smoothstep(0.5, 0.42, across.div(o.width).abs());
    mat.colorNode = vec4(vec3(0.62, 0.72, 0.76).mul(strands.mul(0.6).add(0.55)), 1);
    mat.opacityNode = clamp(smoothstep(0.32, 0.72, strands.add(uv().y.oneMinus().mul(0.22))), 0, 1).mul(edge).mul(float(0.92));
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.position.copy(o.position);
    this.mesh.rotation.y = o.heading;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 2;
    const out = speed * fall;
    this.land.set(o.position.x - Math.sin(o.heading) * out, 0, o.position.z - Math.cos(o.heading) * out);
  }

  update(dt: number, pool: WaterInteraction | null): void {
    this.next -= dt;
    if (!pool || this.next > 0) return;
    this.next = 0.05;
    const side = (Math.random() - 0.5) * this.o.width;
    const spot = { x: this.land.x + Math.cos(this.o.heading) * side, z: this.land.z - Math.sin(this.o.heading) * side };
    pool.add({ position: _p.set(spot.x, 0, spot.z), strength: -0.16, radius: 0.9, foam: 0.95 });
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
const _p = new THREE.Vector3();
