import * as THREE from "three";
import { ShadowBaseNode, type Node, type NodeBuilder } from "three/webgpu";
import {
  abs,
  dot,
  float,
  Fn,
  max,
  min,
  mix,
  positionWorld,
  shadow,
  smoothstep,
  uniform,
} from "three/tsl";
import { SUN_DIRECTION } from "@/lib/constants";
import { quality } from "@/game/systems/quality";

/**
 * Sun shadows in three maps, each with its own casters:
 *
 *   aircraft  only the aircraft, fitted to it. The volume runs along the sun's
 *             rays, so it also holds the aircraft's shadow on the ground.
 *   near      trees, rocks and buildings around the camera.
 *   far       the same plus impostor trees, over a wide area at low resolution.
 *             Redrawn every few frames: nothing out there moves quickly.
 *
 * Phones do without the near map.
 *
 * Separate casters mean nothing is drawn twice at high resolution, and the maps
 * combine with a plain minimum. Terrain shadowing itself is baked per tile.
 */
export const ShadowLayer = { AIRCRAFT: 1, NEAR: 2, FAR: 3 } as const;

const S = quality().shadows;

/** Make an object cast into the given maps (it stays visible on layer 0). */
export function castInto(object: THREE.Object3D, ...layers: number[]): void {
  object.castShadow = layers.length > 0;
  // Without a near map, its casters go into the far one.
  for (const l of layers) object.layers.enable(l === ShadowLayer.NEAR && !S.nearMap ? ShadowLayer.FAR : l);
}

interface CascadeSpec {
  layer: number;
  /** Half-width of the map's footprint (metres). */
  extent: number;
  mapSize: number;
  bias: number;
  normalBias: number;
  /** Filter radius in texels. */
  radius: number;
}

const SPECS: Record<"aircraft" | "near" | "far", CascadeSpec> = {
  aircraft: { layer: ShadowLayer.AIRCRAFT, extent: 8, mapSize: S.aircraftMap, bias: -0.00004, normalBias: 0.025, radius: 2 },
  near: { layer: ShadowLayer.NEAR, extent: S.nearExtent, mapSize: S.nearMap, bias: -0.0002, normalBias: 0.2, radius: 1.8 },
  far: { layer: ShadowLayer.FAR, extent: S.farExtent, mapSize: S.farMap, bias: -0.0006, normalBias: 1, radius: 1.4 },
};
const LIGHT_DISTANCE = 600;
const LIGHT_FAR = 2200;

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_AXIS = new THREE.Vector3(1, 0, 0);
const _sun = new THREE.Vector3(...SUN_DIRECTION).normalize();
const _right = new THREE.Vector3().crossVectors(WORLD_UP, _sun).normalize();
const _up = new THREE.Vector3().crossVectors(_sun, _right).normalize();

/** Shared dynamic light basis uniforms so cascade edges track sun/moon movement. */
const shadowRight = uniform(_right.clone());
const shadowUp = uniform(_up.clone());

/** One map: a stand-in light that the shadow node reads its pose from. */
class Cascade {
  readonly light = new THREE.Object3D() as THREE.Object3D & {
    target: THREE.Object3D;
    shadow: THREE.DirectionalLightShadow;
  };
  /** Footprint centre of the map as last drawn. */
  readonly center = uniform(new THREE.Vector3());
  readonly node: Node<"float">;

  constructor(
    template: THREE.DirectionalLight,
    readonly spec: CascadeSpec,
  ) {
    const s = template.shadow.clone();
    s.mapSize.set(spec.mapSize, spec.mapSize);
    s.bias = spec.bias;
    s.normalBias = spec.normalBias;
    s.radius = spec.radius;
    const cam = s.camera;
    cam.left = cam.bottom = -spec.extent;
    cam.right = cam.top = spec.extent;
    cam.near = 10;
    cam.far = LIGHT_FAR;
    cam.layers.set(spec.layer);
    cam.updateProjectionMatrix();
    this.light.castShadow = true;
    this.light.target = new THREE.Object3D();
    this.light.shadow = s;
    this.light.name = "SunShadow";
    this.node = shadow(
      this.light as unknown as THREE.DirectionalLight,
      s,
    ) as unknown as Node<"float">;
  }

  /** Centre on a world point, snapped to whole texels so edges do not crawl. */
  aim(x: number, y: number, z: number): void {
    const texel = (this.spec.extent * 2) / this.spec.mapSize;
    const c = this.center.value.set(x, y, z);
    const r = c.dot(_right);
    const u = c.dot(_up);
    c.addScaledVector(_right, Math.round(r / texel) * texel - r);
    c.addScaledVector(_up, Math.round(u / texel) * texel - u);
    this.light.position.copy(c).addScaledVector(_sun, LIGHT_DISTANCE);
    this.light.target.position.copy(c);
    this.light.updateMatrixWorld();
    this.light.target.updateMatrixWorld();
  }

  /** 0 at the footprint's centre, 1 at its edge. */
  edge(): Node<"float"> {
    const d = positionWorld.sub(this.center);
    const r = abs(dot(d, shadowRight));
    const u = abs(dot(d, shadowUp));
    return max(r, u).div(this.spec.extent);
  }
}

type ShadowFilter = (shadow: Node<"float">) => Node<"float">;

export class SunShadowNode extends ShadowBaseNode {
  private readonly aircraft: Cascade;
  private readonly near: Cascade | null;
  private readonly far: Cascade;
  private frame = 0;

  constructor(light: THREE.DirectionalLight) {
    super(light);
    this.aircraft = new Cascade(light, SPECS.aircraft);
    this.near = S.nearMap ? new Cascade(light, SPECS.near) : null;
    this.far = new Cascade(light, SPECS.far);
    this.far.light.shadow.autoUpdate = false;
    for (const c of this.cascades()) light.parent?.add(c.light, c.light.target);
  }

  private cascades(): Cascade[] {
    return this.near ? [this.aircraft, this.near, this.far] : [this.aircraft, this.far];
  }

  /**
   * @param aircraft  aircraft position
   * @param altitude  its height above ground, which softens its shadow
   * @param near      ground point around which trees need sharp shadows
   * @param far       ground point around which the wide map is centred
   */
  aim(
    aircraft: THREE.Vector3,
    altitude: number,
    near: THREE.Vector3,
    far: THREE.Vector3,
    lightDir?: THREE.Vector3,
  ): void {
    if (lightDir) {
      _sun.copy(lightDir).normalize();
      _right.crossVectors(WORLD_UP, _sun);
      if (_right.lengthSq() < 1e-4) _right.crossVectors(FALLBACK_AXIS, _sun);
      _right.normalize();
      _up.crossVectors(_sun, _right).normalize();
      shadowRight.value.copy(_right);
      shadowUp.value.copy(_up);
    }
    this.aircraft.aim(aircraft.x, aircraft.y, aircraft.z);
    // The sun is half a degree wide: shadows blur with distance to the ground.
    this.aircraft.light.shadow.radius = SPECS.aircraft.radius + Math.min(8, altitude * 0.06);
    this.near?.aim(near.x, near.y, near.z);
    if (this.frame++ % S.farInterval === 0) {
      this.far.aim(far.x, far.y, far.z);
      this.far.light.shadow.needsUpdate = true;
    }
  }

  setup(builder: NodeBuilder): Node {
    // Materials fold baked and cloud shadow into every lookup, so the value
    // outside all maps has to pass through the same filter.
    const filter = (
      builder as unknown as { material: { receivedShadowNode?: ShadowFilter } }
    ).material.receivedShadowNode;
    return Fn(() => {
      const open = filter ? filter(float(1)) : float(1);
      const wide = mix(this.far.node, open, smoothstep(0.82, 0.98, this.far.edge()));
      const world = this.near ? mix(this.near.node, wide, smoothstep(0.84, 0.97, this.near.edge())) : wide;
      return min(this.aircraft.node, world);
    })() as unknown as Node;
  }

  /** The three inner nodes draw their own maps; there is nothing to do here. */
  updateBefore(): undefined {
    return undefined;
  }

  dispose(): void {
    for (const c of this.cascades()) {
      c.light.parent?.remove(c.light.target);
      c.light.parent?.remove(c.light);
      c.node.dispose();
      c.light.shadow.dispose();
    }
    super.dispose();
  }
}
