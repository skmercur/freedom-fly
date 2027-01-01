import * as THREE from "three";
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from "three-mesh-bvh";
import { GROUND_PROBE_HEIGHT } from "@/lib/constants";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { roofHeightAt } from "@/game/systems/cityState";

/**
 * Unified Ground & Collision Query System.
 *
 * Combines three layers into one fast `groundHeightAt(x, z)` query:
 *   1. O(1) analytical procedural terrain heightfield (`sampleTerrainHeight`)
 *   2. Roofs of the streamed city (`roofHeightAt`)
 *   3. BVH-accelerated mesh colliders (runway deck, hangars, landmarks)
 *
 * Every registered BVH collider has explicit bounds-tree disposal on removal.
 */
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const colliders: THREE.Object3D[] = [];
let terrainInitialized = false;

const _raycaster = new THREE.Raycaster();
_raycaster.firstHitOnly = true;
const _origin = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);

function buildBVH(object: THREE.Object3D): void {
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry && !mesh.geometry.boundsTree) {
      mesh.geometry.computeBoundsTree();
    }
  });
}

/** Dispose BVH trees attached to an object's meshes to prevent memory leaks. */
export function disposeColliderBVH(object: THREE.Object3D): void {
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry?.boundsTree) {
      mesh.geometry.disposeBoundsTree();
    }
  });
}

/** Mark procedural terrain as ready (or torn down). */
export function setTerrainReady(ready: boolean): void {
  terrainInitialized = ready;
}

/** Register an extra BVH-collidable surface (e.g., Runway). */
export function addGroundCollider(object: THREE.Object3D): void {
  buildBVH(object);
  if (!colliders.includes(object)) {
    colliders.push(object);
  }
}

/** Remove an extra BVH-collidable surface and optionally dispose its BVH. */
export function removeGroundCollider(
  object: THREE.Object3D,
  disposeBvh = false,
): void {
  const i = colliders.indexOf(object);
  if (i >= 0) colliders.splice(i, 1);
  if (disposeBvh) disposeColliderBVH(object);
}

/** True once every terrain tile in view has been built and uploaded. */
export function terrainReady(): boolean {
  return terrainInitialized;
}

/**
 * Height of the topmost collidable surface directly below (x, z):
 * max(procedural terrain, BVH colliders like the runway).
 */
export function groundHeightAt(x: number, z: number): number {
  let highest = Math.max(sampleTerrainHeight(x, z), roofHeightAt(x, z));

  // BVH mesh colliders (runway deck, apron, hangar, control tower)
  if (colliders.length > 0) {
    _origin.set(x, GROUND_PROBE_HEIGHT, z);
    _raycaster.set(_origin, _down);
    _raycaster.far = GROUND_PROBE_HEIGHT * 2;
    const hits = _raycaster.intersectObjects(colliders, true);
    if (hits.length > 0 && hits[0].point.y > highest) {
      highest = hits[0].point.y;
    }
  }

  return highest;
}
