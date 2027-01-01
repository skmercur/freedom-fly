import { clamp, damp } from "@/lib/math";
import { flight } from "@/game/systems/flight";
import { useGameStore } from "@/stores/gameStore";
import { audio, type FlightAudioTelemetry } from "@/lib/audio";
import { ALPHA_STALL } from "@/game/systems/c182";
import type { PropellerVisual } from "@/game/entities/propeller";
import {
  FLAP_NOTCH_DEG,
  PROP_RPM_IDLE,
  PROP_RPM_MAX,
  PROP_RPM_SPOOL,
  WIND_NOISE_SPEED,
} from "@/lib/constants";

/**
 * Engine/propeller state (non-reactive singleton).
 *
 * Owns the rpm, turns the propeller with it and feeds the audio engine.
 */
let visual: PropellerVisual | null = null;
let rpm = 0;
const MAX_FLAP_DEG = FLAP_NOTCH_DEG[FLAP_NOTCH_DEG.length - 1];

/** Reused every frame. */
const _sound: FlightAudioTelemetry = {
  running: false, rpm: 0, load: 0, height: 0, speedFrac: 0, stallIntensity: 0,
  overLimit: false, groundRollFrac: 0, gear: 1, flaps: 0, gearMoving: false, flapsMoving: false,
};

export function registerPropeller(v: PropellerVisual | null): void {
  visual = v;
}

export function stepEngine(dt: number): void {
  const phase = useGameStore.getState().phase;
  const running = phase === "flying";
  // The demo flight behind the front page turns the propeller, silently.
  const target = running || phase === "menu" || phase === "settings"
    ? PROP_RPM_IDLE + flight.throttle * (PROP_RPM_MAX - PROP_RPM_IDLE)
    : 0;
  // Pausing freezes the propeller where it is.
  const paused = phase === "paused";
  if (!paused) rpm = damp(rpm, target, PROP_RPM_SPOOL, dt);

  const groundSpeed = flight.grounded
    ? Math.hypot(flight.velocity.x, flight.velocity.z)
    : 0;

  const flaps = flight.flaps;
  const flapTarget = FLAP_NOTCH_DEG[flight.flapNotch] / MAX_FLAP_DEG;
  const gear = flight.gear;
  // The reed in the wing starts to sing a few degrees before the wing lets go.
  const nearStall = clamp((flight.alpha / ALPHA_STALL - 0.82) / 0.18, 0, 1);
  _sound.running = running;
  _sound.rpm = running ? rpm : 0;
  _sound.load = flight.throttle;
  _sound.height = Math.max(0, flight.altitude);
  _sound.speedFrac = flight.airspeed / WIND_NOISE_SPEED;
  _sound.stallIntensity = flight.grounded || flight.airspeed < 12 ? 0 : nearStall;
  _sound.overLimit = flight.overLimit;
  _sound.groundRollFrac = clamp(groundSpeed / 55, 0, 1);
  _sound.gear = gear;
  _sound.flaps = flaps;
  _sound.gearMoving = flight.gearDown ? gear < 1 : gear > 0;
  _sound.flapsMoving = Math.abs(flaps - flapTarget) > 0.002;
  audio().setFlightAudio(_sound);

  if (!paused) visual?.spin(rpm, dt);
}
