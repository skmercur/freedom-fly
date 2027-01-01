import * as THREE from "three";
import type { RootState } from "@react-three/fiber";
import { cullingStats } from "@/game/systems/culling";
import { groundHeightAt } from "@/game/systems/terrain";
import { flight, resetFlight } from "@/game/systems/flight";

/**
 * Development-only inspection handle (`window.__ff`).
 *
 * Lets a browser script pin the camera to a repeatable viewpoint and read live
 * renderer/culling counters. `installDevProbe` is only ever called when
 * `NODE_ENV !== "production"`, so nothing is exposed in the shipped export.
 */
export interface DevView {
  eye: [number, number, number];
  look: [number, number, number];
  fov?: number;
}

interface DevProbe {
  view: DevView | null;
  state: RootState | null;
  flight: typeof flight;
  reset: typeof resetFlight;
  ground: typeof groundHeightAt;
  stats: typeof cullingStats;
}

const probe: DevProbe = {
  view: null,
  state: null,
  flight,
  reset: resetFlight,
  ground: groundHeightAt,
  stats: cullingStats,
};

export function installDevProbe(): void {
  (window as unknown as { __ff: DevProbe }).__ff = probe;
}

/** Override the chase camera with the pinned viewpoint, if one is set. */
export function applyDevView(state: RootState): void {
  probe.state = state;
  const v = probe.view;
  if (!v) return;
  const cam = state.camera as THREE.PerspectiveCamera;
  cam.position.fromArray(v.eye);
  cam.up.set(0, 1, 0);
  cam.lookAt(v.look[0], v.look[1], v.look[2]);
  if (v.fov && cam.fov !== v.fov) {
    cam.fov = v.fov;
    cam.updateProjectionMatrix();
  }
}
