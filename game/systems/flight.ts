import * as THREE from "three";
import { clamp, damp } from "@/lib/math";
import {
  ALPHA_FULL_DOWN,
  ALPHA_FULL_UP,
  ALPHA_STIFFNESS,
  ASSIST_ALPHA,
  ASSIST_BANK,
  ASSIST_G,
  ASSIST_PITCH,
  ASSIST_ROLL_RATE,
  AIR_DENSITY,
  AIR_DENSITY_H,
  AIRCRAFT_MASS,
  CONTROL_REF_Q,
  ENGINE_POWER_SCALE,
  FLAP_MAX_SPEED,
  FLAP_NOTCH_DEG,
  FLAP_OVERSPEED_STRESS,
  FLAP_SPEED,
  G_LIMIT_NEG,
  G_LIMIT_POS,
  GEAR_CD,
  GRAVITY,
  GROUND_EFFECT_DRAG,
  INERTIA_ROLL,
  INERTIA_YAW,
  PHYSICS_FIXED_DT,
  PHYSICS_MAX_SUBSTEPS,
  PITCH_DAMPING,
  PITCH_HOLD,
  ROLL_RESPONSE,
  ROTATE_SPEED,
  START_THROTTLE,
  STRESS_RATE,
  STRESS_RECOVER,
  THROTTLE_RESPONSE,
  TORQUE_FACTOR,
  TRIM_SPEED,
  TRIM_SPEED_FLAPS,
  WING_HEIGHT,
  YAW_DAMPER,
} from "@/lib/constants";
import { consumeThrottleTarget, input } from "@/game/systems/input";
import {
  gustRates,
  steadyWind,
  stepWind,
  wind,
} from "@/game/systems/wind";
import { resetTurbulence } from "@/game/systems/turbulence";
import {
  AILERON_MAX,
  ALPHA_STALL,
  alphaForLift,
  CD0_GEAR_DOWN,
  CL_AILERON,
  CL_BETA,
  CL_P,
  CN_AILERON,
  CN_BETA,
  CN_R,
  CN_RUDDER,
  CY_BETA,
  dragDueToAlpha,
  dragDueToFlaps,
  dragDueToSideslip,
  groundLiftFactor,
  IZZ,
  liftCoefficient,
  propellerThrust,
  RUDDER_MAX,
  WING_AREA,
  WING_SPAN,
} from "@/game/systems/c182";
import { audio } from "@/lib/audio";
import {
  physicsReady,
  readBodyState,
  setBodyAngvel,
  stepBodyFixed,
  teleportBody,
} from "@/game/systems/physics";

/**
 * Per-frame flight state (fixed-timestep simulation + interpolated render pose).
 *
 * Lives OUTSIDE React on purpose: the physics accumulator, aircraft mesh,
 * camera, and HUD read/write this every frame with zero React re-renders.
 */
export interface FlightState {
  /** Authoritative simulation world position of the aircraft. */
  position: THREE.Vector3;
  /** Interpolated render world position (smooth across 60/120/144 Hz). */
  renderPosition: THREE.Vector3;
  /** World velocity relative to the ground (units/s). */
  velocity: THREE.Vector3;
  /** Authoritative orientation of the airframe. Forward is local -Z. */
  quaternion: THREE.Quaternion;
  /** Interpolated render orientation. */
  renderQuaternion: THREE.Quaternion;
  /** Body angular rates [x=pitch, y=yaw, z=roll] in rad/s (local frame). */
  angularVelocity: THREE.Vector3;
  /** Current throttle setting, eased toward the target (0..1). */
  throttle: number;
  /** Target throttle set by input (0..1). */
  targetThrottle: number;
  /** True airspeed (wind-corrected) along the flight path, for the HUD. */
  airspeed: number;
  /** Angle of attack in radians (positive = nose above the flight path). */
  alpha: number;
  /** Sideslip angle in radians (0 = coordinated flight). */
  beta: number;
  /** Load factor in g's (1 = straight & level cruise). */
  gForce: number;
  /** Selected flap notch (index into FLAP_NOTCH_DEG). */
  flapNotch: number;
  /** Flap deflection actually reached (0..1 of full travel; flaps move slowly). */
  flaps: number;
  /** Retractable landing gear selector (true = down/extended, false = stowed). */
  gearDown: boolean;
  /** Actual landing gear extension (0 = stowed in belly wells, 1 = locked down). */
  gear: number;
  /** Accumulated airframe stress, 0..1. At 1 the structure fails. */
  stress: number;
  /** True while the current g-load or flap overspeed is outside the envelope. */
  overLimit: boolean;
  /** Latched when stress reaches 1 — FlightRig turns it into a crash. */
  overstressed: boolean;
  /** Height above the ground directly below, written by the collision probe. */
  altitude: number;
  /** True while the wing is past the critical angle of attack. */
  stalling: boolean;
  /** True while rolling on the ground after a landing (or before take-off). */
  grounded: boolean;
  /** Flight assist: bank, AoA and load limits for relaxed flying. */
  assist: boolean;
  /** Seconds airborne since the current flight started, for the HUD. */
  flightTime: number;
}

export const flight: FlightState = {
  position: new THREE.Vector3(),
  renderPosition: new THREE.Vector3(),
  velocity: new THREE.Vector3(),
  quaternion: new THREE.Quaternion(),
  renderQuaternion: new THREE.Quaternion(),
  angularVelocity: new THREE.Vector3(),
  throttle: START_THROTTLE,
  targetThrottle: START_THROTTLE,
  airspeed: 0,
  alpha: 0,
  beta: 0,
  gForce: 1,
  flapNotch: 0,
  flaps: 0,
  gearDown: true,
  gear: 1,
  stress: 0,
  overLimit: false,
  overstressed: false,
  altitude: 0,
  stalling: false,
  grounded: false,
  assist: true,
  flightTime: 0,
};

// Fixed-timestep accumulator and previous-step pose for smooth interpolation.
let physicsAccumulator = 0;
const _prevPos = new THREE.Vector3();
const _prevQuat = new THREE.Quaternion();

// Scratch objects reused every step to avoid per-frame allocation.
const _forward = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _force = new THREE.Vector3();
const _airVel = new THREE.Vector3();
const _vHat = new THREE.Vector3();
const _vLocal = new THREE.Vector3();
const _liftDir = new THREE.Vector3();
const _torque = new THREE.Vector3();
const _qInv = new THREE.Quaternion();
const _euler = new THREE.Euler();
const DEG = Math.PI / 180;

// JSBSim coefficients become accelerations through these. `q` in this file is
// dynamic pressure over sea-level density, so the density lives here.
/** Force coefficient to acceleration, per unit q. */
const FORCE_K = (AIR_DENSITY * WING_AREA) / AIRCRAFT_MASS;
/** Yaw moment coefficient to angular acceleration, per unit q. */
const YAW_K = (AIR_DENSITY * WING_AREA * WING_SPAN) / IZZ;
/** Roll rate per m/s of airspeed that one unit of roll moment settles at. */
const ROLL_K = 2 / (WING_SPAN * -CL_P);
const MAX_FLAP_DEG = FLAP_NOTCH_DEG[FLAP_NOTCH_DEG.length - 1];
const FORWARD_LOCAL = new THREE.Vector3(0, 0, -1);
const UP_LOCAL = new THREE.Vector3(0, 1, 0);

/**
 * Reset the aircraft to a level spawn state.
 * @param heading  world-space yaw in radians; 0 faces -Z
 * @param speed    airspeed along the nose; 0 parks it on its wheels
 */
export function resetFlight(
  position: THREE.Vector3,
  heading: number,
  speed: number,
): void {
  const parked = speed === 0;
  const throttle = parked ? 0 : START_THROTTLE;
  physicsAccumulator = 0;
  flight.position.copy(position);

  // Start at the trim angle of attack, moving with the air mass.
  const q = 0.5 * Math.exp(-position.y / AIR_DENSITY_H) * speed * speed;
  const pitch = parked ? 0 : alphaForLift(GRAVITY / (q * FORCE_K), 0);
  _euler.set(pitch, heading, 0, "YXZ");
  flight.quaternion.setFromEuler(_euler);
  syncRenderPose();

  flight.velocity.set(-Math.sin(heading), 0, -Math.cos(heading)).multiplyScalar(speed);
  resetTurbulence();
  if (!parked) flight.velocity.add(steadyWind);
  flight.angularVelocity.set(0, 0, 0);
  flight.throttle = throttle;
  flight.targetThrottle = throttle;
  flight.airspeed = speed;
  flight.alpha = 0;
  flight.beta = 0;
  flight.gForce = 1;
  flight.flapNotch = 0;
  flight.flaps = 0;
  flight.gearDown = parked;
  flight.gear = parked ? 1 : 0;
  flight.stress = 0;
  flight.overLimit = false;
  flight.overstressed = false;
  flight.stalling = false;
  flight.grounded = parked;
  flight.flightTime = 0;

  teleportBody(flight.position, flight.quaternion, flight.velocity);
}

/** Sync interpolation anchor after hard external position edits (ground clamp). */
export function syncRenderPose(): void {
  flight.renderPosition.copy(flight.position);
  flight.renderQuaternion.copy(flight.quaternion);
  _prevPos.copy(flight.position);
  _prevQuat.copy(flight.quaternion);
}

/** Execute one deterministic fixed-dt aerodynamic + Rapier rigid-body step. */
function stepFlightSubstep(dt: number): void {
  _prevPos.copy(flight.position);
  _prevQuat.copy(flight.quaternion);

  _forward.copy(FORWARD_LOCAL).applyQuaternion(flight.quaternion);
  _up.copy(UP_LOCAL).applyQuaternion(flight.quaternion);
  _right.set(1, 0, 0).applyQuaternion(flight.quaternion);

  // --- Wind-relative air velocity (true airspeed vector) ---
  _airVel.copy(flight.velocity).sub(steadyWind);
  stepWind(dt, Math.max(0, flight.altitude), _airVel.length());
  _airVel.copy(flight.velocity).sub(wind);
  const airSpeed = _airVel.length();
  flight.airspeed = airSpeed;

  // --- Angle of attack & sideslip ---
  if (airSpeed > 0.01) {
    _vHat.copy(_airVel).divideScalar(airSpeed);
    _qInv.copy(flight.quaternion).invert();
    _vLocal.copy(_vHat).applyQuaternion(_qInv);
    flight.alpha = Math.atan2(-_vLocal.y, -_vLocal.z);
    flight.beta = Math.atan2(_vLocal.x, -_vLocal.z);
  } else {
    flight.alpha = 0;
    flight.beta = 0;
  }

  // --- Air density & dynamic pressure ---
  const rho = Math.exp(-flight.position.y / AIR_DENSITY_H);
  const q = 0.5 * rho * airSpeed * airSpeed;

  // --- Throttle ---
  const requested = consumeThrottleTarget();
  if (requested !== null) flight.targetThrottle = requested;
  flight.targetThrottle = clamp(
    flight.targetThrottle + input.throttle * dt,
    0,
    1,
  );
  flight.throttle = damp(
    flight.throttle,
    flight.targetThrottle,
    THROTTLE_RESPONSE * 6,
    dt,
  );

  // --- Flaps & retractable landing gear travel smoothly ---
  const flapTarget = flight.flapNotch / (FLAP_NOTCH_DEG.length - 1);
  flight.flaps += clamp(
    flapTarget - flight.flaps,
    -FLAP_SPEED * dt,
    FLAP_SPEED * dt,
  );
  const gearTarget = flight.gearDown ? 1 : 0;
  flight.gear += clamp(gearTarget - flight.gear, -0.32 * dt, 0.32 * dt);

  // --- Control authority scales with dynamic pressure ---
  const authority = clamp(q / CONTROL_REF_Q, 0.1, 1.5);

  // --- Torques (body frame) ---
  const rates = flight.angularVelocity;
  const thrust =
    (propellerThrust(flight.throttle, airSpeed) * ENGINE_POWER_SCALE * rho) /
    AIRCRAFT_MASS;
  const flapDeg = flight.flaps * MAX_FLAP_DEG;
  const wingHeight = Math.max(0, flight.altitude + WING_HEIGHT) / WING_SPAN;
  const cl = liftCoefficient(flight.alpha, flapDeg) * groundLiftFactor(wingHeight);
  const groundEffect = Math.max(0, 1 - wingHeight);
  const cd =
    CD0_GEAR_DOWN -
    GEAR_CD * (1 - flight.gear) +
    dragDueToAlpha(flight.alpha) * (1 - groundEffect * GROUND_EFFECT_DRAG) +
    dragDueToFlaps(flight.alpha, flapDeg) +
    dragDueToSideslip(flight.beta);

  const bank = Math.atan2(-_right.y, _up.y); // + = right wing down
  const qSafe = Math.max(q, 300);
  const clPerG = GRAVITY / (qSafe * FORCE_K);
  // AoA that carries the weight here and now, plus a bank's extra lift.
  const alphaLevel = clamp(
    alphaForLift(clPerG / Math.max(0.5, Math.cos(bank)), flapDeg),
    -0.1,
    0.22,
  );

  if (flight.grounded) {
    // Wheels hold the attitude; the elevator lifts the nose once it has air.
    const raise = clamp(airSpeed / ROTATE_SPEED, 0, 1.2) ** 2;
    const target = Math.max(0, input.pitch) * 0.2 * raise;
    _torque.set((target - _forward.y) * 9 - rates.x * 6, 0, 0);
  } else {
    let alphaMax = ALPHA_FULL_UP * DEG;
    let alphaMin = ALPHA_FULL_DOWN * DEG;
    let elevator = input.pitch;
    if (flight.assist) {
      alphaMax = Math.min(
        ASSIST_ALPHA * DEG,
        alphaForLift(ASSIST_G * clPerG, flapDeg),
      );
      alphaMin = Math.max(alphaMin, alphaForLift(-0.6 * clPerG, flapDeg));
      // Ease off as the nose approaches the attitude limits.
      elevator *= clamp(
        (ASSIST_PITCH - _forward.y * Math.sign(elevator)) / 0.25,
        0,
        1,
      );
    }
    const alphaCommand =
      elevator > 0
        ? alphaLevel + elevator * Math.max(0, alphaMax - alphaLevel)
        : alphaLevel - elevator * Math.min(0, alphaMin - alphaLevel);
    const alphaError = clamp(alphaCommand - flight.alpha, -0.6, 0.6);

    // Stick-free trim: the path where thrust, drag and weight balance at the
    // trim speed. More throttle climbs, less descends, and speed looks after
    // itself.
    const trimSpeed = TRIM_SPEED - TRIM_SPEED_FLAPS * flight.flaps;
    const path = clamp(
      (thrust - q * FORCE_K * cd) / GRAVITY + (airSpeed - trimSpeed) * 0.012,
      -0.35,
      0.24,
    );
    // A banked turn needs a steady pitch rate; damping must not fight it.
    const turnPitchRate =
      ((GRAVITY * Math.sin(bank) * Math.tan(clamp(bank, -1.15, 1.15))) /
        Math.max(airSpeed, 30)) *
      (_up.y > 0 ? 1 : 0);
    const handsOff = 1 - Math.abs(input.pitch);
    const pitchError = path + alphaLevel - _forward.y;
    _torque.x =
      (alphaError * ALPHA_STIFFNESS +
        pitchError * PITCH_HOLD * handsOff * Math.max(0, _up.y)) *
        authority -
      (rates.x - turnPitchRate - gustRates.x) * PITCH_DAMPING;

    // Ailerons command roll rate. With assist the stick sets a bank angle, and
    // letting go levels the wings.
    const maxRollRate = CL_AILERON * AILERON_MAX * ROLL_K * airSpeed;
    const rollCommand = flight.assist
      ? clamp(
          (input.roll * ASSIST_BANK - bank) * 2.4,
          -Math.min(ASSIST_ROLL_RATE, maxRollRate),
          Math.min(ASSIST_ROLL_RATE, maxRollRate),
        )
      : input.roll * maxRollRate - (input.roll === 0 ? bank * 0.25 : 0);
    // Dihedral rolls the wings away from a sideslip; gusts roll them either way.
    const rollRate =
      rollCommand + CL_BETA * ROLL_K * airSpeed * flight.beta + gustRates.z;
    _torque.z =
      -(rollRate + rates.z) * ROLL_RESPONSE * INERTIA_ROLL * Math.min(1, authority * 1.2);

    // Assist feeds in the rudder that cancels adverse yaw.
    const aileron = flight.assist ? 0 : input.roll * AILERON_MAX;
    const yawDamping =
      (YAW_K * rho * airSpeed * WING_SPAN * -CN_R * YAW_DAMPER) / 4;
    _torque.y =
      INERTIA_YAW *
      (YAW_K *
        q *
        (-flight.beta * CN_BETA +
          input.yaw * RUDDER_MAX * CN_RUDDER -
          aileron * CN_AILERON) -
        (rates.y - gustRates.y) * yawDamping);

    const torqueEffect = flight.throttle * flight.throttle * TORQUE_FACTOR;
    _torque.z += torqueEffect;
    _torque.y += torqueEffect * 0.6;
  }

  // Rapier takes torques in world space.
  _torque.applyQuaternion(flight.quaternion);

  // --- Forces (world space; gravity applied by Rapier) ---
  _force.set(0, 0, 0);

  _force.addScaledVector(_forward, thrust);

  const liftMag = q * FORCE_K * cl;
  if (airSpeed > 0.01) {
    _liftDir.copy(_up).addScaledVector(_vHat, -_up.dot(_vHat));
    if (_liftDir.lengthSq() > 1e-6) {
      _liftDir.normalize();
      _force.addScaledVector(_liftDir, liftMag);
    }
  }

  if (airSpeed > 0.01) {
    _force.addScaledVector(_vHat, -q * FORCE_K * cd);
  }

  _force.addScaledVector(_right, Math.sin(flight.beta) * q * FORCE_K * CY_BETA);

  // --- Fixed-timestep Rapier step ---
  stepBodyFixed(_force, _torque);
  readBodyState(flight);
  _qInv.copy(flight.quaternion).invert();
  rates.applyQuaternion(_qInv);

  let ratesDirty = false;
  const clampedX = clamp(rates.x, -2.5, 2.5);
  const clampedY = clamp(rates.y, -1.2, 1.2);
  const clampedZ = clamp(rates.z, -3.0, 3.0);
  if (clampedX !== rates.x || clampedY !== rates.y || clampedZ !== rates.z) {
    rates.set(clampedX, clampedY, clampedZ);
    ratesDirty = true;
  }

  if (flight.grounded) {
    // Wings stay level; rudder or ailerons steer the nose wheel.
    const steer = clamp(input.yaw + input.roll, -1, 1);
    const speed = Math.hypot(flight.velocity.x, flight.velocity.z);
    const turn = steer * 0.7 * Math.min(1, speed / 6) * Math.min(1, 25 / (speed + 1));
    rates.y += (-turn - rates.y) * 0.2;
    rates.z = clamp(Math.atan2(-_right.y, _up.y) * 4, -1, 1);
    ratesDirty = true;
  }

  if (ratesDirty) {
    rates.applyQuaternion(flight.quaternion);
    setBodyAngvel(rates);
    rates.applyQuaternion(_qInv);
  }

  // --- Telemetry ---
  flight.gForce = clamp(liftMag / GRAVITY, -6, 9);
  flight.stalling = !flight.grounded && flight.alpha > ALPHA_STALL;

  // --- Airframe stress ---
  const overG =
    flight.gForce > G_LIMIT_POS
      ? flight.gForce - G_LIMIT_POS
      : flight.gForce < G_LIMIT_NEG
        ? G_LIMIT_NEG - flight.gForce
        : 0;
  const flapOver =
    flight.flaps > 0.05 && airSpeed > FLAP_MAX_SPEED
      ? ((airSpeed - FLAP_MAX_SPEED) / 20) * flight.flaps
      : 0;
  const load = overG * STRESS_RATE + flapOver * FLAP_OVERSPEED_STRESS;
  flight.overLimit = load > 0;
  if (load > 0) {
    flight.stress = Math.min(1, flight.stress + load * dt);
    if (flight.stress >= 1) flight.overstressed = true;
  } else {
    flight.stress = Math.max(0, flight.stress - STRESS_RECOVER * dt);
  }
}

/**
 * Advance the flight model by `dt` seconds using a fixed-timestep accumulator
 * (`PHYSICS_FIXED_DT = 1/60s`) and interpolate render transforms cleanly.
 */
export function stepFlight(dt: number): void {
  if (!physicsReady()) return;

  physicsAccumulator += dt;
  let steps = 0;
  while (
    physicsAccumulator >= PHYSICS_FIXED_DT &&
    steps < PHYSICS_MAX_SUBSTEPS
  ) {
    stepFlightSubstep(PHYSICS_FIXED_DT);
    physicsAccumulator -= PHYSICS_FIXED_DT;
    steps++;
  }
  if (steps === PHYSICS_MAX_SUBSTEPS) {
    physicsAccumulator = 0;
  }

  // Smoothly interpolate visual pose between previous and current fixed steps.
  const alpha = clamp(physicsAccumulator / PHYSICS_FIXED_DT, 0, 1);
  flight.renderPosition.lerpVectors(_prevPos, flight.position, alpha);
  flight.renderQuaternion.slerpQuaternions(_prevQuat, flight.quaternion, alpha);
}

/** Drop the flaps one notch (slower flight, more lift, much more drag). */
export function extendFlaps(): void {
  const next = Math.min(FLAP_NOTCH_DEG.length - 1, flight.flapNotch + 1);
  if (next !== flight.flapNotch) {
    flight.flapNotch = next;
    audio().flapMove(true);
  }
}

/** Raise the flaps one notch. */
export function retractFlaps(): void {
  const next = Math.max(0, flight.flapNotch - 1);
  if (next !== flight.flapNotch) {
    flight.flapNotch = next;
    audio().flapMove(false);
  }
}

/** Toggle the Cessna 210 retractable tricycle landing gear (`U` key). */
export function toggleGear(): boolean {
  // Never retract landing gear while rolling on the runway!
  if (flight.grounded && flight.gearDown) return true;
  flight.gearDown = !flight.gearDown;
  audio().gearMove(flight.gearDown);
  return flight.gearDown;
}

/** Point ahead of the nose, for camera aim helpers. Writes into `out`. */
export function forwardPoint(
  distance: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  return out
    .copy(FORWARD_LOCAL)
    .applyQuaternion(flight.renderQuaternion)
    .multiplyScalar(distance)
    .add(flight.renderPosition);
}
