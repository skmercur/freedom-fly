"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  createFoliageMaterial,
  createImpostorMaterial,
  createRockMaterial,
} from "@/game/entities/forestMaterials";
import {
  cullingStats,
  worldCuller,
  type OcclusionState,
} from "@/game/systems/culling";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import {
  ROCK_STRIDE,
  TREE_STRIDE,
  type ScatterData,
} from "@/game/systems/worldTiles";
import { setTreeLookup } from "@/game/systems/obstacles";
import { WorldWorkerPool } from "@/game/systems/worldWorkers";
import {
  FOLIAGE_ALBEDO_URL,
  FOLIAGE_NORMAL_URL,
  ROCKS_MODEL_URL,
  SCENERY_CELL_SIZE,
  SUN_DIRECTION,
  TREE_IMPOSTOR_ALBEDO_URL,
  TREE_IMPOSTOR_NORMAL_URL,
  TREES_MODEL_URL,
} from "@/lib/constants";
import { sceneDetail } from "@/game/systems/adaptiveResolution";
import { quality } from "@/game/systems/quality";
import { onWorldChange } from "@/game/systems/world";

const Q = quality();

/**
 * Forest and boulders.
 *
 * Workers scatter ~300 trees per forested 320 m cell. Each frame, visible cells
 * are block-copied into one instance buffer and every distant tree is drawn as an
 * impostor in a single call. Only cells next to the camera are walked tree by
 * tree, to swap in LOD0/LOD1 meshes. Frustum and terrain-occlusion culling work
 * per cell; the instance buffers are allocated once.
 */
const MAX_IMPOSTORS = Q.trees.maxImpostors;
const MAX_NEAR = 2500;
const SPECIES = ["SpruceA", "SpruceB", "Broad"] as const;
const ROCK_VARIANTS = ["A", "B", "C"] as const;
const CELL_RADIUS = Math.ceil(Q.trees.far / SCENERY_CELL_SIZE);
/** Share of a cell's trees still drawn at the far limit. */
const FAR_DENSITY = 0.4;

interface Cell extends OcclusionState {
  cx: number;
  cz: number;
  data: ScatterData | null;
}

interface Batch {
  mesh: THREE.InstancedMesh;
  info: THREE.InstancedBufferAttribute | null;
  count: number;
}

/** Ground covered by the shadow of a 27 m tree, away from the sun (metres). */
const SHADOW_REACH_X = (27 * SUN_DIRECTION[0]) / SUN_DIRECTION[1];
const SHADOW_REACH_Z = (27 * SUN_DIRECTION[2]) / SUN_DIRECTION[1];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);

function geometryOf(root: THREE.Object3D, name: string): THREE.BufferGeometry {
  let found: THREE.BufferGeometry | null = null;
  const node = root.getObjectByName(name);
  // Quantised GLBs carry their dequantisation in the node transform.
  node?.updateWorldMatrix(true, true);
  node?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!found && mesh.isMesh) {
      found = dequantize(mesh.geometry, mesh.matrixWorld);
    }
  });
  if (!found) throw new Error(`Scenery model is missing node ${name}`);
  return found;
}

/** Float copy of a quantised geometry with its node transform applied. */
function dequantize(
  src: THREE.BufferGeometry,
  matrix: THREE.Matrix4,
): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "uv", "color"]) {
    const a = src.getAttribute(name);
    if (!a) continue;
    const size = name === "color" ? 3 : a.itemSize;
    const data = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      for (let k = 0; k < size; k++) data[i * size + k] = a.getComponent(i, k);
    }
    out.setAttribute(name, new THREE.BufferAttribute(data, size));
  }
  out.setIndex(src.index ? src.index.clone() : null);
  out.applyMatrix4(matrix);
  return out;
}

/** Crop the rock layer out of a stacked terrain strip (layer 2 of 6). */
function rockLayer(image: HTMLImageElement, srgb: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  canvas
    .getContext("2d")!
    .drawImage(image, 0, 2048, 1024, 1024, 0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function ForestField() {
  const [treesGltf, rocksGltf] = useLoader(
    GLTFLoader,
    [TREES_MODEL_URL, ROCKS_MODEL_URL],
    (l) => {
      l.setMeshoptDecoder(MeshoptDecoder);
    },
  );
  const textures = useLoader(THREE.TextureLoader, [
    TREE_IMPOSTOR_ALBEDO_URL,
    TREE_IMPOSTOR_NORMAL_URL,
    FOLIAGE_ALBEDO_URL,
    FOLIAGE_NORMAL_URL,
  ]);
  const [albedoImg, normalImg] = useLoader(THREE.ImageLoader, [
    Q.terrainTexture.albedo,
    Q.terrainTexture.normal,
  ]);
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    // Clones keep the loader cache untouched; they share the decoded image.
    const [impA, impN, folA, folN] = textures.map((t, i) => {
      const c = t.clone();
      c.colorSpace = i % 2 === 0 ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      c.anisotropy = 4;
      if (i >= 2) c.flipY = false; // foliage UVs follow the glTF convention
      c.needsUpdate = true;
      return c;
    });
    const rockA = rockLayer(albedoImg, true);
    const rockN = rockLayer(normalImg, false);
    const ownedTextures = [impA, impN, folA, folN, rockA, rockN];

    const impostorMat = createImpostorMaterial(impA, impN);
    const foliageMat = createFoliageMaterial(folA, folN);
    const rockMat = createRockMaterial(rockA, rockN);

    // --- One draw call for every impostor -------------------------------------
    const quad = new THREE.PlaneGeometry(1, 1);
    const impGeo = new THREE.InstancedBufferGeometry();
    impGeo.setIndex(quad.index);
    for (const n of ["position", "normal", "uv"]) {
      impGeo.setAttribute(n, quad.getAttribute(n));
    }
    const impArray = new Float32Array(MAX_IMPOSTORS * TREE_STRIDE);
    const impAttr = new THREE.InstancedBufferAttribute(impArray, TREE_STRIDE);
    impAttr.setUsage(THREE.DynamicDrawUsage);
    impGeo.setAttribute("aTree", impAttr);
    impGeo.instanceCount = 0;
    const impostors = new THREE.Mesh(impGeo, impostorMat);
    impostors.frustumCulled = false;
    impostors.receiveShadow = true;
    castInto(impostors, ShadowLayer.FAR);
    root.add(impostors);

    // --- Near meshes ------------------------------------------------------------
    const makeBatch = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      max: number,
      castLayers: readonly number[],
      withInfo: boolean,
    ): Batch => {
      let info: THREE.InstancedBufferAttribute | null = null;
      if (withInfo) {
        info = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
        info.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute("aInfo", info);
      }
      const mesh = new THREE.InstancedMesh(geometry, material, max);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      castInto(mesh, ...castLayers);
      mesh.receiveShadow = true;
      mesh.count = 0;
      mesh.visible = false;
      root.add(mesh);
      return { mesh, info, count: 0 };
    };
    const treeBatches = SPECIES.map((s) =>
      [0, 1].map((lod) =>
        makeBatch(
          geometryOf(treesGltf.scene, `SM_${s}_LOD${lod}`),
          foliageMat,
          MAX_NEAR,
          // Full-detail trees all stand inside the near map.
          lod === 0 ? [ShadowLayer.NEAR] : [ShadowLayer.NEAR, ShadowLayer.FAR],
          true,
        ),
      ),
    );
    const rockBatches = ROCK_VARIANTS.map((v) =>
      [0, 1].map((lod) =>
        makeBatch(
          geometryOf(rocksGltf.scene, `SM_Rock${v}_LOD${lod}`),
          rockMat,
          MAX_NEAR,
          [ShadowLayer.NEAR, ShadowLayer.FAR],
          false,
        ),
      ),
    );
    const batches = [...treeBatches.flat(), ...rockBatches.flat()];

    const push = (
      b: Batch,
      x: number,
      y: number,
      z: number,
      scale: number,
      yaw: number,
      seed: number,
      sun: number,
    ) => {
      if (b.count >= MAX_NEAR) return;
      _m.compose(
        _p.set(x, y, z),
        _q.setFromAxisAngle(_Y, yaw),
        _s.setScalar(scale),
      );
      b.mesh.setMatrixAt(b.count, _m);
      b.info?.setXY(b.count, seed, sun);
      b.count++;
    };

    // --- Streaming cells -----------------------------------------------------------
    const workers = new WorldWorkerPool(1);
    const cells = new Map<string, Cell>();
    setTreeLookup((cx, cz) => cells.get(`${cx},${cz}`)?.data?.trees ?? null);
    let warmFrames = 4;
    let lastCx = Infinity;
    let lastCz = Infinity;

    const stream = (cx: number, cz: number) => {
      const r2 = (CELL_RADIUS + 0.5) ** 2;
      for (let j = -CELL_RADIUS; j <= CELL_RADIUS; j++) {
        for (let i = -CELL_RADIUS; i <= CELL_RADIUS; i++) {
          const d2 = i * i + j * j;
          const key = `${cx + i},${cz + j}`;
          if (d2 > r2 || cells.has(key)) continue;
          const cell: Cell = {
            cx: cx + i,
            cz: cz + j,
            data: null,
            occluded: false,
            nextCheck: 0,
          };
          cells.set(key, cell);
          workers.scatter(cell.cx, cell.cz, d2, (data) => {
            cell.data = data;
          });
        }
      }
      const keep2 = (CELL_RADIUS + 2) ** 2;
      cells.forEach((c, key) => {
        if (c.data && (c.cx - cx) ** 2 + (c.cz - cz) ** 2 > keep2) {
          cells.delete(key);
        }
      });
    };

    const S = SCENERY_CELL_SIZE;

    const offWorld = onWorldChange(() => {
      cells.clear();
      lastCx = lastCz = Infinity;
    });

    const unsub = registerFrameTask(FrameStage.WORLD, (state) => {
      const cam = state.camera.position;
      const ccx = Math.floor(cam.x / S);
      const ccz = Math.floor(cam.z / S);
      if (ccx !== lastCx || ccz !== lastCz) {
        lastCx = ccx;
        lastCz = ccz;
        stream(ccx, ccz);
      }

      const detail = sceneDetail();
      const treesFar = Q.trees.far * detail;
      const treesFull = Q.trees.full * detail;
      const nearReach = Q.trees.lod1 * detail;
      let imp = 0;
      for (const b of batches) b.count = 0;

      cells.forEach((cell) => {
        const data = cell.data;
        if (!data || (data.trees.length === 0 && data.rocks.length === 0)) return;
        const x0 = cell.cx * S;
        const z0 = cell.cz * S;
        const dx = Math.max(x0 - cam.x, 0, cam.x - x0 - S);
        const dz = Math.max(z0 - cam.z, 0, cam.z - z0 - S);
        const dy = Math.max(data.minY - cam.y, 0, cam.y - data.maxY - 25);
        const d = Math.hypot(dx, dy, dz);
        if (d > treesFar) return;
        if (
          !worldCuller.testBox(
            cell,
            // Trees just out of view still throw shadows into it.
            x0 - SHADOW_REACH_X,
            data.minY - 2,
            z0 - SHADOW_REACH_Z,
            x0 + S,
            data.maxY + 27,
            z0 + S,
          )
        ) {
          return;
        }
        cullingStats.pooledActive++;

        const trees = data.trees;
        if (d > nearReach) {
          const total = trees.length / TREE_STRIDE;
          const thin =
            d < treesFull
              ? 1
              : 1 -
                ((d - treesFull) / (treesFar - treesFull)) *
                  (1 - FAR_DENSITY);
          const n = Math.min(Math.ceil(total * thin), MAX_IMPOSTORS - imp);
          if (n > 0) {
            impArray.set(trees.subarray(0, n * TREE_STRIDE), imp * TREE_STRIDE);
            imp += n;
          }
        } else {
          for (let i = 0; i < trees.length; i += TREE_STRIDE) {
            const x = trees[i];
            const y = trees[i + 1];
            const z = trees[i + 2];
            const code = trees[i + 3];
            const td = Math.hypot(x - cam.x, y + 8 - cam.y, z - cam.z);
            if (td > nearReach) {
              if (imp < MAX_IMPOSTORS) {
                impArray.set(trees.subarray(i, i + TREE_STRIDE), imp * TREE_STRIDE);
                imp++;
              }
              continue;
            }
            // Same packing and seed as the impostor shader.
            const species = Math.floor(code / 1000);
            const rest = code - species * 1000;
            const seed = Math.floor(Math.abs(x * 7.13 + z * 3.71));
            const lod = td < Q.trees.lod0 * detail ? 0 : 1;
            push(
              treeBatches[species][lod],
              x,
              y,
              z,
              Math.floor(rest) / 100,
              seed * 1.7,
              seed,
              (rest % 1) / 0.99,
            );
            if (lod === 0) cullingStats.lod0++;
            else cullingStats.lod1++;
          }
        }

        if (d < Q.rocks.far * detail) {
          const rocks = data.rocks;
          for (let i = 0; i < rocks.length; i += ROCK_STRIDE) {
            const x = rocks[i];
            const y = rocks[i + 1];
            const z = rocks[i + 2];
            const scale = rocks[i + 3];
            // Pebble-sized rocks drop out long before boulders do.
            const rd = Math.hypot(x - cam.x, y - cam.y, z - cam.z) / Math.sqrt(scale);
            if (rd > Q.rocks.lod1) continue;
            push(
              rockBatches[rocks[i + 5]][rd < Q.rocks.lod0 ? 0 : 1],
              x,
              y,
              z,
              scale,
              rocks[i + 4],
              0,
              1,
            );
          }
        }
      });

      impGeo.instanceCount = imp;
      impostors.visible = imp > 0;
      cullingStats.impostors = imp;
      if (imp > 0) {
        impAttr.clearUpdateRanges();
        impAttr.addUpdateRange(0, imp * TREE_STRIDE);
        impAttr.needsUpdate = true;
      }
      if (warmFrames > 0) warmFrames--;
      for (const b of batches) {
        // Empty batches draw one zero-sized instance for a few frames, so their
        // pipelines compile behind the loading screen and not in flight.
        const warm = warmFrames > 0 && b.count === 0;
        b.mesh.count = warm ? 1 : b.count;
        b.mesh.visible = warm || b.count > 0;
        if (b.count === 0) continue;
        b.mesh.instanceMatrix.clearUpdateRanges();
        b.mesh.instanceMatrix.addUpdateRange(0, b.count * 16);
        b.mesh.instanceMatrix.needsUpdate = true;
        if (b.info) {
          b.info.clearUpdateRanges();
          b.info.addUpdateRange(0, b.count * 2);
          b.info.needsUpdate = true;
        }
      }
    });

    return () => {
      unsub();
      offWorld();
      setTreeLookup(null);
      workers.dispose();
      cells.clear();
      for (const b of batches) {
        root.remove(b.mesh);
        b.mesh.geometry.dispose();
        b.mesh.dispose();
      }
      root.remove(impostors);
      impGeo.dispose();
      quad.dispose();
      for (const m of [impostorMat, foliageMat, rockMat]) m.dispose();
      for (const t of ownedTextures) t.dispose();
    };
  }, [treesGltf, rocksGltf, textures, albedoImg, normalImg]);

  return <group ref={holder} />;
}

export function Scenery() {
  return (
    <Suspense fallback={null}>
      <ErrorBoundary label="Scenery" fallback={null}>
        <ForestField />
      </ErrorBoundary>
    </Suspense>
  );
}
