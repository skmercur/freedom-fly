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

/** Height of the roof above (x, z), or -Infinity in the open. */
export function roofHeightAt(x: number, z: number): number {
  let top = -Infinity;
  if (cells.size === 0) return top;
  const u = x - ALGIERS_X;
  const v = z - ALGIERS_Z;
  for (let iz = Math.floor((v - OVERHANG) / CITY_CELL); iz <= Math.floor((v + OVERHANG) / CITY_CELL); iz++) {
    for (let ix = Math.floor((u - OVERHANG) / CITY_CELL); ix <= Math.floor((u + OVERHANG) / CITY_CELL); ix++) {
      const cell = cells.get(key(ix, iz));
      if (!cell) continue;
      const s = cell.solids;
      const c = cell.corners;
      const px = u - ix * CITY_CELL;
      const pz = v - iz * CITY_CELL;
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
    }
  }
  return top;
}
