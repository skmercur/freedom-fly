"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Renderer } from "three/webgpu";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { cityGeometry, Facades } from "@/game/entities/cityFacade";
import {
  algiersShown, everywhere, groundFar, groundNear, groundShown, roadsFar, roadsNear, roadsShown, type GroundClip,
} from "@/game/entities/groundClip";
import { createPictureMaterial, createRoadMaterial, createRoadOverlay, createWaterOverlay } from "@/game/entities/roadMaterials";
import type { CityLod, CityMesh } from "@/game/systems/cityBuilder";
import { setLiveMapReady, setLiveSolids } from "@/game/systems/cityState";
import { worldCuller, type OcclusionState } from "@/game/systems/culling";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { sceneDetail } from "@/game/systems/adaptiveResolution";
import { landmarks } from "@/game/systems/landmarks";
import { geo, tileU, tileV, xToLon, zToLat } from "@/game/systems/geo";
import type { MapReply, MapRequest } from "@/game/systems/map.worker";
import { MAP_ZOOM, QUARTERS, tileRect, type TileRect } from "@/game/systems/mapTile";
import { fetchPicture } from "@/game/systems/openMap";
import { quality } from "@/game/systems/quality";
import { addReliefSink, whenRelief } from "@/game/systems/reliefStream";
import type { RoadMesh } from "@/game/systems/roadBuilder";
import { currentFrame, onWorldChange } from "@/game/systems/world";

const Q = quality();
/** Look for new tiles after the camera has moved this far (metres). */
const SELECT_STEP = 60;
/** Requests under way at once, per service. */
const LOADING = 6;
const BUILDING = 3;
/** Everything within this distance has to be there before a flight starts. */
const READY_RADIUS = 1500;
/** In the home world streets are wanted this close to Algiers. */
const HOME_RANGE = 11000;

interface Part extends OcclusionState {
  state: "idle" | "asked" | "loaded";
  mesh: THREE.Mesh | null;
  minY: number;
  maxY: number;
}

interface Tile extends TileRect {
  id: number;
  key: string;
  state: "idle" | "asked" | "loaded";
  counts: number[];
  roads: THREE.BufferGeometry | null;
  /** The whole tile as plain boxes, then its quarters as boxes and in full. */
  parts: Part[];
  drawn: number[];
}

const WHOLE = 0;
const boxes = (q: number) => 1 + q;
const full = (q: number) => 1 + QUARTERS + q;
const PARTS = 1 + QUARTERS * 2;

const gap = (r: TileRect, x: number, z: number, w = r.w, h = r.h, x0 = r.x0, z0 = r.z0) =>
  Math.hypot(Math.max(x0 - x, 0, x - x0 - w), Math.max(z0 - z, 0, z - z0 - h));

function roadGeometry(m: RoadMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const n = m.position.length / 2;
  const position = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    position[i * 3] = m.position[i * 2];
    position[i * 3 + 2] = m.position[i * 2 + 1];
  }
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("aLane", new THREE.BufferAttribute(m.lane, 4));
  g.setAttribute("aKind", new THREE.BufferAttribute(m.kind, 4, true));
  g.setAttribute("aLook", new THREE.BufferAttribute(m.look, 4, true));
  g.setIndex(new THREE.BufferAttribute(m.index, 1));
  return g;
}

/** Road ribbons of the loaded tiles inside one ground texture. */
class RoadLayer {
  private readonly meshes = new Map<Tile, THREE.Mesh>();
  constructor(
    private readonly clip: GroundClip,
    private readonly material: THREE.Material,
    private readonly order: number,
  ) {}

  add(t: Tile): void {
    if (!t.roads) return;
    const mesh = new THREE.Mesh(t.roads, this.material);
    mesh.position.set(t.x0, 0, t.z0);
    mesh.frustumCulled = false;
    mesh.renderOrder = this.order;
    this.meshes.set(t, mesh);
    this.clip.scene.add(mesh);
    this.clip.touch(t.x0, t.z0, t.x0 + t.w, t.z0 + t.h);
  }
  remove(t: Tile): void {
    const mesh = this.meshes.get(t);
    if (!mesh) return;
    this.clip.scene.remove(mesh);
    this.meshes.delete(t);
  }
  readonly show = (x0: number, z0: number, x1: number, z1: number): void => {
    for (const [t, m] of this.meshes) {
      m.visible = t.x0 < x1 + 20 && t.x0 + t.w > x0 - 20 && t.z0 < z1 + 20 && t.z0 + t.h > z0 - 20;
    }
  };
  dispose(): void {
    for (const t of [...this.meshes.keys()]) this.remove(t);
    this.material.dispose();
  }
}

/** Satellite tiles inside one ground texture. */
class PictureLayer {
  private readonly tiles = new Map<string, { rect: TileRect; mesh: THREE.Mesh | null; done: boolean }>();
  private readonly plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0.5);
  private loading = 0;
  private epoch = 0;
  private queue: { key: string; x: number; y: number }[] = [];
  /** Every tile of the last selection has arrived or failed. */
  settled = false;

  constructor(private readonly clip: GroundClip, private readonly zoom: number) {}

  select(x: number, z: number): void {
    const reach = this.clip.size * 0.6;
    const n = 2 ** this.zoom;
    const cu = tileU(x, this.zoom), cv = tileV(z, this.zoom);
    const r = tileU(x + reach, this.zoom) - cu;
    const wanted = new Set<string>();
    const list: { key: string; x: number; y: number; d: number }[] = [];
    for (let ty = Math.max(0, Math.floor(cv - r)); ty <= Math.min(n - 1, Math.floor(cv + r)); ty++) {
      for (let tx = Math.floor(cu - r); tx <= Math.floor(cu + r); tx++) {
        const key = `${tx}/${ty}`;
        wanted.add(key);
        if (!this.tiles.has(key)) list.push({ key, x: tx, y: ty, d: Math.hypot(tx + 0.5 - cu, ty + 0.5 - cv) });
      }
    }
    this.queue = list.sort((a, b) => a.d - b.d);
    for (const [key, t] of this.tiles) {
      if (wanted.has(key) || !t.done) continue;
      this.free(t.mesh);
      this.tiles.delete(key);
    }
    this.pump();
  }

  private pump(): void {
    while (this.loading < LOADING && this.queue.length > 0) {
      const { key, x, y } = this.queue.shift()!;
      const tile = { rect: tileRect(x, y, this.zoom), mesh: null as THREE.Mesh | null, done: false };
      this.tiles.set(key, tile);
      this.loading++;
      const from = this.epoch;
      fetchPicture(this.zoom, x, y).catch(() => null).then((image) => {
        if (from !== this.epoch) return image?.close();
        this.loading--;
        tile.done = true;
        if (image) {
          const map = new THREE.Texture(image);
          map.flipY = false;
          map.generateMipmaps = false;
          map.minFilter = THREE.LinearFilter;
          map.needsUpdate = true;
          const { x0, z0, w, h } = tile.rect;
          tile.mesh = new THREE.Mesh(this.plane, createPictureMaterial(map));
          tile.mesh.userData.map = map;
          tile.mesh.position.set(x0, 0, z0);
          tile.mesh.scale.set(w, 1, h);
          tile.mesh.frustumCulled = false;
          this.clip.scene.add(tile.mesh);
          this.clip.touch(x0, z0, x0 + w, z0 + h);
        }
        this.pump();
      });
    }
    this.settled = this.loading === 0 && this.queue.length === 0;
  }

  private free(mesh: THREE.Mesh | null): void {
    if (!mesh) return;
    this.clip.scene.remove(mesh);
    const map = mesh.userData.map as THREE.Texture;
    map.dispose();
    (map.image as ImageBitmap).close();
    (mesh.material as THREE.Material).dispose();
  }

  clear(): void {
    this.epoch++;
    this.loading = 0;
    this.queue = [];
    this.settled = false;
    for (const t of this.tiles.values()) this.free(t.mesh);
    this.tiles.clear();
  }

  dispose(): void {
    this.clear();
    this.plane.dispose();
  }
}

/** OpenStreetMap and satellite tiles around the camera. */
class MapStream {
  private readonly worker = new Worker(new URL("../systems/map.worker.ts", import.meta.url), { type: "module" });
  private readonly facades = new Facades();
  private facade: THREE.Material | null = null;
  private readonly tiles = new Map<string, Tile>();
  private readonly byId = new Map<number, Tile>();
  private readonly building = new Map<number, { tile: Tile; part: number }>();
  private readonly arrivals: { tile: Tile; part: number; mesh: CityMesh }[] = [];
  private readonly layers = [
    new RoadLayer(roadsNear, createRoadMaterial(roadsNear.texel), 0),
    new RoadLayer(roadsFar, createRoadMaterial(roadsFar.texel), 0),
    new RoadLayer(groundNear, createRoadOverlay(groundNear.texel), 1),
    new RoadLayer(groundNear, createWaterOverlay(), 0.5),
  ] as const;
  private readonly near = new PictureLayer(groundNear, Q.map.pictureZoom);
  private readonly far = new PictureLayer(groundFar, Q.map.pictureZoom - 2);
  private readonly last = new THREE.Vector3(Infinity, 0, 0);
  private readonly ahead = new THREE.Vector3();
  private readonly off: (() => void)[];
  private nextId = 1;
  private ready = false;
  private gone = false;

  constructor(private readonly root: THREE.Group) {
    this.post({ kind: "frame", frame: currentFrame() });
    this.off = [
      addReliefSink((tile) => this.post({ kind: "relief", tile })),
      onWorldChange((frame) => {
        this.clear();
        this.post({ kind: "frame", frame });
      }),
    ];
    this.worker.onmessage = ({ data }: MessageEvent<MapReply>) => this.receive(data);
    this.facades.get().then(
      (m) => {
        if (this.gone) this.facades.dispose();
        else this.facade = m;
      },
      (error: unknown) => console.warn("Buildings have no facades to wear", error),
    );
  }

  private post(message: MapRequest): void {
    this.worker.postMessage(message);
  }

  private receive(data: MapReply): void {
    if (data.kind === "built") {
      const job = this.building.get(data.id);
      this.building.delete(data.id);
      if (job) this.arrivals.push({ ...job, mesh: data.mesh });
      return;
    }
    const tile = this.byId.get(data.id);
    if (!tile) return;
    tile.state = "loaded";
    tile.counts = data.counts;
    landmarks.setTile(tile.key, data.names, tile, zToLat, xToLon);
    if (data.roads && data.roads.index.length > 0) {
      tile.roads = roadGeometry(data.roads);
      for (const l of this.layers) l.add(tile);
    }
    for (let i = 0; i < PARTS; i++) {
      const count = i === WHOLE ? data.counts.reduce((a, b) => a + b, 0) : data.counts[(i - 1) % QUARTERS];
      if (count === 0) tile.parts[i].state = "loaded";
    }
    this.last.x = Infinity;
  }

  private free(tile: Tile): void {
    for (const l of this.layers) l.remove(tile);
    tile.roads?.dispose();
    tile.parts.forEach((p, i) => this.freePart(tile, p, i));
    this.byId.delete(tile.id);
    landmarks.setTile(tile.key, null);
    this.tiles.delete(tile.key);
  }

  private freePart(tile: Tile, p: Part, i: number): void {
    if (!p.mesh) return;
    this.root.remove(p.mesh);
    p.mesh.geometry.dispose();
    p.mesh = null;
    p.state = "idle";
    if (i >= full(0)) setLiveSolids(`${tile.key}:${i}`, null);
  }

  private clear(): void {
    for (const t of [...this.tiles.values()]) this.free(t);
    this.building.clear();
    this.arrivals.length = 0;
    this.near.clear();
    this.far.clear();
    for (const c of [roadsNear, roadsFar, groundNear, groundFar]) c.release();
    roadsShown.value = groundShown.value = 0;
    this.last.x = Infinity;
    this.ready = false;
    setLiveMapReady(false);
  }

  private select(cam: THREE.Vector3): void {
    const reach = geo.real ? Q.map.reach : Math.min(Q.map.reach, 2600);
    const cu = tileU(cam.x, MAP_ZOOM), cv = tileV(cam.z, MAP_ZOOM);
    const r = tileU(cam.x + reach, MAP_ZOOM) - cu;
    for (let y = Math.floor(cv - r); y <= Math.floor(cv + r); y++) {
      for (let x = Math.floor(cu - r); x <= Math.floor(cu + r); x++) {
        const key = `${x}/${y}`;
        if (this.tiles.has(key)) continue;
        const rect = tileRect(x, y);
        if (gap(rect, cam.x, cam.z) > reach) continue;
        const tile: Tile = {
          ...rect, id: this.nextId++, key, state: "idle", counts: [], roads: null, drawn: [],
          parts: Array.from({ length: PARTS }, () => ({ state: "idle" as const, mesh: null, minY: 0, maxY: 0, occluded: false, nextCheck: 0 })),
        };
        this.tiles.set(key, tile);
        this.byId.set(tile.id, tile);
      }
    }
    for (const t of [...this.tiles.values()]) if (gap(t, cam.x, cam.z) > reach + 1500) this.free(t);

    const order = [...this.tiles.values()].sort((a, b) => gap(a, cam.x, cam.z) - gap(b, cam.x, cam.z));
    let loading = order.filter((t) => t.state === "asked").length;
    for (const t of order) {
      if (loading >= LOADING) break;
      if (t.state !== "idle") continue;
      t.state = "asked";
      loading++;
      const [x, y] = t.key.split("/").map(Number);
      this.post({ kind: "load", id: t.id, x, y });
    }

    let settled = true;
    for (const t of order) {
      const d = gap(t, cam.x, cam.z);
      if (t.state !== "loaded") {
        if (d < READY_RADIUS) settled = false;
        continue;
      }
      for (const i of t.drawn) if (t.parts[i].mesh) t.parts[i].mesh!.visible = false;
      t.drawn = this.pick(t, cam);
      if (d < READY_RADIUS && geo.real && t.parts[WHOLE].state !== "loaded" && !t.drawn.length) settled = false;
    }
    if (!this.ready && settled && (!geo.real || (this.near.settled && this.far.settled && this.building.size === 0 && this.arrivals.length === 0))) {
      this.ready = true;
      setLiveMapReady(true);
    }
  }

  /** Parts of a tile to draw; asks for the ones that are missing. */
  private pick(t: Tile, cam: THREE.Vector3): number[] {
    const wanted: number[] = [];
    let split = false;
    for (let q = 0; q < QUARTERS; q++) {
      const w = t.w / 2, h = t.h / 2;
      const d = Math.hypot(gap(t, cam.x, cam.z, w, h, t.x0 + (q & 1) * w, t.z0 + (q >> 1) * h), Math.max(0, cam.y - t.parts[WHOLE].maxY - 300));
      const near = d < Q.city.near * sceneDetail();
      split ||= near;
      wanted.push(near ? full(q) : boxes(q));
      // Keep the full quarter a little longer, so that circling does not rebuild it.
      if (d > Q.city.near * 1.6) this.freePart(t, t.parts[full(q)], full(q));
    }
    const list = split ? wanted : [WHOLE];
    for (const i of list) if (t.parts[i].state === "idle") this.ask(t, i);
    if (list.every((i) => t.parts[i].state === "loaded")) return list;
    // Until then, whatever covers the tile.
    if (t.parts[WHOLE].state === "loaded") return [WHOLE];
    return list.filter((i) => t.parts[i].state === "loaded");
  }

  private ask(tile: Tile, part: number): void {
    if (this.building.size >= BUILDING || !this.facade) return;
    const id = this.nextId++;
    tile.parts[part].state = "asked";
    this.building.set(id, { tile, part });
    const quarter = part === WHOLE ? -1 : (part - 1) % QUARTERS;
    const lod: CityLod = part >= full(0) ? 0 : 1;
    const build = () => this.post({ kind: "build", id, tile: tile.id, quarter, lod });
    if (geo.real) whenRelief(tile.x0 - 300, tile.z0 - 300, tile.x0 + tile.w + 300, tile.z0 + tile.h + 300, build);
    else build();
  }

  private arrive(): boolean {
    const next = this.arrivals.shift();
    if (!next) return false;
    const { tile, part, mesh } = next;
    if (this.tiles.get(tile.key) !== tile || !this.facade) return true;
    const p = tile.parts[part];
    p.state = "loaded";
    p.minY = mesh.minY;
    p.maxY = mesh.maxY;
    if (mesh.index.length > 0) {
      p.mesh = new THREE.Mesh(cityGeometry(mesh), this.facade);
      p.mesh.position.set(tile.x0, 0, tile.z0);
      p.mesh.updateMatrixWorld(true);
      p.mesh.matrixAutoUpdate = false;
      p.mesh.receiveShadow = true;
      p.mesh.visible = false;
      if (part >= full(0)) {
        castInto(p.mesh, ShadowLayer.NEAR, ShadowLayer.FAR);
        setLiveSolids(`${tile.key}:${part}`, { x: tile.x0, z: tile.z0, size: Math.max(tile.w, tile.h), solids: mesh.solids, corners: mesh.corners });
      }
      this.root.add(p.mesh);
    }
    return true;
  }

  update(renderer: Renderer, camera: THREE.Camera, dt: number): void {
    const cam = camera.position;
    const wanted = geo.real || Math.hypot(cam.x - ALGIERS_X, cam.z - ALGIERS_Z) < HOME_RANGE;
    everywhere.value = geo.real ? 1 : 0;
    algiersShown.value = geo.baked ? 1 : 0;
    if (!wanted) {
      if (this.tiles.size > 0) this.clear();
      return;
    }
    const arrived = this.arrive();
    if (arrived || this.last.distanceToSquared(cam) > SELECT_STEP ** 2 || (!this.ready && this.building.size < BUILDING)) {
      if (this.last.distanceToSquared(cam) > SELECT_STEP ** 2 && geo.real) {
        this.near.select(cam.x, cam.z);
        this.far.select(cam.x, cam.z);
      }
      this.select(cam);
      this.last.copy(cam);
    }

    // Look where the camera looks: the ground behind it needs no detail.
    camera.getWorldDirection(this.ahead).setY(0).normalize();
    const at = (clip: GroundClip, pixels: number, lead: number, show: RoadLayer["show"]) =>
      clip.update(renderer, pixels, cam.x + this.ahead.x * clip.size * lead, cam.z + this.ahead.z * clip.size * lead, dt, show);
    // One texture per frame at most: they are large.
    const drew =
      at(roadsNear, Q.map.roads, 0.3, this.layers[0].show) ||
      at(roadsFar, Q.map.roads, 0.3, this.layers[1].show) ||
      (geo.real && (at(groundNear, Q.map.ground, 0.15, (...square) => {
        this.layers[2].show(...square);
        this.layers[3].show(...square);
      }) || at(groundFar, Q.map.ground, 0, () => {})));
    if (drew) {
      const near = [...this.tiles.values()].some((t) => t.roads !== null);
      roadsShown.value = near ? 1 : 0;
      groundShown.value = geo.real ? 1 : 0;
    }

    for (const t of this.tiles.values()) {
      for (const i of t.drawn) {
        const p = t.parts[i];
        if (!p.mesh) continue;
        const q = (i - 1) % QUARTERS;
        const w = i === WHOLE ? t.w : t.w / 2, h = i === WHOLE ? t.h : t.h / 2;
        const x0 = t.x0 + (i === WHOLE ? 0 : (q & 1) * w), z0 = t.z0 + (i === WHOLE ? 0 : (q >> 1) * h);
        p.mesh.visible = worldCuller.testBox(p, x0 - 60, p.minY, z0 - 60, x0 + w + 60, p.maxY, z0 + h + 60);
      }
    }
  }

  dispose(): void {
    this.gone = true;
    for (const off of this.off) off();
    this.clear();
    this.worker.terminate();
    for (const l of this.layers) l.dispose();
    this.near.dispose();
    this.far.dispose();
    if (this.facade) this.facades.dispose();
    for (const c of [roadsNear, roadsFar, groundNear, groundFar]) c.dispose();
  }
}

/**
 * The real map of Algeria: streets and buildings from OpenStreetMap, ground
 * colours from Sentinel-2. In the home world it only adds the streets of Algiers.
 */
export function LiveMap() {
  const holder = useRef<THREE.Group>(null);
  useEffect(() => {
    const root = holder.current;
    if (!root) return;
    let stream: MapStream | null = null;
    const unsub = registerFrameTask(FrameStage.WORLD, (state, dt) => {
      const renderer = state.gl as unknown as Renderer;
      // The terrain samples these from its first frame on.
      for (const c of [roadsNear, roadsFar, groundNear, groundFar]) c.prepare(renderer);
      const p = state.camera.position;
      if (!stream && (geo.real || Math.hypot(p.x - ALGIERS_X, p.z - ALGIERS_Z) < HOME_RANGE)) stream = new MapStream(root);
      stream?.update(renderer, state.camera, dt);
    });
    return () => {
      unsub();
      stream?.dispose();
    };
  }, []);
  return <group ref={holder} />;
}
