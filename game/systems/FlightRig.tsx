"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { Aircraft } from "@/game/entities/Aircraft";
import { flight, resetFlight, stepFlight } from "@/game/systems/flight";
import { resolveGroundContact } from "@/game/systems/groundContact";
import { initPhysics, teleportBody } from "@/game/systems/physics";
import { groundHeightAt } from "@/game/systems/terrain";
import { atcCrash, resetAtc, stepAtc } from "@/game/systems/atc";
import { homeBase, resolveHomeBase } from "@/game/systems/homeBase";
import { gamepadConfirm, pollGamepad } from "@/game/systems/gamepad";
import { setMouseAxes } from "@/game/systems/input";
import { setWindLevel } from "@/game/systems/wind";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { endWreck, startWreck, stepWreck, wreck } from "@/game/systems/wreckage";
import { CABIN } from "@/game/systems/wreckParts";
import { hitsTree } from "@/game/systems/obstacles";
import { RIVER_WATER_Y } from "@/game/systems/proceduralWorld";
import { addTrauma, stepTrauma } from "@/game/effects/shake";
import { audio } from "@/lib/audio";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { CrashReason, GamePhase } from "@/types/game";
import {
  AIR_START,
  CAMERA_DISTANCE,
  CAMERA_HEIGHT,
  CAMERA_LOOK_AHEAD,
  CAMERA_MIN_GROUND,
  CAMERA_SMOOTH,
  FOV_BASE,
  FOV_SPEED_KICK,
  FOV_SPEED_RANGE,
  GROUND_CLEARANCE,
  RESPAWN_DELAY,
  RUNWAY_START,
  STALL_BUFFET,
  WRECK_CAMERA_DISTANCE,
  WRECK_CAMERA_HEIGHT,
  WRECK_CAMERA_LIFT,
} from "@/lib/constants";

const freeLook = { active: false, yaw: 0, pitch: 0 };

const MOUSE_DEADZONE = 0.1;
const MOUSE_FULL_AT = 0.85;
function mouseCurve(v: number): number {
  const a = Math.abs(v);
  if (a < MOUSE_DEADZONE) return 0;
  const t = Math.min(1, (a - MOUSE_DEADZONE) / (MOUSE_FULL_AT - MOUSE_DEADZONE));
  return Math.sign(v) * t * t;
}

const _spawn = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _camOffset = new THREE.Vector3();
/** Jump the camera to its target next frame instead of sweeping across the map. */
let cameraCut = true;
let menuOrbit = 0.5;
/** Bearing of the crash camera around the wreck (radians). */
let wreckOrbit = 0;
/** How far the crash camera has climbed to see over trees, 0..1. */
let wreckLift = 0;
/** The demo flight restarts before the valley it follows runs out (seconds). */
const DEMO_SECONDS = 55;
const _lookTarget = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _boom = new THREE.Vector3();
const _boomRight = new THREE.Vector3();
const FORWARD_LOCAL = new THREE.Vector3(0, 0, -1);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** Any tree between the wreck and the camera? */
function viewBlocked(from: THREE.Vector3, offset: THREE.Vector3): boolean {
  for (let i = 2; i <= 8; i++) {
    const t = i / 8;
    if (hitsTree(from.x + offset.x * t, from.y + offset.y * t, from.z + offset.z * t, 0.8)) return true;
  }
  return false;
}

/** Screens that show the demo flight behind them instead of a player's flight. */
function isDemo(phase: GamePhase): boolean {
  return phase === "loading" || phase === "menu" || phase === "settings";
}

/** Park a new aircraft on the runway, or release it above the river. */
function spawn(): void {
  endWreck();
  resolveHomeBase();
  const { phase, spawnPoint } = useGameStore.getState();
  if (!isDemo(phase) && spawnPoint === "runway") {
    const x = homeBase.x + RUNWAY_START.x;
    _spawn.set(x, groundHeightAt(x, RUNWAY_START.z) + GROUND_CLEARANCE, RUNWAY_START.z);
    resetFlight(_spawn, RUNWAY_START.heading, 0);
  } else {
    _spawn.set(
      AIR_START.x,
      groundHeightAt(AIR_START.x, AIR_START.z) + AIR_START.altitude,
      AIR_START.z,
    );
    resetFlight(_spawn, AIR_START.heading, AIR_START.speed);
  }
  resetAtc();
  freeLook.yaw = 0;
  freeLook.pitch = 0;
  cameraCut = true;
}

/**
 * Core simulation & chase-camera driver.
 * Registered in `FrameStage.SIM` so physics, ground contact, aircraft pose,
 * and camera always advance BEFORE world culling, terrain/scenery, and sky/shadows.
 */
export function FlightRig() {
  const rig = useRef<THREE.Group>(null);
  const phase = useGameStore((s) => s.phase);
  const flightId = useGameStore((s) => s.flightId);

  useEffect(() => {
    spawn();
    void initPhysics(
      { x: flight.position.x, y: flight.position.y, z: flight.position.z },
      {
        x: flight.quaternion.x,
        y: flight.quaternion.y,
        z: flight.quaternion.z,
        w: flight.quaternion.w,
      },
    ).then(() => {
      teleportBody(flight.position, flight.quaternion, flight.velocity);
    });
  }, []);

  useEffect(() => {
    if (phase !== "crashed") return;
    const id = setTimeout(
      () => useGameStore.getState().respawn(),
      RESPAWN_DELAY * 1000,
    );
    return () => clearTimeout(id);
  }, [phase, flightId]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) freeLook.active = true;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.button === 2) freeLook.active = false;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (freeLook.active) {
        freeLook.yaw -= e.movementX * 0.005;
        freeLook.pitch = THREE.MathUtils.clamp(
          freeLook.pitch + e.movementY * 0.004,
          -0.4,
          1.1,
        );
        return;
      }
      if (e.pointerType !== "mouse") return;
      if (!useSettingsStore.getState().mouseSteering) return;
      if (useGameStore.getState().phase !== "flying") return;
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      setMouseAxes(mouseCurve(nx), mouseCurve(ny));
    };
    const onContextMenu = (e: Event) => {
      if (!isDemo(useGameStore.getState().phase)) e.preventDefault();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  useEffect(() => {
    let spawnedFlight = useGameStore.getState().flightId;
    return registerFrameTask(FrameStage.SIM, (state, dt) => {
      const camera = state.camera;
      const store = useGameStore.getState();
      const flying = store.phase === "flying";
      const demo = isDemo(store.phase);

      // Respawn before anything is simulated. In a React effect, a frame could
      // run first with the wreck still in place and crash it a second time.
      const demoOver = demo && flight.flightTime > DEMO_SECONDS;
      if (store.flightId !== spawnedFlight || demoOver) {
        spawnedFlight = store.flightId;
        spawn();
        teleportBody(flight.position, flight.quaternion, flight.velocity);
      }

      setWindLevel(useSettingsStore.getState().windLevel);
      if (flying) {
        pollGamepad();
        flight.assist = useSettingsStore.getState().flightAssist;
        stepFlight(dt);
        flight.flightTime += dt;

        const contact = resolveGroundContact(dt);
        if (contact === "touchdown") {
          audio().touchdown();
          addTrauma(0.25);
        } else if (contact !== "none") {
          crash(contact);
        }

        if (flight.stalling && !flight.grounded) {
          addTrauma(STALL_BUFFET * dt);
        }
        if (flight.overLimit) {
          addTrauma((0.8 + flight.stress) * dt);
        }
        if (flight.overstressed) {
          crash("overstress");
        }
        stepAtc(dt);
      }

      if (store.phase === "crashed" && wreck.active) {
        stepWreck(dt);
        stepAtc(dt);
        if (gamepadConfirm()) store.respawn();
        // The camera, shadows and world streaming follow the cabin from here,
        // trailing a little so the crash keeps its momentum on screen.
        const cabin = wreck.pieces[CABIN].centre;
        flight.renderPosition.lerp(cabin, 1 - Math.exp(-7 * dt));
        flight.altitude = Math.max(0, cabin.y - groundHeightAt(cabin.x, cabin.z));
      }

      // Front page: the stick-free trim flies the aircraft up the valley.
      if (demo && store.phase !== "loading") {
        flight.assist = true;
        stepFlight(dt);
        flight.flightTime += dt;
      }

      // Apply interpolated fixed-step pose to visible aircraft model
      if (rig.current) {
        rig.current.position.copy(flight.renderPosition);
        rig.current.quaternion.copy(flight.renderQuaternion);
      }

      // --- Chase camera, or a slow orbit during the demo flight ---
      if (demo) {
        menuOrbit += dt * 0.05;
        _forward.copy(FORWARD_LOCAL).applyQuaternion(flight.renderQuaternion);
        _boom.set(Math.sin(menuOrbit), 0, Math.cos(menuOrbit));
        _camTarget.copy(_boom).multiplyScalar(16).addScaledVector(WORLD_UP, 3.4);
      } else if (wreck.active) {
        wreckOrbit += dt * 0.11;
        _forward.set(0, 0, 0);
        const angle = wreckOrbit + freeLook.yaw;
        _camTarget
          .set(Math.sin(angle), 0, Math.cos(angle))
          .multiplyScalar(WRECK_CAMERA_DISTANCE * (1 - 0.35 * wreckLift))
          .addScaledVector(WORLD_UP, WRECK_CAMERA_HEIGHT + freeLook.pitch * 14 + WRECK_CAMERA_LIFT * wreckLift);
        // Climb out of a forest until nothing stands in front of the wreck.
        if (wreckLift < 1 && viewBlocked(flight.renderPosition, _camOffset)) {
          wreckLift = Math.min(1, wreckLift + dt * 0.9);
        }
      } else {
        if (!freeLook.active) {
          const ease = 1 - Math.exp(-6 * dt);
          freeLook.yaw += (0 - freeLook.yaw) * ease;
          freeLook.pitch += (0 - freeLook.pitch) * ease;
        }
        _forward.copy(FORWARD_LOCAL).applyQuaternion(flight.renderQuaternion);
        _boom.copy(_forward).negate();
        if (freeLook.yaw !== 0 || freeLook.pitch !== 0) {
          _boom.applyAxisAngle(WORLD_UP, freeLook.yaw);
          _boomRight.crossVectors(WORLD_UP, _boom).normalize();
          _boom.applyAxisAngle(_boomRight, freeLook.pitch);
        }
        _camTarget
          .copy(_boom)
          .multiplyScalar(CAMERA_DISTANCE)
          .addScaledVector(WORLD_UP, CAMERA_HEIGHT);
      }
      // Smooth the boom, not the position, so speed never stretches the gap.
      if (cameraCut) {
        _camOffset.copy(_camTarget);
        cameraCut = false;
      } else {
        const rate = wreck.active ? 1.6 : CAMERA_SMOOTH;
        _camOffset.lerp(_camTarget, 1 - Math.exp(-rate * dt));
      }
      camera.position.copy(flight.renderPosition).add(_camOffset);

      const camGround = groundHeightAt(camera.position.x, camera.position.z);
      camera.position.setY(
        Math.max(
          camera.position.y,
          (wreck.active ? Math.max(camGround, RIVER_WATER_Y) : camGround) + CAMERA_MIN_GROUND,
        ),
      );

      _lookTarget
        .copy(flight.renderPosition)
        .addScaledVector(_forward, freeLook.active || demo ? 0 : CAMERA_LOOK_AHEAD);
      if (demo) {
        // Hold the aircraft clear of the page text: right of it on wide
        // screens, above it on tall ones.
        if (state.size.width > state.size.height) {
          _boomRight.crossVectors(WORLD_UP, _boom);
          _lookTarget.addScaledVector(_boomRight, -4.6);
        } else {
          _lookTarget.y -= 3.5;
        }
      }
      camera.up.copy(WORLD_UP);
      camera.lookAt(_lookTarget);

      const shake = stepTrauma(dt);
      if (shake > 0) {
        camera.rotation.x += (Math.random() - 0.5) * 0.09 * shake;
        camera.rotation.y += (Math.random() - 0.5) * 0.09 * shake;
        camera.rotation.z += (Math.random() - 0.5) * 0.05 * shake;
      }

      const pc = camera as THREE.PerspectiveCamera;
      if (pc.isPerspectiveCamera) {
        const kick =
          THREE.MathUtils.clamp(
            (flight.airspeed - AIR_START.speed) / FOV_SPEED_RANGE,
            0,
            1,
          ) * FOV_SPEED_KICK;
        const fov =
          pc.fov + (FOV_BASE + kick - pc.fov) * (1 - Math.exp(-3 * dt));
        if (Math.abs(fov - pc.fov) > 0.01) {
          pc.fov = fov;
          pc.updateProjectionMatrix();
        }
      }
    });
  }, []);

  return (
    <group ref={rig}>
      <Aircraft />
    </group>
  );
}

function crash(reason: CrashReason): void {
  useGameStore.getState().crash(reason);
  audio().crash();
  addTrauma(1);
  // Start level with the chase camera, a little to the sunlit side.
  wreckOrbit = Math.atan2(_camOffset.x, _camOffset.z) + 0.35;
  wreckLift = 0;
  atcCrash();
  startWreck(flight, reason);
}
