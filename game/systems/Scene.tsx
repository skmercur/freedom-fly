"use client";

import { useEffect } from "react";
import { useFrame } from "@react-three/fiber";
import { Environment } from "@/game/effects/Environment";
import { Lightning } from "@/game/effects/Lightning";
import { Precipitation } from "@/game/effects/Precipitation";
import { WaterDriver } from "@/game/effects/WaterDriver";
import { WindshieldRain } from "@/game/effects/WindshieldRain";
import { Clouds } from "@/game/effects/Clouds";
import { CrashEffects } from "@/game/effects/CrashEffects";
import { Terrain } from "@/game/entities/Terrain";
import { RiverWater } from "@/game/entities/RiverWater";
import { Sea } from "@/game/entities/Sea";
import { City } from "@/game/entities/City";
import { LiveMap } from "@/game/entities/LiveMap";
import { Scenery } from "@/game/entities/Scenery";
import { Runway } from "@/game/entities/Runway";
import { Wreckage } from "@/game/entities/Wreckage";
import { FlightRig } from "@/game/systems/FlightRig";
import {
  FrameStage,
  registerFrameTask,
  runFramePipeline,
} from "@/game/systems/frameLoop";
import { worldCuller } from "@/game/systems/culling";
import { applyDevView, installDevProbe } from "@/game/systems/devProbe";

const DEV = process.env.NODE_ENV !== "production";

/**
 * Root R3F scene graph and single deterministic frame-loop driver.
 *
 * All per-frame updates run through `runFramePipeline` in strict stage order:
 *   1. SIM (FlightRig: input, fixed-step physics, camera)
 *   2. WORLD (worldCuller frustum/occlusion init → Terrain, Runway, Scenery, Clouds)
 *   3. ENVIRONMENT (SkyDome, Sun, tracking Shadow Light — zero 1-frame lag!)
 *   4. EFFECTS (Aircraft engine/propeller/LOD, CrashEffects)
 */
export function Scene() {
  // Always update the camera frustum & culling stats at the start of WORLD
  useEffect(() => {
    if (DEV) installDevProbe();
    return registerFrameTask(FrameStage.WORLD, (state) => {
      if (DEV) applyDevView(state);
      worldCuller.beginFrame(state.camera);
    });
  }, []);

  useFrame((state, delta) => {
    runFramePipeline(state, delta);
  });

  return (
    <>
      <FlightRig />
      <Terrain />
      <RiverWater />
      <Sea />
      <City />
      <LiveMap />
      <Runway />
      <Scenery />
      <Clouds />
      <Environment />
      <Lightning />
      <Precipitation />
      <WindshieldRain />
      <Wreckage />
      <CrashEffects />
      <WaterDriver />
    </>
  );
}
