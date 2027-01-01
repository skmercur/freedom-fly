import * as THREE from "three";
import { flight, syncRenderPose } from "@/game/systems/flight";
import { groundHeightAt } from "@/game/systems/terrain";
import { hitsTree } from "@/game/systems/obstacles";
import { setBodyLinvel, setBodyTranslation } from "@/game/systems/physics";
import { geo } from "@/game/systems/geo";
import { nearAlgiers } from "@/game/systems/algiers";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import type { CrashReason } from "@/types/game";
import {
  BRAKE_DECEL,
  BRAKE_THROTTLE,
  GROUND_CLEARANCE,
  LANDING_MAX_SINK,
  LANDING_MAX_SLOPE,
  LANDING_MIN_UP,
  PROBE_NOSE,
  PROBE_WING,
  ROLLING_FRICTION,
  TIRE_GRIP,
} from "@/lib/constants";

/** What touching the world did this frame. */
export type ContactEvent = "none" | "touchdown" | CrashReason;

const GROUND_RELEASE = GROUND_CLEARANCE + 0.6;
/** Rolling slower than this over rough ground is harmless (m/s). */
const SAFE_ROLL_SPEED = 8;
/** Trees are only tested below this height above ground. */
const TREE_CHECK_ALTITUDE = 30;

const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

/** Hitting something far above the bare ground means hitting a building. */
function struck(ground: number, x: number, z: number): CrashReason {
  return (geo.real || nearAlgiers(z)) && ground - sampleTerrainHeight(x, z) > 2.5 ? "building" : "terrain";
}

/**
 * Resolve contact with terrain, runway, water and trees: land, roll, brake or
 * crash. Probes the centre, nose and both wingtips (four queries per frame).
 */
export function resolveGroundContact(dt: number): ContactEvent {
  const p = flight.position;
  _forward.set(0, 0, -1).applyQuaternion(flight.quaternion);
  _right.set(1, 0, 0).applyQuaternion(flight.quaternion);

  const center = groundHeightAt(p.x, p.z);
  const nose = groundHeightAt(p.x + _forward.x * PROBE_NOSE, p.z + _forward.z * PROBE_NOSE);
  const right = groundHeightAt(p.x + _right.x * PROBE_WING, p.z + _right.z * PROBE_WING);
  const left = groundHeightAt(p.x - _right.x * PROBE_WING, p.z - _right.z * PROBE_WING);
  const ground = Math.max(center, nose, right, left);
  const spread = ground - Math.min(center, nose, right, left);
  flight.altitude = p.y - Math.max(center, RIVER_WATER_Y) - GROUND_CLEARANCE;

  if (center < RIVER_WATER_Y && p.y - RIVER_WATER_Y < GROUND_CLEARANCE) {
    return "water";
  }

  if (!flight.grounded && flight.altitude < TREE_CHECK_ALTITUDE) {
    const wing = PROBE_WING * 0.85;
    if (
      hitsTree(p.x, p.y, p.z, 1) ||
      hitsTree(p.x + _right.x * wing, p.y + _right.y * wing, p.z + _right.z * wing, 0.3) ||
      hitsTree(p.x - _right.x * wing, p.y - _right.y * wing, p.z - _right.z * wing, 0.3)
    ) {
      return "trees";
    }
  }

  const height = p.y - ground;
  if (height >= GROUND_CLEARANCE) {
    if (flight.grounded && height > GROUND_RELEASE) flight.grounded = false;
    return "none";
  }

  const v = flight.velocity;
  let event: ContactEvent = "none";
  if (!flight.grounded) {
    _up.set(0, 1, 0).applyQuaternion(flight.quaternion);
    if (
      -v.y > LANDING_MAX_SINK ||
      _up.y < LANDING_MIN_UP ||
      spread > LANDING_MAX_SLOPE
    ) {
      return struck(ground, p.x, p.z);
    }
    if (flight.gear < 0.95) return "gear";
    flight.grounded = true;
    event = "touchdown";
  }

  p.y = ground + GROUND_CLEARANCE;
  if (v.y < 0) v.y = 0;

  // Tyres roll forward freely, resist sideways, and brake with throttle closed.
  const flat = Math.hypot(_forward.x, _forward.z) || 1;
  const fx = _forward.x / flat;
  const fz = _forward.z / flat;
  const along = v.x * fx + v.z * fz;
  const sideX = v.x - along * fx;
  const sideZ = v.z - along * fz;
  const decel =
    flight.targetThrottle < BRAKE_THROTTLE ? BRAKE_DECEL : ROLLING_FRICTION;
  const rolled = Math.sign(along) * Math.max(0, Math.abs(along) - decel * dt);
  const grip = Math.exp(-TIRE_GRIP * dt);
  v.x = rolled * fx + sideX * grip;
  v.z = rolled * fz + sideZ * grip;

  setBodyTranslation(p);
  setBodyLinvel(v);
  syncRenderPose();

  if (spread > LANDING_MAX_SLOPE * 1.6 && Math.abs(along) > SAFE_ROLL_SPEED) {
    return "terrain";
  }
  return event;
}
