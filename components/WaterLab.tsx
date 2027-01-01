"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { MeshStandardNodeMaterial, WebGPURenderer } from "three/webgpu";
import { texture, positionWorld, vec4, mix, vec3, smoothstep } from "three/tsl";
import { noiseTexture } from "@/game/effects/noiseTexture";
import {
  environmentSky, WATER_DEBUG_MODES, WATER_PRESETS, WATER_QUALITY, WaterSystem,
  type WaterDebugMode, type WaterPreset, type WaterResolution, type WaterSurface,
} from "@/game/water";

const LIGHTS = {
  day: { height: 42, sun: [5.2, 4.8, 4.2], zenith: [0.07, 0.2, 0.52], horizon: [0.56, 0.7, 0.86] },
  sunrise: { height: 7, sun: [4.2, 2.5, 1.2], zenith: [0.08, 0.15, 0.36], horizon: [0.95, 0.56, 0.36] },
  sunset: { height: 3, sun: [3.4, 1.3, 0.45], zenith: [0.06, 0.08, 0.24], horizon: [1.1, 0.4, 0.16] },
  night: { height: 34, sun: [0.34, 0.42, 0.6], zenith: [0.008, 0.014, 0.034], horizon: [0.03, 0.045, 0.085] },
} as const;
type Light = keyof typeof LIGHTS;

const PRESETS = Object.keys(WATER_PRESETS) as WaterPreset[];
const QUALITIES = Object.keys(WATER_QUALITY) as WaterResolution[];
const OPEN = new Set<WaterPreset>(["tropical-ocean", "deep-ocean", "stormy-sea"]);

interface Settings {
  preset: WaterPreset;
  light: Light;
  quality: WaterResolution;
  debug: WaterDebugMode;
  wind: number;
  rain: number;
}
const DEFAULTS: Settings = { preset: "tropical-ocean", light: "day", quality: "high", debug: "off", wind: 8, rain: 0 };

/** A sky as an HDR panorama, which also lights the scene. */
function panorama(light: Light, sun: THREE.Vector3): THREE.DataTexture {
  const { zenith, horizon, sun: colour } = LIGHTS[light];
  const w = 256, h = 128;
  const data = new Float32Array(w * h * 4);
  const d = new THREE.Vector3();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = ((y + 0.5) / h - 0.5) * Math.PI, u = ((x + 0.5) / w - 0.5) * Math.PI * 2;
    d.set(Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u));
    const low = Math.exp(-Math.max(0, d.y) * 5), near = Math.max(0, d.dot(sun));
    for (let c = 0; c < 3; c++) {
      const sky = zenith[c] + (horizon[c] - zenith[c]) * low * (0.6 + 0.4 * near);
      data[(y * w + x) * 4 + c] = d.y < -0.02 ? sky * 0.25 : sky + colour[c] * (near ** 180 * 0.5 + near ** 12 * 0.06);
    }
    data[(y * w + x) * 4 + 3] = 1;
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** One sky per light: the renderer prefilters each only once. */
const skies = new Map<Light, THREE.DataTexture>();
function skyOf(light: Light, sun: THREE.Vector3): THREE.DataTexture {
  const known = skies.get(light) ?? panorama(light, sun);
  skies.set(light, known);
  return known;
}

/** Ground height: an island with a shelf for open water, a basin for the rest. */
function bed(x: number, z: number, open: boolean): number {
  const r = Math.hypot(x, z);
  const bumps = Math.sin(x * 0.11) * Math.cos(z * 0.09) * 0.5 + Math.sin(x * 0.031 + 2) * Math.sin(z * 0.027) * 1.6;
  if (!open) return Math.min(16, Math.max(-5, (r - 62) * 0.16)) + bumps * 0.45 + Math.max(0, r - 130) * 0.12;
  const d = Math.hypot(x + 70, z + 90);
  return 11 * Math.exp(-((d / 55) ** 2)) - 1.2 - Math.min(26, Math.max(0, d - 90) * 0.13) + bumps * 0.6;
}

class Lab {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(55, 1, 0.3, 6000);
  private water: WaterSystem;
  private readonly sun = new THREE.Vector3();
  private readonly owned: { dispose(): void }[] = [];
  private readonly boat = new THREE.Group();
  private readonly buoys: THREE.Mesh[] = [];
  private surface: WaterSurface;
  private last = performance.now();
  private time = 0;
  readonly look = { yaw: 0.45, pitch: -0.13, x: 30, y: 5, z: 75 };

  constructor(private readonly renderer: WebGPURenderer, private readonly settings: Settings) {
    const s = settings;
    const { height, sun } = LIGHTS[s.light];
    const open = OPEN.has(s.preset);
    const pool = s.preset === "swimming-pool";
    this.sun.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - height), 2.55);
    const colour = new THREE.Color(...sun);
    const map = skyOf(s.light, this.sun);
    this.scene.background = this.scene.environment = map;

    const light = new THREE.DirectionalLight(colour, 1);
    light.position.copy(this.sun).multiplyScalar(200);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, far: 500 });
    light.shadow.normalBias = 0.3;
    this.scene.add(light);
    this.owned.push(light);

    const ground = new THREE.PlaneGeometry(900, 900, 300, 300).rotateX(-Math.PI / 2);
    const p = ground.getAttribute("position");
    for (let i = 0; i < p.count; i++) p.setY(i, pool ? this.pool(p.getX(i), p.getZ(i)) : bed(p.getX(i), p.getZ(i), open));
    ground.computeVertexNormals();
    const sand = new MeshStandardNodeMaterial({ roughness: 0.95 });
    const n = texture(noiseTexture());
    const wp = positionWorld;
    const grain = n.sample(wp.xz.div(9)).g.mul(0.5).add(0.72).mul(n.sample(wp.xz.div(47)).r.mul(0.5).add(0.75));
    const tiles = smoothstep(0.03, 0.06, wp.xz.add(wp.yy.mul(0.5)).fract().sub(0.5).abs().sub(0.5).abs().x);
    sand.colorNode = pool
      ? vec4(mix(vec3(0.45, 0.6, 0.66), vec3(0.72, 0.84, 0.88), tiles), 1)
      : vec4(mix(vec3(0.5, 0.42, 0.3), vec3(0.14, 0.2, 0.07), smoothstep(2.2, 4, wp.y)).mul(grain), 1);
    this.add(ground, sand);

    const box = new THREE.BoxGeometry(1, 1, 1);
    const post = new THREE.CylinderGeometry(0.35, 0.35, 9, 12);
    const red = new THREE.MeshStandardMaterial({ color: "#b8402c", roughness: 0.6 });
    const white = new THREE.MeshStandardMaterial({ color: "#e4ddcf", roughness: 0.8 });
    const wood = new THREE.MeshStandardMaterial({ color: "#6b4a2f", roughness: 0.9 });
    this.owned.push(box, post, red, white, wood);
    for (let i = 0; i < 9; i++) {
      const m = new THREE.Mesh(box, i % 3 ? white : red);
      const a = i * 0.5 - 0.6, r = open ? 30 : 96;
      const x = open ? -70 + Math.cos(a) * r * 0.9 : Math.cos(a + 2.6) * r, z = open ? -90 + Math.sin(a) * r * 0.9 : Math.sin(a + 2.6) * r;
      const h = 7 + ((i * 37) % 11);
      m.scale.set(7, h, 7);
      m.position.set(x, (pool ? 0 : bed(x, z, open)) + h / 2 - 1, z);
      this.cast(m);
    }
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(post, wood);
      m.position.set(12 + i * 4, 0, 52);
      this.cast(m);
    }
    const ball = new THREE.SphereGeometry(0.8, 24, 16);
    this.owned.push(ball);
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(ball, red);
      m.position.set(4 + i * 9, 0, 34 - i * 7);
      this.cast(m);
      this.buoys.push(m);
    }
    const hull = new THREE.Mesh(box, white), cabin = new THREE.Mesh(box, red);
    hull.scale.set(2.6, 1.6, 8);
    hull.position.y = 0.4;
    cabin.scale.set(1.8, 1.5, 2.6);
    cabin.position.set(0, 1.8, 0.8);
    this.boat.add(hull, cabin);
    this.boat.visible = !pool;
    this.cast(this.boat);

    [this.water, this.surface] = this.flood();
  }

  private flood(): [WaterSystem, WaterSurface] {
    const s = this.settings;
    const open = OPEN.has(s.preset);
    const colour = new THREE.Color(...LIGHTS[s.light].sun);
    const water = new WaterSystem(this.renderer, this.scene, this.camera, { quality: s.quality, sky: environmentSky(skyOf(s.light, this.sun), this.sun, colour) });
    this.scene.traverse((o) => water.reflection?.include(o));
    const surface = water.createSurface({ preset: s.preset, follow: open, size: open ? 5500 : 320, resolution: s.quality });
    if (s.preset === "river") {
      water.createWaterfall({ position: new THREE.Vector3(-20, 9, 14), heading: Math.PI, width: 12, height: 9.2 });
    }
    water.setDebug(s.debug);
    water.setWind({ direction: new THREE.Vector2(0.4, 0.9), speed: s.wind });
    water.setRain(s.rain);
    return [water, surface];
  }

  private pool(x: number, z: number): number {
    const inside = Math.abs(x - 15) < 34 && Math.abs(z - 38) < 24;
    return inside ? -1.4 - Math.max(0, x) * 0.03 : 0.35;
  }
  private add(g: THREE.BufferGeometry, m: THREE.Material): void {
    this.owned.push(g, m);
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }
  private cast(o: THREE.Object3D): void {
    o.traverse((m) => {
      m.castShadow = m.receiveShadow = true;
    });
    this.scene.add(o);
  }

  ripple(): void {
    this.water.addRipple({ position: new THREE.Vector3(8, 0, 45), strength: -0.6, radius: 1.6, foam: 0.7 });
  }
  setPreset(p: WaterPreset, seconds: number): void {
    this.surface.setPreset(p, seconds);
  }
  /** Only the water anew, to check that it cleans up after itself. */
  rebuildWater(): void {
    this.water.dispose();
    [this.water, this.surface] = this.flood();
  }
  stats() {
    return this.water.stats();
  }
  /** Difference between two heights that must agree: for automatic checks. */
  heightAt(x: number, z: number): number {
    return this.surface.heightAt(x, z);
  }

  frame(width: number, height: number): void {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dt;
    const { yaw, pitch, x, y, z } = this.look;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(x, y, z);
    this.camera.rotation.set(pitch, yaw, 0, "YXZ");

    for (const b of this.buoys) b.position.y = this.surface.heightAt(b.position.x, b.position.z) + 0.15;
    if (this.boat.visible) {
      const a = this.time * 0.3, r = 19;
      this.boat.position.set(14 + Math.cos(a) * r, 0, 30 - Math.sin(a) * r);
      this.boat.position.y = this.surface.heightAt(this.boat.position.x, this.boat.position.z) * 0.8;
      this.boat.rotation.y = a;
      const stern = this.boat.localToWorld(new THREE.Vector3(0, 0, 4));
      this.water.addWake({ position: stern, heading: a, speed: 5.7, width: 2.6, length: 8 }, dt);
    }
    this.water.update(dt, this.buoys[1].position);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.water.dispose();
    for (const o of this.owned) o.dispose();
  }
}

export function WaterLab() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [settings, setSettings] = useState<Settings>(() => {
    const q = new URLSearchParams(window.location.search);
    return {
      ...DEFAULTS, ...Object.fromEntries([...q].filter(([k]) => k in DEFAULTS).map(([k, v]) => [k, k === "wind" || k === "rain" ? Number(v) : v])),
    } as Settings;
  });
  const [text, setText] = useState("");
  const [renderer, setRenderer] = useState<WebGPURenderer | null>(null);

  useEffect(() => {
    const r = new WebGPURenderer({ canvas: canvas.current!, antialias: true });
    let gone = false;
    void r.init().then(() => {
      if (gone) return;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.shadowMap.enabled = true;
      setRenderer(r);
    });
    return () => {
      gone = true;
      setRenderer(null);
    };
  }, []);

  useEffect(() => {
    if (!renderer) return;
    const lab = new Lab(renderer, settings);
    (window as unknown as { __lab: unknown }).__lab = { lab, renderer };
    let shown = 0;
    void renderer.setAnimationLoop(() => {
      const w = window.innerWidth, h = window.innerHeight;
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) renderer.setSize(w, h);
      lab.frame(w, h);
      if (performance.now() - shown > 500) {
        shown = performance.now();
        const s = lab.stats();
        setText(`${(1000 / s.frameMs).toFixed(0)} fps · update ${s.updateMs.toFixed(2)} ms · ${s.drawCalls} draws · ${(s.triangles / 1000).toFixed(0)}k triangles · ${s.textures} textures · ${s.geometries} geometries`);
      }
    });
    return () => {
      void renderer.setAnimationLoop(null);
      lab.dispose();
    };
  }, [renderer, settings]);

  const choose = <K extends "preset" | "light" | "quality" | "debug">(key: K, options: readonly Settings[K][]) => (
    <label className="flex items-center justify-between gap-3">
      {key}
      <select className="rounded bg-black/40 px-2 py-1" value={settings[key]} onChange={(e) => setSettings({ ...settings, [key]: e.target.value as Settings[K] })}>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
  const slide = (key: "wind" | "rain", max: number) => (
    <label className="flex items-center justify-between gap-3">
      {key} {settings[key]}
      <input type="range" min={0} max={max} step={max / 20} value={settings[key]} onChange={(e) => setSettings({ ...settings, [key]: Number(e.target.value) })} />
    </label>
  );
  return (
    <div className="fixed inset-0 bg-black text-white">
      <canvas ref={canvas} className="h-full w-full" />
      <div id="panel" className="absolute left-4 top-4 flex w-64 flex-col gap-2 rounded-lg bg-black/60 p-4 text-sm">
        {choose("preset", PRESETS)}
        {choose("light", Object.keys(LIGHTS) as Light[])}
        {choose("quality", QUALITIES)}
        {choose("debug", WATER_DEBUG_MODES)}
        {slide("wind", 20)}
        {slide("rain", 1)}
        <button className="rounded bg-white/20 px-3 py-1.5" onClick={() => (window as unknown as { __lab: { lab: Lab } }).__lab.lab.ripple()}>Drop a stone</button>
        <p id="stats" className="text-xs text-white/85">{text}</p>
      </div>
    </div>
  );
}
