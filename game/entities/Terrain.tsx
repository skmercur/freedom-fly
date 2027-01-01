"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader, useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  TERRAIN_LEVELS,
  TERRAIN_ROOT_RADIUS,
  TERRAIN_TILE_SIZE,
} from "@/lib/constants";
import { sceneDetail } from "@/game/systems/adaptiveResolution";
import { quality } from "@/game/systems/quality";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ObjectPool } from "@/game/systems/pool";
import {
  cullingStats,
  worldCuller,
  type OcclusionState,
} from "@/game/systems/culling";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { setTerrainReady } from "@/game/systems/terrain";
import { onWorldChange } from "@/game/systems/world";
import { RIVER_WATER_Y } from "@/game/systems/proceduralWorld";
import {
  buildTileIndices,
  TILE_VERTEX_COUNT,
  type TileData,
} from "@/game/systems/worldTiles";
import { WorldWorkerPool, worldWorkerCount } from "@/game/systems/worldWorkers";
import {
  createTerrainMaterial,
  stripToArrayTexture,
  terrainSplit,
} from "@/game/entities/terrainMaterial";

const Q = quality();

/**
 * Endless quadtree terrain.
 *
 * Tiles double in size per level while keeping the same 64x64 grid, so vertex
 * density follows distance out to ~15 km. Workers build the tiles; the main
 * thread only uploads them. A parent keeps drawing until all four children have
 * arrived, and vertices geomorph between levels, so there are no holes or pops.
 * Meshes and their GPU buffers are pooled and recycled least-recently-used.
 */
interface Tile extends OcclusionState {
  key: string;
  level: number;
  x0: number;
  z0: number;
  size: number;
  mesh: THREE.Mesh | null;
  minY: number;
  maxY: number;
  lastUsed: number;
}

const ROOT_SIZE = TERRAIN_TILE_SIZE * 2 ** (TERRAIN_LEVELS - 1);
/** Terrain within this distance must be at full detail before play (metres). */
const READY_RADIUS = 450;
/** Re-run LOD selection after the camera has moved this far (metres). */
const SELECT_STEP = 20;
/** A camera move this long in one frame is a jump to another place (metres). */
const JUMP = 6000;
/** GPU uploads per frame, to spread arrival bursts. */
const UPLOADS_PER_FRAME = 3;

function createTileGeometry(index: THREE.BufferAttribute): THREE.BufferGeometry {
  const n = TILE_VERTEX_COUNT;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("aMorph", new THREE.BufferAttribute(new Float32Array(n * 4), 4));
  geo.setAttribute("aMask", new THREE.BufferAttribute(new Uint8Array(n * 4), 4, true));
  geo.setAttribute("aBake", new THREE.BufferAttribute(new Uint8Array(n * 4), 4, true));
  geo.setIndex(index);
  geo.boundingSphere = new THREE.Sphere();
  return geo;
}

function fill(geo: THREE.BufferGeometry, name: string, data: ArrayLike<number>) {
  const attr = geo.getAttribute(name) as THREE.BufferAttribute;
  attr.array.set(data);
  attr.needsUpdate = true;
}

function TerrainField() {
  const [albedoImg, normalImg] = useLoader(THREE.ImageLoader, [
    Q.terrainTexture.albedo,
    Q.terrainTexture.normal,
  ]);
  const holder = useRef<THREE.Group>(null);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    const albedo = stripToArrayTexture(albedoImg, true, Q.terrainTexture.anisotropy);
    const normal = stripToArrayTexture(normalImg, false, Q.terrainTexture.anisotropy / 2);
    const material = createTerrainMaterial(albedo, normal);
    const index = new THREE.BufferAttribute(buildTileIndices(), 1);
    const workers = new WorldWorkerPool(worldWorkerCount());

    const meshes = new ObjectPool<THREE.Mesh>({
      initialSize: 0,
      factory: () => {
        const mesh = new THREE.Mesh(createTileGeometry(index), material);
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false; // worldCuller decides
        mesh.visible = false;
        root.add(mesh);
        return mesh;
      },
      onRelease: (m) => {
        m.visible = false;
      },
      onDispose: (m) => {
        root.remove(m);
        m.geometry.dispose();
      },
    });

    const tiles = new Map<string, Tile>();
    const arrivals: { tile: Tile; data: TileData }[] = [];
    let drawn: Tile[] = [];
    let epoch = 0;
    let ready = false;
    /** Tiles near the camera (or whole root tiles) still being built. */
    let missing = 0;
    const last = new THREE.Vector3(Infinity, 0, 0);

    const distanceTo = (x0: number, z0: number, size: number, tile?: Tile) => {
      const c = camera.position;
      const dx = Math.max(x0 - c.x, 0, c.x - x0 - size);
      const dz = Math.max(z0 - c.z, 0, c.z - z0 - size);
      const dy = tile?.mesh ? Math.max(0, c.y - tile.maxY) : 0;
      return Math.hypot(dx, dy, dz);
    };

    const touch = (level: number, ix: number, iz: number): Tile => {
      const key = `${level}/${ix}/${iz}`;
      let tile = tiles.get(key);
      if (!tile) {
        const size = TERRAIN_TILE_SIZE * 2 ** level;
        tile = {
          key,
          level,
          x0: ix * size,
          z0: iz * size,
          size,
          mesh: null,
          minY: 0,
          maxY: 0,
          lastUsed: epoch,
          occluded: false,
          nextCheck: 0,
        };
        tiles.set(key, tile);
        const t = tile;
        // Root tiles first (they cover holes), then the ground around the
        // camera, then whatever is largest on screen.
        const d = distanceTo(t.x0, t.z0, size);
        const priority =
          level === TERRAIN_LEVELS - 1
            ? -2
            : d < READY_RADIUS
              ? d / READY_RADIUS - 1
              : d / size;
        workers.tile(t.x0, t.z0, size, priority, (data) =>
          arrivals.push({ tile: t, data }),
        );
      }
      tile.lastUsed = epoch;
      return tile;
    };

    /**
     * Ask for everything the near ground needs at once. Waiting for a parent
     * before asking for its children would cost a round trip per level.
     */
    const prefetch = (level: number, ix: number, iz: number) => {
      const size = TERRAIN_TILE_SIZE * 2 ** level;
      if (level === 0 || distanceTo(ix * size, iz * size, size) > READY_RADIUS) return;
      for (let k = 0; k < 4; k++) {
        const kx = ix * 2 + (k & 1);
        const kz = iz * 2 + (k >> 1);
        touch(level - 1, kx, kz);
        prefetch(level - 1, kx, kz);
      }
    };

    const select = (level: number, ix: number, iz: number, out: Tile[]) => {
      const tile = touch(level, ix, iz);
      if (!tile.mesh) {
        missing++;
        if (!ready) prefetch(level, ix, iz);
        return;
      }
      const split =
        level > 0 &&
        distanceTo(tile.x0, tile.z0, tile.size, tile) <
          tile.size * terrainSplit.value;
      if (split) {
        const kids = [
          touch(level - 1, ix * 2, iz * 2),
          touch(level - 1, ix * 2 + 1, iz * 2),
          touch(level - 1, ix * 2, iz * 2 + 1),
          touch(level - 1, ix * 2 + 1, iz * 2 + 1),
        ];
        if (kids.every((k) => k.mesh)) {
          select(level - 1, ix * 2, iz * 2, out);
          select(level - 1, ix * 2 + 1, iz * 2, out);
          select(level - 1, ix * 2, iz * 2 + 1, out);
          select(level - 1, ix * 2 + 1, iz * 2 + 1, out);
          return;
        }
        // Far refinement can finish behind the menu; nearby ground cannot.
        if (distanceTo(tile.x0, tile.z0, tile.size, tile) < READY_RADIUS) missing++;
      }
      out.push(tile);
    };

    const reselect = () => {
      // A flight that starts far away has to wait for new ground.
      if (ready && last.distanceTo(camera.position) > JUMP) {
        ready = false;
        setTerrainReady(false);
      }
      epoch++;
      missing = 0;
      const next: Tile[] = [];
      const top = TERRAIN_LEVELS - 1;
      const cx = Math.floor(camera.position.x / ROOT_SIZE);
      const cz = Math.floor(camera.position.z / ROOT_SIZE);
      for (let j = -TERRAIN_ROOT_RADIUS; j <= TERRAIN_ROOT_RADIUS; j++) {
        for (let i = -TERRAIN_ROOT_RADIUS; i <= TERRAIN_ROOT_RADIUS; i++) {
          select(top, cx + i, cz + j, next);
        }
      }
      for (const t of drawn) if (t.mesh) t.mesh.visible = false;
      drawn = next;
      last.copy(camera.position);

      if (tiles.size > Q.terrainCache) {
        const stale = [...tiles.values()]
          .filter((t) => t.mesh && t.lastUsed < epoch)
          .sort((a, b) => a.lastUsed - b.lastUsed);
        for (const t of stale.slice(0, tiles.size - Q.terrainCache)) {
          meshes.release(t.mesh!);
          t.mesh = null;
          tiles.delete(t.key);
        }
      }
      if (!ready && missing === 0) {
        ready = true;
        setTerrainReady(true);
      }
    };

    const upload = ({ tile, data }: { tile: Tile; data: TileData }) => {
      const mesh = meshes.acquire();
      const geo = mesh.geometry;
      fill(geo, "position", data.position);
      fill(geo, "normal", data.normal);
      fill(geo, "aMorph", data.morph);
      fill(geo, "aMask", data.mask);
      fill(geo, "aBake", data.bake);
      mesh.position.set(tile.x0, 0, tile.z0);
      mesh.updateMatrix();
      mesh.updateMatrixWorld(true);
      const half = tile.size / 2;
      geo.boundingSphere!.center.set(half, (data.minY + data.maxY) / 2, half);
      geo.boundingSphere!.radius = Math.hypot(
        half * Math.SQRT2,
        (data.maxY - data.minY) / 2,
      );
      tile.mesh = mesh;
      tile.minY = data.minY;
      tile.maxY = data.maxY;
    };

    const offWorld = onWorldChange(() => {
      for (const t of tiles.values()) if (t.mesh) meshes.release(t.mesh);
      tiles.clear();
      arrivals.length = 0;
      drawn = [];
      ready = false;
      setTerrainReady(false);
      last.set(Infinity, 0, 0);
    });

    const unsub = registerFrameTask(FrameStage.WORLD, () => {
      let changed = false;
      const budget = ready ? UPLOADS_PER_FRAME : 24;
      for (let i = 0; i < budget && arrivals.length > 0; i++) {
        upload(arrivals.shift()!);
        changed = true;
      }
      if (
        changed ||
        terrainSplit.value !== Q.terrainSplit * sceneDetail() ||
        last.distanceToSquared(camera.position) > SELECT_STEP * SELECT_STEP
      ) {
        terrainSplit.value = Q.terrainSplit * sceneDetail();
        reselect();
      }
      for (const t of drawn) {
        // Water hides the sea bed.
        const visible = t.maxY > RIVER_WATER_Y - 15 && worldCuller.testBox(
          t,
          t.x0,
          t.minY,
          t.z0,
          t.x0 + t.size,
          t.maxY + 20,
          t.z0 + t.size,
        );
        t.mesh!.visible = visible;
        if (visible) cullingStats.pooledActive++;
      }
    });

    return () => {
      unsub();
      offWorld();
      workers.dispose();
      setTerrainReady(false);
      tiles.clear();
      meshes.disposeAll();
      material.dispose();
      albedo.dispose();
      normal.dispose();
    };
  }, [albedoImg, normalImg, camera]);

  return <group ref={holder} />;
}

export function Terrain() {
  return (
    <Suspense fallback={null}>
      <ErrorBoundary label="Terrain" fallback={null}>
        <TerrainField />
      </ErrorBoundary>
    </Suspense>
  );
}
