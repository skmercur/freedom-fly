"use client";

import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { Node } from "three/webgpu";
import { attribute, float, mix, positionWorld, smoothstep, uv, varying } from "three/tsl";
import { bakedShadowWeight, cloudShadow } from "@/game/effects/atmosphere";
import { releaseWater, takeWater } from "@/game/effects/gameWater";
import {
  getRiverCenterX,
  getRiverHalfWidth,
  RIVER_WATER_Y,
  sampleSunVisibility,
  sampleTerrainHeight,
} from "@/game/systems/proceduralWorld";
import { geo } from "@/game/systems/geo";
import { onWorldChange } from "@/game/systems/world";
import { riverStrength } from "@/game/systems/algiers";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";

/**
 * Glacial river: a ribbon following the channel, re-centred as the camera moves.
 * Each vertex carries real water depth (surface minus bed), which ends the sheet
 * at the banks and gives the water its colour where the bed cannot be seen.
 */
const STRIP_LEN = 14000;
const Z_SEGS = 560;
const X_SEGS = 24;
const SNAP = (STRIP_LEN / Z_SEGS) * 20;

export function RiverWater() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    const system = takeWater(gl, scene, camera);
    const row = X_SEGS + 1;
    const count = (Z_SEGS + 1) * row;
    const position = new Float32Array(count * 3);
    const normal = new Float32Array(count * 3);
    const flowUv = new Float32Array(count * 2);
    const water = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) normal[i * 3 + 1] = 1;

    const index = new Uint16Array(Z_SEGS * X_SEGS * 6);
    let p = 0;
    for (let j = 0; j < Z_SEGS; j++) {
      for (let i = 0; i < X_SEGS; i++) {
        const a = j * row + i;
        index.set([a, a + row, a + 1, a + 1, a + row, a + row + 1], p);
        p += 6;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(flowUv, 2));
    geometry.setAttribute("aWater", new THREE.BufferAttribute(water, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));

    // Depth and baked sunlight.
    const info = varying(attribute<"vec2">("aWater", "vec2"));
    const surface = system.createSurface({
      preset: "river",
      geometry,
      // Across the channel, and along it: ripples follow every bend.
      course: uv() as unknown as Node<"vec2">,
      depth: () => info.x.max(0) as unknown as Node<"float">,
      coverage: () => smoothstep(0, 0.12, info.x) as unknown as Node<"float">,
      shadow: (light) =>
        light.mul(mix(float(1), info.y, bakedShadowWeight)).mul(cloudShadow(positionWorld.xz)) as unknown as Node<"float">,
    });
    const { mesh } = surface;

    // Rows are world-aligned, so a re-centre only computes the rows it exposes.
    const stepZ = STRIP_LEN / Z_SEGS;
    let firstRow = NaN;

    const buildRow = (j: number, worldRow: number) => {
      const wz = worldRow * stepZ;
      const cx = getRiverCenterX(wz);
      // The ribbon closes where the sea takes over.
      const hw = riverStrength(wz) < 0.05 ? 0 : getRiverHalfWidth(wz) * 2.9;
      const sun = sampleSunVisibility(cx, wz, RIVER_WATER_Y);
      for (let i = 0; i < row; i++) {
        const v = j * row + i;
        const off = ((i / X_SEGS) * 2 - 1) * hw;
        position[v * 3] = cx + off;
        position[v * 3 + 1] = RIVER_WATER_Y;
        position[v * 3 + 2] = wz;
        flowUv[v * 2] = off;
        flowUv[v * 2 + 1] = wz;
        water[v * 2] = RIVER_WATER_Y - sampleTerrainHeight(cx + off, wz);
        water[v * 2 + 1] = sun;
      }
    };

    const rebuild = (start: number) => {
      const shift = start - firstRow;
      const rows = Z_SEGS + 1;
      if (Number.isFinite(shift) && Math.abs(shift) < rows) {
        for (const [arr, k] of [
          [position, 3],
          [flowUv, 2],
          [water, 2],
        ] as const) {
          const w = row * k;
          if (shift > 0) arr.copyWithin(0, shift * w);
          else arr.copyWithin(-shift * w, 0, (rows + shift) * w);
        }
        const from = shift > 0 ? rows - shift : 0;
        const to = shift > 0 ? rows : -shift;
        for (let j = from; j < to; j++) buildRow(j, start + j);
      } else {
        for (let j = 0; j < rows; j++) buildRow(j, start + j);
      }
      firstRow = start;
      for (const name of ["position", "uv", "aWater"]) {
        geometry.getAttribute(name).needsUpdate = true;
      }
    };

    const offWorld = onWorldChange(() => {
      firstRow = NaN;
    });
    const unsub = registerFrameTask(FrameStage.WORLD, (state) => {
      mesh.visible = geo.baked;
      if (!mesh.visible) return;
      const snapped = Math.round(state.camera.position.z / SNAP) * 20;
      const start = snapped - Z_SEGS / 2;
      if (start !== firstRow) rebuild(start);
    });

    return () => {
      unsub();
      offWorld();
      system.removeSurface(surface);
      releaseWater();
      geometry.dispose();
    };
  }, [gl, scene, camera]);

  return null;
}
