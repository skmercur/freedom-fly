"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import {
  ALGIERS_X,
  ALGIERS_Z,
  CITY_DATA_URL,
  CITY_LOAD_DISTANCE,
  CITY_MODEL_URL,
} from "@/lib/constants";
import { quality } from "@/game/systems/quality";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { createFacadeMaterial, createPaintedMaterial } from "@/game/entities/cityMaterials";
import { loadCityGround } from "@/game/entities/cityGround";
import { stripToArrayTexture } from "@/game/entities/terrainMaterial";
import { CITY_CELL, FACADE_LAYERS, type CityCell, type CityLod, type CityMesh } from "@/game/systems/cityBuilder";
import type { CityReply, CityRequest } from "@/game/systems/city.worker";
import { COPIES, LANDMARKS } from "@/game/systems/cityLayout";
import { setCityReady, setCitySolids } from "@/game/systems/cityState";
import { worldCuller, type OcclusionState, VisibilityResult } from "@/game/systems/culling";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { addGroundCollider, removeGroundCollider } from "@/game/systems/terrain";

const Q = quality().city;
/** Blocks double in size per level: 1, 2 and 4 km. */
const TOP = 2;
const RANGE = [Q.near, Q.mid] as const;
/** Choose blocks again after the camera has moved this far (metres). */
const SELECT_STEP = 80;
const IN_FLIGHT = 3;
const MAX_BLOCKS = 110;

interface Block extends OcclusionState {
  key: string;
  level: CityLod;
  x: number;
  z: number;
  size: number;
  cells: CityCell[];
  kids: Block[];
  mesh: THREE.Mesh | null;
  /** Empty blocks count as loaded but draw nothing. */
  state: "idle" | "asked" | "loaded";
  minY: number;
  maxY: number;
  lastUsed: number;
}

function toGeometry(m: CityMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(m.position, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(m.normal, 4, true));
  g.setAttribute("uv", new THREE.BufferAttribute(m.uv, 2));
  g.setAttribute("aInfo", new THREE.BufferAttribute(m.info, 4, true));
  g.setAttribute("aTint", new THREE.BufferAttribute(m.color, 4, true));
  g.setIndex(new THREE.BufferAttribute(m.index, 1));
  g.computeBoundingSphere();
  return g;
}

/** Facade sheet and its material: kept between visits, which saves a compile. */
class Facades {
  private made: { sheet: THREE.Texture; material: THREE.Material } | null = null;

  async get(): Promise<THREE.Material> {
    if (this.made) return this.made.material;
    const url = `/textures/algiers_facades${Q.textures}.webp?v=1`;
    const image = await new THREE.ImageBitmapLoader().setOptions({ premultiplyAlpha: "none" }).loadAsync(url);
    if (!this.made) {
      const sheet = stripToArrayTexture(image, true, 8, Q.facadeSize, FACADE_LAYERS);
      this.made = { sheet, material: createFacadeMaterial(sheet) };
    }
    image.close();
    return this.made.material;
  }

  dispose(): void {
    this.made?.sheet.dispose();
    this.made?.material.dispose();
    this.made = null;
  }
}

/** Everything that exists only while the city is near. */
class CityStream {
  private readonly worker = new Worker(new URL("../systems/city.worker.ts", import.meta.url), { type: "module" });
  private readonly waiting = new Map<number, Block>();
  private readonly arrivals: { block: Block; mesh: CityMesh }[] = [];
  private roots: Block[] = [];
  private readonly blocks: Block[] = [];
  private drawn: Block[] = [];
  private wanted: Block[] = [];
  private facade: THREE.Material | null = null;
  private readonly cleanup: (() => void)[] = [];
  private readonly props: { group: THREE.Object3D; x: number; z: number; y: number; radius: number; range: number; occlude: boolean }[] = [];
  private readonly last = new THREE.Vector3(Infinity, 0, 0);
  private nextId = 0;
  private epoch = 0;
  private settled = false;
  private gone = false;

  constructor(
    private readonly root: THREE.Group,
    private readonly facades: Facades,
  ) {
    this.load().catch((error: unknown) => {
      // Fly on without the city rather than wait for it for ever.
      console.warn("Algiers could not be loaded", error);
      if (!this.gone) setCityReady(true);
    });
  }

  private keep(free: () => void): void {
    if (this.gone) free();
    else this.cleanup.push(free);
  }

  private async load(): Promise<void> {
    const [file, facade, gltf] = await Promise.all([
      fetch(CITY_DATA_URL).then((r) => {
        if (!r.ok) throw new Error(`${CITY_DATA_URL}: ${r.status}`);
        return r.arrayBuffer();
      }),
      this.facades.get(),
      new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(CITY_MODEL_URL),
      loadCityGround().then((free) => this.keep(free)),
    ]);
    if (this.gone) return;

    this.facade = facade;
    this.addProps(gltf.scene);

    this.worker.onmessage = ({ data }: MessageEvent<CityReply>) => {
      if (data.kind === "opened") this.plan(data.cells);
      else {
        const block = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (block) this.arrivals.push({ block, mesh: data.mesh });
      }
    };
    this.post({ kind: "open", file }, [file]);
  }

  private post(message: CityRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }

  private plan(cells: CityCell[]): void {
    const make = (level: number, ix: number, iz: number): Block | null => {
      const n = 2 ** level;
      const mine = cells.filter((c) => c.ix >= ix * n && c.ix < (ix + 1) * n && c.iz >= iz * n && c.iz < (iz + 1) * n);
      if (mine.length === 0) return null;
      const block: Block = {
        key: `${level}/${ix}/${iz}`, level: level as CityLod,
        x: ALGIERS_X + ix * n * CITY_CELL, z: ALGIERS_Z + iz * n * CITY_CELL, size: n * CITY_CELL,
        cells: mine, kids: [], mesh: null, state: "idle", minY: 0, maxY: 0, lastUsed: 0, occluded: false, nextCheck: 0,
      };
      this.blocks.push(block);
      if (level > 0) {
        for (let k = 0; k < 4; k++) {
          const kid = make(level - 1, ix * 2 + (k & 1), iz * 2 + (k >> 1));
          if (kid) block.kids.push(kid);
        }
      }
      return block;
    };
    const seen = new Set<string>();
    for (const c of cells) {
      const ix = Math.floor(c.ix / 2 ** TOP);
      const iz = Math.floor(c.iz / 2 ** TOP);
      if (seen.has(`${ix}/${iz}`)) continue;
      seen.add(`${ix}/${iz}`);
      const block = make(TOP, ix, iz);
      if (block) this.roots.push(block);
    }
  }

  private addProps(scene: THREE.Object3D): void {
    scene.updateMatrixWorld(true);
    const stone = createPaintedMaterial(0.82);
    const glass = createPaintedMaterial(0.12);
    const pick = (m: THREE.Mesh) => ((m.material as THREE.Material).name.includes("Glass") ? glass : stone);
    const meshesOf = (name: string): THREE.Mesh[] => {
      const node = scene.getObjectByName(name);
      if (!node) throw new Error(`The Algiers model is missing ${name}`);
      const out: THREE.Mesh[] = [];
      node.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
      });
      return out;
    };
    const box = new THREE.Box3();
    const centre = new THREE.Vector3();

    for (const { node, at: [x, z], range } of LANDMARKS) {
      const group = new THREE.Group();
      for (const m of meshesOf(node)) {
        const mesh = new THREE.Mesh(m.geometry, pick(m));
        mesh.applyMatrix4(m.matrixWorld);
        mesh.receiveShadow = true;
        castInto(mesh, ShadowLayer.NEAR, ShadowLayer.FAR);
        group.add(mesh);
      }
      group.position.set(x, sampleTerrainHeight(x, z), z);
      this.root.add(group);
      group.updateMatrixWorld(true);
      addGroundCollider(group);
      this.keep(() => {
        removeGroundCollider(group, true);
        this.root.remove(group);
      });
      box.setFromObject(group).getCenter(centre);
      this.props.push({ group, x: centre.x, y: centre.y, z: centre.z, radius: box.max.distanceTo(centre), range, occlude: true });
    }

    const placeAt = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    for (const { node, places, range } of COPIES) {
      const group = new THREE.Group();
      const spots = places();
      box.makeEmpty();
      for (const m of meshesOf(node)) {
        const mesh = new THREE.InstancedMesh(m.geometry, pick(m), spots.length);
        spots.forEach(([x, y, z, heading], i) => {
          placeAt.makeRotationY(heading).setPosition(x, y, z);
          mesh.setMatrixAt(i, local.multiplyMatrices(placeAt, m.matrixWorld));
          box.expandByPoint(centre.set(x, y, z));
        });
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        castInto(mesh, ShadowLayer.NEAR, ShadowLayer.FAR);
        group.add(mesh);
        this.keep(() => mesh.dispose());
      }
      this.root.add(group);
      this.keep(() => this.root.remove(group));
      box.getCenter(centre);
      this.props.push({ group, x: centre.x, y: centre.y, z: centre.z, radius: box.max.distanceTo(centre) + 110, range, occlude: false });
    }
    this.keep(() => {
      stone.dispose();
      glass.dispose();
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    });
  }

  private distance(b: Block, p: THREE.Vector3): number {
    const dx = Math.max(b.x - p.x, 0, p.x - b.x - b.size);
    const dz = Math.max(b.z - p.z, 0, p.z - b.z - b.size);
    return Math.hypot(dx, dz, Math.max(0, p.y - 400));
  }

  /** Draw a block, or its children once every one of them has arrived. */
  private select(b: Block, p: THREE.Vector3, out: Block[]): void {
    const d = this.distance(b, p);
    if (d > Q.far) return;
    b.lastUsed = this.epoch;
    if (b.level > 0 && d < RANGE[b.level - 1]) {
      for (const k of b.kids) {
        k.lastUsed = this.epoch;
        if (k.state !== "loaded") this.wanted.push(k);
      }
      if (b.kids.every((k) => k.state === "loaded") || b.state !== "loaded") {
        for (const k of b.kids) this.select(k, p, out);
        return;
      }
    } else if (b.state !== "loaded") {
      this.wanted.push(b);
    }
    if (b.mesh) out.push(b);
  }

  private free(b: Block): void {
    if (b.mesh) {
      this.root.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh = null;
    }
    b.state = "idle";
    if (b.level === 0) setCitySolids(b.cells[0].ix, b.cells[0].iz, null);
  }

  update(camera: THREE.Vector3): void {
    for (const p of this.props) {
      const near = Math.hypot(p.x - camera.x, p.z - camera.z) - p.radius < p.range;
      p.group.visible = near && worldCuller.testSphere(p.x, p.y, p.z, p.radius, p.occlude) === VisibilityResult.VISIBLE;
    }
    if (!this.facade || this.roots.length === 0) return;

    const next = this.arrivals.shift();
    if (next) {
      const { block, mesh } = next;
      block.state = "loaded";
      if (mesh.index.length > 0) {
        block.mesh = new THREE.Mesh(toGeometry(mesh), this.facade);
        block.mesh.position.set(block.x, 0, block.z);
        block.mesh.updateMatrixWorld(true);
        block.mesh.matrixAutoUpdate = false;
        block.mesh.receiveShadow = true;
        block.mesh.visible = false;
        if (block.level === 0) castInto(block.mesh, ShadowLayer.NEAR, ShadowLayer.FAR);
        this.root.add(block.mesh);
      }
      block.minY = mesh.minY;
      block.maxY = mesh.maxY;
      if (block.level === 0) setCitySolids(block.cells[0].ix, block.cells[0].iz, mesh);
    }

    if (next || this.last.distanceToSquared(camera) > SELECT_STEP * SELECT_STEP) {
      this.last.copy(camera);
      this.epoch++;
      this.wanted = [];
      const out: Block[] = [];
      for (const r of this.roots) this.select(r, camera, out);
      for (const b of this.drawn) if (b.mesh) b.mesh.visible = false;
      this.drawn = out;
      this.wanted = this.wanted.filter((b) => b.state === "idle")
        .sort((a, b) => this.distance(a, camera) - this.distance(b, camera));
      const loaded = this.blocks.filter((b) => b.state === "loaded");
      if (loaded.length > MAX_BLOCKS) {
        loaded.filter((b) => b.lastUsed < this.epoch)
          .sort((a, b) => a.lastUsed - b.lastUsed)
          .slice(0, loaded.length - MAX_BLOCKS)
          .forEach((b) => this.free(b));
      }
    }
    while (this.waiting.size < IN_FLIGHT && this.wanted.length > 0) {
      const b = this.wanted.shift()!;
      b.state = "asked";
      const id = this.nextId++;
      this.waiting.set(id, b);
      this.post({ kind: "cells", id, cells: b.cells, lod: b.level, x: b.x, z: b.z });
    }
    if (!this.settled && this.wanted.length === 0 && this.waiting.size === 0 && this.arrivals.length === 0) {
      this.settled = true;
      setCityReady(true);
    }

    for (const b of this.drawn) {
      b.mesh!.visible = worldCuller.testBox(b, b.x - 60, b.minY, b.z - 60, b.x + b.size + 60, b.maxY, b.z + b.size + 60);
    }
  }

  dispose(): void {
    this.gone = true;
    this.worker.terminate();
    for (const b of this.blocks) this.free(b);
    for (const free of this.cleanup) free();
    setCityReady(false);
  }
}

/** The city of Algiers, loaded when the camera comes near and dropped behind it. */
export function City() {
  const holder = useRef<THREE.Group>(null);
  useEffect(() => {
    const root = holder.current;
    if (!root) return;
    let city: CityStream | null = null;
    const facades = new Facades();
    const unsub = registerFrameTask(FrameStage.WORLD, (state) => {
      const p = state.camera.position;
      const away = Math.hypot(p.x - ALGIERS_X, p.z - ALGIERS_Z);
      if (!city && away < CITY_LOAD_DISTANCE) city = new CityStream(root, facades);
      else if (city && away > CITY_LOAD_DISTANCE + 2500) {
        city.dispose();
        city = null;
      }
      city?.update(p);
    });
    return () => {
      unsub();
      city?.dispose();
      facades.dispose();
    };
  }, []);
  return <group ref={holder} />;
}
