"use client";

import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { Node } from "three/webgpu";
import { float, Fn, max, mix, positionWorld, smoothstep, texture, vec2 } from "three/tsl";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { cloudShadow } from "@/game/effects/atmosphere";
import { releaseWater, takeWater } from "@/game/effects/gameWater";
import { reliefShore, ShoreMap } from "@/game/effects/shoreMap";
import { algiersShown, everywhere } from "@/game/entities/groundClip";
import { geo } from "@/game/systems/geo";
import { sampleRelief } from "@/game/systems/relief";
import { onWorldChange } from "@/game/systems/world";
import { groundRect, outerShore, shoreGrid } from "@/game/systems/algiers";
import { SEA_Y } from "@/game/systems/cityLayout";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";

/** Radius of the water sheet (metres); past it there is only haze. */
const REACH = 23500;
/** Drawn when the camera is less than this far south of the city centre. */
const SHOW = 20000;

/** Water counts as open sea where no finer coast is known (metres to the shore). */
const OPEN = 400;
/** Spacing of the home world's made-up coast (metres). */
const HOME_STEP = 250;
/** Depth grows by this much per metre from the shore, down to `DEEPEST`. */
const SLOPE = 0.055;
const DEEPEST = 45;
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

/** Metres from the shore, positive at sea. */
function shoreDistance(shore: THREE.DataTexture, real: ShoreMap, home: ShoreMap) {
  return Fn(([xz]: [Node<"vec2">]) => {
    const local = xz.sub(vec2(ALGIERS_X, ALGIERS_Z)).toVar();
    const at = local.sub(vec2(shoreGrid.x0, shoreGrid.z0)).div(shoreGrid.step).add(0.5)
      .div(vec2(shoreGrid.w, shoreGrid.h));
    const surveyed = texture(shore, at).r.mul(255).sub(128);
    const east = groundRect.x + groundRect.w;
    const south = groundRect.z + groundRect.h;
    const out = vec2(
      max(max(float(groundRect.x).sub(local.x), local.x.sub(east)), 0),
      max(local.y.sub(south), 0),
    ).length();
    // The relief is blurred: where it covers the coast itself, leave the edge to it.
    const outer = mix(home.metres(xz, OPEN), real.metres(xz, OPEN).max(1.5), everywhere);
    return mix(outer, mix(surveyed.negate(), outer, smoothstep(0, mix(float(2600), float(400), everywhere), out)), algiersShown);
  });
}

/** The Mediterranean: one sheet, fine around the camera and coarse far out. */
export function Sea() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    const water = takeWater(gl, scene, camera);
    const shore = shoreTexture();
    const real = new ShoreMap(reliefShore);
    const home = new ShoreMap({ step: HOME_STEP, sample: (x, z) => -outerShore(x, z), known: Infinity });
    const off = shoreDistance(shore, real, home);
    const surface = water.createSurface({
      preset: "deep-ocean",
      params: {
        amplitude: 0.75, wavelength: 62, steepness: 0.65, minDepth: 0, scatter: [0.005, 0.04, 0.075],
        shoreDepth: 0.55, shoreFoam: 0.9, caustics: 0.5,
      },
      follow: true, size: REACH,
      position: new THREE.Vector3(0, SEA_Y, 0),
      depth: (at) => off(at).max(0).mul(SLOPE).min(DEEPEST) as unknown as Node<"float">,
      coverage: (at) => smoothstep(-6, 0, off(at)) as unknown as Node<"float">,
      // Swell breaks before it reaches the sand.
      exposure: (at) => smoothstep(0, 350, off(at)).mul(0.88).add(0.12) as unknown as Node<"float">,
      shadow: (light) => light.mul(cloudShadow(positionWorld.xz)) as unknown as Node<"float">,
    });
    surface.mesh.visible = false;

    const offWorld = onWorldChange(() => {
      real.reset();
      home.reset();
      near = false;
      frame = 0;
    });
    let near = false;
    let frame = 0;
    const unsub = registerFrameTask(FrameStage.WORLD, (state) => {
      const p = state.camera.position;
      if (geo.real && frame++ % 60 === 0) near = seaNear(p.x, p.z);
      surface.mesh.visible = geo.real ? near : p.z < ALGIERS_Z + SHOW;
      if (surface.mesh.visible) (geo.real ? real : home).update(p.x, p.z);
    });
    return () => {
      unsub();
      offWorld();
      water.removeSurface(surface);
      releaseWater();
      shore.dispose();
      real.dispose();
      home.dispose();
    };
  }, [gl, scene, camera]);
  return null;
}
