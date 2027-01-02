"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { Aircraft } from "@/game/entities/Aircraft";
import { flight, resetFlight, stepFlight, syncRenderPose } from "@/game/systems/flight";
import { resolveGroundContact } from "@/game/systems/groundContact";
import { initPhysics, teleportBody } from "@/game/systems/physics";
import { groundHeightAt, terrainReady } from "@/game/systems/terrain";
import { cityReady, liveMapReady } from "@/game/systems/cityState";
import { ALGIERS_FRAME, geo, latToZ, lonToX, xToLon, zToLat } from "@/game/systems/geo";
import { airportOf, between, frameAround, fromAnchor, FRAME_REACH } from "@/game/systems/places";
import { whenRelief } from "@/game/systems/reliefStream";
import { enterWorld, HOME_WORLD } from "@/game/systems/world";
import { atcCrash, resetAtc, stepAtc } from "@/game/systems/atc";
import { homeBase, resolveHomeBase } from "@/game/systems/homeBase";
import { gamepadConfirm, pollGamepad } from "@/game/systems/gamepad";
import { setMouseAxes } from "@/game/systems/input";
import { skyState, stepSkyTime } from "@/game/systems/skyTime";
import { onThunder, stepWeather, weather } from "@/game/systems/weather";
import { setWeatherWind, setWindLevel } from "@/game/systems/wind";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { endWreck, startWreck, stepWreck, wreck } from "@/game/systems/wreckage";
import { CABIN } from "@/game/systems/wreckParts";
import { hitsTree } from "@/game/systems/obstacles";
import { RIVER_WATER_Y } from "@/game/systems/proceduralWorld";
import { cloudLift } from "@/game/effects/atmosphere";
import { addTrauma, stepTrauma } from "@/game/effects/shake";
import { audio } from "@/lib/audio";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { CrashReason, GamePhase, Place } from "@/types/game";
import {
  AIR_START,
  ALGIERS_START,
  ALGIERS_X,
  ALGIERS_Z,
  CITY_LOAD_DISTANCE,
  CAMERA_DISTANCE,
  CAMERA_HEIGHT,
  CAMERA_LOOK_AHEAD,
  CAMERA_MIN_GROUND,
  CAMERA_SMOOTH,
  CLOUD_BASE,
  FOV_BASE,
  FOV_SPEED_KICK,
  FOV_SPEED_RANGE,
  GROUND_CLEARANCE,
  RESPAWN_DELAY,
  RUNWAY_START,
  TOWN_START,
  STALL_BUFFET,
  WRECK_CAMERA_DISTANCE,
  WRECK_CAMERA_HEIGHT,
  WRECK_CAMERA_LIFT,
} from "@/lib/constants";

const freeLook = { active: false, yaw: 0, pitch: 0 };
/** Finger dragging the view, and where it last was. */
const lookTouch = { id: -1, x: 0, y: 0 };
/** Narrower views than this move the camera back to fit the wings in. */
const FIT_ASPECT = 0.8;
const FIT_MAX = 1.7;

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

/** When the current flight began to wait for its surroundings, or 0. */
let arrivingSince = 0;
/** Fly anyway after this long (milliseconds). */
const ARRIVAL_TIMEOUT = 25000;

/** False until the ground under a start in the real world is known. */
let placed = true;

/** Put the aircraft at a real place, as soon as its relief has arrived. */
function spawnAt(place: Place): void {
  const airport = airportOf(place.id);
  let x: number, z: number, heading: number;
  if (airport) {
    const [lat1, lon1, lat2, lon2] = airport.runway;
    const dx = lonToX(lon2) - lonToX(lon1);
    const dz = latToZ(lat2) - latToZ(lat1);
    const length = Math.hypot(dx, dz);
    x = lonToX(lon1) + (dx / length) * TOWN_START.runwayOffset;
    z = latToZ(lat1) + (dz / length) * TOWN_START.runwayOffset;
    heading = Math.atan2(-dx, -dz);
  } else if (between(place.lat, place.lon, ALGIERS_FRAME.lat, ALGIERS_FRAME.lon) < 3000) {
    ({ x, z, heading } = ALGIERS_START);
  } else {
    // South of the town with the sun behind, looking at it.
    x = lonToX(place.lon) + TOWN_START.east;
    z = latToZ(place.lat) + TOWN_START.south;
    heading = Math.atan2(TOWN_START.east, TOWN_START.south);
  }
  const put = () => {
    let ground = groundHeightAt(x, z);
    cloudLift.value = Math.max(0, ground - RIVER_WATER_Y - 150);
    if (airport) _spawn.set(x, ground + GROUND_CLEARANCE, z);
    else {
      // Clear of whatever stands on the way.
      for (let d = 400; d <= 4000; d += 400) {
        ground = Math.max(ground, groundHeightAt(x - Math.sin(heading) * d, z - Math.cos(heading) * d));
      }
      _spawn.set(x, ground + TOWN_START.altitude, z);
    }
    resetFlight(_spawn, heading, airport ? 0 : TOWN_START.speed);
    cameraCut = true;
    placed = true;
  };
  placed = false;
  _spawn.set(x, RIVER_WATER_Y + TOWN_START.altitude, z);
  resetFlight(_spawn, heading, 0);
  whenRelief(x - 4200, z - 4200, x + 4200, z + 4200, put);
}

/** Long flights take the anchor of the world along, to keep positions exact. */
function moveAnchor(): void {
  const lat = zToLat(flight.position.z);
  const lon = xToLon(flight.position.x);
  enterWorld(frameAround(lat, lon));
  flight.position.setX(lonToX(lon)).setZ(latToZ(lat));
  syncRenderPose();
  teleportBody(flight.position, flight.quaternion, flight.velocity);
  cameraCut = true;
  arrivingSince = performance.now();
  useGameStore.setState({ arriving: true });
}

/** Hold a flight that starts far away until there is a world around it. */
function waitForWorld(): boolean {
  if (arrivingSince === 0) return false;
  const waited = performance.now() - arrivingSince;
  const nearCity = geo.baked && Math.hypot(flight.position.x - ALGIERS_X, flight.position.z - ALGIERS_Z) < CITY_LOAD_DISTANCE - 2000;
  const city = !geo.real || (placed && liveMapReady() && (!nearCity || cityReady()));
  // The terrain only notices the jump after this frame, hence the minimum.
  if (waited < ARRIVAL_TIMEOUT && (waited < 150 || !terrainReady() || !city)) return true;
  arrivingSince = 0;
  useGameStore.setState({ arriving: false });
  return false;
}

/** Park a new aircraft on the runway, or release it in the air. */
function spawn(): void {
  endWreck();
  resolveHomeBase();
  const { phase, spawnPoint, place } = useGameStore.getState();
  const real = !isDemo(phase) && spawnPoint === "place" ? place : null;
  // Before anything samples the ground.
  const moved = enterWorld(real ? frameAround(real.lat, real.lon) : HOME_WORLD);
  const from = flight.position.x;
  const fromZ = flight.position.z;
  placed = true;
  if (!real) cloudLift.value = 0;
  if (real) {
    spawnAt(real);
  } else if (!isDemo(phase) && spawnPoint === "runway") {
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
  const far = Math.hypot(_spawn.x - from, _spawn.z - fromZ) > 6000;
  arrivingSince = moved || !placed || (!isDemo(phase) && far) ? performance.now() : 0;
  if (useGameStore.getState().arriving !== arrivingSince > 0) {
    useGameStore.setState({ arriving: arrivingSince > 0 });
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
    const look = (dx: number, dy: number) => {
      freeLook.yaw -= dx * 0.005;
      freeLook.pitch = THREE.MathUtils.clamp(freeLook.pitch + dy * 0.004, -0.4, 1.1);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) freeLook.active = true;
      // A finger on the open view looks around; one on a control does not.
      if (e.pointerType === "touch" && lookTouch.id < 0 && e.target instanceof HTMLCanvasElement) {
        lookTouch.id = e.pointerId;
        lookTouch.x = e.clientX;
        lookTouch.y = e.clientY;
        freeLook.active = true;
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.button === 2) freeLook.active = false;
      if (e.pointerId === lookTouch.id) {
        lookTouch.id = -1;
        freeLook.active = false;
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        if (e.pointerId !== lookTouch.id) return;
        look(e.clientX - lookTouch.x, e.clientY - lookTouch.y);
        lookTouch.x = e.clientX;
        lookTouch.y = e.clientY;
        return;
      }
      if (freeLook.active) {
        look(e.movementX, e.movementY);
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
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  useEffect(() => {
    const offThunder = onThunder((dist) => {
      if (useGameStore.getState().phase === "flying") audio().thunder(dist);
    });
    let spawnedFlight = useGameStore.getState().flightId;
    const unsub = registerFrameTask(FrameStage.SIM, (state, dt) => {
      const camera = state.camera;
      const store = useGameStore.getState();
      const demo = isDemo(store.phase);

      // Respawn before anything is simulated. In a React effect, a frame could
      // run first with the wreck still in place and crash it a second time.
      const demoOver = demo && flight.flightTime > DEMO_SECONDS;
      if (store.flightId !== spawnedFlight || demoOver) {
        spawnedFlight = store.flightId;
        spawn();
        teleportBody(flight.position, flight.quaternion, flight.velocity);
      }

      const settings = useSettingsStore.getState();
      setWindLevel(settings.windLevel);

      // Step astronomical Algeria day/night and live/diurnal weather before flight & world.
      const lat = geo.real ? zToLat(flight.position.z) : ALGIERS_FRAME.lat;
      const lon = geo.real ? xToLon(flight.position.x) : ALGIERS_FRAME.lon;
      const overcast = Math.max(0, Math.min(1, (weather.cloudCover - 0.35) / 0.65));
      stepSkyTime(
        dt,
        settings.timeMode,
        geo.real,
        demo,
        lat,
        lon,
        overcast,
        weather.dust,
        weather.lightning,
      );
      _forward.copy(FORWARD_LOCAL).applyQuaternion(flight.quaternion);
      const headingRad = Math.atan2(-_forward.x, -_forward.z);
      const cloudBaseY = CLOUD_BASE - weather.cloudCover * 260 + cloudLift.value;
      stepWeather(
        dt,
        settings.weatherMode,
        skyState.isAlgeriaLive,
        geo.real,
        demo,
        lat,
        lon,
        skyState.dayOfYear,
        skyState.hours,
        store.phase === "flying",
        Date.now(),
        flight.position.x,
        flight.position.z,
        headingRad,
        Math.max(0, flight.position.y - RIVER_WATER_Y),
        cloudBaseY,
      );
      setWeatherWind(
        weather.liveWindSpeedMs,
        weather.liveWindDirRad,
        weather.liveWindGustMs,
        weather.storm,
      );
      audio().setWeatherAudio(weather.rain, store.phase === "flying");

      const waiting = waitForWorld();
      const flying = store.phase === "flying" && !waiting;
      if (flying && fromAnchor(flight.position.x, flight.position.z) > FRAME_REACH) moveAnchor();
      if (flying) {
        pollGamepad();
        flight.assist = useSettingsStore.getState().flightAssist;
        stepFlight(dt);
        flight.flightTime += dt;

        const sink = -flight.velocity.y;
        const contact = resolveGroundContact(dt);
        if (contact === "touchdown") {
          audio().touchdown(sink);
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
      const aspect = state.size.width / state.size.height;
      if (aspect < FIT_ASPECT) _camTarget.multiplyScalar(Math.min(FIT_MAX, FIT_ASPECT / aspect));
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
    return () => {
      unsub();
      offThunder();
      audio().setWeatherAudio(0, false);
    };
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
