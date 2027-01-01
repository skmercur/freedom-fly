import { SCENERY_CELL_SIZE } from "@/lib/constants";

/**
 * Tree collision against the same scatter data the forest is drawn from.
 * <Scenery> registers a lookup; the simulation never touches rendering state.
 */
type TreeLookup = (cx: number, cz: number) => Float32Array | null;

const STRIDE = 4;
/** Authored tree heights by species; matches the forest materials. */
export const TREE_HEIGHTS = [21, 17, 13] as const;

let lookup: TreeLookup | null = null;

export function setTreeLookup(fn: TreeLookup | null): void {
  lookup = fn;
}

/** Visit every tree trunk within `radius` of (x, z). */
export function forEachTree(
  x: number,
  z: number,
  radius: number,
  visit: (x: number, y: number, z: number, height: number) => void,
): void {
  const S = SCENERY_CELL_SIZE;
  for (let cz = Math.floor((z - radius) / S); cz <= Math.floor((z + radius) / S); cz++) {
    for (let cx = Math.floor((x - radius) / S); cx <= Math.floor((x + radius) / S); cx++) {
      const trees = lookup?.(cx, cz);
      if (!trees) continue;
      for (let i = 0; i < trees.length; i += STRIDE) {
        if ((trees[i] - x) ** 2 + (trees[i + 2] - z) ** 2 > radius * radius) continue;
        const species = Math.floor(trees[i + 3] / 1000);
        const scale = Math.floor(trees[i + 3] - species * 1000) / 100;
        const height = TREE_HEIGHTS[species] * scale;
        if (height >= 5) visit(trees[i], trees[i + 1], trees[i + 2], height);
      }
    }
  }
}

/** True if a sphere of `radius` at (x, y, z) touches a tree crown. */
export function hitsTree(x: number, y: number, z: number, radius: number): boolean {
  const trees = lookup?.(
    Math.floor(x / SCENERY_CELL_SIZE),
    Math.floor(z / SCENERY_CELL_SIZE),
  );
  if (!trees) return false;
  for (let i = 0; i < trees.length; i += STRIDE) {
    const dx = trees[i] - x;
    const dz = trees[i + 2] - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 36) continue;
    const species = Math.floor(trees[i + 3] / 1000);
    const scale = Math.floor(trees[i + 3] - species * 1000) / 100;
    const height = TREE_HEIGHTS[species] * scale;
    // Shrubs brush past; only real trunks and crowns stop an aircraft.
    if (height < 5) continue;
    const t = (y - trees[i + 1]) / height;
    if (t < 0 || t > 1) continue;
    const reach = height * 0.13 * (1 - t) + 0.3 + radius;
    if (d2 < reach * reach) return true;
  }
  return false;
}
