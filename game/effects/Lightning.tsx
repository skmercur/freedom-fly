"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  clamp,
  cross,
  Fn,
  mix,
  normalize,
  smoothstep,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { weatherQuality } from "@/game/systems/quality";
import { weather } from "@/game/systems/weather";

/**
 * AAA Procedural 3D Lightning System (1 draw call during flashes, 0 when idle).
 *
 * Uses deterministic seeded generation per `lightningId` and builds 3 real
 * atmospheric bolt archetypes scaled to the active weather quality tier:
 *   0 — Cloud-to-ground forked leader with secondary & tertiary downward branches
 *   1 — Split-trunk double ground strike
 *   2 — High-altitude intra-cloud / cloud-to-cloud sheet arc
 */
const VERTS_PER_SEG = 4;
const INDICES_PER_SEG = 6;

const boltIntensity = uniform(0);

/** Mulberry32 deterministic PRNG seeded per strike ID. */
function makeRng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createBoltMaterial(): MeshBasicNodeMaterial {
  const segA = attribute<"vec3">("aSegA", "vec3");
  const segB = attribute<"vec3">("aSegB", "vec3");
  const meta = attribute<"vec3">("aMeta", "vec3"); // side (-1/1), end (0/1), width (m)

  const anchor = mix(segA, segB, meta.y);
  const segDir = normalize(segB.sub(segA).add(vec3(0, -1e-4, 0)));
  const viewDir = normalize(cameraPosition.sub(anchor));
  const side = normalize(cross(viewDir, segDir).add(vec3(1e-4, 0, 0)));

  const vWidth = varying(meta.z);
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  mat.positionNode = anchor.add(side.mul(meta.x.mul(meta.z)));
  mat.colorNode = Fn(() => {
    // Hot ionized white-cyan core with violet-blue corona halo across ribbon width.
    const across = uv().x.sub(0.5).abs().mul(2);
    const core = smoothstep(0.32, 0.0, across);
    const halo = smoothstep(1.0, 0.04, across);
    const col = mix(vec3(0.42, 0.62, 1.0), vec3(1.0, 0.99, 1.0), core)
      .mul(core.mul(5.2).add(halo.mul(1.5)))
      .mul(boltIntensity)
      .mul(clamp(vWidth.div(2.4), 0.4, 1.4));
    const alpha = clamp(halo.mul(boltIntensity), 0, 1);
    return vec4(col, alpha);
  })();
  return mat;
}

function buildLightningGeometry(
  strikeId: number,
  originX: number,
  topY: number,
  originZ: number,
  groundY: number,
  maxSegs: number,
  allowCloudArcs: boolean,
  segA: Float32Array,
  segB: Float32Array,
  meta: Float32Array,
): number {
  const rand = makeRng(strikeId + 1337);
  let count = 0;

  const pushSeg = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    width: number,
  ) => {
    if (count >= maxSegs) return;
    const baseV = count * VERTS_PER_SEG;
    for (let k = 0; k < VERTS_PER_SEG; k++) {
      const o = (baseV + k) * 3;
      segA[o] = ax;
      segA[o + 1] = ay;
      segA[o + 2] = az;
      segB[o] = bx;
      segB[o + 1] = by;
      segB[o + 2] = bz;
      meta[o] = k % 2 === 0 ? -1 : 1;
      meta[o + 1] = k >= 2 ? 1 : 0;
      meta[o + 2] = width;
    }
    count++;
  };

  const archetype = allowCloudArcs ? strikeId % 3 : strikeId % 2;

  if (archetype === 2) {
    // Archetype 2: High intra-cloud horizontal sheet arc leaping across the cloud deck.
    const steps = 18;
    const ang = rand() * Math.PI * 2;
    const span = 520 + rand() * 480;
    const dx = Math.cos(ang) * (span / steps);
    const dz = Math.sin(ang) * (span / steps);
    let px = originX - dx * steps * 0.5;
    let py = topY + 30;
    let pz = originZ - dz * steps * 0.5;
    for (let i = 1; i <= steps; i++) {
      const nx = px + dx + (rand() - 0.5) * 65;
      const ny = py + (rand() - 0.5) * 42;
      const nz = pz + dz + (rand() - 0.5) * 65;
      pushSeg(px, py, pz, nx, ny, nz, 4.4);
      if (i % 4 === 0) {
        let bx = nx;
        let by = ny;
        let bz = nz;
        const bAng = ang + (rand() - 0.5) * 1.4;
        for (let b = 0; b < 5; b++) {
          const nbx = bx + Math.cos(bAng) * 38 + (rand() - 0.5) * 35;
          const nby = by - 22 + (rand() - 0.5) * 28;
          const nbz = bz + Math.sin(bAng) * 38 + (rand() - 0.5) * 35;
          pushSeg(bx, by, bz, nbx, nby, nbz, 2.2 - b * 0.3);
          bx = nbx;
          by = nby;
          bz = nbz;
        }
      }
      px = nx;
      py = ny;
      pz = nz;
    }
    return count;
  }

  // Archetypes 0 & 1: Cloud-to-ground forked leader (archetype 1 splits into a twin ground strike).
  const mainSteps = 22;
  const spanY = Math.max(260, topY - groundY);
  let px = originX;
  let py = topY;
  let pz = originZ;

  const growBranch = (
    sx: number,
    sy: number,
    sz: number,
    steps: number,
    dirX: number,
    dirZ: number,
    startWidth: number,
    depth: number,
  ) => {
    let bx = sx;
    let by = sy;
    let bz = sz;
    for (let b = 1; b <= steps; b++) {
      const bt = b / steps;
      const nbx = bx + dirX * 34 + (rand() - 0.5) * 44;
      const nby = by - (spanY / mainSteps) * (0.72 + rand() * 0.42);
      const nbz = bz + dirZ * 34 + (rand() - 0.5) * 44;
      pushSeg(bx, by, bz, nbx, nby, nbz, Math.max(0.7, startWidth * (1 - bt * 0.65)));
      if (depth === 0 && b === 3 && rand() > 0.35) {
        growBranch(nbx, nby, nbz, 4, dirX + (rand() - 0.5) * 1.4, dirZ + (rand() - 0.5) * 1.4, startWidth * 0.55, 1);
      }
      bx = nbx;
      by = nby;
      bz = nbz;
    }
  };

  for (let i = 1; i <= mainSteps; i++) {
    const t = i / mainSteps;
    const ny = topY - spanY * t;
    const jitter = (1 - t * 0.45) * 102;
    const nx = px + (rand() - 0.5) * jitter;
    const nz = pz + (rand() - 0.5) * jitter;
    pushSeg(px, py, pz, nx, ny, nz, 5.0 - t * 1.3);

    if (archetype === 1 && i === 8) {
      // Split-trunk twin strike descending all the way to ground.
      growBranch(nx, ny, nz, mainSteps - i, (rand() - 0.5) * 2.4, (rand() - 0.5) * 2.4, 3.6, 0);
    } else if (i >= 3 && i <= 15 && i % 3 === 0) {
      growBranch(nx, ny, nz, 5 + Math.floor(rand() * 4), (rand() - 0.5) * 2.2, (rand() - 0.5) * 2.2, 2.5, 0);
    }

    px = nx;
    py = ny;
    pz = nz;
  }

  return count;
}

export function Lightning() {
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    const wq = weatherQuality();
    const maxSegs = wq.lightningSegments;
    const totalVerts = maxSegs * VERTS_PER_SEG;
    const pos = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const segA = new Float32Array(totalVerts * 3);
    const segB = new Float32Array(totalVerts * 3);
    const meta = new Float32Array(totalVerts * 3);
    const indices = new Uint16Array(maxSegs * INDICES_PER_SEG);

    for (let s = 0; s < maxSegs; s++) {
      const v = s * VERTS_PER_SEG;
      uvs[v * 2] = 0;
      uvs[v * 2 + 1] = 0;
      uvs[(v + 1) * 2] = 1;
      uvs[(v + 1) * 2 + 1] = 0;
      uvs[(v + 2) * 2] = 0;
      uvs[(v + 2) * 2 + 1] = 1;
      uvs[(v + 3) * 2] = 1;
      uvs[(v + 3) * 2 + 1] = 1;

      const idx = s * INDICES_PER_SEG;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    const geometry = new THREE.BufferGeometry();
    const aPos = new THREE.BufferAttribute(pos, 3);
    const aUv = new THREE.BufferAttribute(uvs, 2);
    const aSegA = new THREE.BufferAttribute(segA, 3);
    const aSegB = new THREE.BufferAttribute(segB, 3);
    const aMeta = new THREE.BufferAttribute(meta, 3);
    aSegA.setUsage(THREE.DynamicDrawUsage);
    aSegB.setUsage(THREE.DynamicDrawUsage);
    aMeta.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", aPos);
    geometry.setAttribute("uv", aUv);
    geometry.setAttribute("aSegA", aSegA);
    geometry.setAttribute("aSegB", aSegB);
    geometry.setAttribute("aMeta", aMeta);
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.setDrawRange(0, 0);

    const material = createBoltMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    mesh.visible = false;
    root.add(mesh);

    let lastStrikeId = -1;

    const unsub = registerFrameTask(FrameStage.EFFECTS, () => {
      const flash = weather.lightning;
      boltIntensity.value = flash;
      if (flash < 0.03) {
        mesh.visible = false;
        return;
      }

      if (weather.lightningId !== lastStrikeId) {
        lastStrikeId = weather.lightningId;
        const p = weather.lightningPos;
        const ground = sampleTerrainHeight(p.x, p.z);
        const segCount = buildLightningGeometry(
          lastStrikeId,
          p.x,
          p.y,
          p.z,
          ground - 20,
          maxSegs,
          wq.cloudArcs,
          segA,
          segB,
          meta,
        );
        geometry.setDrawRange(0, segCount * INDICES_PER_SEG);
        aSegA.needsUpdate = true;
        aSegB.needsUpdate = true;
        aMeta.needsUpdate = true;
      }
      mesh.visible = true;
    });

    return () => {
      unsub();
      root.remove(mesh);
      geometry.dispose();
      material.dispose();
    };
  }, []);

  return <group ref={holder} />;
}
