"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  MeshBasicNodeMaterial,
  PMREMGenerator,
  type Node,
  type WebGPURenderer,
} from "three/webgpu";
import {
  abs,
  cameraPosition,
  clamp,
  cross,
  dot,
  floor,
  Fn,
  fract,
  length,
  mix,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  sqrt,
  texture,
  time,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  bakedShadowWeight,
  cirrus,
  cloudCoverBias,
  cloudOvercast,
  dustAmount,
  glintDirection,
  groundWind,
  hazeDensity,
  hazeNode,
  lightningFlash,
  lightningPos,
  moonColor,
  moonDirection,
  moonIntensity,
  nightFactor,
  rainIntensity,
  rainWetness,
  skyGlowColor,
  skyHorizon,
  skyMid,
  skyRadiance,
  skyZenith,
  starIntensity,
  sunColor,
  sunDirection,
  sunIntensity,
  twilightFactor,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { SunShadowNode } from "@/game/effects/sunShadows";
import { flight } from "@/game/systems/flight";
import { sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { skyState } from "@/game/systems/skyTime";
import { weather } from "@/game/systems/weather";
import { surfaceWind } from "@/game/systems/wind";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { SUN_INTENSITY } from "@/lib/constants";
import { quality } from "@/game/systems/quality";

const SKY_RADIUS = 20000;
/** Ground distance ahead of the camera that the near and far shadow maps centre on. */
const NEAR_SHADOW_AHEAD = quality().shadows.nearAhead;
const FAR_SHADOW_AHEAD = quality().shadows.farAhead;
/** Skylight strength: how much light reaches shaded ground in clear midday. */
const SKY_FILL = 1.6;
/** Sway settles this fast after the wind changes (1/s). */
const SWAY_RESPONSE = 1.2;
/** Minimum interval between PMREM environment map re-bakes (seconds). */
const PMREM_INTERVAL = 0.45;
/** Galactic plane normal and core direction for the Milky Way band. */
const MILKY_AXIS = vec3(0.42, 0.56, -0.71);
const MILKY_CORE = vec3(-0.35, 0.44, 0.82);

/** Deterministic 3D hash returning [0..1] for procedural starfield cells. */
const hash31 = Fn(([p]: [Node<"vec3">]) => {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  q.addAssign(dot(q, q.yzx.add(33.33)));
  return fract(q.x.add(q.y).mul(q.z));
});

/** Single procedural star layer on the unit sphere (zero polar distortion). */
function makeStarLayer(dir: Node<"vec3">, scale: number, threshold: number): Node<"vec3"> {
  const grid = dir.mul(scale);
  const cell = floor(grid);
  const local = fract(grid).sub(0.5);
  const h1 = hash31(cell);
  const h2 = hash31(cell.add(vec3(17.13, 17.13, 17.13)));
  const h3 = hash31(cell.add(vec3(41.79, 41.79, 41.79)));
  const jitter = vec3(h1, h2, h3).sub(0.5).mul(0.58);
  const d = length(local.sub(jitter));
  const present = smoothstep(threshold, 1.0, h1);
  // Crisp pinpoint star falloff.
  const point = smoothstep(0.145, 0.018, d).mul(present);
  // Atmospheric scintillation (stronger near the horizon) + spectral color temperature.
  const scint = mix(0.24, 0.06, smoothstep(0.05, 0.55, dir.y));
  const twinkle = sin(time.mul(2.8).add(h2.mul(62.8))).mul(scint).add(1.0);
  const starTint = mix(
    vec3(0.68, 0.82, 1.0),
    mix(vec3(1.0, 0.98, 0.94), vec3(1.0, 0.78, 0.52), smoothstep(0.55, 1.0, h3)),
    h3,
  );
  return starTint.mul(point).mul(twinkle).mul(pow(h2, 2.3).mul(2.7).add(0.32));
}

/** Sky dome material; `forReflection` swaps discs/stars for a ground hemisphere. */
function createSkyMaterial(forReflection: boolean): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  mat.colorNode = Fn(() => {
    const dir = normalize(positionWorld.sub(cameraPosition)).toVar();
    const sky = skyRadiance(vec3(dir.x, dir.y.max(0.0), dir.z)).toVar();

    if (forReflection) {
      // Ground hemisphere bounce: sunlit valley meadow by day, deep shadowed earth by night.
      const dayGround = vec3(0.1, 0.115, 0.07);
      const nightGround = vec3(0.005, 0.007, 0.013);
      const ground = mix(dayGround, nightGround, nightFactor).mul(
        cloudOvercast.mul(0.45).oneMinus(),
      );
      const grey = dot(sky, vec3(0.3, 0.5, 0.2));
      const fill = mix(sky, vec3(1.06, 1.0, 0.92).mul(grey), 0.5);
      const nightFloor = vec3(0.009, 0.014, 0.026).mul(nightFactor);
      return vec4(mix(ground, fill.add(nightFloor), smoothstep(-0.06, 0.05, dir.y)), 1);
    }

    // --- AAA Starfield + Milky Way Galactic Core & Dark Rift Dust Lanes ---
    const aboveHorizon = smoothstep(0.01, 0.2, dir.y);
    const starVis = starIntensity.mul(aboveHorizon);
    const brightStars = makeStarLayer(dir, 160, 0.954);
    const faintStars = makeStarLayer(dir, 320, 0.932).mul(0.42);
    const planeDist = abs(dot(dir, MILKY_AXIS));
    const galactic = pow(clamp(planeDist.oneMinus(), 0, 1), 6.5);
    const coreWeight = pow(clamp(dot(dir, MILKY_CORE).mul(0.5).add(0.5), 0, 1), 3);
    const mwUv = vec2(dir.x.mul(1.7).add(dir.z), dir.y.mul(1.7).sub(dir.x)).mul(0.65);
    const mwNoise = texture(noiseTexture(), mwUv);
    const mwFine = texture(noiseTexture(), mwUv.mul(2.9)).g;
    // Dark central dust rift bisecting the bright galactic band.
    const rift = smoothstep(0.04, 0.0, planeDist).mul(mwFine.mul(0.8).add(0.2));
    const mwColor = mix(vec3(0.018, 0.026, 0.048), vec3(0.055, 0.044, 0.036), coreWeight);
    const milkyWay = mwColor
      .mul(galactic)
      .mul(mwNoise.r.mul(0.75).add(0.28))
      .mul(rift.mul(0.65).oneMinus());
    sky.addAssign(brightStars.add(faintStars).add(milkyWay).mul(starVis));

    // --- Cirrus clouds tinted by sunset/alpenglow by day and cool moonlight by night ---
    const cirrusDayCol = mix(skyHorizon.mul(1.2), sunColor.mul(1.16), 0.62);
    const cirrusNightCol = moonColor.mul(moonIntensity.mul(0.65).add(0.04));
    const cirrusCol = mix(cirrusDayCol, cirrusNightCol, nightFactor);
    const cirrusMask = cirrus(dir);
    sky.assign(mix(sky, cirrusCol, cirrusMask));

    // --- AAA Analytic Phased Moon (Cratered Maria, Lommel-Seeliger Limb, Earthshine) ---
    const cosMoon = dot(dir, moonDirection);
    const moonRadius = 0.0138;
    const moonCosEdge = Math.cos(moonRadius);
    const moonDisc = smoothstep(moonCosEdge - 0.00018, moonCosEdge + 0.00004, cosMoon)
      .mul(smoothstep(-0.01, 0.025, dir.y))
      .mul(cloudOvercast.mul(0.88).oneMinus());
    const moonRight = normalize(cross(vec3(0, 1, 0), moonDirection).add(vec3(1e-4, 0, 0)));
    const moonUp = cross(moonDirection, moonRight);
    const offset = dir.sub(moonDirection.mul(cosMoon));
    const mx = dot(offset, moonRight).div(moonRadius);
    const my = dot(offset, moonUp).div(moonRadius);
    const mz = sqrt(clamp(mx.mul(mx).add(my.mul(my)).oneMinus(), 0.001, 1.0));
    const moonNormal = normalize(
      moonRight.mul(mx).add(moonUp.mul(my)).add(moonDirection.mul(mz.negate())),
    );
    const nDotL = dot(moonNormal, sunDirection);
    // Dusty lunar regolith scatters light flatly across the disc (Lommel-Seeliger law).
    const regolith = clamp(nDotL, 0, 1).div(clamp(nDotL, 0, 1).add(mz.mul(0.65)).max(0.05));
    const moonLit = smoothstep(-0.05, 0.16, nDotL).mul(regolith.mul(0.65).add(0.45));
    const mareCoarse = texture(noiseTexture(), vec2(mx, my).mul(0.32).add(0.42)).r;
    const mareFine = texture(noiseTexture(), vec2(mx, my).mul(1.15).add(0.18)).g;
    const albedoMoon = mix(vec3(0.62, 0.63, 0.66), vec3(1.12, 1.1, 1.05), smoothstep(0.32, 0.68, mareCoarse))
      .mul(mareFine.mul(0.22).add(0.88));
    // Soft blue Earthshine illuminates the dark side of a crescent moon.
    const earthshine = vec3(0.032, 0.048, 0.085).mul(albedoMoon).mul(nightFactor);
    const moonSurface = mix(earthshine, albedoMoon.mul(vec3(1.65, 1.6, 1.5)), moonLit);
    sky.assign(mix(sky, moonSurface, moonDisc));

    // --- Limb-Darkened Sun Disc (dimmed cleanly by overcast & masked below horizon) ---
    const cosSun = dot(dir, sunDirection);
    const sunEdge = smoothstep(0.99992, 0.999975, cosSun);
    const sunCore = smoothstep(0.99995, 0.999992, cosSun);
    const disc = sunEdge
      .mul(smoothstep(-0.012, 0.016, dir.y))
      .mul(cloudOvercast.mul(0.94).oneMinus());
    const sunStrength = sunIntensity.div(SUN_INTENSITY);
    const limbColor = mix(sunColor.mul(vec3(1.0, 0.78, 0.55)), sunColor.mul(1.35), sunCore);
    sky.addAssign(limbColor.mul(disc.mul(26).mul(sunStrength)));

    return vec4(sky, 1);
  })();
  return mat;
}

/**
 * Sun, moon, stars, sky, haze and dynamic image-based lighting.
 *
 * Runs in `FrameStage.ENVIRONMENT`, after the camera and aircraft have moved, so
 * the dome and shadow maps never trail by a frame. See sunShadows.ts for the maps.
 */
export function Environment() {
  const gl = useThree((s) => s.gl) as unknown as WebGPURenderer;
  const get = useThree((s) => s.get);
  const light = useRef<THREE.DirectionalLight>(null);
  const dome = useRef<THREE.Mesh>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const rebakeEnv = useRef<(() => void) | null>(null);

  const sky = useMemo(
    () => ({
      geometry: new THREE.SphereGeometry(SKY_RADIUS, 32, 16),
      material: createSkyMaterial(false),
    }),
    [],
  );
  useEffect(
    () => () => {
      sky.geometry.dispose();
      sky.material.dispose();
    },
    [sky],
  );

  // Haze on every material, and a dynamically refreshed prefiltered sky for IBL.
  useEffect(() => {
    const { scene } = get();
    const nodeScene = scene as THREE.Scene & { fogNode?: unknown };
    nodeScene.fogNode = hazeNode;

    const envScene = new THREE.Scene();
    const geometry = new THREE.SphereGeometry(50, 32, 16);
    const material = createSkyMaterial(true);
    envScene.add(new THREE.Mesh(geometry, material));
    const pmrem = new PMREMGenerator(gl);
    let rt = pmrem.fromScene(envScene, 0, 0.1, 100);
    scene.environment = rt.texture;
    scene.environmentIntensity = SKY_FILL;

    rebakeEnv.current = () => {
      const next = pmrem.fromScene(envScene, 0, 0.1, 100);
      scene.environment = next.texture;
      rt.dispose();
      rt = next;
    };

    return () => {
      rebakeEnv.current = null;
      nodeScene.fogNode = null;
      scene.environment = null;
      rt.dispose();
      pmrem.dispose();
      geometry.dispose();
      material.dispose();
    };
  }, [gl, get]);

  const shadows = useRef<SunShadowNode | null>(null);
  // Before the first render, which compiles the shadow lookup into materials.
  useLayoutEffect(() => {
    const l = light.current;
    if (!l) return;
    const node = new SunShadowNode(l);
    (l.shadow as THREE.DirectionalLightShadow & { shadowNode?: SunShadowNode }).shadowNode = node;
    shadows.current = node;
    return () => {
      shadows.current = null;
      node.dispose();
    };
  }, []);

  useEffect(() => {
    const ahead = new THREE.Vector3();
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    const lightColor = new THREE.Color();
    const onGround = (out: THREE.Vector3, from: THREE.Vector3, distance: number) => {
      out.copy(from).addScaledVector(ahead, distance);
      out.y = sampleTerrainHeight(out.x, out.z);
    };

    let pmremCooldown = 0;
    let lastElev = skyState.sunElevation;
    let lastOvercast = 0;
    let lastDust = 0;
    let lastNight = 0;

    return registerFrameTask(FrameStage.ENVIRONMENT, (state, dt) => {
      const cam = state.camera.position;
      dome.current?.position.copy(cam);

      // Push live sky & weather state into shared TSL uniforms.
      const pal = skyState.palette;
      sunDirection.value.copy(skyState.sunDirection);
      moonDirection.value.copy(skyState.moonDirection);
      glintDirection.value.copy(
        skyState.moonIsKey && skyState.moonElevation > 0.02
          ? skyState.moonDirection
          : skyState.sunDirection,
      );
      sunColor.value.set(pal.sunColor[0], pal.sunColor[1], pal.sunColor[2]);
      sunIntensity.value = pal.sunIntensity;
      moonColor.value.set(pal.moonColor[0], pal.moonColor[1], pal.moonColor[2]);
      moonIntensity.value = pal.moonIntensity;

      skyZenith.value.set(pal.zenith[0], pal.zenith[1], pal.zenith[2]);
      skyMid.value.set(pal.mid[0], pal.mid[1], pal.mid[2]);
      skyHorizon.value.set(pal.horizon[0], pal.horizon[1], pal.horizon[2]);
      skyGlowColor.value.set(pal.glow[0], pal.glow[1], pal.glow[2]);

      nightFactor.value = pal.nightFactor;
      twilightFactor.value = pal.twilightFactor;
      starIntensity.value = pal.starIntensity;
      bakedShadowWeight.value = pal.bakedShadowWeight;

      const overcast = Math.max(0, Math.min(1, (weather.cloudCover - 0.35) / 0.65));
      cloudOvercast.value = overcast;
      // Wide dynamic bias so clear skies open up and storms blanket the sky densely.
      cloudCoverBias.value = (weather.cloudCover - 0.35) * 0.58;
      hazeDensity.value = weather.haze;
      dustAmount.value = weather.dust;
      rainIntensity.value = weather.rain;
      rainWetness.value = weather.wetness;
      lightningFlash.value = weather.lightning;
      lightningPos.value.copy(weather.lightningPos);

      // Refresh PMREM reflections whenever sky/weather state moves noticeably.
      pmremCooldown = Math.max(0, pmremCooldown - dt);
      const changed =
        Math.abs(skyState.sunElevation - lastElev) > 0.026 ||
        Math.abs(overcast - lastOvercast) > 0.08 ||
        Math.abs(weather.dust - lastDust) > 0.1 ||
        Math.abs(pal.nightFactor - lastNight) > 0.05;
      if (changed && pmremCooldown <= 0 && rebakeEnv.current) {
        rebakeEnv.current();
        pmremCooldown = PMREM_INTERVAL;
        lastElev = skyState.sunElevation;
        lastOvercast = overcast;
        lastDust = weather.dust;
        lastNight = pal.nightFactor;
      }

      const { scene } = get();
      scene.environmentIntensity = pal.envIntensity;
      gl.toneMappingExposure = pal.exposure;

      const sway = groundWind.value;
      const ease = 1 - Math.exp(-SWAY_RESPONSE * dt);
      sway.x += (surfaceWind.x - sway.x) * ease;
      sway.y += (surfaceWind.z - sway.y) * ease;

      state.camera.getWorldDirection(ahead);
      ahead.y = 0;
      if (ahead.lengthSq() > 1e-6) ahead.normalize();
      onGround(near, cam, NEAR_SHADOW_AHEAD);
      onGround(far, cam, FAR_SHADOW_AHEAD);

      const keyDir = skyState.keyLightDirection;
      shadows.current?.aim(flight.renderPosition, Math.max(0, flight.altitude), near, far, keyDir);

      const l = light.current;
      if (!l) return;
      if (skyState.moonIsKey) {
        lightColor.setRGB(pal.moonColor[0], pal.moonColor[1], pal.moonColor[2], THREE.LinearSRGBColorSpace);
        l.intensity = pal.moonIntensity + weather.lightning * 2.8;
      } else {
        lightColor.setRGB(pal.sunColor[0], pal.sunColor[1], pal.sunColor[2], THREE.LinearSRGBColorSpace);
        l.intensity = pal.sunIntensity + weather.lightning * 2.8;
      }
      if (weather.lightning > 0.05) {
        lightColor.lerp(LIGHTNING_TINT, Math.min(1, weather.lightning));
      }
      l.color.copy(lightColor);
      l.position.copy(flight.renderPosition).addScaledVector(keyDir, 500);
      target.position.copy(flight.renderPosition);
      target.updateMatrixWorld();
    });
  }, [gl, get, target]);

  return (
    <>
      <mesh
        ref={dome}
        geometry={sky.geometry}
        material={sky.material}
        renderOrder={-10}
        frustumCulled={false}
      />
      <directionalLight
        ref={light}
        castShadow
        intensity={SUN_INTENSITY}
        color="#fff0d9"
        target={target}
      />
      <primitive object={target} />
    </>
  );
}

const LIGHTNING_TINT = new THREE.Color("#c8deff");
