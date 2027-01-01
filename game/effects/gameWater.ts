import type * as THREE from "three";
import type { Renderer } from "three/webgpu";
import { gameSky } from "@/game/effects/waterLight";
import { quality } from "@/game/systems/quality";
import { WaterSystem } from "@/game/water";

let system: WaterSystem | null = null;
let users = 0;

/** The water of the flight scene, shared by the sea and the river. Pair with `releaseWater`. */
export function takeWater(gl: unknown, scene: THREE.Scene, camera: THREE.Camera): WaterSystem {
  system ??= new WaterSystem(gl as Renderer, scene, camera as THREE.PerspectiveCamera, { sky: gameSky, quality: quality().water });
  users++;
  return system;
}

export function releaseWater(): void {
  if (--users > 0) return;
  system?.dispose();
  system = null;
}
