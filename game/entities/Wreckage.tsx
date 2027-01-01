"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { mix, positionGeometry, smoothstep, texture, uniform, vec3, vec4, vertexColor } from "three/tsl";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { setWreckModelReady, wreck } from "@/game/systems/wreckage";
import { WRECK_PARTS } from "@/game/systems/wreckParts";
import { useGameStore } from "@/stores/gameStore";
import { AIRCRAFT_MODEL_URL, WRECK_MODEL_URL } from "@/lib/constants";

/**
 * The torn aircraft: one mesh per part from wreck.glb (scripts/blender/wreck.py),
 * posed by the crash physics. `Morph_Crumple` bends each part by how hard it was
 * hit. The livery textures are borrowed from the intact aircraft.
 */
const loadMeshopt = (loader: GLTFLoader) => {
  loader.setMeshoptDecoder(MeshoptDecoder);
};

/**
 * Frames for which the hidden wreck is drawn at zero size once it has loaded, so
 * its shaders compile behind the front page and not at the moment of impact.
 */
export const WARM_UP_FRAMES = 12;
/** Glass shatters once its part is crushed this much. */
const GLASS_LIMIT = 0.25;
/** Crumpling shows over about this long, not in a single frame (1/s). */
const CRUMPLE_RATE = 22;

function createMaterial(
  source: THREE.MeshStandardMaterial | undefined,
  soot: ReturnType<typeof uniform<"float", number>>,
  dirt: ReturnType<typeof uniform<"float", number>>,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({
    roughness: source ? 0.42 : 0.55,
    metalness: 0.15,
    side: THREE.DoubleSide,
  });
  const paint = source?.map
    ? texture(source.map).rgb.mul(vertexColor().rgb)
    : vertexColor().rgb;
  const n = texture(noiseTexture(), positionGeometry.xz.mul(0.23).add(positionGeometry.y.mul(0.31)));
  const mud = smoothstep(0.78, 0.35, n.r.add(positionGeometry.y.mul(0.22))).mul(dirt);
  const burnt = smoothstep(0.25, 0.7, n.g.add(soot.mul(0.55)).sub(0.3)).mul(soot);
  mat.colorNode = vec4(
    mix(mix(paint, vec3(0.105, 0.082, 0.055), mud.mul(0.8)), vec3(0.012, 0.011, 0.01), burnt.mul(0.93)),
    1,
  );
  if (source?.normalMap) {
    mat.normalMap = source.normalMap;
    mat.normalScale = source.normalScale;
  }
  return mat;
}

function WreckModel() {
  const [gltf, intact] = useLoader(GLTFLoader, [WRECK_MODEL_URL, AIRCRAFT_MODEL_URL], loadMeshopt);
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    const livery = new Map<string, THREE.MeshStandardMaterial>();
    intact.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.map) livery.set(m.name, m);
    });
    // One set per fuel state: the cabin and wing roots burn, the rest gets dirty.
    const sootHot = uniform(0);
    const sootCold = uniform(0);
    const dirt = uniform(0);
    const owned: THREE.Material[] = [];
    const sets = [sootCold, sootHot].map((soot) => {
      const cache = new Map<string, THREE.Material>();
      return (name: string) => {
        let m = cache.get(name);
        if (!m) {
          m = name === "M_Wreck_Glass"
            ? new THREE.MeshStandardMaterial({
                color: "#3c5a50", transparent: true, opacity: 0.45, roughness: 0.08,
                depthWrite: false, side: THREE.DoubleSide,
              })
            : createMaterial(livery.get(name), soot, dirt);
          cache.set(name, m);
          owned.push(m);
        }
        return m;
      };
    });

    const scene = gltf.scene.clone(true);
    const parts = WRECK_PARTS.map((part) => {
      const group = new THREE.Group();
      const node = scene.getObjectByName(`SM_Wreck_${part.name}`);
      const meshes: THREE.Mesh[] = [];
      const glass: THREE.Mesh[] = [];
      if (node) group.add(node);
      group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const name = (mesh.material as THREE.Material).name;
        mesh.material = sets[part.fuel ? 1 : 0](name);
        mesh.receiveShadow = true;
        // Bounds ignore the morph; the few parts are on screen anyway.
        mesh.frustumCulled = false;
        meshes.push(mesh);
        if (name === "M_Wreck_Glass") glass.push(mesh);
        else castInto(mesh, ShadowLayer.AIRCRAFT, ShadowLayer.NEAR);
      });
      root.add(group);
      return { group, meshes, glass, shown: 0 };
    });
    root.visible = false;
    root.scale.setScalar(0);
    let warm = WARM_UP_FRAMES;
    setWreckModelReady(true);

    const unsub = registerFrameTask(FrameStage.WORLD, (_, dt) => {
      if (!wreck.active) {
        // Not while loading: lights and sky still change what gets compiled.
        const warming = warm > 0 && useGameStore.getState().phase !== "loading";
        root.visible = warming;
        if (warming) warm--;
        return;
      }
      root.visible = true;
      root.scale.setScalar(1);
      if (wreck.time < 0.1) {
        sootHot.value = 0;
        sootCold.value = 0;
        dirt.value = 0;
      }
      sootHot.value += (wreck.burning - sootHot.value) * (1 - Math.exp(-0.45 * dt));
      sootCold.value = sootHot.value * 0.35;
      dirt.value = Math.min(1, dirt.value + dt * 0.6);
      const ease = 1 - Math.exp(-CRUMPLE_RATE * dt);
      for (let i = 0; i < parts.length; i++) {
        const view = parts[i];
        const piece = wreck.pieces[i];
        view.group.visible = piece.present;
        view.group.position.copy(piece.position);
        view.group.quaternion.copy(piece.quaternion);
        view.shown = wreck.time < 0.02 ? 0 : view.shown + (piece.crumple - view.shown) * ease;
        for (const m of view.meshes) {
          if (m.morphTargetInfluences) m.morphTargetInfluences[0] = view.shown;
        }
        for (const g of view.glass) g.visible = view.shown < GLASS_LIMIT;
      }
    });

    return () => {
      unsub();
      setWreckModelReady(false);
      for (const p of parts) root.remove(p.group);
      for (const m of owned) m.dispose();
    };
  }, [gltf, intact]);

  return <group ref={holder} />;
}

export function Wreckage() {
  return (
    <Suspense fallback={null}>
      <ErrorBoundary label="Wreckage" fallback={null}>
        <WreckModel />
      </ErrorBoundary>
    </Suspense>
  );
}
