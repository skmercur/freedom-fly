"use client";

import { useEffect, useRef } from "react";
import { setStickAxis, setThrottleTarget } from "@/game/systems/input";
import { extendFlaps, flight, toggleGear } from "@/game/systems/flight";
import { callTower } from "@/game/systems/atc";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { FLAP_NOTCH_DEG } from "@/lib/constants";

const STICK_RADIUS = 56; // px of knob travel

/**
 * On-screen controls for touch devices: a left thumb-stick (roll/pitch, drag
 * up = climb) and a right throttle rail (absolute 0–100%). Visibility is pure
 * CSS — shown only for coarse pointers — so no device sniffing in JS. Knob and
 * fill are moved by direct DOM writes so dragging never re-renders React.
 */
export function TouchControls() {
  return (
    <div className="hidden pointer-coarse:contents">
      <Stick />
      <ThrottleRail />
      <ActionButtons />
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
      className="pointer-events-auto absolute bottom-24 left-8 flex h-36 w-36 touch-none items-center justify-center rounded-full border border-white/15 bg-white/5 backdrop-blur-sm"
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
        className="h-14 w-14 rounded-full bg-white/25 shadow-lg backdrop-blur"
      />
    </div>
  );
}

/** Flaps step down a notch per tap, then retract after the last one. */
function cycleFlaps(): void {
  if (flight.flapNotch >= FLAP_NOTCH_DEG.length - 1) flight.flapNotch = 0;
  else extendFlaps();
}

function ActionButtons() {
  const pause = useGameStore((s) => s.pause);
  const cycleLights = useSettingsStore((s) => s.cycleLights);
  const actions = [
    ["Pause", pause],
    ["Flaps", cycleFlaps],
    ["Gear", toggleGear],
    ["Lights", cycleLights],
    ["Tower", callTower],
  ] as const;
  return (
    <div className="pointer-events-auto absolute bottom-24 right-24 grid grid-cols-2 gap-2">
      {actions.map(([label, action]) => (
        <button
          key={label}
          type="button"
          onPointerDown={() => action()}
          className="h-12 w-16 touch-none rounded-xl border border-white/15 bg-black/35 text-sm font-semibold text-white active:bg-white/25"
        >
          {label}
        </button>
      ))}
    </div>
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
      className="pointer-events-auto absolute bottom-24 right-8 h-44 w-12 touch-none overflow-hidden rounded-2xl border border-white/15 bg-white/5 backdrop-blur-sm"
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
      <div className="absolute inset-x-0 top-1.5 text-center text-[9px] font-bold uppercase tracking-widest text-white/50">
        THR
      </div>
    </div>
  );
}
