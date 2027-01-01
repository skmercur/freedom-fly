import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { CITY_CELL, SOLID_STRIDE } from "@/game/systems/cityBuilder";

/**
 * What the simulation knows of the streamed city: whether it has arrived, and
 * the outlines of the buildings near the camera. <City> fills it in.
 */
interface Solids {
  solids: Float32Array;
  corners: Float32Array;
}

const cells = new Map<number, Solids>();
let ready = false;

const key = (ix: number, iz: number) => (ix + 512) * 1024 + iz + 512;

export function setCityReady(value: boolean): void {
  ready = value;
}
/** True once everything in view around the camera is in place. */
export function cityReady(): boolean {
  return ready;
}

export function setCitySolids(ix: number, iz: number, data: Solids | null): void {
  if (data) cells.set(key(ix, iz), data);
  else cells.delete(key(ix, iz));
}

/** Buildings can stick out of the cell they belong to by this much (metres). */
const OVERHANG = 80;

/** Buildings of the live map, by any key; positions are relative to (x, z). */
interface LiveSolids extends Solids {
  x: number;
  z: number;
  size: number;
}
const live = new Map<string, LiveSolids>();
let liveReady = false;

export function setLiveSolids(id: string, data: LiveSolids | null): void {
  if (data) live.set(id, data);
  else live.delete(id);
}
/** True once the map around the camera is in place. */
export const liveMapReady = (): boolean => liveReady;
export function setLiveMapReady(value: boolean): void {
  liveReady = value;
}

/** Highest roof of one set of outlines above a point, or `top` if that is higher. */
function roofOf({ solids: s, corners: c }: Solids, px: number, pz: number, top: number): number {
  for (let i = 0; i < s.length; i += SOLID_STRIDE) {
    if (px < s[i] || px > s[i + 2] || pz < s[i + 1] || pz > s[i + 3] || s[i + 4] <= top) continue;
    const first = s[i + 5];
    const n = s[i + 6];
    let inside = false;
    for (let a = 0, b = n - 1; a < n; b = a++) {
      const ax = c[(first + a) * 2], az = c[(first + a) * 2 + 1];
      const bx = c[(first + b) * 2], bz = c[(first + b) * 2 + 1];
      if (az > pz !== bz > pz && px < ((bx - ax) * (pz - az)) / (bz - az) + ax) inside = !inside;
    }
    if (inside) top = s[i + 4];
  }
  return top;
}

/** Height of the roof above (x, z), or -Infinity in the open. */
export function roofHeightAt(x: number, z: number): number {
  let top = -Infinity;
  for (const t of live.values()) {
    const px = x - t.x;
    const pz = z - t.z;
    if (px < -OVERHANG || pz < -OVERHANG || px > t.size + OVERHANG || pz > t.size + OVERHANG) continue;
    top = roofOf(t, px, pz, top);
  }
  if (cells.size === 0) return top;
  const u = x - ALGIERS_X;
  const v = z - ALGIERS_Z;
  for (let iz = Math.floor((v - OVERHANG) / CITY_CELL); iz <= Math.floor((v + OVERHANG) / CITY_CELL); iz++) {
    for (let ix = Math.floor((u - OVERHANG) / CITY_CELL); ix <= Math.floor((u + OVERHANG) / CITY_CELL); ix++) {
      const cell = cells.get(key(ix, iz));
      if (!cell) continue;
      top = roofOf(cell, u - ix * CITY_CELL, v - iz * CITY_CELL, top);
    }
  }
  return top;
}
