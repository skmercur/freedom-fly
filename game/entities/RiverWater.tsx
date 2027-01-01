"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { MeshPhysicalNodeMaterial, type Node } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  exp,
  Fn,
  mix,
  normalize,
  positionWorld,
  smoothstep,
  texture,
  time,
  uv,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { cloudShadow, groundWind } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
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
 * Each vertex carries real water depth (surface minus bed), which drives
 * absorption colour, transparency over the shallows and foam along the banks.
 */
const STRIP_LEN = 14000;
const Z_SEGS = 560;
const X_SEGS = 24;
const SNAP = (STRIP_LEN / Z_SEGS) * 20;

function createWaterMaterial(): MeshPhysicalNodeMaterial {
  const info = varying(attribute<"vec2">("aWater", "vec2"));
  const depth = info.x;
  const noise = texture(noiseTexture());
  const wp = positionWorld;

  // Flow-aligned coordinates (metres), advected downstream.
  const flow = uv();
  const layer = (sx: number, sz: number, speed: number) =>
    noise.sample(vec2(flow.x.div(sx), flow.y.sub(time.mul(speed)).div(sz)));

  const mat = new MeshPhysicalNodeMaterial({
    transparent: true,
    metalness: 0,
    ior: 1.33,
  });

  const dist = wp.distance(cameraPosition);
  const foam = Fn(() => {
    const churn = layer(23, 60, 3.2).g.mul(0.6).add(layer(7, 15, 4.1).a.mul(0.5));
    const bank = smoothstep(0.9, 0.05, depth);
    const rapids = smoothstep(0.74, 0.95, layer(150, 900, 1.4).r).mul(0.35);
    return smoothstep(0.52, 0.85, churn.add(bank.mul(0.4)).add(rapids.mul(0.3)).sub(0.12))
      .mul(clamp(bank.add(rapids), 0, 1));
  })();

  mat.colorNode = Fn(() => {
    const shallow = vec3(0.13, 0.26, 0.235);
    const deep = vec3(0.014, 0.088, 0.092);
    const body = mix(deep, shallow, exp(depth.mul(-0.75)));
    return mix(body, vec3(0.72, 0.78, 0.8), foam);
  })();
  mat.opacityNode = clamp(
    smoothstep(0.0, 1.5, depth).mul(0.62).add(smoothstep(0, 0.12, depth).mul(0.34)).add(foam),
    0,
    0.98,
  );
  mat.normalNode = Fn(() => {
    const a = layer(34, 46, 2.4);
    const b = layer(11, 14, 3.4);
    const c = layer(3.6, 4.2, 4.0);
    const fade = smoothstep(1500, 60, dist).mul(0.8).add(0.2);
    const slope = a.rg
      .sub(0.5)
      .mul(0.14)
      .add(b.gr.sub(0.5).mul(0.16))
      .add(c.ar.sub(0.5).mul(0.11))
      .mul(fade)
      .mul(groundWind.length().mul(0.07).add(0.75));
    return normalize(
      normalize(vec3(slope.x, 1, slope.y)).transformDirection(cameraViewMatrix),
    );
  })();
  // Ripples below pixel size act as extra roughness far away.
  mat.roughnessNode = mix(0.06, 0.24, smoothstep(150, 3500, dist)).add(foam.mul(0.5));
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(info.y).mul(cloudShadow(wp.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}

export function RiverWater() {
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const h = holder.current;
    if (!h) return;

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

    const material = createWaterMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    h.add(mesh);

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
      h.remove(mesh);
      geometry.dispose();
      material.dispose();
    };
  }, []);

  return <group ref={holder} />;
}
