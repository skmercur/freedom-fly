# Freedom Fly — itch.io Store Page Copy & Metadata

> Copy-paste reference for `https://itch.io/game/new` and **Edit game**.
> Keep **Visibility** set to **Draft** (or **Restricted**) until screenshots, cover art, tags, AI disclosure, and the live browser test are complete — a project only enters itch.io's **Most Recent** feed once, on its first public publish.

---

## 1. Project Settings (Edit Game Form)

| Field | Recommended Value |
| :--- | :--- |
| **Title** | `Freedom Fly` |
| **Project URL** | `https://<your-itch-username>.itch.io/freedom-fly` (lowercase; target `<user>/freedom-fly`) |
| **Short description / tagline** *(max ~120 chars)* | `Free 3D browser flight simulator: fly a Cessna over endless mountains or anywhere in Algeria, day & night, in live weather.` |
| **Classification** | `Games` |
| **Kind of project** | `HTML` *(browser-playable)* |
| **Release status** | `Released` *(or `In development` while iterating)* |
| **Pricing** | **`$0 or donate`** *(IMPORTANT: keep free/non-commercial — see [CREDITS_AND_COMPLIANCE.md](./CREDITS_AND_COMPLIANCE.md) regarding JSBSim C182 data terms)* |
| **Genre** | `Simulation` |
| **Tags** *(pick up to 10)* | `flight-simulator`, `3d`, `airplane`, `open-world`, `relaxing`, `sandbox`, `realistic`, `webgpu`, `algeria`, `open-source` |
| **Average session** | `A few minutes` |
| **Languages** | `English` |
| **Inputs** | `Keyboard`, `Mouse`, `Gamepad (any)`, `Touchscreen` |
| **Accessibility features** | `Subtitles` *(ATC tower radio captions)*, `Configurable controls` *(QWERTY/AZERTY auto-support + Mouse/Gamepad/Touch + Flight Assist)* |

### Embed Options (HTML5 Frame)

| Setting | Recommended Value |
| :--- | :--- |
| **Embed in page** | Enabled |
| **Viewport dimensions** | `1280 × 720` (16:9) |
| **Mobile friendly** | Checked *(automatic phone profile, touch stick & throttle rail)* |
| **Automatically start on page load** | Unchecked *(Click to play — ensures Web Audio unlocks cleanly on user gesture)* |
| **Fullscreen button** | Checked *(essential for flight sim immersion)* |
| **Scrollbars** | Unchecked |
| **SharedArrayBuffer support** | Unchecked *(not required; avoids cross-origin isolation headaches with open map tiles)* |
| **Frame options** | Tick **This file will be played in the browser** on the `html` channel after uploading |

### Required Disclosures & Content Ratings

- **AI Generation Disclosure**: **Yes (partial — audio only)**
  > *Disclosure text:*
  > "Pre-recorded Air Traffic Control (ATC) tower radio voice phrases were synthesized using ElevenLabs text-to-speech. All source code, 6-DoF flight physics, procedural terrain, WebGPU/WebGL2 shaders, procedural engine/weather audio synthesis, and 3D models were authored directly or sourced from open data (OpenStreetMap, Sentinel-2, Poly Haven, JSBSim)."
- **Adult / Sensitive Content**: None (all-ages flight simulator; crashes show stylized aircraft breakup and fire/smoke without gore).

---

## 2. Store Page Description (Ready to Paste)

```markdown
## Endless mountains, real Algeria, open sky. No goals, no clock — just fly.

**Freedom Fly** is a free, open-source 3D flight simulator that runs straight in your browser on **WebGPU** (with automatic **WebGL2** fallback) — no install, no account, instant takeoff.

Take a Cessna off a mountain valley airstrip, fly north down the river into **Algiers**, or spawn over any of **558 Algerian towns and 45 civil airports** in real Algerian time and live weather.

---

### Highlights

- **6-DoF Flight Physics (Rapier 3D WASM + JSBSim)** — Real lift, drag, flaps, stalls, ground effect, adverse yaw, engine torque, airframe G-stress, and MIL-F-8785C turbulence. Keep **Flight Assist** on for relaxed flying, or turn it off in Settings for loops, rolls, and spins.
- **Real Algiers & All of Algeria** — Fly over a hand-detailed Algiers (100,000+ buildings, port, Casbah, Djamaa el Djazaïr, Maqam Echahid, Notre-Dame d'Afrique) or stream real elevation, roads, buildings, stadiums, and landmarks anywhere across Algeria.
- **Realistic Day & Night Cycle** — True astronomical Sun, phased Moon, twinkling starfield, Milky Way, golden-hour Mie haze, moonlit water reflections, glowing city streets & lit windows, runway PAPI/approach strobes, and volumetric aircraft landing-light beams.
- **Live Algeria Weather & Volumetric Storms** — Syncs to real-time Algerian local time (CET) and regional Open-Meteo weather (coastal mist, Atlas showers, Saharan dust haze), or switch anytime between **Clear, Cloudy, Rain, and Storm**. Features multi-layer 3D rain lit by your landing beams, windshield rain beads, wet tarmac puddles, 3D forked lightning, and distance-delayed thunder.
- **Realistic Crashes & Spoken Air Traffic Control** — Impacts tear the aircraft into up to 19 physics-jointed parts based on real contact loads. Press **T** at the home valley to talk to the spoken ATC tower for takeoff clearance, vectors home, and landing calls (with live captions).
- **100% Web Audio Synthesis** — Physically modelled piston engine & propeller harmonics, wind, stall horn, touchdown tyres, rainfall, and rolling thunder.
- **Desktop, Gamepad & Mobile** — Seamless QWERTY/AZERTY keyboard, mouse steering + right-click free-look, gamepad, and automatic mobile touch controls with 4 weather quality tiers (`Low / Med / High / Ultra`).

---

### Controls

#### Keyboard & Mouse
| Input | Action |
| :--- | :--- |
| **Mouse** | Steer (Right-click drag to look around) |
| **↑ / ↓** | Pitch (climb / dive) |
| **← / →** | Roll (bank left / right) |
| **W·Z / S** | Throttle up / down *(QWERTY & AZERTY)* |
| **A·Q / D·E** | Rudder (yaw left / right) |
| **1 – 4** | Throttle presets (Idle / 50% / 75% / 100%) |
| **F / G** | Flaps down / up one notch |
| **U** | Landing gear up / down |
| **L** | Aircraft lights (All / Nav / Off) |
| **C** | Time of day (Live / Dawn / Day / Dusk / Night / Cycle) |
| **M** | Weather (Live / Clear / Cloudy / Rain / Storm) |
| **V** | Wind strength (Calm / Light / Moderate / Strong) |
| **N** | Toggle place & landmark names |
| **T** | Call the control tower |
| **Space / Enter** | Fly again after a crash |
| **Esc** | Pause / Settings |

#### Gamepad
- **Left stick**: Pitch & roll
- **Triggers**: Throttle
- **D-pad**: Flaps
- **A**: Landing gear (or fly again after a crash)
- **B**: Call tower · **X**: Lights · **Y**: Wind

#### Touch (Phones & Tablets)
- **Left thumb-stick**: Pitch & roll · **Right rail**: Throttle & wheel brakes
- **Drag open view**: Look around · **On-screen buttons**: Gear, Flaps, Lights, Tower, Pause

---

### Quick Flying Tips
- **Takeoff**: Press **4** (full throttle), pull gently back at **75 kt**, then press **U** to retract the landing gear.
- **Landing**: Press **2** (50% throttle), press **U** to lower the gear and **F** for flaps, line up wings-level under **500 fpm** descent, and press **1** on touchdown to brake.
- **Try a Night Storm**: Press **C** until **Night**, then **M** until **Storm**, and turn lights to **All** (**L**)!

---

### Links & Open Source
- **Full-screen web app**: https://freedom-fly.online
- **Source code (MIT / open data)**: https://github.com/skmercur/freedom-fly

*Note: Flying across live Algeria streams free open map, elevation, and weather data (OpenStreetMap / OpenFreeMap, EOX Sentinel-2, Mapzen Terrain Tiles, Open-Meteo) over HTTPS. The home mountain valley works without external map calls.*
```
