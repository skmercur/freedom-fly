import * as THREE from "three";
import { MeshBasicNodeMaterial, type Node } from "three/webgpu";
import {
  abs,
  atan,
  cameraPosition,
  clamp,
  cos,
  dot,
  float,
  Fn,
  max,
  min,
  mix,
  normalize,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  sqrt,
  uniform,
  uv,
  vec3,
} from "three/tsl";
import { clamp as clampNumber } from "@/lib/math";
import {
  PROP_BLUR_FULL,
  PROP_BLUR_GAIN,
  PROP_BLUR_START,
  PROP_GHOST,
  PROP_MAX_STEP,
  PROP_SHUTTER,
} from "@/lib/constants";

/**
 * Propeller animation.
 *
 * Blender authors three meshes under `PIVOT_Propeller` (see
 * scripts/blender/propeller.py): solid blades, a spinner that never fades, and
 * an annulus in the blade plane. Once the blades sweep a visible arc during one
 * exposure, the annulus takes over and shades exactly that smear: each blade's
 * angular footprint convolved with the arc it travels.
 */
export interface PropellerVisual {
  /** Turn the propeller for a frame of `dt` seconds at `rpm`. */
  spin: (rpm: number, dt: number) => void;
  dispose: () => void;
}

const BLADES = 3;
const RADIUS = 1.03;
/** Angle from one blade to the next. */
const PITCH = (2 * Math.PI) / BLADES;

/** Arc the blades sweep during one exposure; a full blade gap is a smooth disc. */
export function propellerSmear(rpm: number): number {
  return Math.min(PITCH, ((rpm * 2 * Math.PI) / 60) * PROP_SHUTTER);
}

/**
 * Rotation about the model's +Z (toward the tail) for one frame. Negative:
 * clockwise from the cockpit, as every Cessna single turns. Capped so that the
 * blades never step far enough to look frozen or reversed.
 */
export function propellerStep(rpm: number, dt: number): number {
  return -Math.min(PROP_MAX_STEP, ((rpm * 2 * Math.PI) / 60) * dt);
}

function createBlurMaterial(smear: Node<"float">): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const p = uv().sub(0.5).mul(2);
  const s = p.length();

  const shade = Fn(() => {
    // Same chord and twist as the Blender blades, seen along the shaft.
    const chord = float(0.075)
      .add(smoothstep(0.12, 0.45, s).mul(0.085))
      .sub(smoothstep(0.55, 1, s).mul(0.05))
      .mul(sqrt(max(0, float(1).sub(max(0, s.sub(0.94).div(0.062)).pow(2)))));
    const twist = float(17).add(max(0, s.oneMinus()).pow(1.25).mul(31)).mul(Math.PI / 180);
    const half = chord.mul(cos(twist)).div(s.mul(2 * RADIUS)).max(1e-4).toVar();
    const sweep = smear.mul(0.5).max(1e-4).toVar();

    // Angle from the nearest blade. The first one points up, which is -V in glTF.
    const theta = atan(p.x, p.y.negate()).add(Math.PI * 2).mod(PITCH).toVar();
    const near = min(theta, float(PITCH).sub(theta)).toVar();
    const reach = half.add(sweep);
    const overlap = (d: Node<"float">) =>
      clamp(reach.sub(d).div(min(half, sweep).mul(2)), 0, 1);
    const blades = overlap(near).add(overlap(float(PITCH).sub(near)));
    return blades.mul(min(1, half.div(sweep)));
  })();

  const paint = mix(
    vec3(0.035, 0.038, 0.042),
    mix(vec3(0.75, 0.08, 0.06), vec3(0.85, 0.87, 0.9), smoothstep(0.945, 0.955, s)),
    smoothstep(0.895, 0.905, s),
  );
  mat.colorNode = paint;
  // Toward edge-on, the same blades fill a thinner and thinner ellipse.
  const facing = abs(dot(normalize(cameraPosition.sub(positionWorld)), normalWorldGeometry));
  const density = float(1).div(max(facing, 0.2));
  mat.opacityNode = clamp(
    shade.mul(blurFade(smear)).mul(density).mul(PROP_BLUR_GAIN),
    0,
    0.85,
  );
  return mat;
}

function blurFade(smear: Node<"float">): Node<"float"> {
  return clamp(
    abs(smear).sub(PROP_BLUR_START).div(PROP_BLUR_FULL - PROP_BLUR_START),
    0,
    1,
  );
}

/** Bind to the propeller meshes of a loaded aircraft. */
export function bindPropeller(root: THREE.Object3D): PropellerVisual | null {
  const pivot = root.getObjectByName("PIVOT_Propeller");
  const blades = pivot?.getObjectByName("SM_Prop_Blades");
  const blur = pivot?.getObjectByName("SM_Prop_Blur");
  if (!pivot || !blades || !blur) return null;

  // Clone the blade materials: fading them must not touch the loader cache.
  const bladeMaterials: THREE.Material[] = [];
  const bladeMeshes: THREE.Mesh[] = [];
  blades.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const m = (mesh.material as THREE.Material).clone();
    m.transparent = true;
    mesh.material = m;
    bladeMaterials.push(m);
    bladeMeshes.push(mesh);
  });

  const smear = uniform(0);
  const blurMaterial = createBlurMaterial(smear);
  blur.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = blurMaterial;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 2;
  });

  return {
    spin: (rpm, dt) => {
      pivot.rotation.z = (pivot.rotation.z + propellerStep(rpm, dt)) % (2 * Math.PI);
      smear.value = propellerSmear(rpm);
      const fade = clampNumber(
        (smear.value - PROP_BLUR_START) / (PROP_BLUR_FULL - PROP_BLUR_START),
        0,
        1,
      );
      blur.visible = fade > 0;
      // A ghost of the real blades stays, fainter with rpm: the flat annulus
      // alone would vanish from the side.
      const ghost = PROP_GHOST * (1 - 0.6 * (smear.value / PITCH));
      for (const m of bladeMaterials) m.opacity = 1 - fade * (1 - ghost);
      for (const m of bladeMeshes) m.castShadow = fade < 0.5;
    },
    dispose: () => {
      blurMaterial.dispose();
      for (const m of bladeMaterials) m.dispose();
    },
  };
}
