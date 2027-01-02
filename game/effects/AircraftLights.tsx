import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  abs,
  clamp,
  dot,
  Fn,
  normalView,
  positionViewDirection,
  pow,
  smoothstep,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  aircraftLightDir,
  aircraftLightPos,
  aircraftLightPower,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { flight } from "@/game/systems/flight";
import { quality, weatherQuality } from "@/game/systems/quality";
import { skyState } from "@/game/systems/skyTime";
import { weather } from "@/game/systems/weather";
import type { LightMode } from "@/types/game";

/**
 * Realistic Aviation Exterior & Cockpit Lighting System.
 *
 * Reads exact socket positions authored in Blender (`LIGHT_*` nodes inside
 * `cessna.glb`) and attaches 100% WebGPU/WebGL2-compatible dynamic lights,
 * additive optical starburst flares, and volumetric landing-light cones:
 *   - Steady Port Red / Starboard Green / Tail White navigation lights
 *   - Authentic FAA double-flash Xenon wingtip strobes + wing glint flash
 *   - Rotating crimson anti-collision beacon atop the vertical stabilizer
 *   - Warm LED Landing & Taxi headlamps + volumetric cones
 *     + forward-aiming SpotLight illuminating the runway on approach
 *   - Subtle cyan-warm cockpit avionics interior glow
 *
 * `L` steps through every light, position lights only, and dark. Switched-off
 * lights drop to zero intensity rather than leaving the scene, because changing
 * the number of lights would recompile every material in view.
 */

/** Model materials that glow with the navigation and cabin lights… */
const POSITION_GLOW = new Set(["M_Light_NavRed", "M_Light_NavGreen", "M_C210_Avionics"]);
/** …and with the landing lights. */
const LANDING_GLOW = new Set(["M_Light_Landing"]);
/** Materials that are switched here, and so must stay separate meshes. */
export const GLOWING: ReadonlySet<string> = new Set([...POSITION_GLOW, ...LANDING_GLOW]);

const NAV_INTENSITY = 2.2;
const COCKPIT_INTENSITY = 1.1;

/**
 * FAA double-flash xenon strobe envelope in [0..1] for elapsed time `t` (s).
 * Cycle: 1.25 s → two sharp 55 ms pulses separated by 75 ms.
 */
export function evaluateStrobePulse(t: number): number {
  const phase = ((t % 1.25) + 1.25) % 1.25;
  if (phase < 0.055) {
    return Math.sin((phase / 0.055) * Math.PI);
  }
  if (phase >= 0.13 && phase < 0.185) {
    return Math.sin(((phase - 0.13) / 0.055) * Math.PI);
  }
  return 0;
}

/** Smooth rotating anti-collision beacon pulse (~1.05 Hz) in [0..1]. */
export function evaluateBeaconPulse(t: number): number {
  const s = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.05);
  return Math.pow(s, 3.6);
}

/** Procedural HDR-like lens flare + subtle 4-point starburst CanvasTexture. */
function makeFlareTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;

  // Soft outer atmospheric halo
  const halo = ctx.createRadialGradient(c, c, 0, c, c, c);
  halo.addColorStop(0.0, "rgba(255,255,255,1.0)");
  halo.addColorStop(0.14, "rgba(255,255,255,0.85)");
  halo.addColorStop(0.32, "rgba(255,255,255,0.28)");
  halo.addColorStop(0.65, "rgba(255,255,255,0.06)");
  halo.addColorStop(1.0, "rgba(255,255,255,0.0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Crisp optical starburst streaks (horizontal + vertical)
  ctx.save();
  ctx.translate(c, c);
  for (let a = 0; a < 2; a++) {
    ctx.rotate((a * Math.PI) / 2);
    const g = ctx.createLinearGradient(-c, 0, c, 0);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.38, "rgba(255,255,255,0.18)");
    g.addColorStop(0.5, "rgba(255,255,255,0.92)");
    g.addColorStop(0.62, "rgba(255,255,255,0.18)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-c, -3, size, 6);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Longitudinal fade texture for additive volumetric landing-light cones. */
function makeBeamTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  // Top (v=1, apex at lamp) bright → Bottom (v=0, far tip) fades to 0
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0.0, "rgba(255,248,225,0.42)");
  g.addColorStop(0.22, "rgba(255,244,215,0.20)");
  g.addColorStop(0.65, "rgba(255,240,210,0.05)");
  g.addColorStop(1.0, "rgba(255,240,210,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface AircraftLightsRig {
  group: THREE.Group;
  update: (dt: number, mode: LightMode) => void;
  dispose: () => void;
}

function socketPos(
  root: THREE.Object3D,
  name: string,
  fallback: [number, number, number],
): THREE.Vector3 {
  const obj = root.getObjectByName(name);
  if (obj) {
    obj.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    v.copy(obj.position);
    return v;
  }
  return new THREE.Vector3(...fallback);
}

/** Clone glowing model materials so they can be switched without touching the loader cache. */
function claimGlow(
  model: THREE.Object3D,
  names: ReadonlySet<string>,
): { mat: THREE.MeshStandardMaterial; lit: number }[] {
  const clones = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!names.has(src.name) || !src.emissive) return;
    let clone = clones.get(src);
    if (!clone) {
      clone = src.clone();
      clones.set(src, clone);
    }
    mesh.material = clone;
  });
  return [...clones.values()].map((mat) => ({ mat, lit: mat.emissiveIntensity }));
}

/**
 * Build the full aviation lighting rig.
 * @param root   glTF scene holding the `LIGHT_*` sockets
 * @param model  the visible aircraft, whose lamp glass glows with the lights
 */
export function createAircraftLights(
  root: THREE.Object3D,
  model: THREE.Object3D,
): AircraftLightsRig {
  const group = new THREE.Group();
  group.name = "AircraftAviationLights";

  const flareTex = makeFlareTexture();
  const beamTex = makeBeamTexture();
  const ownedGeos: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];

  // Every lamp is computed in every pixel of every lit material. In daylight they
  // hardly show, so phones keep the flares and the glowing glass only.
  const lamp = (light: THREE.Light) => {
    if (quality().lamps) group.add(light);
  };

  const makeFlare = (
    pos: THREE.Vector3,
    color: string,
    scale: number,
    opacity = 0.95,
  ) => {
    const mat = new THREE.SpriteMaterial({
      map: flareTex,
      color,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    ownedMats.push(mat);
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.set(scale, scale, 1);
    group.add(sprite);
    return { sprite, mat };
  };

  // Resolve exact Blender socket positions (glTF Y-up, -Z forward!)
  const pNavPort = socketPos(root, "LIGHT_Nav_Port", [-5.06, 1.01, -0.82]);
  const pNavStbd = socketPos(root, "LIGHT_Nav_Starboard", [5.06, 1.01, -0.82]);
  const pStrobeL = socketPos(root, "LIGHT_Strobe_Left", [-5.07, 1.01, -0.64]);
  const pStrobeR = socketPos(root, "LIGHT_Strobe_Right", [5.07, 1.01, -0.64]);
  const pNavTail = socketPos(root, "LIGHT_Nav_Tail", [0, 0.25, 4.18]);
  const pBeacon = socketPos(root, "LIGHT_Beacon_Top", [0, 2.03, 3.72]);
  const pLandingL = socketPos(root, "LIGHT_Landing_Left", [-1.96, 0.84, -1.26]);
  const pTaxiR = socketPos(root, "LIGHT_Taxi_Right", [1.96, 0.84, -1.26]);
  const pCockpit = socketPos(root, "LIGHT_Cockpit", [0, 0.34, -0.85]);

  // 1. Steady Navigation Lights (Port Red, Starboard Green, Tail White)
  const navFlares = [
    makeFlare(pNavPort, "#ff2218", 0.42, 0.8),
    makeFlare(pNavStbd, "#18ff4c", 0.42, 0.8),
    makeFlare(pNavTail, "#fff7e0", 0.3, 0.7),
  ];

  const portLight = new THREE.PointLight("#ff261a", NAV_INTENSITY, 8, 2);
  portLight.position.copy(pNavPort);
  lamp(portLight);

  const stbdLight = new THREE.PointLight("#1aff52", NAV_INTENSITY, 8, 2);
  stbdLight.position.copy(pNavStbd);
  lamp(stbdLight);

  // 2. Wingtip Xenon Double-Flash Strobes
  const strobeFlareL = makeFlare(pStrobeL, "#eef8ff", 0.01, 0);
  const strobeFlareR = makeFlare(pStrobeR, "#eef8ff", 0.01, 0);
  const strobeFlashLight = new THREE.PointLight("#e6f4ff", 0, 18, 2);
  strobeFlashLight.position.set(0, 1.2, -0.6);
  lamp(strobeFlashLight);

  // 3. Top Tail Rotating Red Anti-Collision Beacon
  const beaconFlare = makeFlare(pBeacon, "#ff1c14", 1.2, 0.2);
  const beaconLight = new THREE.PointLight("#ff1e14", 0, 11, 2);
  beaconLight.position.copy(pBeacon);
  lamp(beaconLight);

  // 4. Landing & Taxi Headlights (Flares + Sleek TSL Volumetric Scattering Beams + Runway SpotLight)
  const landFlareL = makeFlare(pLandingL, "#fff4d8", 0.65, 0.78);
  const landFlareR = makeFlare(pTaxiR, "#fff4d8", 0.56, 0.7);

  // Sleek 64 m volumetric landing-light cones with Fresnel edge roll-off & drifting rain/mist scatter.
  const coneLen = 64;
  const coneGeo = new THREE.ConeGeometry(7.2, coneLen, 24, 1, true);
  coneGeo.translate(0, -coneLen * 0.5, 0);
  coneGeo.rotateX(Math.PI / 2);
  ownedGeos.push(coneGeo);

  const beamStrength = uniform(0);
  const beamMist = uniform(0);
  const coneMat = new MeshBasicNodeMaterial({
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    fog: false,
    toneMapped: false,
  });
  coneMat.colorNode = Fn(() => {
    const u = uv();
    // Soft Fresnel roll-off eliminates hard geometric cone edges from every angle.
    const fresnelEdge = pow(clamp(abs(dot(normalView, positionViewDirection)), 0, 1), 2.1);
    // Longitudinal attenuation: bright near lamp housing (v=1), smooth exponential fade far out (v=0).
    const along = pow(u.y, 2.6).mul(smoothstep(0.99, 0.9, u.y));
    // Subtle drifting mist/rain streaks catching light inside the volumetric cone.
    const mistUv = vec2(u.x.mul(3.5), u.y.mul(5.0).sub(time.mul(3.2)));
    const mistNoise = texture(noiseTexture(), mistUv).r.mul(0.55).add(0.65);
    const scatter = fresnelEdge.mul(along).mul(mistNoise).mul(beamStrength);
    const col = vec3(1.0, 0.93, 0.78).mul(scatter.mul(beamMist.mul(0.8).add(0.55)));
    return vec4(col, clamp(scatter, 0, 0.34));
  })();
  ownedMats.push(coneMat);

  const beamL = new THREE.Mesh(coneGeo, coneMat);
  beamL.position.copy(pLandingL);
  beamL.rotation.x = -0.07; // slightly nose-down for runway glidepath
  const showVolBeams = weatherQuality().volumetricBeams;
  if (showVolBeams) group.add(beamL);

  const beamR = new THREE.Mesh(coneGeo, coneMat);
  beamR.position.copy(pTaxiR);
  beamR.rotation.x = -0.09;
  beamR.scale.set(0.88, 0.88, 0.85);
  if (showVolBeams) group.add(beamR);

  // Forward SpotLight illuminating the runway deck, markings, and hangar on approach!
  const spotTarget = new THREE.Object3D();
  spotTarget.position.set(0, -8.5, -80);
  group.add(spotTarget);

  const landingSpot = new THREE.SpotLight(
    "#fff4d6",
    60,
    280,
    Math.PI / 6.2,
    0.6,
    1.35,
  );
  landingSpot.position.set(0, 0.84, -1.35);
  landingSpot.target = spotTarget;
  lamp(landingSpot);

  // 5. Soft Cockpit Avionics Interior Glow
  const cockpitLight = new THREE.PointLight("#4dc8ff", COCKPIT_INTENSITY, 3.2, 2);
  cockpitLight.position.copy(pCockpit);
  lamp(cockpitLight);

  const positionGlow = claimGlow(model, POSITION_GLOW);
  const landingGlow = claimGlow(model, LANDING_GLOW);
  for (const g of [...positionGlow, ...landingGlow]) ownedMats.push(g.mat);

  let clock = 0;
  let applied: LightMode | null = null;

  /** Steady lights change only with the switch. */
  const applySwitch = (mode: LightMode) => {
    applied = mode;
    const position = mode !== "off";
    for (const f of navFlares) f.sprite.visible = position;
    strobeFlareL.sprite.visible = position;
    strobeFlareR.sprite.visible = position;
    beaconFlare.sprite.visible = position;
    portLight.intensity = position ? NAV_INTENSITY : 0;
    stbdLight.intensity = position ? NAV_INTENSITY : 0;
    cockpitLight.intensity = position ? COCKPIT_INTENSITY : 0;
    strobeFlashLight.intensity = 0;
    beaconLight.intensity = 0;
    for (const g of positionGlow) g.mat.emissiveIntensity = position ? g.lit : 0;

    const landing = mode === "all";
    landFlareL.sprite.visible = landing;
    landFlareR.sprite.visible = landing;
    beamL.visible = landing;
    beamR.visible = landing;
    landingSpot.intensity = 0;
    for (const g of landingGlow) g.mat.emissiveIntensity = landing ? g.lit : 0;
  };

  const _beamOrigin = new THREE.Vector3();
  const _beamForward = new THREE.Vector3();

  const update = (dt: number, mode: LightMode) => {
    clock += dt;
    if (mode !== applied) applySwitch(mode);
    if (mode === "off") {
      aircraftLightPower.value = 0;
      beamStrength.value = 0;
      return;
    }

    const night = skyState.palette.nightFactor;
    const hazeMist = Math.min(1, weather.rain * 0.85 + Math.max(0, weather.haze - 1) * 0.28);
    const darkBoost = Math.max(night, weather.rain * 0.55);

    // Wingtip double-flash xenon strobe
    const strobe = evaluateStrobePulse(clock);
    const strobeScale = (0.12 + strobe * 1.4) * (1 + darkBoost * 0.35);
    strobeFlareL.sprite.scale.set(strobeScale, strobeScale, 1);
    strobeFlareR.sprite.scale.set(strobeScale, strobeScale, 1);
    // Invisible sprites would still cost a draw call each.
    strobeFlareL.sprite.visible = strobeFlareR.sprite.visible = strobe > 0.01;
    strobeFlareL.mat.opacity = strobe * 0.96;
    strobeFlareR.mat.opacity = strobe * 0.96;
    strobeFlashLight.intensity = strobe * (14 + darkBoost * 18);

    // Rotating tail anti-collision red beacon
    const beacon = evaluateBeaconPulse(clock);
    const bScale = (0.18 + beacon * 0.68) * (1 + darkBoost * 0.3);
    beaconFlare.sprite.scale.set(bScale, bScale, 1);
    beaconFlare.mat.opacity = 0.16 + beacon * 0.84;
    beaconLight.intensity = 0.35 + beacon * (6.5 + darkBoost * 6);

    // Cockpit avionics & nav glow read crisper at night.
    portLight.intensity = NAV_INTENSITY * (1 + darkBoost * 0.85);
    stbdLight.intensity = NAV_INTENSITY * (1 + darkBoost * 0.85);
    cockpitLight.intensity = COCKPIT_INTENSITY * (1 + darkBoost * 1.0);

    // Landing & taxi headlights: push shared world-space cone uniforms so rain streaks,
    // wet roads, runway, and water physically catch the landing beam!
    if (mode === "all") {
      _beamOrigin.set(0, 0.84, -1.35).applyQuaternion(flight.renderQuaternion).add(flight.renderPosition);
      _beamForward.set(0, -0.08, -1).normalize().applyQuaternion(flight.renderQuaternion);
      aircraftLightPos.value.copy(_beamOrigin);
      aircraftLightDir.value.copy(_beamForward);
      aircraftLightPower.value = 0.22 + night * 0.78 + weather.rain * 0.2;

      const lowAltBoost = Math.max(0, 1 - flight.altitude / 240);
      // Volumetric scattering is restrained in clear air and cinematic in heavy night rain/fog.
      const scatterLevel =
        night * (0.08 + hazeMist * 0.28 + lowAltBoost * 0.07) +
        (1 - night) * hazeMist * 0.06;
      beamStrength.value = Math.min(0.42, scatterLevel);
      beamMist.value = hazeMist;
      beamL.visible = beamR.visible = showVolBeams && scatterLevel > 0.015;
      landingSpot.intensity = 28 + lowAltBoost * 120 + night * (110 + lowAltBoost * 170);
    } else {
      aircraftLightPower.value = 0;
      beamStrength.value = 0;
      beamL.visible = beamR.visible = false;
    }
  };

  const dispose = () => {
    for (const g of ownedGeos) g.dispose();
    for (const m of ownedMats) m.dispose();
    flareTex.dispose();
    beamTex.dispose();
    portLight.dispose();
    stbdLight.dispose();
    strobeFlashLight.dispose();
    beaconLight.dispose();
    landingSpot.dispose();
    cockpitLight.dispose();
  };

  return { group, update, dispose };
}
