import {
  HOME_BASE_ELEVATION,
  RUNWAY_X,
  RUNWAY_Z,
} from "@/lib/constants";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";

/**
 * Home airstrip coordinates & elevation.
 *
 * Because the procedural world carves a smooth, flat valley plateau directly
 * around (RUNWAY_X, RUNWAY_Z) at HOME_BASE_ELEVATION, homeBase resolves in
 * O(1) with zero startup raycast hitch (replacing the legacy 6,615-raycast
 * search loop).
 */
export const homeBase = {
  x: RUNWAY_X,
  z: RUNWAY_Z,
  ground: HOME_BASE_ELEVATION,
  resolved: false,
};

/** Resolve and lock the home airfield elevation cleanly in O(1). */
export function resolveHomeBase(): boolean {
  if (homeBase.resolved) return true;
  homeBase.x = RUNWAY_X;
  homeBase.z = RUNWAY_Z;
  homeBase.ground = sampleTerrainHeight(RUNWAY_X, RUNWAY_Z);
  homeBase.resolved = true;
  return true;
}
