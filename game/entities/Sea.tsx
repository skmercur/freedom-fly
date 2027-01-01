"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { MeshPhysicalNodeMaterial, type Node } from "three/webgpu";
import {
  attribute, cameraPosition, cameraViewMatrix, clamp, exp, float, Fn, max, mix, normalize,
  positionWorld, smoothstep, texture, time, varying, vec2, vec3,
} from "three/tsl";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { cloudShadow, groundWind } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { algiersShown } from "@/game/entities/groundClip";
import { geo } from "@/game/systems/geo";
import { sampleRelief } from "@/game/systems/relief";
import { onWorldChange } from "@/game/systems/world";
import { groundRect, outerShore, shoreGrid } from "@/game/systems/algiers";
import { SEA_Y } from "@/game/systems/cityLayout";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";

/** Half-width of the water sheet (metres); past it there is only haze. */
const REACH = 23500;
const SEGMENTS = 96;
/** The sheet follows the camera in steps of this size (metres). */
const SNAP = 400;
/** Drawn when the camera is less than this far south of the city centre. */
const SHOW = 20000;

/** Water counts as open sea where no finer coast is known (metres from shore). */
const OPEN = -70;
/** The view reaches this far for real water (metres). */
const SEARCH = 20000;

/** Is there sea anywhere on the relief around a point? */
function seaNear(x: number, z: number): boolean {
  for (let j = -SEARCH; j <= SEARCH; j += SEARCH / 5) {
    for (let i = -SEARCH; i <= SEARCH; i += SEARCH / 5) {
      if (sampleRelief(x + i, z + j).sea > 0.5) return true;
    }
  }
  return false;
}

function shoreTexture(): THREE.DataTexture {
  const { values, w, h } = shoreGrid;
  const bytes = new Uint8Array(w * h);
  for (let i = 0; i < bytes.length; i++) bytes[i] = values[i] + 128;
  const t = new THREE.DataTexture(bytes, w, h, THREE.RedFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

function createSeaMaterial(shore: THREE.DataTexture): MeshPhysicalNodeMaterial {
  const wp = positionWorld;
  const noise = texture(noiseTexture());
  const dist = wp.distance(cameraPosition);
  const local = wp.xz.sub(vec2(ALGIERS_X, ALGIERS_Z));

  /** Metres from the shore, positive at sea. */
  const off = Fn(() => {
    const at = local.sub(vec2(shoreGrid.x0, shoreGrid.z0)).div(shoreGrid.step).add(0.5)
      .div(vec2(shoreGrid.w, shoreGrid.h));
    const real = texture(shore, at).r.mul(255).sub(128);
    const east = groundRect.x + groundRect.w;
    const south = groundRect.z + groundRect.h;
    const out = vec2(
      max(max(float(groundRect.x).sub(local.x), local.x.sub(east)), 0),
      max(local.y.sub(south), 0),
    ).length();
    const outer = varying(attribute<"float">("aShore", "float"));
    return mix(outer, mix(real, outer, smoothstep(0, 2600, out)), algiersShown).negate();
  })().toVar();

  const swell = (size: number, speed: number, turn: number) => {
    const c = Math.cos(turn), s = Math.sin(turn);
    const p = vec2(wp.x.mul(c).sub(wp.z.mul(s)), wp.x.mul(s).add(wp.z.mul(c)));
    return noise.sample(vec2(p.x.div(size * 1.35), p.y.add(time.mul(speed)).div(size)));
  };

  const mat = new MeshPhysicalNodeMaterial({ transparent: true, metalness: 0, ior: 1.33 });
  const wind = groundWind.length();
  const foam = Fn(() => {
    const wash = swell(38, 1.6, 0.4).g.mul(0.6).add(swell(11, 1.1, 2.1).r.mul(0.5));
    const beach = smoothstep(11, 1, off.add(time.mul(0.45).sin().mul(2)));
    const caps = smoothstep(0.8, 0.98, swell(60, 3.5, 0.9).b.mul(swell(420, 2, 0.2).r).mul(1.7))
      .mul(smoothstep(4, 11, wind)).mul(smoothstep(40, 120, off));
    return clamp(smoothstep(0.55, 0.85, wash.add(beach.mul(0.4)).sub(0.1)).mul(beach).mul(0.8).add(caps.mul(0.6)), 0, 1)
      .mul(smoothstep(6000, 1500, dist));
  })().toVar();

  mat.colorNode = Fn(() => {
    const depth = off.mul(0.1);
    const shallow = vec3(0.05, 0.19, 0.19);
    const deep = vec3(0.008, 0.04, 0.072);
    const body = mix(deep, shallow, exp(depth.mul(-0.33)));
    // Currents and plankton give the open sea its large, soft patches.
    const patches = noise.sample(wp.xz.div(5200)).r.mul(0.5).add(0.75);
    return mix(body.mul(patches), vec3(0.74, 0.79, 0.8), foam);
  })();
  mat.opacityNode = max(
    smoothstep(0, 42, off).mul(0.47).add(0.53).mul(smoothstep(-5, 2, off)),
    foam.mul(smoothstep(-6, 0, off)),
  );
  mat.alphaTest = 0.01;
  mat.normalNode = Fn(() => {
    const near = smoothstep(2600, 80, dist).toVar();
    const slope = swell(170, 5, 0.5).rg.sub(0.5).mul(0.03)
      .add(swell(57, 3.4, 1.0).gr.sub(0.5).mul(0.07).mul(near.mul(0.8).add(0.2)))
      .add(swell(17, 2.2, 0.1).ar.sub(0.5).mul(0.15).mul(near))
      .add(swell(5.2, 1.4, 1.6).rg.sub(0.5).mul(0.11).mul(smoothstep(500, 40, dist)))
      .mul(wind.mul(0.07).add(0.55))
      .mul(smoothstep(0, 60, off).mul(0.5).add(0.5));
    return normalize(normalize(vec3(slope.x, 1, slope.y)).transformDirection(cameraViewMatrix));
  })();
  // Waves too small to see turn into roughness, which widens the sun's path.
  mat.roughnessNode = mix(0.08, 0.3, smoothstep(200, 5000, dist)).add(foam.mul(0.5));
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(wp.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}

/** The Mediterranean: one sheet, fine around the camera and coarse far out. */
export function Sea() {
  const holder = useRef<THREE.Group>(null);
  useEffect(() => {
    const h = holder.current;
    if (!h) return;
    const row = SEGMENTS + 1;
    const geometry = new THREE.PlaneGeometry(2, 2, SEGMENTS, SEGMENTS).rotateX(-Math.PI / 2);
    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < row * row; i++) {
      const x = position.getX(i);
      const z = position.getZ(i);
      position.setXYZ(i, x * Math.abs(x) * REACH, 0, z * Math.abs(z) * REACH);
    }
    const shoreAttr = new THREE.BufferAttribute(new Float32Array(row * row), 1);
    geometry.setAttribute("aShore", shoreAttr);

    const shore = shoreTexture();
    const material = createSeaMaterial(shore);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    mesh.position.set(Infinity, SEA_Y, 0);
    mesh.visible = false;
    h.add(mesh);

    const offWorld = onWorldChange(() => mesh.position.setX(Infinity));
    let real = false;
    let frame = 0;
    const unsub = registerFrameTask(FrameStage.WORLD, (state) => {
      const p = state.camera.position;
      if (geo.real && frame++ % 60 === 0) real = seaNear(p.x, p.z);
      mesh.visible = geo.real ? real : p.z < ALGIERS_Z + SHOW;
      if (!mesh.visible) return;
      const x = Math.round(p.x / SNAP) * SNAP;
      const z = Math.round(p.z / SNAP) * SNAP;
      if (x === mesh.position.x && z === mesh.position.z) return;
      mesh.position.set(x, SEA_Y, z);
      for (let i = 0; i < row * row; i++) {
        shoreAttr.array[i] = geo.real ? OPEN : outerShore(x + position.getX(i), z + position.getZ(i));
      }
      shoreAttr.needsUpdate = true;
    });
    return () => {
      unsub();
      offWorld();
      h.remove(mesh);
      geometry.dispose();
      material.dispose();
      shore.dispose();
    };
  }, []);
  return <group ref={holder} />;
}
