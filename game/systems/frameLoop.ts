import type { RootState } from "@react-three/fiber";

/**
 * Deterministic per-frame execution pipeline.
 *
 * Previously, scene subsystems registered independent `useFrame` hooks with
 * default priority 0, causing Environment/Terrain/Clouds (mounted before
 * FlightRig) to lag 1 frame behind aircraft and camera motion.
 *
 * All frame-driven systems register into one of four explicit stages, stepped
 * once per frame in strict order by <Scene>:
 *   1. SIM         — input polling, fixed-step physics, ground probes, camera
 *   2. WORLD       — camera frustum/occlusion update, terrain chunks, scenery, clouds
 *   3. ENVIRONMENT — sky dome, sun, tracking shadow light
 *   4. EFFECTS     — propeller/engine, particles/debris
 */
export const enum FrameStage {
  SIM = 0,
  WORLD = 1,
  ENVIRONMENT = 2,
  EFFECTS = 3,
}

export type FrameTask = (state: RootState, dt: number) => void;

const stages: [FrameTask[], FrameTask[], FrameTask[], FrameTask[]] = [
  [],
  [],
  [],
  [],
];

/** Register a callback for a stage; returns an unsubscribe function. */
export function registerFrameTask(
  stage: FrameStage,
  task: FrameTask,
): () => void {
  const list = stages[stage];
  list.push(task);
  return () => {
    const idx = list.indexOf(task);
    if (idx >= 0) list.splice(idx, 1);
  };
}

/** Step all registered stages in deterministic order. Called once by <Scene>. */
export function runFramePipeline(state: RootState, rawDelta: number): void {
  const dt = Math.min(rawDelta, 0.05);
  for (let s = 0; s < 4; s++) {
    const list = stages[s];
    for (let i = 0; i < list.length; i++) {
      list[i](state, dt);
    }
  }
}
