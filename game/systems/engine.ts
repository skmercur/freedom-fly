import { clamp, damp } from "@/lib/math";
import { flight } from "@/game/systems/flight";
import { useGameStore } from "@/stores/gameStore";
import { audio } from "@/lib/audio";
import type { PropellerVisual } from "@/game/entities/propeller";
import {
  PROP_RPM_IDLE,
  PROP_RPM_MAX,
  PROP_RPM_SPOOL,
} from "@/lib/constants";

/**
 * Engine/propeller state (non-reactive singleton).
 *
 * Owns the rpm, turns the propeller with it and feeds the audio engine.
 */
let visual: PropellerVisual | null = null;
let rpm = 0;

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

  audio().setFlightAudio({
    rpmFrac: running ? rpm / PROP_RPM_MAX : 0,
    speedFrac: running ? flight.airspeed / 170 : 0,
    stallIntensity: running && flight.stalling && !flight.grounded ? 1 : 0,
    overLimit: running && flight.overLimit,
    groundRollFrac: running ? clamp(groundSpeed / 55, 0, 1) : 0,
  });

  if (!paused) visual?.spin(rpm, dt);
}
