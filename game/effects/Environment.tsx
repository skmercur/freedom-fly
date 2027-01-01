"use client";

import { useEffect, useMemo, useRef } from "react";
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
  hazeNode,
  skyRadiance,
  sunDirection,
} from "@/game/effects/atmosphere";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { SUN_DIRECTION, SUN_INTENSITY } from "@/lib/constants";

const SUN = new THREE.Vector3(...SUN_DIRECTION);
const SKY_RADIUS = 20000;
/** Half-extent of the shadow map's footprint (metres). */
const SHADOW_EXTENT = 130;
const SHADOW_MAP = 2048;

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
 * the dome and shadow frustum never trail by a frame. The shadow frustum snaps
 * to whole texels to stop edges crawling in flight.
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
    scene.environmentIntensity = 1;

    return () => {
      nodeScene.fogNode = null;
      scene.environment = null;
      rt.dispose();
      pmrem.dispose();
      geometry.dispose();
      material.dispose();
    };
  }, [gl, get]);

  useEffect(() => {
    const right = new THREE.Vector3()
      .crossVectors(new THREE.Vector3(0, 1, 0), SUN)
      .normalize();
    const up = new THREE.Vector3().crossVectors(SUN, right).normalize();
    const texel = (SHADOW_EXTENT * 2) / SHADOW_MAP;
    const center = new THREE.Vector3();

    return registerFrameTask(FrameStage.ENVIRONMENT, (state) => {
      dome.current?.position.copy(state.camera.position);
      const l = light.current;
      if (!l) return;
      center.copy(flight.renderPosition);
      const r = center.dot(right);
      const u = center.dot(up);
      center.addScaledVector(right, Math.round(r / texel) * texel - r);
      center.addScaledVector(up, Math.round(u / texel) * texel - u);
      l.position.copy(center).addScaledVector(SUN, 500);
      target.position.copy(center);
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
        shadow-mapSize={[SHADOW_MAP, SHADOW_MAP]}
        shadow-camera-left={-SHADOW_EXTENT}
        shadow-camera-right={SHADOW_EXTENT}
        shadow-camera-top={SHADOW_EXTENT}
        shadow-camera-bottom={-SHADOW_EXTENT}
        shadow-camera-near={100}
        shadow-camera-far={1500}
        shadow-bias={-0.0003}
        shadow-normalBias={0.25}
      />
      <primitive object={target} />
    </>
  );
}
