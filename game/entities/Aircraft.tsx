"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { bindPropeller, type PropellerVisual } from "@/game/entities/propeller";
import { AircraftMeshes } from "@/game/entities/aircraftMesh";
import { createAircraftLights, GLOWING } from "@/game/effects/AircraftLights";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { registerPropeller, stepEngine } from "@/game/systems/engine";
import { flight } from "@/game/systems/flight";
import { input } from "@/game/systems/input";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { weather } from "@/game/systems/weather";
import { wreck } from "@/game/systems/wreckage";
import { damp } from "@/lib/math";
import { useSettingsStore } from "@/stores/settingsStore";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  AIRCRAFT_MODEL_ROTATION,
  AIRCRAFT_MODEL_URL,
  AIRCRAFT_SIZE,
} from "@/lib/constants";

function Placeholder() {
  return (
    <mesh castShadow rotation={[Math.PI / 2, 0, 0]}>
      <coneGeometry args={[AIRCRAFT_SIZE * 0.25, AIRCRAFT_SIZE, 12]} />
      <meshStandardMaterial color="#dbe4ff" metalness={0.3} roughness={0.5} />
    </mesh>
  );
}

/**
 * Multi-LOD Cessna 210 Centurion (`D-EBWS`) with Full Articulated Flight Surfaces,
 * Retractable Tricycle Landing Gear, Realistic Aviation Lighting & 3-Blade Prop.
 *
 * Articulated Blender pivots driven live every frame in `FrameStage.EFFECTS`:
 *   - `PIVOT_Flap_L`, `PIVOT_Flap_R`       — Slotted Fowler flaps (0°..30° + aft track)
 *   - `PIVOT_Aileron_L`, `PIVOT_Aileron_R` — Counter-deflecting roll ailerons
 *   - `PIVOT_Elevator`                     — Pitch elevator
 *   - `PIVOT_Rudder`                       — Swept yaw rudder
 *   - `PIVOT_Gear_Nose`, `PIVOT_Gear_Left`, `PIVOT_Gear_Right` — Retractable C210 gear
 *   - `PIVOT_Propeller`                    — 3-blade constant-speed prop, spinner and blur annulus
 */
function AircraftModel() {
  const gltf = useLoader(GLTFLoader, AIRCRAFT_MODEL_URL, (loader) => {
    loader.setMeshoptDecoder(MeshoptDecoder);
  });

  const holder = useRef<THREE.Group>(null);
  const lodRef = useRef<THREE.LOD | null>(null);

  useEffect(() => {
    const h = holder.current;
    if (!h) return;

    const root = gltf.scene.clone(true);
    const lod0 = root.getObjectByName("SM_Cessna_LOD0");
    const lod1 = root.getObjectByName("SM_Cessna_LOD1");
    const lod2 = root.getObjectByName("SM_Cessna_LOD2");
    const propPivot = root.getObjectByName("PIVOT_Propeller");

    // Articulated control-surface & retractable-gear pivots
    const flapL = root.getObjectByName("PIVOT_Flap_L");
    const flapR = root.getObjectByName("PIVOT_Flap_R");
    const aileronL = root.getObjectByName("PIVOT_Aileron_L");
    const aileronR = root.getObjectByName("PIVOT_Aileron_R");
    const elevator = root.getObjectByName("PIVOT_Elevator");
    const rudder = root.getObjectByName("PIVOT_Rudder");
    const gearNose = root.getObjectByName("PIVOT_Gear_Nose");
    const gearLeft = root.getObjectByName("PIVOT_Gear_Left");
    const gearRight = root.getObjectByName("PIVOT_Gear_Right");

    /** Hidden while the torn model stands in; lights stay, only dark. */
    const body: THREE.Object3D[] = [];

    const flapBaseZ = flapL ? flapL.position.z : 0;

    const container = new THREE.Group();
    container.rotation.set(...AIRCRAFT_MODEL_ROTATION);

    let propVisual: PropellerVisual | null = null;
    const meshes = new AircraftMeshes();

    const prepMesh = (obj: THREE.Object3D, castShadow: boolean) => {
      obj.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          if (castShadow) castInto(m, ShadowLayer.AIRCRAFT);
          else m.castShadow = false;
          m.receiveShadow = true;
          m.frustumCulled = true;
        }
      });
    };

    if (lod0 && lod1 && lod2) {
      const lod = new THREE.LOD();
      const levels: [THREE.Object3D, number][] = [
        [lod0, 0],
        [lod1, 80],
        [lod2, 230],
      ];
      for (const [obj, dist] of levels) {
        prepMesh(obj, false);
        meshes.merge(obj, GLOWING);
        lod.addLevel(obj, dist);
      }
      container.add(lod);
      body.push(lod);
      lodRef.current = lod;

      // Mount all articulated sub-assemblies onto container
      const parts = [
        propPivot,
        flapL,
        flapR,
        aileronL,
        aileronR,
        elevator,
        rudder,
        gearNose,
        gearLeft,
        gearRight,
      ];
      const gears = [gearNose, gearLeft, gearRight];
      for (const p of parts) {
        if (p) {
          // The propeller fades its own materials.
          if (p !== propPivot) meshes.merge(p, GLOWING);
          // Only what folds away or spins needs a shadow of its own.
          prepMesh(p, p === propPivot || gears.includes(p));
          container.add(p);
          body.push(p);
        }
      }
      const fixed = [lod0, flapL, flapR, aileronL, aileronR, elevator, rudder].filter((o) => o !== undefined);
      const shade = meshes.shadowOf(container, fixed, ShadowLayer.AIRCRAFT);
      container.add(shade);
      body.push(shade);
      propVisual = bindPropeller(container);
    } else {
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const scale = AIRCRAFT_SIZE / (Math.max(size.x, size.y, size.z) || 1);
      root.scale.setScalar(scale);
      root.position.set(
        -center.x * scale,
        -center.y * scale,
        -center.z * scale,
      );
      prepMesh(root, true);
      container.add(root);
      body.push(root);
      propVisual = bindPropeller(container);
    }

    if (propVisual) registerPropeller(propVisual);

    // Attach realistic aviation exterior + cockpit lighting anchored to Blender LIGHT_* sockets
    const lightsRig = createAircraftLights(root, container);
    container.add(lightsRig.group);
    h.add(container);

    // Track paint materials so rain wetness naturally increases specular fuselage reflections.
    const paintMats: { mat: THREE.MeshStandardMaterial; dryRough: number }[] = [];
    const seenMats = new Set<THREE.Material>();
    container.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat.isMeshStandardMaterial && !GLOWING.has(mat.name) && !seenMats.has(mat)) {
        seenMats.add(mat);
        paintMats.push({ mat, dryRough: mat.roughness });
      }
    });

    // Smooth damped control-surface angles
    let smPitch = 0;
    let smRoll = 0;
    let smYaw = 0;
    let lastWet = -1;

    const unsub = registerFrameTask(FrameStage.EFFECTS, (state, dt) => {
      stepEngine(dt);
      const wrecked = wreck.active && wreck.modelReady;
      for (const o of body) o.visible = !wrecked;
      lightsRig.update(dt, wrecked ? "off" : useSettingsStore.getState().lights);
      if (wrecked) return;

      // Wet aircraft surfaces gain crisp specular sheen in rain (throttled when unchanged).
      const wet = weather.wetness;
      if (Math.abs(wet - lastWet) > 0.02) {
        lastWet = wet;
        for (const p of paintMats) {
          p.mat.roughness = Math.max(0.08, p.dryRough * (1 - wet * 0.36));
        }
      }

      // Animate primary flight control surfaces smoothly with pilot inputs
      smPitch = damp(smPitch, input.pitch, 14, dt);
      smRoll = damp(smRoll, input.roll, 14, dt);
      smYaw = damp(smYaw, input.yaw, 14, dt);

      // Fowler slotted flaps: deflect downward + slide slightly aft along track
      if (flapL && flapR) {
        const flapRad = -flight.flaps * 0.52; // 30° at full travel
        const trackAft = flight.flaps * 0.12;
        flapL.rotation.x = flapRad;
        flapR.rotation.x = flapRad;
        flapL.position.z = flapBaseZ + trackAft;
        flapR.position.z = flapBaseZ + trackAft;
      }

      // Ailerons: bank right (+roll) → right aileron up (+X), left aileron down (-X)
      if (aileronL && aileronR) {
        const ailRad = smRoll * 0.38;
        aileronL.rotation.x = -ailRad;
        aileronR.rotation.x = ailRad;
      }

      // Elevator: pitch up (+pitch) → trailing edge deflects upward (+X)
      if (elevator) {
        elevator.rotation.x = smPitch * 0.42;
      }

      // Rudder: yaw right (+yaw) → trailing edge deflects right (-Y)
      if (rudder) {
        rudder.rotation.y = -smYaw * 0.45;
      }

      // Retractable Cessna 210 tricycle landing gear kinematics
      const retract = 1 - flight.gear;
      const stowed = retract > 0.96;
      if (gearNose) {
        gearNose.visible = !stowed;
        gearNose.rotation.x = retract * 1.55; // folds forward-up into chin bay
      }
      if (gearLeft && gearRight) {
        gearLeft.visible = !stowed;
        gearRight.visible = !stowed;
        // Classic Cessna 210 aft-swept folding retraction into belly wheel wells
        gearLeft.rotation.x = -retract * 1.48;
        gearLeft.rotation.z = retract * 0.48;
        gearRight.rotation.x = -retract * 1.48;
        gearRight.rotation.z = -retract * 0.48;
      }

      if (lodRef.current) {
        lodRef.current.update(state.camera);
      }
    });

    return () => {
      unsub();
      for (const p of paintMats) p.mat.roughness = p.dryRough;
      registerPropeller(null);
      propVisual?.dispose();
      lightsRig.dispose();
      meshes.dispose();
      lodRef.current = null;
      h.remove(container);
    };
  }, [gltf]);

  return <group ref={holder} />;
}

export function Aircraft() {
  return (
    <Suspense fallback={<Placeholder />}>
      <ErrorBoundary label="Aircraft" fallback={<Placeholder />}>
        <AircraftModel />
      </ErrorBoundary>
    </Suspense>
  );
}
