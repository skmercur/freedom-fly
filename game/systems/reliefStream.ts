import { tileU, tileV } from "@/game/systems/geo";
import {
  addReliefTile,
  clearRelief,
  hasReliefTile,
  reliefTiles,
  RELIEF_SIZE,
  RELIEF_ZOOM,
  type ReliefTile,
} from "@/game/systems/relief";
import type { ReliefReply, ReliefRequest } from "@/game/systems/relief.worker";
import { onWorldChange } from "@/game/systems/world";

/**
 * Main-thread owner of the relief: loads tiles on demand, keeps the copy the
 * simulation samples, and passes every tile on to the worker pools.
 */
type Sink = (tile: ReliefTile | null) => void;

/** Tiles kept across a change of place; about 200 kB each, in every thread. */
const KEEP = 40;

const sinks = new Set<Sink>();
const asked = new Set<string>();
let waiting: { missing: Set<string>; run: () => void }[] = [];
let worker: Worker | null = null;
let count = 0;
let warned = false;

function start(): Worker {
  const w = new Worker(new URL("./relief.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data: { tile, failed } }: MessageEvent<ReliefReply>) => {
    const key = `${tile.x}/${tile.y}`;
    asked.delete(key);
    if (failed && !warned) {
      warned = true;
      console.warn("Some relief of Algeria could not be loaded; the ground there is flat");
    }
    addReliefTile(tile);
    count++;
    for (const s of sinks) s(tile);
    const ready = waiting.filter((v) => v.missing.delete(key) && v.missing.size === 0);
    if (ready.length === 0) return;
    waiting = waiting.filter((v) => v.missing.size > 0);
    for (const r of ready) r.run();
  };
  return w;
}

/** Give a worker every tile there is and will be. A null means: forget them all. */
export function addReliefSink(sink: Sink): () => void {
  sinks.add(sink);
  for (const t of reliefTiles()) sink(t);
  return () => {
    sinks.delete(sink);
  };
}

/** Run `done` once the relief under a rectangle is known to every sink. */
export function whenRelief(x0: number, z0: number, x1: number, z1: number, done: () => void): void {
  const edge = 1.5 / RELIEF_SIZE;
  const missing = new Set<string>();
  const v1 = Math.floor(tileV(z1, RELIEF_ZOOM) + edge);
  const u1 = Math.floor(tileU(x1, RELIEF_ZOOM) + edge);
  for (let y = Math.floor(tileV(z0, RELIEF_ZOOM) - edge); y <= v1; y++) {
    for (let x = Math.floor(tileU(x0, RELIEF_ZOOM) - edge); x <= u1; x++) {
      if (hasReliefTile(x, y)) continue;
      const key = `${x}/${y}`;
      missing.add(key);
      if (asked.has(key)) continue;
      asked.add(key);
      worker ??= start();
      worker.postMessage({ x, y } satisfies ReliefRequest);
    }
  }
  if (missing.size === 0) done();
  else waiting.push({ missing, run: done });
}

// Tiles are addressed by their place on Earth, so they outlive the frame.
onWorldChange(() => {
  waiting = [];
  if (count <= KEEP) return;
  count = 0;
  clearRelief();
  for (const s of sinks) s(null);
});
