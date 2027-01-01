import * as THREE from "three";
import { ALGIERS_X, ALGIERS_Z, LABELS } from "@/lib/constants";
import { worldCuller } from "@/game/systems/culling";
import { geo, latToZ, lonToX } from "@/game/systems/geo";
import { LANDMARK_LIST, type LandmarkKind } from "@/game/systems/landmarkList";
import type { MapName } from "@/game/systems/mapNames";
import { AIRPORTS, between, TOWNS } from "@/game/systems/places";
import { groundHeightAt } from "@/game/systems/terrain";

/**
 * Names over the landscape: picks the places worth a label and keeps the labels
 * apart. `game/ui/Landmarks.tsx` draws them.
 */

/** What a label says, how far it carries (metres) and how much it matters. */
const KINDS: Readonly<Record<LandmarkKind, { word: string; range: number; weight: number }>> = {
  town: { word: "Town", range: 26000, weight: 1.1 },
  airport: { word: "Airport", range: 24000, weight: 1.5 },
  mountain: { word: "Mountain", range: 32000, weight: 1.3 },
  lake: { word: "Lake", range: 16000, weight: 1 },
  island: { word: "Island", range: 14000, weight: 1.1 },
  cape: { word: "Cape", range: 14000, weight: 1 },
  dam: { word: "Dam", range: 12000, weight: 1.2 },
  ruins: { word: "Ancient site", range: 11000, weight: 1.4 },
  castle: { word: "Fortress", range: 8000, weight: 1.3 },
  stadium: { word: "Stadium", range: 9000, weight: 1.4 },
  mosque: { word: "Mosque", range: 6500, weight: 1 },
  church: { word: "Church", range: 6500, weight: 1.1 },
  monument: { word: "Monument", range: 7500, weight: 1.3 },
  museum: { word: "Museum", range: 4500, weight: 1 },
  bridge: { word: "Bridge", range: 7000, weight: 1.3 },
  lighthouse: { word: "Lighthouse", range: 9000, weight: 1.2 },
  theatre: { word: "Theatre", range: 4000, weight: 0.9 },
  garden: { word: "Garden", range: 5000, weight: 0.9 },
  waterfall: { word: "Waterfall", range: 7000, weight: 1.2 },
  cave: { word: "Cave", range: 5000, weight: 1 },
  port: { word: "Port", range: 11000, weight: 1.2 },
  university: { word: "University", range: 4500, weight: 0.8 },
  station: { word: "Railway station", range: 4000, weight: 0.8 },
  hospital: { word: "Hospital", range: 3000, weight: 0.6 },
  sight: { word: "Sight", range: 4500, weight: 0.9 },
  hall: { word: "Town hall", range: 2500, weight: 0.6 },
};
/** Names from map tiles are less known: they carry this share of the range. */
const MINOR = 0.45;
/** Labels of large areas go once you are above them (metres). */
const NEAREST: Partial<Record<LandmarkKind, number>> = { town: 2200, airport: 700, mountain: 700, lake: 700 };
/** The same name this close together is the same place (metres). */
const SAME = 10000;
/** A place from a map tile this close to a known one of its kind is that one (metres). */
const TWIN = 350;
/** Large towns keep their name when a site inside them shares it. */
const LARGE_TOWNS = 120;
/** In the generated home world only Algiers is real, this far around its centre (metres). */
const HOME_REACH = 9000;

export interface LabelSource {
  name: string;
  kind: LandmarkKind;
  lat: number;
  lon: number;
  range: number;
  weight: number;
  x: number;
  y: number;
  z: number;
  /** -1 until its height is known. */
  checked: number;
  hidden: boolean;
  score: number;
}

/** One label on screen, in CSS pixels. */
export interface Label {
  source: LabelSource | null;
  /** The place itself. */
  x: number;
  y: number;
  /** Height of the text above it. */
  lift: number;
  metres: number;
  opacity: number;
}

/** Parts of the screen that belong to the instruments (pixels). */
export interface LabelMargins {
  top: number;
  bottom: number;
  cornerWidth: number;
  cornerHeight: number;
}

const plain = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
const source = (name: string, kind: LandmarkKind, lat: number, lon: number, range: number, weight: number): LabelSource => ({
  name, kind, lat, lon, range, weight, x: 0, y: 0, z: 0, checked: -1, hidden: false, score: 0,
});

/** Every label known in advance. */
export function knownLabels(): LabelSource[] {
  const towns = TOWNS.map((t, i) => ({ t, key: plain(t.name), big: 1 - i / TOWNS.length, large: i < LARGE_TOWNS, gone: false }));
  const out: LabelSource[] = [];
  for (const l of LANDMARK_LIST) {
    const key = plain(l.name);
    const town = l.kind === "ruins" ? towns.find((t) => t.key === key && between(t.t.lat, t.t.lon, l.lat, l.lon) < SAME) : undefined;
    if (town?.large) continue;
    if (town) town.gone = true;
    const fame = Math.min(1, Math.log2(1 + l.articles) / 5);
    const k = KINDS[l.kind];
    out.push(source(l.name, l.kind, l.lat, l.lon, k.range * (0.7 + 0.5 * fame), k.weight * (0.8 + 0.8 * fame)));
  }
  for (const { t, big, gone } of towns) {
    if (!gone) out.push(source(t.name, "town", t.lat, t.lon, KINDS.town.range * (0.35 + 0.65 * big ** 3), KINDS.town.weight * (0.5 + 0.7 * big ** 2)));
  }
  for (const a of AIRPORTS) out.push(source(`${a.name} airport`, "airport", a.lat, a.lon, KINDS.airport.range, KINDS.airport.weight));
  return out;
}

const _p = new THREE.Vector3();
const _eye = new THREE.Vector3();
/** Labels are chosen again this often (seconds). */
const PICK_EVERY = 0.3;
/** The full list is searched for what is in range this often (seconds). */
const SEARCH_EVERY = 1.5;
/** Places considered after a search. */
const SHORTLIST = 70;
const LEVELS = [26, 62, 98] as const;
/** Width of a letter and height of a label (pixels). */
const LETTER = 7.4;
const TALL = 36;

/** Chooses and places the labels. The pool never grows, so the page can keep its elements. */
export class Landmarks {
  readonly labels: Label[];
  private known: LabelSource[] | null = null;
  private readonly tiles = new Map<string, LabelSource[]>();
  private near: LabelSource[] = [];
  private frame = "";
  private search = 0;
  private pick = 0;
  private turn = 0;
  private readonly taken: { x0: number; y0: number; x1: number; y1: number }[] = [];

  constructor(size: number) {
    this.labels = Array.from({ length: size }, () => ({ source: null, x: 0, y: 0, lift: LEVELS[0], metres: 0, opacity: 0 }));
  }

  /** Names of a map tile, or null once it is dropped. */
  setTile(key: string, names: readonly MapName[] | null, rect?: { x0: number; z0: number; w: number; h: number }, toLat?: (z: number) => number, toLon?: (x: number) => number): void {
    this.search = 0;
    if (!names || !rect || !toLat || !toLon) {
      this.tiles.delete(key);
      return;
    }
    this.known ??= knownLabels();
    const list: LabelSource[] = [];
    for (const n of names) {
      const lat = toLat(rect.z0 + n.v * rect.h), lon = toLon(rect.x0 + n.u * rect.w);
      const name = plain(n.name);
      const twin = (o: LabelSource) => Math.abs(o.lat - lat) < 0.1 && ((d) => (d < TWIN && o.kind === n.kind) || (d < 1500 && plain(o.name) === name))(between(o.lat, o.lon, lat, lon));
      if (list.some(twin) || this.known.some(twin)) continue;
      const k = KINDS[n.kind];
      list.push(source(n.name, n.kind, lat, lon, k.range * MINOR, k.weight * 0.6));
    }
    this.tiles.set(key, list);
  }

  update(dt: number, camera: THREE.PerspectiveCamera, width: number, height: number, margins: LabelMargins): void {
    camera.getWorldPosition(_eye);
    const frame = `${geo.real}/${geo.lat}/${geo.lon}`;
    if (frame !== this.frame) {
      this.frame = frame;
      this.search = 0;
      for (const l of this.labels) l.source = null;
    }
    if ((this.search -= dt) <= 0) {
      this.search = SEARCH_EVERY;
      this.pick = 0;
      this.find();
    }
    this.look();
    for (const l of this.labels) if (l.source) this.project(l, camera, width, height);
    if ((this.pick -= dt) <= 0) {
      this.pick = PICK_EVERY;
      this.choose(camera, width, height, margins);
    }
  }

  clear(): void {
    for (const l of this.labels) l.source = null;
    this.search = 0;
  }

  /** Everything in range, the most important first. */
  private find(): void {
    this.known ??= knownLabels();
    const near: LabelSource[] = [];
    const consider = (s: LabelSource) => {
      const x = lonToX(s.lon), z = latToZ(s.lat);
      const d = Math.hypot(x - _eye.x, z - _eye.z);
      if (d > s.range || (!geo.real && Math.hypot(x - ALGIERS_X, z - ALGIERS_Z) > HOME_REACH)) return;
      if (x !== s.x || z !== s.z) {
        s.x = x;
        s.z = z;
        s.checked = -1;
      }
      s.score = s.weight * (1.25 - d / s.range);
      near.push(s);
    };
    this.known.forEach(consider);
    for (const list of this.tiles.values()) list.forEach(consider);
    this.near = near.sort((a, b) => b.score - a.score).slice(0, SHORTLIST);
  }

  /** Height and line of sight, one place per frame: both sample the terrain. */
  private look(): void {
    if (this.near.length === 0) return;
    this.turn = (this.turn + 1) % this.near.length;
    const fresh = this.near.find((s) => s.checked < 0);
    const s = fresh ?? this.near[this.turn];
    // Roofs and relief load late: look again every time round.
    s.y = groundHeightAt(s.x, s.z) + LABELS.above;
    s.checked = 1;
    s.hidden = Math.hypot(s.x - _eye.x, s.z - _eye.z) > 600 && worldCuller.sightlineBlocked(s.x, s.y + 20, s.z);
  }

  private project(l: Label, camera: THREE.PerspectiveCamera, width: number, height: number): boolean {
    const s = l.source!;
    _p.set(s.x, s.y, s.z);
    l.metres = _p.distanceTo(_eye);
    _p.project(camera);
    // Three's WebGPU depth runs 0..1, WebGL's -1..1: behind the camera is above 1 in both.
    const shown = _p.z < 1 && Math.abs(_p.x) < 1.02 && Math.abs(_p.y) < 1.02;
    l.x = (_p.x * 0.5 + 0.5) * width;
    l.y = (0.5 - _p.y * 0.5) * height;
    const far = THREE.MathUtils.clamp((1 - l.metres / s.range) * 6, 0, 1);
    l.opacity = shown && !s.hidden ? 0.35 + 0.65 * far : 0;
    return shown;
  }

  private choose(camera: THREE.PerspectiveCamera, width: number, height: number, margins: LabelMargins): void {
    const before = new Map<LabelSource, number>();
    for (const l of this.labels) if (l.source) before.set(l.source, l.lift);
    // Labels that are up stay up unless something clearly better comes.
    const order = this.near.filter((s) => s.checked > 0 && !s.hidden).sort((a, b) =>
      b.score * (before.has(b) ? 1.35 : 1) - a.score * (before.has(a) ? 1.35 : 1));
    // The instruments in the upper corners.
    const { cornerWidth: w, cornerHeight: h } = margins;
    this.taken.length = 0;
    this.taken.push({ x0: 0, y0: 0, x1: w, y1: h }, { x0: width - w, y0: 0, x1: width, y1: h / 2 });
    const kept = new Map<LabelSource, number>();
    const trial: Label = { source: null, x: 0, y: 0, lift: 0, metres: 0, opacity: 0 };
    for (const s of order) {
      if (kept.size >= this.labels.length) break;
      trial.source = s;
      if (!this.project(trial, camera, width, height) || trial.metres < (NEAREST[s.kind] ?? 120)) continue;
      const half = (Math.max(s.name.length, 16) * LETTER) / 2;
      const old = before.get(s);
      for (const lift of old === undefined ? LEVELS : [old, ...LEVELS]) {
        const box = { x0: trial.x - half, x1: trial.x + half, y0: trial.y - lift - TALL, y1: trial.y - lift };
        if (box.x0 < 8 || box.x1 > width - 8 || box.y0 < margins.top || trial.y > height - margins.bottom) continue;
        if (this.taken.some((t) => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0)) continue;
        // Keep other labels off the leader line as well.
        this.taken.push(box, { x0: trial.x - 4, x1: trial.x + 4, y0: box.y1, y1: trial.y });
        kept.set(s, lift);
        break;
      }
    }
    // Each place keeps its element for as long as it is shown.
    for (const l of this.labels) {
      if (!l.source) continue;
      const lift = kept.get(l.source);
      if (lift === undefined) l.source = null;
      else {
        l.lift = lift;
        kept.delete(l.source);
      }
    }
    for (const [s, lift] of kept) {
      const free = this.labels.find((l) => !l.source);
      if (!free) break;
      free.source = s;
      free.lift = lift;
      this.project(free, camera, width, height);
    }
  }
}

const PALACE = /palace|palais|dar |villa/i;
/** "Stadium · 3.2 km" */
export function describeLabel(s: LabelSource, metres: number): string {
  const km = metres / 1000;
  const word = s.kind === "castle" && PALACE.test(s.name) ? "Palace" : KINDS[s.kind].word;
  return `${word} · ${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/** The labels of the flight; map tiles add their names as they load. */
export const landmarks = new Landmarks(LABELS.most);
