import type { ScatterData, TileData } from "@/game/systems/worldTiles";
import { quality } from "@/game/systems/quality";
import type { WorldReply, WorldRequest } from "@/game/systems/world.worker";

/**
 * Small priority-scheduled worker pool for world generation.
 *
 * Jobs wait on the main thread and are handed out nearest-first, two per worker,
 * so a fast turn re-prioritises what is still queued. Each scene system owns its
 * own pool instance and disposes it on unmount.
 */
type Job = {
  request: WorldRequest;
  priority: number;
  resolve: (data: TileData | ScatterData) => void;
};

const IN_FLIGHT_PER_WORKER = 2;

export class WorldWorkerPool {
  private workers: { worker: Worker; busy: number }[] = [];
  private queue: Job[] = [];
  private pending = new Map<number, { job: Job; slot: number }>();
  private nextId = 1;

  constructor(count: number) {
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL("./world.worker.ts", import.meta.url), {
        type: "module",
      });
      const slot = i;
      worker.onmessage = (e: MessageEvent<WorldReply>) => {
        const entry = this.pending.get(e.data.id);
        this.workers[slot].busy--;
        if (entry) {
          this.pending.delete(e.data.id);
          entry.job.resolve(e.data.data);
        }
        this.pump();
      };
      worker.onerror = (e) => {
        console.error("World worker failed:", e.message);
      };
      this.workers.push({ worker, busy: 0 });
    }
  }

  get outstanding(): number {
    return this.queue.length + this.pending.size;
  }

  tile(
    x: number,
    z: number,
    size: number,
    priority: number,
    resolve: (d: TileData) => void,
  ): void {
    this.push({ id: this.nextId++, kind: "tile", x, z, size }, priority, (d) =>
      resolve(d as TileData),
    );
  }

  scatter(
    cx: number,
    cz: number,
    priority: number,
    resolve: (d: ScatterData) => void,
  ): void {
    this.push({ id: this.nextId++, kind: "scatter", cx, cz }, priority, (d) =>
      resolve(d as ScatterData),
    );
  }

  dispose(): void {
    for (const w of this.workers) w.worker.terminate();
    this.workers = [];
    this.queue = [];
    this.pending.clear();
  }

  private push(
    request: WorldRequest,
    priority: number,
    resolve: Job["resolve"],
  ): void {
    const job: Job = { request, priority, resolve };
    // Insertion into a list sorted ascending; the best job is popped off the end.
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.queue[mid].priority > priority) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, job);
    this.pump();
  }

  private pump(): void {
    for (let i = 0; i < this.workers.length && this.queue.length > 0; i++) {
      const w = this.workers[i];
      while (w.busy < IN_FLIGHT_PER_WORKER && this.queue.length > 0) {
        const job = this.queue.pop()!;
        this.pending.set(job.request.id, { job, slot: i });
        w.busy++;
        w.worker.postMessage(job.request);
      }
    }
  }
}

/** Leave cores for the main and GPU threads. */
export function worldWorkerCount(): number {
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(quality().maxWorkers, cores - 3));
}
