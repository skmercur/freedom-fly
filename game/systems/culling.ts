import * as THREE from "three";
import { OCCLUSION_MARGIN, OCCLUSION_MIN_DIST } from "@/lib/constants";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";

/**
 * Unified Frustum Culling + Conservative Heightfield/Horizon Occlusion Culling.
 *
 * Every frame (at the start of FrameStage.WORLD, right after the chase camera
 * finishes updating), `worldCuller.beginFrame(camera)` extracts the camera frustum
 * and position. World systems (Terrain chunks, Scenery cells, Landmarks,
 * Clouds) query `testBox`/`testSphere` before submitting instances
 * or enabling meshes.
 *
 * Mountain ridges hide 30-60% of what is inside the frustum when flying in a
 * valley. The heightfield is analytic, so marching a few sightlines against its
 * massif-scale form proves occlusion on the CPU without a GPU readback stall.
 */

export interface CullingStats {
  tested: number;
  visible: number;
  frustumCulled: number;
  occlusionCulled: number;
  lod0: number;
  lod1: number;
  lod2: number;
  impostors: number;
  pooledActive: number;
}

export const cullingStats: CullingStats = {
  tested: 0,
  visible: 0,
  frustumCulled: 0,
  occlusionCulled: 0,
  lod0: 0,
  lod1: 0,
  lod2: 0,
  impostors: 0,
  pooledActive: 0,
};

export const enum VisibilityResult {
  VISIBLE = 0,
  FRUSTUM_CULLED = 1,
  OCCLUSION_CULLED = 2,
}

const _projScreenMatrix = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _sphere = new THREE.Sphere();
const _camPos = new THREE.Vector3();

/** Per-object memory for amortised occlusion tests. */
export interface OcclusionState {
  occluded: boolean;
  nextCheck: number;
}

const OCCLUSION_STEPS = 9;
const OCCLUSION_INTERVAL = 8;
const _box = new THREE.Box3();

class WorldCuller {
  private frame = 0;

  /** Extract current camera frustum & reset per-frame culling counters. */
  beginFrame(camera: THREE.Camera): void {
    this.frame++;
    camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    _camPos.setFromMatrixPosition(camera.matrixWorld);

    cullingStats.tested = 0;
    cullingStats.visible = 0;
    cullingStats.frustumCulled = 0;
    cullingStats.occlusionCulled = 0;
    cullingStats.lod0 = 0;
    cullingStats.lod1 = 0;
    cullingStats.lod2 = 0;
    cullingStats.impostors = 0;
    cullingStats.pooledActive = 0;
  }

  get cameraPosition(): THREE.Vector3 {
    return _camPos;
  }

  /** Pure frustum sphere intersection check (zero allocations). */
  inFrustum(x: number, y: number, z: number, radius: number): boolean {
    _sphere.center.set(x, y, z);
    _sphere.radius = radius;
    return _frustum.intersectsSphere(_sphere);
  }

  /** True if terrain blocks the sightline from the camera to one point. */
  private sightlineBlocked(x: number, y: number, z: number): boolean {
    const dx = x - _camPos.x;
    const dy = y - _camPos.y;
    const dz = z - _camPos.z;
    // Stop short of the target so its own slope never counts as an occluder.
    for (let i = 1; i <= OCCLUSION_STEPS; i++) {
      const t = (i / (OCCLUSION_STEPS + 1)) * 0.94;
      const h = sampleTerrainHeight(_camPos.x + dx * t, _camPos.z + dz * t, 0);
      if (h > _camPos.y + dy * t + OCCLUSION_MARGIN) return true;
    }
    return false;
  }

  /**
   * Conservative heightfield occlusion for a box: hidden only when the
   * sightlines to its top centre and all four top corners are blocked.
   */
  isBoxOccluded(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    topY: number,
  ): boolean {
    const nx = Math.max(x0 - _camPos.x, 0, _camPos.x - x1);
    const nz = Math.max(z0 - _camPos.z, 0, _camPos.z - z1);
    if (Math.hypot(nx, nz) < OCCLUSION_MIN_DIST) return false;
    return (
      this.sightlineBlocked((x0 + x1) / 2, topY, (z0 + z1) / 2) &&
      this.sightlineBlocked(x0, topY, z0) &&
      this.sightlineBlocked(x1, topY, z0) &&
      this.sightlineBlocked(x0, topY, z1) &&
      this.sightlineBlocked(x1, topY, z1)
    );
  }

  /** Sphere version: tests the box enclosing it. */
  isOccludedByTerrain(x: number, y: number, z: number, radius: number): boolean {
    return this.isBoxOccluded(
      x - radius,
      z - radius,
      x + radius,
      z + radius,
      y + radius,
    );
  }

  /** Frustum test for an axis-aligned box. */
  boxInFrustum(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): boolean {
    _box.min.set(x0, y0, z0);
    _box.max.set(x1, y1, z1);
    return _frustum.intersectsBox(_box);
  }

  /**
   * Frustum + occlusion test with temporal reuse: the cheap frustum test runs
   * every frame, the sightline march every `OCCLUSION_INTERVAL` frames per box.
   */
  testBox(
    state: OcclusionState,
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): boolean {
    cullingStats.tested++;
    if (!this.boxInFrustum(x0, y0, z0, x1, y1, z1)) {
      cullingStats.frustumCulled++;
      return false;
    }
    if (this.frame >= state.nextCheck) {
      state.occluded = this.isBoxOccluded(x0, z0, x1, z1, y1);
      state.nextCheck = this.frame + OCCLUSION_INTERVAL;
    }
    if (state.occluded) {
      cullingStats.occlusionCulled++;
      return false;
    }
    cullingStats.visible++;
    return true;
  }

  /** Full frustum + terrain occlusion test with stats accounting. */
  testSphere(
    x: number,
    y: number,
    z: number,
    radius: number,
    enableOcclusion = true,
  ): VisibilityResult {
    cullingStats.tested++;
    if (!this.inFrustum(x, y, z, radius)) {
      cullingStats.frustumCulled++;
      return VisibilityResult.FRUSTUM_CULLED;
    }
    if (enableOcclusion && this.isOccludedByTerrain(x, y, z, radius)) {
      cullingStats.occlusionCulled++;
      return VisibilityResult.OCCLUSION_CULLED;
    }
    cullingStats.visible++;
    return VisibilityResult.VISIBLE;
  }
}

export const worldCuller = new WorldCuller();
