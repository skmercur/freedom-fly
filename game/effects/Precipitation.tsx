"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  clamp,
  cross,
  float,
  Fn,
  fract,
  length,
  mix,
  normalize,
  positionGeometry,
  sin,
  smoothstep,
  texture,
  time,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  aircraftBeamFactor,
  applyHaze,
  lightningFlash,
  moonColor,
  moonIntensity,
  nightFactor,
  skyHorizon,
  sunColor,
  sunIntensity,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { weatherQuality } from "@/game/systems/quality";
import { weather } from "@/game/systems/weather";
import { surfaceWind } from "@/game/systems/wind";
import { SUN_INTENSITY } from "@/lib/constants";

/**
 * AAA 4-Layer Volumetric 3D Precipitation System (100% WebGPU/WebGL2 TSL).
 *
 *   Layer 1 — Near-field dense 3D rain streaks (up to 6,200 GPU-wrapped drops)
 *             Depth-tested so rain passes accurately in front of & behind the aircraft;
 *             catches aircraft landing-light beams, moonlight, and lightning flashes.
 *   Layer 2 — Mid-field volumetric rain shell (up to 5,400 GPU-wrapped drops)
 *             Bridges near rain into distant atmospheric haze for dense volume.
 *   Layer 3 — Distant slanted volumetric rain curtains / squall shafts
 *             Scrolling multi-octave rain sheets giving millions-of-drops depth.
 *   Layer 4 — Ground, runway & water rain impact splashes (at low altitude)
 *
 * Layers 1–3 wrap 100% on the GPU from static seeded attributes (zero per-frame
 * CPU particle loops or buffer uploads). 0 draw calls when dry.
 */

const WQ = weatherQuality();

const NEAR_BOX = new THREE.Vector3(26, 18, 26);
const MID_BOX = new THREE.Vector3(82, 50, 82);

const rainLevel = uniform(0);
const rainScroll = uniform(new THREE.Vector3(0, 0, 0));
const nearStreakVec = uniform(new THREE.Vector3(0, -1.6, 0));
const midStreakVec = uniform(new THREE.Vector3(0, -2.4, 0));
const sheetDrift = uniform(new THREE.Vector2(0, 0));
const sheetTilt = uniform(new THREE.Vector3(0, -1, 0));

/** Deterministic pseudo-random helper for organic clustered rain seeding. */
function seeded(i: number, salt: number): number {
  const s = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Build GPU-wrapped instanced 3D rain layer (used for both Near and Mid shells).
 */
function createRainShellGeometry(count: number): THREE.InstancedBufferGeometry {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(quad.index);
  geo.setAttribute("position", quad.getAttribute("position"));
  geo.setAttribute("uv", quad.getAttribute("uv"));
  quad.dispose();

  const seeds = new Float32Array(count * 3);
  const meta = new Float32Array(count * 4); // widthScale, lenScale, speedScale, threshold
  const clusterCount = 16;
  const clusters = Array.from({ length: clusterCount }, (_, c) => [
    seeded(c, 1),
    seeded(c, 2),
    seeded(c, 3),
  ]);

  for (let i = 0; i < count; i++) {
    // Mix 55% organic squall clusters with 45% uniform fill to avoid artificial grids.
    let sx = seeded(i, 11);
    let sy = seeded(i, 17);
    let sz = seeded(i, 23);
    if (seeded(i, 29) < 0.55) {
      const c = clusters[i % clusterCount];
      sx = (c[0] + (sx - 0.5) * 0.38 + 1) % 1;
      sy = (c[1] + (sy - 0.5) * 0.5 + 1) % 1;
      sz = (c[2] + (sz - 0.5) * 0.38 + 1) % 1;
    }
    seeds[i * 3] = sx;
    seeds[i * 3 + 1] = sy;
    seeds[i * 3 + 2] = sz;

    meta[i * 4] = 0.65 + seeded(i, 37) * 0.9; // width
    meta[i * 4 + 1] = 0.65 + seeded(i, 41) * 0.95; // length
    meta[i * 4 + 2] = 0.78 + seeded(i, 47) * 0.48; // fall speed variation
    // Smooth density progression from light drizzle (0.04) through torrential rain (0.98).
    meta[i * 4 + 3] = seeded(i, 53) * 0.94;
  }

  geo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 3));
  geo.setAttribute("aMeta", new THREE.InstancedBufferAttribute(meta, 4));
  geo.instanceCount = count;
  return geo;
}

function createRainShellMaterial(
  box: THREE.Vector3,
  streakUniform: typeof nearStreakVec,
  baseWidth: number,
  minDist: number,
  maxDist: number,
  opacityScale: number,
  includeLandingBeam: boolean,
): MeshBasicNodeMaterial {
  const seed = attribute<"vec3">("aSeed", "vec3");
  const meta = attribute<"vec4">("aMeta", "vec4");

  const boxNode = vec3(box.x, box.y, box.z);
  const invBox = vec3(1 / box.x, 1 / box.y, 1 / box.z);

  // GPU camera-relative wrapping: every drop loops continuously inside `box` around camera.
  const shifted = seed.add(rainScroll.mul(meta.z).mul(invBox)).sub(cameraPosition.mul(invBox));
  const local = fract(shifted).sub(0.5).mul(boxNode);
  const origin = cameraPosition.add(local);

  const toCam = cameraPosition.sub(origin);
  const dist = length(toCam);
  const viewDir = toCam.div(dist.max(0.01));
  const streakDir = normalize(streakUniform);
  const side = normalize(cross(viewDir, streakDir).add(vec3(1e-4, 0, 0)));

  // Active probability gate: light drizzle enables only low-threshold drops.
  const active = smoothstep(meta.w, meta.w.add(0.14), rainLevel);
  // Droplets grow slightly longer & thicker from drizzle to torrential downpour.
  const intensityScale = mix(0.55, 1.25, rainLevel);
  const halfWidth = float(baseWidth).mul(meta.x).mul(mix(0.75, 1.15, rainLevel)).mul(active);
  const halfLen = length(streakUniform).mul(meta.y).mul(intensityScale).mul(0.5).mul(active);

  const worldPos = origin
    .add(side.mul(positionGeometry.x.mul(halfWidth)))
    .add(streakDir.mul(positionGeometry.y.mul(halfLen)));

  const fadeNear = varying(smoothstep(minDist, minDist + 3.5, dist));
  const fadeFar = varying(smoothstep(maxDist, maxDist * 0.52, dist));
  const vActive = varying(active);
  const vSeed = varying(meta.x);
  const vBeam = varying(includeLandingBeam ? (aircraftBeamFactor(origin) as ReturnType<typeof float>) : float(0));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  mat.positionNode = worldPos;
  mat.colorNode = Fn(() => {
    const u = uv();
    // Anti-aliased thin filament core with tapered bright leading drop and soft trail.
    const across = smoothstep(0.5, 0.06, u.x.sub(0.5).abs());
    const along = smoothstep(0.0, 0.25, u.y).mul(smoothstep(1.0, 0.42, u.y));
    const headGlint = smoothstep(0.45, 0.14, u.y).mul(0.45).add(0.75);

    const sunFrac = sunIntensity.div(SUN_INTENSITY);
    const dayCol = skyHorizon.mul(0.85).add(sunColor.mul(sunFrac).mul(0.55)).add(vec3(0.14, 0.16, 0.19));
    // Night rain stays subtly dark-silver in ambient moonlight so landing lights & lightning pop dramatically!
    const nightCol = skyHorizon
      .mul(0.95)
      .add(moonColor.mul(moonIntensity).mul(0.28))
      .add(vec3(0.045, 0.062, 0.095));
    const flashCol = vec3(0.72, 0.85, 1.0).mul(lightningFlash).mul(1.95);
    // Warm golden scattering when rain streaks pass through aircraft landing-light beams!
    const beamCol = vec3(1.0, 0.91, 0.72).mul(vBeam).mul(3.8);

    const col = mix(dayCol, nightCol, nightFactor).mul(headGlint).add(flashCol).add(beamCol);
    const alpha = clamp(
      across
        .mul(along)
        .mul(fadeNear)
        .mul(fadeFar)
        .mul(vActive)
        .mul(mix(0.65, 1.15, vSeed))
        .mul(float(opacityScale).add(vBeam.mul(0.55)).add(lightningFlash.mul(0.22))),
      0,
      0.88,
    );
    return vec4(col, alpha);
  })();
  return mat;
}

/**
 * Layer 3: Distant volumetric slanted rain curtains / squall shafts (1 draw call).
 */
function createRainSheetsGeometry(count: number): THREE.InstancedBufferGeometry {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(quad.index);
  geo.setAttribute("position", quad.getAttribute("position"));
  geo.setAttribute("uv", quad.getAttribute("uv"));
  quad.dispose();

  const layout = new Float32Array(count * 4); // angle, radius, heightOffset, width
  const extra = new Float32Array(count * 3); // height, seed, threshold
  for (let i = 0; i < count; i++) {
    const ring = i / Math.max(1, count);
    const angle = (i * 2.399963 + seeded(i, 71) * 0.4) % (Math.PI * 2);
    const radius = 38 + ring * 210 + seeded(i, 73) * 28;
    layout[i * 4] = angle;
    layout[i * 4 + 1] = radius;
    layout[i * 4 + 2] = (seeded(i, 79) - 0.45) * 90;
    layout[i * 4 + 3] = 28 + ring * 85 + seeded(i, 83) * 25;

    extra[i * 3] = 70 + ring * 130;
    extra[i * 3 + 1] = seeded(i, 89);
    extra[i * 3 + 2] = seeded(i, 97) * 0.65;
  }
  geo.setAttribute("aLayout", new THREE.InstancedBufferAttribute(layout, 4));
  geo.setAttribute("aExtra", new THREE.InstancedBufferAttribute(extra, 3));
  geo.instanceCount = count;
  return geo;
}

function createRainSheetsMaterial(): MeshBasicNodeMaterial {
  const layout = attribute<"vec4">("aLayout", "vec4");
  const extra = attribute<"vec3">("aExtra", "vec3");

  const angle = layout.x;
  const radius = layout.y;
  const center = cameraPosition.add(
    vec3(angle.cos().mul(radius), layout.z, angle.sin().mul(radius)),
  );
  const toCam = cameraPosition.sub(center);
  const dist = length(toCam);
  const viewDir = toCam.div(dist.max(0.01));
  const upDir = normalize(sheetTilt.negate());
  const right = normalize(cross(viewDir, upDir).add(vec3(1e-4, 0, 0)));

  const worldPos = center
    .add(right.mul(positionGeometry.x.mul(layout.w)))
    .add(upDir.mul(positionGeometry.y.mul(extra.x)));

  const vSeed = varying(extra.y);
  const vActive = varying(smoothstep(extra.z, extra.z.add(0.25), rainLevel));
  const vDistFade = varying(smoothstep(24, 58, dist).mul(smoothstep(290, 120, dist)));
  const vBeam = varying(aircraftBeamFactor(center));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  mat.positionNode = worldPos;
  mat.colorNode = Fn(() => {
    const u = uv();
    const n = texture(noiseTexture());
    // Two scrolling vertical streak octaves give the illusion of dense distant rain sheets.
    const uvA = vec2(u.x.mul(5.5).add(vSeed.mul(7.3)), u.y.mul(0.85).add(sheetDrift.y)).add(vec2(sheetDrift.x.mul(0.15), 0));
    const uvB = vec2(u.x.mul(13.0).add(vSeed.mul(3.1)), u.y.mul(1.7).add(sheetDrift.y.mul(1.65)));
    const s1 = n.sample(uvA).r;
    const s2 = n.sample(uvB).g;
    const streaks = smoothstep(0.32, 0.86, s1.mul(0.6).add(s2.mul(0.55)));
    const maskX = smoothstep(0.0, 0.25, u.x).mul(smoothstep(1.0, 0.75, u.x));
    const maskY = smoothstep(0.0, 0.22, u.y).mul(smoothstep(1.0, 0.78, u.y));

    const baseCol = mix(
      skyHorizon.mul(0.88).add(vec3(0.14, 0.16, 0.2)),
      skyHorizon.mul(0.85).add(moonColor.mul(moonIntensity).mul(0.12)).add(vec3(0.015, 0.022, 0.036)),
      nightFactor,
    )
      .add(vec3(0.65, 0.78, 1.0).mul(lightningFlash).mul(1.1))
      .add(vec3(1.0, 0.9, 0.72).mul(vBeam).mul(1.4));

    const hazed = applyHaze(baseCol);
    const alpha = clamp(
      streaks.mul(maskX).mul(maskY).mul(vDistFade).mul(vActive).mul(rainLevel).mul(0.115),
      0,
      0.18,
    );
    return vec4(hazed, alpha);
  })();
  return mat;
}

/**
 * Layer 4: Ground, runway & water rain impact splashes (active below 180 m AGL).
 */
function createSplashMaterial(): MeshBasicNodeMaterial {
  const spot = attribute<"vec4">("aSpot", "vec4"); // xyz world ground hit, w phase seed
  const toCam = cameraPosition.sub(spot.xyz);
  const dist = length(toCam);
  const dir = toCam.div(dist.max(0.01));
  const right = normalize(cross(vec3(0, 1, 0), dir).add(vec3(1e-4, 0, 0)));

  const cycle = fract(time.mul(3.4).add(spot.w));
  const radius = mix(0.08, 0.42, cycle);
  const height = sin(cycle.mul(Math.PI)).mul(0.26);

  const worldPos = spot.xyz
    .add(right.mul(positionGeometry.x.mul(radius)))
    .add(vec3(0, positionGeometry.y.add(0.5).mul(height), 0));

  const vCycle = varying(cycle);
  const vFade = varying(smoothstep(52, 12, dist));
  const vBeam = varying(aircraftBeamFactor(spot.xyz));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  mat.positionNode = worldPos;
  mat.colorNode = Fn(() => {
    const u = uv();
    // Delicate splash crown mist puff.
    const r = length(vec2(u.x.sub(0.5).mul(2), u.y.sub(0.35).mul(1.8)));
    const puff = smoothstep(1.0, 0.15, r).mul(smoothstep(0.0, 0.2, vCycle)).mul(smoothstep(1.0, 0.3, vCycle));
    const col = mix(
      skyHorizon.mul(0.9).add(vec3(0.18, 0.2, 0.24)),
      vec3(0.08, 0.11, 0.16).add(moonColor.mul(moonIntensity).mul(0.2)),
      nightFactor,
    )
      .add(vec3(1.0, 0.92, 0.76).mul(vBeam).mul(2.4))
      .add(vec3(0.7, 0.84, 1.0).mul(lightningFlash));
    const alpha = clamp(puff.mul(vFade).mul(rainLevel).mul(0.42), 0, 0.7);
    return vec4(col, alpha);
  })();
  return mat;
}

export function Precipitation() {
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    const nearGeo = createRainShellGeometry(WQ.nearDrops);
    const nearMat = createRainShellMaterial(NEAR_BOX, nearStreakVec, 0.0115, 1.8, 13.5, 0.52, true);
    const nearMesh = new THREE.Mesh(nearGeo, nearMat);
    nearMesh.frustumCulled = false;
    nearMesh.renderOrder = 8;
    nearMesh.visible = false;
    root.add(nearMesh);

    const midGeo = createRainShellGeometry(WQ.midDrops);
    const midMat = createRainShellMaterial(MID_BOX, midStreakVec, 0.021, 11.5, 44.0, 0.28, true);
    const midMesh = new THREE.Mesh(midGeo, midMat);
    midMesh.frustumCulled = false;
    midMesh.renderOrder = 7;
    midMesh.visible = false;
    root.add(midMesh);

    let sheetGeo: THREE.InstancedBufferGeometry | null = null;
    let sheetMat: MeshBasicNodeMaterial | null = null;
    let sheetMesh: THREE.Mesh | null = null;
    if (WQ.rainSheets > 0) {
      sheetGeo = createRainSheetsGeometry(WQ.rainSheets);
      sheetMat = createRainSheetsMaterial();
      sheetMesh = new THREE.Mesh(sheetGeo, sheetMat);
      sheetMesh.frustumCulled = false;
      sheetMesh.renderOrder = 6;
      sheetMesh.visible = false;
      root.add(sheetMesh);
    }

    let splashGeo: THREE.InstancedBufferGeometry | null = null;
    let splashMat: MeshBasicNodeMaterial | null = null;
    let splashMesh: THREE.Mesh | null = null;
    let splashAttr: THREE.InstancedBufferAttribute | null = null;
    let splashData: Float32Array | null = null;
    let splashAnchorX = Infinity;
    let splashAnchorZ = Infinity;

    if (WQ.splashes > 0) {
      const quad = new THREE.PlaneGeometry(1, 1);
      splashGeo = new THREE.InstancedBufferGeometry();
      splashGeo.setIndex(quad.index);
      splashGeo.setAttribute("position", quad.getAttribute("position"));
      splashGeo.setAttribute("uv", quad.getAttribute("uv"));
      quad.dispose();
      splashData = new Float32Array(WQ.splashes * 4);
      for (let i = 0; i < WQ.splashes; i++) {
        splashData[i * 4 + 3] = seeded(i, 107);
      }
      splashAttr = new THREE.InstancedBufferAttribute(splashData, 4);
      splashAttr.setUsage(THREE.DynamicDrawUsage);
      splashGeo.setAttribute("aSpot", splashAttr);
      splashGeo.instanceCount = WQ.splashes;
      splashMat = createSplashMaterial();
      splashMesh = new THREE.Mesh(splashGeo, splashMat);
      splashMesh.frustumCulled = false;
      splashMesh.renderOrder = 9;
      splashMesh.visible = false;
      root.add(splashMesh);
    }

    const unsub = registerFrameTask(FrameStage.EFFECTS, (state, dt) => {
      const r = weather.rain;
      rainLevel.value = r;
      if (r < 0.015) {
        nearMesh.visible = false;
        midMesh.visible = false;
        if (sheetMesh) sheetMesh.visible = false;
        if (splashMesh) splashMesh.visible = false;
        return;
      }

      // Physical fall velocity (light drizzle ~10 m/s → torrential downpour ~24 m/s) + wind.
      const fallVy = -(10.5 + r * 13.5);
      const windX = surfaceWind.x * 0.92;
      const windZ = surfaceWind.z * 0.92;

      rainScroll.value.x += windX * dt;
      rainScroll.value.y += fallVy * dt;
      rainScroll.value.z += windZ * dt;

      // Apparent rain streak vector in the moving aircraft/camera frame.
      const relNearX = windX - flight.velocity.x * 0.55;
      const relNearY = fallVy - flight.velocity.y * 0.32;
      const relNearZ = windZ - flight.velocity.z * 0.55;
      const smearNear = 0.042 + r * 0.022;
      nearStreakVec.value.set(
        THREE.MathUtils.clamp(relNearX * smearNear, -3.2, 3.2),
        THREE.MathUtils.clamp(relNearY * smearNear, -3.4, -0.55),
        THREE.MathUtils.clamp(relNearZ * smearNear, -3.2, 3.2),
      );

      // Mid-field streaks lean with wind + partial airspeed for seamless depth transition.
      const smearMid = 0.075 + r * 0.03;
      midStreakVec.value.set(
        THREE.MathUtils.clamp((windX - flight.velocity.x * 0.28) * smearMid, -4.2, 4.2),
        THREE.MathUtils.clamp(fallVy * smearMid, -4.8, -0.9),
        THREE.MathUtils.clamp((windZ - flight.velocity.z * 0.28) * smearMid, -4.2, 4.2),
      );

      sheetDrift.value.x += windX * dt * 0.04;
      sheetDrift.value.y += dt * (2.6 + r * 2.2);
      sheetTilt.value.set(windX * 0.14, fallVy, windZ * 0.14).normalize();

      nearMesh.visible = true;
      midMesh.visible = true;
      if (sheetMesh) sheetMesh.visible = r > 0.12;

      // Update ground/water rain splashes when low enough to see them (< 160 m AGL).
      if (splashMesh && splashData && splashAttr) {
        const cam = state.camera.position;
        const groundUnderCam = Math.max(sampleTerrainHeight(cam.x, cam.z), RIVER_WATER_Y);
        const agl = cam.y - groundUnderCam;
        if (agl < 140) {
          if (Math.hypot(cam.x - splashAnchorX, cam.z - splashAnchorZ) > 8) {
            splashAnchorX = cam.x;
            splashAnchorZ = cam.z;
            for (let i = 0; i < WQ.splashes; i++) {
              const ang = seeded(i, 113) * Math.PI * 2;
              const rad = 2 + Math.sqrt(seeded(i, 127)) * 44;
              const sx = cam.x + Math.cos(ang) * rad;
              const sz = cam.z + Math.sin(ang) * rad;
              const sy = Math.max(sampleTerrainHeight(sx, sz), RIVER_WATER_Y) + 0.06;
              splashData[i * 4] = sx;
              splashData[i * 4 + 1] = sy;
              splashData[i * 4 + 2] = sz;
            }
            splashAttr.needsUpdate = true;
          }
          splashMesh.visible = true;
        } else {
          splashMesh.visible = false;
        }
      }
    });

    return () => {
      unsub();
      root.remove(nearMesh, midMesh);
      nearGeo.dispose();
      nearMat.dispose();
      midGeo.dispose();
      midMat.dispose();
      if (sheetMesh && sheetGeo && sheetMat) {
        root.remove(sheetMesh);
        sheetGeo.dispose();
        sheetMat.dispose();
      }
      if (splashMesh && splashGeo && splashMat) {
        root.remove(splashMesh);
        splashGeo.dispose();
        splashMat.dispose();
      }
    };
  }, []);

  return <group ref={holder} />;
}
