"use client";

import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { AdaptiveResolution, setSceneDetail } from "@/game/systems/adaptiveResolution";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { quality } from "@/game/systems/quality";
import { Scene } from "@/game/systems/Scene";
import { useGameStore } from "@/stores/gameStore";
import { COLORS, FOV_BASE, TONE_EXPOSURE } from "@/lib/constants";

/**
 * Three's WebGL2 fallback has no entry for `MaxEquation` and passes undefined
 * instead. The street textures merge roads with it (roadMaterials.ts).
 */
function addMaxBlending(context: unknown): void {
  if (!(context instanceof WebGL2RenderingContext)) return;
  const set = context.blendEquationSeparate.bind(context);
  context.blendEquationSeparate = (rgb?: number, alpha?: number) => set(rgb ?? context.MAX, alpha ?? context.MAX);
}

/**
 * WebGL**GPU** canvas.
 *
 * The `gl` prop is an async factory that builds a Three.js `WebGPURenderer` and
 * awaits its `init()` before React Three Fiber uses it — the supported pattern
 * for WebGPU in R3F. `WebGPURenderer` automatically falls back to a WebGL2
 * backend when `navigator.gpu` is unavailable, so the sim runs everywhere.
 *
 * The camera's `far` plane is pushed out to enclose the large flyable world and
 * the sky dome. The graphics profile caps the device pixel ratio, so high-DPI
 * phones don't render at 3–4×, and lets phones drop further to hold frame rate.
 */
export function GameCanvas() {
  const q = quality();
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (q.minScale >= 1) return;
    const resolution = new AdaptiveResolution(q.minScale);
    return registerFrameTask(FrameStage.EFFECTS, () => {
      // The first seconds of a flight still stream in the world.
      if (useGameStore.getState().phase !== "flying" || flight.flightTime < 3) return;
      if (!resolution.frame(performance.now())) return;
      setScale(resolution.scale);
      setSceneDetail(resolution.detail);
    });
  }, [q]);

  return (
    <Canvas
      dpr={q.minScale >= 1 ? [1, q.maxDpr] : Math.min(window.devicePixelRatio, q.maxDpr) * scale}
      shadows
      camera={{
        position: [0, 266, 722],
        fov: FOV_BASE,
        near: 0.5,
        far: 24000,
      }}
      gl={async (props) => {
        const renderer = new WebGPURenderer({
          ...(props as ConstructorParameters<typeof WebGPURenderer>[0]),
          antialias: q.antialias,
          powerPreference: "high-performance",
        });
        await renderer.init();
        addMaxBlending(renderer.getContext());
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = TONE_EXPOSURE;
        renderer.setClearColor(new THREE.Color(COLORS.skyHorizon));
        return renderer;
      }}
    >
      <Scene />
    </Canvas>
  );
}
