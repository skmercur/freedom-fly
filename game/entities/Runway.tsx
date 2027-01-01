"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { addGroundCollider, removeGroundCollider } from "@/game/systems/terrain";
import { geo } from "@/game/systems/geo";
import { onWorldChange } from "@/game/systems/world";
import { homeBase, resolveHomeBase } from "@/game/systems/homeBase";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { worldCuller, VisibilityResult } from "@/game/systems/culling";
import { createWindsock } from "@/game/entities/windsock";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import {
  createBuildingMaterial,
  createTarmacMaterial,
} from "@/game/entities/airfieldMaterials";
import {
  AIRFIELD_ALBEDO_URL,
  AIRFIELD_NORMAL_URL,
  AIRFIELD_ORM_URL,
  ASPHALT_ALBEDO_URL,
  ASPHALT_NORMAL_URL,
  CONCRETE_ALBEDO_URL,
  RUNWAY_MODEL_URL,
  RUNWAY_ROTATION,
} from "@/lib/constants";

const LOD1_DIST = 650;
const LOD2_DIST = 1500;

/**
 * Home airfield: three LODs, each two draw calls (trim-sheeted buildings and
 * tarmac), with ambient occlusion baked in Cycles. LOD0 doubles as the landable
 * ground collider.
 */
function RunwayModel() {
  const gltf = useLoader(GLTFLoader, RUNWAY_MODEL_URL, (loader) => {
    loader.setMeshoptDecoder(MeshoptDecoder);
  });
  const maps = useLoader(THREE.TextureLoader, [
    AIRFIELD_ALBEDO_URL,
    AIRFIELD_NORMAL_URL,
    AIRFIELD_ORM_URL,
    ASPHALT_ALBEDO_URL,
    ASPHALT_NORMAL_URL,
    CONCRETE_ALBEDO_URL,
  ]);
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const h = holder.current;
    if (!h) return;

    resolveHomeBase();
    // Clones leave the loader cache untouched and share the decoded images.
    const textures = maps.map((t, i) => {
      const c = t.clone();
      const isColor = i === 0 || i === 3 || i === 5;
      c.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      c.wrapS = c.wrapT = THREE.RepeatWrapping;
      c.anisotropy = 8;
      c.flipY = false;
      c.needsUpdate = true;
      return c;
    });
    const buildingMat = createBuildingMaterial(textures[0], textures[1], textures[2]);
    const tarmacMat = createTarmacMaterial(textures[3], textures[4], textures[5]);

    const root = gltf.scene.clone(true);
    const wrapper = new THREE.Group();
    wrapper.rotation.set(...RUNWAY_ROTATION);
    wrapper.position.set(homeBase.x, homeBase.ground, homeBase.z);
    const lod = new THREE.LOD();
    lod.autoUpdate = false;
    wrapper.add(lod);

    const tiers = [0, LOD1_DIST, LOD2_DIST].map((dist, i) => {
      const tier = root.getObjectByName(`SM_Airfield_LOD${i}`);
      if (!tier) throw new Error(`Airfield model is missing LOD${i}`);
      tier.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        let named: THREE.Object3D | null = m;
        while (named && !/^(Buildings|Tarmac)_/.test(named.name)) {
          named = named.parent;
        }
        const tarmac = named?.name.startsWith("Tarmac") ?? false;
        m.material = tarmac ? tarmacMat : buildingMat;
        m.receiveShadow = true;
        if (!tarmac && i < 2) castInto(m, ShadowLayer.NEAR, ShadowLayer.FAR);
      });
      lod.addLevel(tier, dist);
      return tier;
    });

    h.add(wrapper);
    wrapper.updateMatrixWorld(true);
    const windsock = createWindsock(wrapper, tiers);
    // The home field is not a real place.
    const place = () => {
      if (geo.real) removeGroundCollider(tiers[0]);
      else addGroundCollider(tiers[0]);
    };
    place();
    const offWorld = onWorldChange(place);

    const unsub = registerFrameTask(FrameStage.WORLD, (state, dt) => {
      wrapper.visible = !geo.real;
      if (geo.real) return;
      const vis = worldCuller.testSphere(
        homeBase.x + 20,
        homeBase.ground + 12,
        homeBase.z,
        320,
        true,
      );
      wrapper.visible = vis === VisibilityResult.VISIBLE;
      if (!wrapper.visible) return;
      lod.update(state.camera);
      windsock?.update(dt);
    });

    return () => {
      unsub();
      offWorld();
      removeGroundCollider(tiers[0], true);
      windsock?.dispose();
      h.remove(wrapper);
      buildingMat.dispose();
      tarmacMat.dispose();
      for (const t of textures) t.dispose();
    };
  }, [gltf, maps]);

  return <group ref={holder} />;
}

export function Runway() {
  return (
    <Suspense fallback={null}>
      <ErrorBoundary label="Runway" fallback={null}>
        <RunwayModel />
      </ErrorBoundary>
    </Suspense>
  );
}
