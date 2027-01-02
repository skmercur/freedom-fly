"use client";

import { useEffect } from "react";
import { setKeyboardAxes, setThrottleTarget } from "@/game/systems/input";
import { extendFlaps, retractFlaps, toggleGear } from "@/game/systems/flight";
import { callTower } from "@/game/systems/atc";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";

/**
 * Controls are matched by the key's *label* (`event.key`), not its physical
 * position, so the same letters work on QWERTY and AZERTY alike:
 *   ↑ / ↓            pitch (climb / dive)
 *   ← / →            roll (bank left / right)
 *   W·Z / S          throttle up / down   (Z = AZERTY's "W")
 *   A·Q / D·E        rudder (yaw left / right)  (Q = AZERTY's "A")
 *   1–4              throttle presets (idle / 50% / 75% / full)
 *   F / G            flaps down / up one notch
 *   U                landing gear
 *   L                lights: all, navigation only, off
 *   C                time of day: live, dawn, day, dusk, night, cycle
 *   M                weather: live, clear, cloudy, rain, storm
 *   V                wind: calm, light, moderate, strong
 *   T                call the control tower
 *   Space / Enter    fly again after a crash
 *   Esc              pause in flight; back to menu elsewhere
 */
const PITCH_UP = new Set(["arrowup"]);
const PITCH_DOWN = new Set(["arrowdown"]);
const ROLL_LEFT = new Set(["arrowleft"]);
const ROLL_RIGHT = new Set(["arrowright"]);
const YAW_LEFT = new Set(["a", "q"]);
const YAW_RIGHT = new Set(["d", "e"]);
const THROTTLE_UP = new Set(["w", "z"]);
const THROTTLE_DOWN = new Set(["s"]);
const THROTTLE_PRESETS: Record<string, number> = {
  "1": 0,
  "2": 0.5,
  "3": 0.75,
  "4": 1,
};

const token = (e: KeyboardEvent) => e.key.toLowerCase();

export function useKeyboard(): void {
  useEffect(() => {
    const pressed = new Set<string>();

    const recompute = () => {
      let pitch = 0;
      let roll = 0;
      let yaw = 0;
      let throttle = 0;
      pressed.forEach((k) => {
        if (PITCH_UP.has(k)) pitch += 1;
        if (PITCH_DOWN.has(k)) pitch -= 1;
        if (ROLL_RIGHT.has(k)) roll += 1;
        if (ROLL_LEFT.has(k)) roll -= 1;
        if (YAW_RIGHT.has(k)) yaw += 1;
        if (YAW_LEFT.has(k)) yaw -= 1;
        if (THROTTLE_UP.has(k)) throttle += 1;
        if (THROTTLE_DOWN.has(k)) throttle -= 1;
      });
      setKeyboardAxes({ pitch, roll, yaw, throttle });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const k = token(e);
      const store = useGameStore.getState();

      if (k === "escape") {
        e.preventDefault();
        if (store.phase === "flying") store.pause();
        else if (store.phase === "paused") store.resume();
        else if (store.phase === "settings") store.toMenu();
        return;
      }

      if (e.repeat) return;

      if (store.phase === "crashed" && (k === " " || k === "enter")) {
        e.preventDefault();
        store.respawn();
        return;
      }

      // Guard discrete flight shortcuts so they never fire while paused/in menus.
      if (store.phase === "flying") {
        if (k in THROTTLE_PRESETS) {
          setThrottleTarget(THROTTLE_PRESETS[k]);
          return;
        }
        if (k === "f") {
          extendFlaps();
          return;
        }
        if (k === "g") {
          retractFlaps();
          return;
        }
        if (k === "l") {
          useSettingsStore.getState().cycleLights();
          return;
        }
        if (k === "c") {
          useSettingsStore.getState().cycleTimeMode();
          return;
        }
        if (k === "m") {
          useSettingsStore.getState().cycleWeatherMode();
          return;
        }
        if (k === "n") {
          useSettingsStore.getState().togglePlaceNames();
          return;
        }
        if (k === "v") {
          useSettingsStore.getState().cycleWind();
          return;
        }
        if (k === "t") {
          callTower();
          return;
        }
        if (k === "u") {
          toggleGear();
          return;
        }
      }

      // Elsewhere the arrows must keep scrolling the page.
      if (k.startsWith("arrow") && store.phase === "flying") e.preventDefault();
      pressed.add(k);
      recompute();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      pressed.delete(token(e));
      recompute();
    };

    const onBlur = () => {
      pressed.clear();
      recompute();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}
