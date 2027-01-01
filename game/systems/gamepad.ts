import { setGamepadAxes } from "@/game/systems/input";
import { extendFlaps, retractFlaps, toggleGear } from "@/game/systems/flight";
import { callTower } from "@/game/systems/atc";
import { useSettingsStore } from "@/stores/settingsStore";

/**
 * Gamepad flight controls, polled once per frame from the flight rig.
 *
 *   Left stick      roll / pitch (push forward = nose down, flight-sim style)
 *   Right stick X   rudder
 *   Right trigger   throttle up · Left trigger  throttle down
 *   D-pad down/up   flaps down / up one notch (edge-triggered)
 *   B               call the control tower
 *   A / X / Y       gear / lights / wind; A flies again after a crash
 */
const DEADZONE = 0.15;

const dz = (v: number): number =>
  Math.abs(v) < DEADZONE ? 0 : (v - Math.sign(v) * DEADZONE) / (1 - DEADZONE);

let prevGearButton = false;
let prevLightsButton = false;
let prevWindButton = false;
let prevRadioButton = false;
let prevDpadDown = false;
let prevDpadUp = false;
let wasConnected = false;

/** After a crash, A starts the next flight. */
export function gamepadConfirm(): boolean {
  if (typeof navigator === "undefined" || !navigator.getGamepads) return false;
  let pressed = false;
  for (const p of navigator.getGamepads()) if (p?.connected && p.buttons[0]?.pressed) pressed = true;
  const edge = pressed && !prevGearButton;
  prevGearButton = pressed;
  return edge;
}

export function pollGamepad(): void {
  if (typeof navigator === "undefined" || !navigator.getGamepads) return;
  const pad = Array.from(navigator.getGamepads()).find(
    (p): p is Gamepad => !!p && p.connected,
  );

  // Zero gamepad axes cleanly if a controller disconnects mid-flight.
  if (!pad) {
    if (wasConnected) {
      wasConnected = false;
      prevDpadDown = false;
      prevDpadUp = false;
      setGamepadAxes({ roll: 0, pitch: 0, yaw: 0, throttle: 0 });
    }
    return;
  }

  wasConnected = true;
  const rt = pad.buttons[7]?.value ?? 0;
  const lt = pad.buttons[6]?.value ?? 0;
  setGamepadAxes({
    roll: dz(pad.axes[0] ?? 0),
    pitch: dz(pad.axes[1] ?? 0),
    yaw: dz(pad.axes[2] ?? 0),
    throttle: rt - lt,
  });

  const dpadDown = pad.buttons[13]?.pressed ?? false;
  const dpadUp = pad.buttons[12]?.pressed ?? false;
  const gearButton = pad.buttons[0]?.pressed ?? false;
  if (gearButton && !prevGearButton) toggleGear();
  prevGearButton = gearButton;
  const radioButton = pad.buttons[1]?.pressed ?? false;
  if (radioButton && !prevRadioButton) callTower();
  prevRadioButton = radioButton;
  const lightsButton = pad.buttons[2]?.pressed ?? false;
  if (lightsButton && !prevLightsButton) useSettingsStore.getState().cycleLights();
  prevLightsButton = lightsButton;
  const windButton = pad.buttons[3]?.pressed ?? false;
  if (windButton && !prevWindButton) useSettingsStore.getState().cycleWind();
  prevWindButton = windButton;
  if (dpadDown && !prevDpadDown) extendFlaps();
  if (dpadUp && !prevDpadUp) retractFlaps();
  prevDpadDown = dpadDown;
  prevDpadUp = dpadUp;
}
