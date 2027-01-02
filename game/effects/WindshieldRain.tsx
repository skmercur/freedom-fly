"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { MeshBasicNodeMaterial, type Node } from "three/webgpu";
import {
  abs,
  clamp,
  dot,
  floor,
  Fn,
  fract,
  length,
  mix,
  sin,
  smoothstep,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  aircraftLightPower,
  lightningFlash,
  moonColor,
  moonIntensity,
  nightFactor,
  skyHorizon,
  sunColor,
  sunIntensity,
} from "@/game/effects/atmosphere";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { weatherQuality } from "@/game/systems/quality";
import { weather } from "@/game/systems/weather";
import { SUN_INTENSITY } from "@/lib/constants";

/**
 * Subtle, Photorealistic Windshield / Optical Glass Rain Beads & Micro-Rivulets.
 *
 * Uses clean Cartesian screen coordinates (zero polar stretching artifacts) with
 * two fine droplet scales concentrated near the glass periphery so the central
 * aircraft & HUD remain completely crisp:
 *   - Slow speeds / runway: delicate water beads trickle downward under gravity
 *     tilted by aircraft bank angle.
 *   - Flight speed: beads elongate gently and stream upward/diagonally with airflow.
 */

const dropIntensity = uniform(0);
const airspeedFrac = uniform(0);
const bankDrift = uniform(0);
const dropAspect = uniform(16 / 9);

function makeBeadLayer(
  pIn: Node<"vec2">,
  scale: Node<"vec2">,
  speed: Node<"float">,
  seedOff: Node<"vec2">,
): Node<"vec3"> {
  const t = time.mul(speed).add(seedOff.x);
  const p = pIn.mul(scale).toVar();
  const col = floor(p.x);
  const colHash = fract(sin(col.mul(127.1).add(seedOff.y)).mul(43758.5453));
  // Gravity pulls down at low speed; slipstream pushes gently up/back at cruise speed.
  const flowSign = mix(float(1), float(-0.75), airspeedFrac);
  p.y.addAssign(t.mul(colHash.mul(0.55).add(0.55)).mul(flowSign));

  const cell = floor(p);
  const id = fract(sin(dot(cell, vec2(127.1, 311.7)).add(seedOff.x)).mul(43758.5453));
  const id2 = fract(sin(dot(cell, vec2(269.5, 183.3)).add(seedOff.y)).mul(43758.5453));
  const f = fract(p).sub(0.5).toVar();

  // Subtle surface-tension wiggle as beads slide along the glass.
  const wobble = sin(p.y.mul(5.0).add(id.mul(25.0))).mul(0.06);
  const dropX = id.sub(0.5).mul(0.6).add(wobble);
  const dropY = sin(fract(t.mul(0.28).add(id2)).mul(Math.PI * 2)).mul(0.24);
  const d = f.sub(vec2(dropX, dropY)).toVar();
  d.y.mulAssign(mix(0.82, 0.52, airspeedFrac));

  const r = length(d);
  // Crisp small realistic water beads (never giant stretched ovals).
  const size = mix(0.045, 0.088, id2);
  const bead = smoothstep(size, size.mul(0.22), r);
  const rim = smoothstep(size, size.mul(0.5), r)
    .mul(smoothstep(size.mul(0.18), size.mul(0.75), r))
    .mul(smoothstep(-0.04, 0.07, d.y.negate().add(d.x.mul(0.35))));

  // Hair-thin glistening rivulet trail behind the bead.
  const trailX = abs(f.x.sub(dropX));
  const behind = smoothstep(dropY, dropY.add(0.42), f.y);
  const trail = smoothstep(0.022, 0.004, trailX).mul(behind).mul(smoothstep(0.48, 0.08, f.y)).mul(0.32);

  // Only ~35–55% of cells carry active droplets so coverage feels sparse and organic.
  const gate = smoothstep(id.mul(0.75).add(0.28), id.mul(0.75).add(0.42), dropIntensity);
  return vec3(bead.mul(gate), trail.mul(gate), rim.mul(gate));
}

import { float } from "three/tsl";

function createWindshieldMaterial(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const u = uv();
    const centered = u.sub(0.5).toVar();
    const radial = length(vec2(centered.x.mul(1.05), centered.y.mul(1.15)));
    // Softly confined to the outer glass bezel so the center view stays razor sharp.
    const edgeMask = smoothstep(0.34, 0.72, radial);

    // Pure Cartesian glass coordinates tilted slightly with aircraft bank angle.
    const glassUv = vec2(
      centered.x.mul(dropAspect).add(centered.y.mul(bankDrift)),
      centered.y,
    );

    const layerA = makeBeadLayer(glassUv, vec2(11.0, 7.5), mix(0.32, 1.35, airspeedFrac), vec2(1.3, 4.7));
    const layerB = makeBeadLayer(glassUv.add(vec2(0.37, 0.61)), vec2(19.0, 13.0), mix(0.2, 0.95, airspeedFrac), vec2(9.1, 13.2));

    const beads = clamp(layerA.x.add(layerB.x.mul(0.65)), 0, 1);
    const trails = clamp(layerA.y.add(layerB.y.mul(0.5)), 0, 1);
    const rims = clamp(layerA.z.add(layerB.z.mul(0.75)), 0, 1);

    const sunFrac = sunIntensity.div(SUN_INTENSITY);
    const dayCol = skyHorizon.mul(0.9).add(sunColor.mul(sunFrac).mul(0.45));
    const nightCol = skyHorizon
      .mul(1.1)
      .add(moonColor.mul(moonIntensity).mul(0.35))
      .add(vec3(0.035, 0.05, 0.08));
    const glintCol = mix(dayCol, nightCol, nightFactor)
      .add(vec3(1.0, 0.9, 0.72).mul(aircraftLightPower).mul(0.25))
      .add(vec3(0.75, 0.88, 1.0).mul(lightningFlash).mul(0.95));

    const col = glintCol.mul(rims.mul(1.35).add(beads.mul(0.28)).add(trails.mul(0.18)));
    const alpha = clamp(
      beads.mul(0.11).add(trails.mul(0.05)).add(rims.mul(0.22)).mul(edgeMask).mul(dropIntensity),
      0,
      0.24,
    );
    return vec4(col, alpha);
  })();
  return mat;
}

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();

export function WindshieldRain() {
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const wq = weatherQuality();
    if (!wq.windshield) return;
    const root = holder.current;
    if (!root) return;

    const geometry = new THREE.PlaneGeometry(2, 2);
    const material = createWindshieldMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 999;
    mesh.visible = false;
    root.add(mesh);

    const unsub = registerFrameTask(FrameStage.EFFECTS, (state) => {
      const r = weather.rain;
      dropIntensity.value = r;
      if (r < 0.05) {
        mesh.visible = false;
        return;
      }

      const cam = state.camera as THREE.PerspectiveCamera;
      const dist = 0.85;
      const halfH = Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5)) * dist;
      const halfW = halfH * cam.aspect;
      dropAspect.value = cam.aspect;

      cam.getWorldDirection(_fwd);
      mesh.position.copy(cam.position).addScaledVector(_fwd, dist);
      mesh.quaternion.copy(cam.quaternion);
      mesh.scale.set(halfW, halfH, 1);

      airspeedFrac.value = THREE.MathUtils.clamp(flight.airspeed / 85, 0, 1);
      _right.set(1, 0, 0).applyQuaternion(flight.renderQuaternion);
      bankDrift.value = THREE.MathUtils.clamp(-_right.y * 0.55, -0.5, 0.5);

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
