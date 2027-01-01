"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  MeshBasicNodeMaterial,
  PMREMGenerator,
  type WebGPURenderer,
} from "three/webgpu";
import {
  cameraPosition,
  dot,
  Fn,
  mix,
  normalize,
  positionWorld,
  smoothstep,
  vec3,
  vec4,
} from "three/tsl";
import {
  cirrus,
  groundWind,
  hazeNode,
  skyRadiance,
  sunDirection,
} from "@/game/effects/atmosphere";
import { SunShadowNode } from "@/game/effects/sunShadows";
import { flight } from "@/game/systems/flight";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { surfaceWind } from "@/game/systems/wind";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { SUN_DIRECTION, SUN_INTENSITY } from "@/lib/constants";
import { quality } from "@/game/systems/quality";

const SUN = new THREE.Vector3(...SUN_DIRECTION);
const SKY_RADIUS = 20000;
/** Ground distance ahead of the camera that the near and far shadow maps centre on. */
const NEAR_SHADOW_AHEAD = quality().shadows.nearAhead;
const FAR_SHADOW_AHEAD = quality().shadows.farAhead;
/** Skylight strength: how much light reaches shaded ground. */
const SKY_FILL = 1.6;
/** Sway settles this fast after the wind changes (1/s). */
const SWAY_RESPONSE = 1.2;

/** Sky dome material; `forReflection` swaps the disc for a ground hemisphere. */
function createSkyMaterial(forReflection: boolean): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  mat.colorNode = Fn(() => {
    const dir = normalize(positionWorld.sub(cameraPosition)).toVar();
    const sky = skyRadiance(vec3(dir.x, dir.y.max(0.0), dir.z)).toVar();
    if (forReflection) {
      // Light bounced off forest and meadow, for everything facing down.
      const ground = vec3(0.1, 0.115, 0.07);
      // Clouds and sunlit slopes fill a mountain valley with whiter light than
      // the bare sky, or every shadow turns ink blue.
      const grey = dot(sky, vec3(0.3, 0.5, 0.2));
      const fill = mix(sky, vec3(1.06, 1.0, 0.92).mul(grey), 0.5);
      return vec4(mix(ground, fill, smoothstep(-0.06, 0.05, dir.y)), 1);
    }
    const cosSun = dot(dir, sunDirection);
    sky.assign(mix(sky, vec3(0.95, 0.97, 1.0).mul(1.05), cirrus(dir)));
    const disc = smoothstep(0.99994, 0.99997, cosSun);
    sky.addAssign(vec3(1, 0.93, 0.8).mul(disc.mul(28)));
    return vec4(sky, 1);
  })();
  return mat;
}

/**
 * Sun, sky, haze and image-based lighting.
 *
 * Runs in `FrameStage.ENVIRONMENT`, after the camera and aircraft have moved, so
 * the dome and shadow maps never trail by a frame. See sunShadows.ts for the maps.
 */
export function Environment() {
  const gl = useThree((s) => s.gl) as unknown as WebGPURenderer;
  const get = useThree((s) => s.get);
  const light = useRef<THREE.DirectionalLight>(null);
  const dome = useRef<THREE.Mesh>(null);
  const target = useMemo(() => new THREE.Object3D(), []);

  const sky = useMemo(
    () => ({
      geometry: new THREE.SphereGeometry(SKY_RADIUS, 32, 16),
      material: createSkyMaterial(false),
    }),
    [],
  );
  useEffect(
    () => () => {
      sky.geometry.dispose();
      sky.material.dispose();
    },
    [sky],
  );

  // Haze on every material, and a prefiltered sky for ambient + reflections.
  useEffect(() => {
    const { scene } = get();
    const nodeScene = scene as THREE.Scene & { fogNode?: unknown };
    nodeScene.fogNode = hazeNode;

    const envScene = new THREE.Scene();
    const geometry = new THREE.SphereGeometry(50, 32, 16);
    const material = createSkyMaterial(true);
    envScene.add(new THREE.Mesh(geometry, material));
    const pmrem = new PMREMGenerator(gl);
    const rt = pmrem.fromScene(envScene, 0, 0.1, 100);
    scene.environment = rt.texture;
    scene.environmentIntensity = SKY_FILL;

    return () => {
      nodeScene.fogNode = null;
      scene.environment = null;
      rt.dispose();
      pmrem.dispose();
      geometry.dispose();
      material.dispose();
    };
  }, [gl, get]);

  const shadows = useRef<SunShadowNode | null>(null);
  // Before the first render, which compiles the shadow lookup into materials.
  useLayoutEffect(() => {
    const l = light.current;
    if (!l) return;
    const node = new SunShadowNode(l);
    (l.shadow as THREE.DirectionalLightShadow & { shadowNode?: SunShadowNode }).shadowNode = node;
    shadows.current = node;
    return () => {
      shadows.current = null;
      node.dispose();
    };
  }, []);

  useEffect(() => {
    const ahead = new THREE.Vector3();
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    const onGround = (out: THREE.Vector3, from: THREE.Vector3, distance: number) => {
      out.copy(from).addScaledVector(ahead, distance);
      out.y = sampleTerrainHeight(out.x, out.z);
    };

    return registerFrameTask(FrameStage.ENVIRONMENT, (state, dt) => {
      const cam = state.camera.position;
      dome.current?.position.copy(cam);

      const sway = groundWind.value;
      const ease = 1 - Math.exp(-SWAY_RESPONSE * dt);
      sway.x += (surfaceWind.x - sway.x) * ease;
      sway.y += (surfaceWind.z - sway.y) * ease;

      state.camera.getWorldDirection(ahead);
      ahead.y = 0;
      ahead.normalize();
      onGround(near, cam, NEAR_SHADOW_AHEAD);
      onGround(far, cam, FAR_SHADOW_AHEAD);
      shadows.current?.aim(flight.renderPosition, Math.max(0, flight.altitude), near, far);

      const l = light.current;
      if (!l) return;
      l.position.copy(flight.renderPosition).addScaledVector(SUN, 500);
      target.position.copy(flight.renderPosition);
      target.updateMatrixWorld();
    });
  }, [target]);

  return (
    <>
      <mesh
        ref={dome}
        geometry={sky.geometry}
        material={sky.material}
        renderOrder={-10}
        frustumCulled={false}
      />
      <directionalLight
        ref={light}
        castShadow
        intensity={SUN_INTENSITY}
        color="#fff0d9"
        target={target}
      />
      <primitive object={target} />
    </>
  );
}
