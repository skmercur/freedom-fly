"use client";

import { useEffect, useRef, type RefObject } from "react";
import { setStickAxis, setThrottleTarget } from "@/game/systems/input";
import { extendFlaps, flight, toggleGear } from "@/game/systems/flight";
import { callTower } from "@/game/systems/atc";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { FLAP_NOTCH_DEG } from "@/lib/constants";
import { LIGHT_LABELS } from "@/lib/options";

const STICK_RADIUS = 56; // px of knob travel

/**
 * On-screen controls for touch devices: a left thumb-stick (roll/pitch, drag
 * up = climb) and a right throttle rail (absolute 0–100%). Visibility is pure
 * CSS — shown only for coarse pointers — so no device sniffing in JS. Knob, fill
 * and labels are direct DOM writes, so flying never re-renders React.
 */
export function TouchControls() {
  return (
    <div className="hidden select-none touch:contents">
      <Stick />
      <ThrottleRail />
      <ActionButtons />
      <PauseButton />
    </div>
  );
}

function Stick() {
  const knob = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLDivElement>(null);

  const move = (e: React.PointerEvent) => {
    if (!base.current || !knob.current) return;
    const rect = base.current.getBoundingClientRect();
    let dx = e.clientX - (rect.left + rect.width / 2);
    let dy = e.clientY - (rect.top + rect.height / 2);
    const len = Math.hypot(dx, dy);
    if (len > STICK_RADIUS) {
      dx = (dx / len) * STICK_RADIUS;
      dy = (dy / len) * STICK_RADIUS;
    }
    knob.current.style.transform = `translate(${dx}px, ${dy}px)`;
    // Drag up = climb (screen y grows downward, pitch is +up).
    setStickAxis(dx / STICK_RADIUS, -dy / STICK_RADIUS);
  };

  const release = () => {
    if (knob.current) knob.current.style.transform = "translate(0px, 0px)";
    setStickAxis(0, 0);
  };

  return (
    <div
      ref={base}
      className="pointer-events-auto absolute bottom-6 left-5 flex h-36 w-36 touch-none items-center justify-center rounded-full border border-white/30 bg-black/25 upright:bottom-8"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
      }}
      onPointerUp={release}
      onPointerCancel={release}
    >
      <div
        ref={knob}
        className="h-14 w-14 rounded-full bg-white/45 shadow-lg"
      />
    </div>
  );
}

/** Flaps step down a notch per tap, then retract after the last one. */
function cycleFlaps(): void {
  if (flight.flapNotch >= FLAP_NOTCH_DEG.length - 1) flight.flapNotch = 0;
  else extendFlaps();
}

const gearLabel = () =>
  flight.gear > 0.95 ? "Down" : flight.gear < 0.05 ? "Up" : "Moving";
const flapsLabel = () => `${FLAP_NOTCH_DEG[flight.flapNotch]}°`;
const lightsLabel = () => LIGHT_LABELS[useSettingsStore.getState().lights];

function show(ref: RefObject<HTMLSpanElement | null>, text: string): void {
  if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
}

const BUTTON =
  "flex h-14 min-w-16 touch-none flex-col items-center justify-center rounded-xl border border-white/30 bg-black/40 text-sm font-semibold text-white active:bg-white/30";
const STATE = "text-xs font-medium text-white/85";

/** Each switch shows its own position, which saves room among the gauges. */
function ActionButtons() {
  const cycleLights = useSettingsStore((s) => s.cycleLights);
  const gear = useRef<HTMLSpanElement>(null);
  const flaps = useRef<HTMLSpanElement>(null);
  const lights = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      show(gear, gearLabel());
      show(flaps, flapsLabel());
      show(lights, lightsLabel());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="pointer-events-auto absolute right-22 bottom-6 grid grid-cols-2 gap-2 upright:inset-x-5 upright:bottom-52 upright:grid-cols-4">
      <button type="button" className={BUTTON} onPointerDown={() => toggleGear()}>
        Gear
        <span ref={gear} className={STATE} />
      </button>
      <button type="button" className={BUTTON} onPointerDown={cycleFlaps}>
        Flaps
        <span ref={flaps} className={STATE} />
      </button>
      <button type="button" className={BUTTON} onPointerDown={cycleLights}>
        Lights
        <span ref={lights} className={STATE} />
      </button>
      <button type="button" className={BUTTON} onPointerDown={() => callTower()}>
        Tower
      </button>
    </div>
  );
}

function PauseButton() {
  const pause = useGameStore((s) => s.pause);
  return (
    <button
      type="button"
      aria-label="Pause"
      onClick={pause}
      className="pointer-events-auto absolute top-3 right-4 flex h-12 w-12 touch-none items-center justify-center rounded-xl border border-white/30 bg-black/40 active:bg-white/30"
    >
      <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden>
        <path d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z" />
      </svg>
    </button>
  );
}

function ThrottleRail() {
  const track = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);

  // Reflect the sim's current throttle when not being dragged.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (fill.current) {
        fill.current.style.height = `${flight.targetThrottle * 100}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const move = (e: React.PointerEvent) => {
    if (!track.current) return;
    const rect = track.current.getBoundingClientRect();
    const v = 1 - (e.clientY - rect.top) / rect.height;
    setThrottleTarget(v);
  };

  return (
    <div
      ref={track}
      className="pointer-events-auto absolute bottom-6 right-5 h-44 w-14 touch-none overflow-hidden rounded-2xl border border-white/30 bg-black/25 upright:bottom-8"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
      }}
    >
      <div
        ref={fill}
        className="absolute bottom-0 w-full rounded-b-2xl bg-gradient-to-t from-teal-400/70 to-cyan-300/70"
        style={{ height: "35%" }}
      />
      <div className="absolute inset-x-0 top-1.5 text-center text-xs font-semibold text-white">
        Power
      </div>
    </div>
  );
}
