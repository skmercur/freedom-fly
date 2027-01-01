# Freedom Fly

<div align="center">
  <img src="public/web-app-manifest-512x512.png" alt="Freedom Fly logo" width="128" height="128" />
</div>

> Endless mountains, open sky. No goals, no clock — just fly.

**Freedom Fly** is a free, open-source flight simulator that runs entirely in the browser. Take off, soar over procedural mountains, stall, land, and take off again — no downloads, no install, no account. Built on Next.js, React Three Fiber, and Three.js, with a real (if lightweight) flight-physics model and an endless-world terrain system.

Play it: [https://freedom-fly.online](https://freedom-fly.online)  
Source: [https://github.com/skmercur/freedom-fly](https://github.com/skmercur/freedom-fly)

---

## Features

- **Real-time 6-DoF flight physics** — the aircraft is a [Rapier](https://github.com/dimforge/rapier) rigid body (WASM) flown with the Cessna 182 lift, drag, flap, stall, control and propeller tables from [JSBSim](https://github.com/JSBSim-Team/jsbsim), plus ground effect, adverse yaw, engine torque and gyroscopic inertia. Engine power is raised to about 470 hp so it can climb these mountains.
- **Endless procedural world** — mountains, a river valley, forests and clouds are generated around you in web workers, with no edge to reach.
- **Algiers** — the real city on its real relief: coastline, port, streets and about 100,000 buildings from OpenStreetMap, with the Maqam Echahid, the Djamaa el Djazaïr, Notre-Dame d'Afrique, the Grande Poste, Ketchaoua and the El Aurassi modelled by hand. Start above the bay, or follow the river north from the airfield.
- **The whole of Algeria** — pick any of 558 towns or 45 civil airports. Relief, satellite colours, streets with lane markings, and buildings stream in from open map services as you fly (an internet connection is needed for this part).
- **Phones and tablets** — detected automatically: touch controls, lighter graphics, a resolution and a level of detail that adapt to the device. Settings can force either profile.
- **Water** — wind-driven waves with real reflections, refraction, depth colour, caustics, surf and wakes. It is a package of its own in `game/water/`, with a test bench at `/water-lab` under `pnpm dev`.
- **Landmarks** — names of towns, mountains, mosques, stadiums, ruins and more appear over the landscape as you fly across Algeria. Stadiums, sports grounds, mosques, churches and forts have their own shapes.
- **Runway or air start** — take off from the home airfield, or begin above the river. The HUD points back to the airfield from anywhere.
- **Flight assist** — on by default: levels the wings when you let go and prevents stalls and overloads. Switch it off in Settings for loops and rolls.
- **Land anywhere flat enough** — gear down, gently, wings level. Hard or steep contact, trees, the river and a belly landing each end the flight.
- **Crashes that depend on how you hit** — the aircraft tears into up to 19 jointed parts under the real contact loads: a belly landing slides and keeps its shape, a wingtip strike loses the wing, a dive breaks everything and burns. With crumpled skin, fire, smoke, debris, furrows and sinking wrecks.
- **Wind you can choose** — calm, light, moderate or strong. Wind grows with height, with gusts and MIL-F-8785C turbulence ported from JSBSim. The windsock, trees, river and clouds follow it.
- **Aircraft lights** — navigation lights, strobes, beacon and landing lights, switchable to navigation only or fully off.
- **Dynamic sky** — drifting cumulus cloud field, speed-driven FOV, crash camera shake.
- **Multi-input controls** — keyboard, gamepad, and touch (on-screen stick + throttle rail) all blended into a single shared input bus.
- **Responsive UI** — animated menus, live flight instruments (airspeed, altitude, throttle, flight time), stall warning and ground-roll hint.
- **Control tower** — a spoken controller clears you for take-off, steers you back to the runway when you press T, clears the landing, and warns about rising ground, a forgotten gear or a bad approach. Real wind, headings and distances, with captions. Voice recorded with ElevenLabs.
- **Audio** — an engine modelled from its firing order, exhaust and propeller, wind, touchdown and crash sounds synthesized via the Web Audio API (no asset downloads apart from the tower voice).
- **Configurable** — every physics, camera, and cloud constant lives in [`lib/constants.ts`](lib/constants.ts) and is a one-line tweak.

## Getting Started

### Prerequisites

- Node.js 18.18+ (Next.js 16 requirement)
- [pnpm](https://pnpm.io)

### Install & run

```bash
pnpm install
pnpm dev
```

Then open [http://localhost:3000](http://localhost:3000).

### Scripts

| Command         | Description                          |
| --------------- | ------------------------------------ |
| `pnpm dev`      | Start the dev server with HMR        |
| `pnpm build`    | Static export into `out/`            |
| `pnpm lint`     | Lint with ESLint + `eslint-config-next` |
| `pnpm test`     | Unit tests and whole-flight scenarios |
| `pnpm validate:assets` | Check shipped models and textures |

## Controls

| Input            | Action                       |
| ---------------- | ---------------------------- |
| **↑ / ↓**        | Pitch (climb / dive)         |
| **← / →**        | Roll (bank left / right)     |
| **W·Z / S**      | Throttle up / down           |
| **A·Q / D·E**    | Rudder (yaw left / right)    |
| **1 – 4**        | Throttle presets (0/50/75/100%) |
| **F / G**        | Flaps down / up one notch    |
| **U**            | Landing gear up / down       |
| **L**            | Lights: all, navigation only, off |
| **T**            | Call the control tower       |
| **V**            | Wind: calm, light, moderate, strong |
| **N**            | Names of towns and landmarks on / off |
| **Mouse**        | Steer (aim to fly); RMB drag = free-look |
| **Esc**          | Pause / resume               |
| **Space / Enter** | Fly again after a crash     |
| **Gamepad**      | Left stick = pitch/roll, triggers = throttle, D-pad = flaps, A = gear (or fly again after a crash), B = tower, X = lights, Y = wind |
| **Touch**        | Left thumb-stick = roll/pitch, right rail = throttle, buttons for gear, flaps, lights, tower and pause |

Keep your angle of attack in check — pull too hard or fly too slow and the wing **stalls** (you'll feel the buffet). Turns are flown by banking: the lift vector tilts and the nose comes around. Touch down gently, wings level, and you can **land** and take off again.

## Project Structure

```
app/                     Next.js App Router (server entry, layout, globals)
components/              React gluing layer
  ├─ GameShell.tsx       Owns DOM/canvas layout, boot flow, audio unlock
  ├─ GameCanvas.tsx      R3F <Canvas> + scene graph
  └─ ErrorBoundary.tsx
game/
  ├─ entities/          Aircraft, Terrain, Scenery, RiverWater, Runway and their materials
  ├─ water/             Reusable water: waves, reflections, refraction, foam, ripples
  ├─ effects/           Clouds, environment lighting, crash fire and debris, shake
  ├─ hooks/             useKeyboard
  ├─ systems/           Flight physics, input, gamepad, terrain, scene, engine
  └─ ui/                FrontPage, HUD, Settings, TouchControls
lib/
  ├─ constants.ts       ALL tunable values (physics, camera, clouds, palette)
  ├─ math.ts            Small math helpers
  └─ audio.ts           Web Audio engine/wind/crash synth
stores/                 Zustand stores (game state, settings)
public/
  ├─ models/            cessna, airfield, trees, rocks (meshopt GLB)
  ├─ textures/          Terrain, foliage, impostor, cloud and airfield atlases
  ├─ showcase/          Front-page stills, captured in the game
  └─ icons + manifest
```

## Customizing

Everything is tuned from a single file: [`lib/constants.ts`](lib/constants.ts).

```ts
// A stronger engine:
export const ENGINE_POWER_SCALE = 3;

// Steeper assisted turns (radians):
export const ASSIST_BANK = 1.2;

// Pull the camera in tight:
export const CAMERA_DISTANCE = 12;
```

No `#ifdef`, no config files — edit a number, save, and the dev server reloads.

## Tech Stack

- **[Next.js 16](https://nextjs.org)** (App Router)
- **[React 19](https://react.dev)** + **[React Three Fiber 9](https://docs.pmnd.rs/react-three-fiber)**
- **[Rapier](https://github.com/dimforge/rapier)** (`@dimforge/rapier3d-compat`) — WASM rigid-body dynamics
- **[Three.js](https://threejs.org)** + **[@react-three/drei](https://github.com/pmndrs/drei)**
- **[Zustand](https://github.com/pmndrs/zustand)** for non-reactic game state
- **[Framer Motion](https://www.framer.com/motion/)** for UI transitions
- **[Tailwind CSS 4](https://tailwindcss.com)** for the HUD/menus

## Architecture Notes

- **Zero re-render state.** Flight physics, input blending, audio and camera live in plain module-level singletons (`game/systems/*`). React mounts the canvas and the DOM overlay; it does **not** hold the per-frame game state. An ordered frame loop (simulation, world, environment, effects) drives everything, gauges are pushed via their own private rAF.
- **Rapier dynamics, custom aero.** The aircraft is a Rapier rigid body — Rapier integrates forces, torques, gravity and the inertia tensor (with gyroscopic coupling); the aerodynamic model (`game/systems/flight.ts`) computes the forces/torques it applies. Terrain contact uses the game's own ground probes against the same height function the terrain is built from.
- **SSR-safe.** The WebGL canvas is dynamically imported with `ssr: false`; everything Three-related runs on the client only.
- **Multi-input fusion.** Keyboard, gamepad and the touch joystick each publish to a shared `input` bus (`game/systems/input.ts`); the physics just reads the combined, clamped result.

## Contributing

Contributions are welcome! This is an open-source project — issues, PRs, and ideas all count.

1. Fork the repo
2. Create your branch: `git checkout -b feat/my-idea`
3. Commit your changes (`pnpm lint` and `pnpm test` should stay green)
4. Open a Pull Request

Please keep new tunables in `lib/constants.ts` and avoid adding heavy new dependencies — the current footprint is intentional so the game loads fast.

## License

This project is open-source. See the [LICENSE](LICENSE) file for details.
If no LICENSE file is present yet, it is released under the **MIT License** — feel free to use, fork, and remix.

Parts that come from JSBSim keep their own terms: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Author

- **Sofiane KHOUDOUR** — [https://github.com/skmercur/](https://github.com/skmercur/)

## Acknowledgements

- Built with [Next.js](https://nextjs.org), [Three.js](https://threejs.org) and [React Three Fiber](https://docs.pmnd.rs/react-three-fiber).
- Terrain, bark and airfield textures are made from [Poly Haven](https://polyhaven.com) materials (CC0).
- Aerodynamic data, propeller data and the turbulence model come from [JSBSim](https://github.com/JSBSim-Team/jsbsim).
- The aircraft model ships under its own license.
- Inspired by every free-flight sim that ever let you "just fly."