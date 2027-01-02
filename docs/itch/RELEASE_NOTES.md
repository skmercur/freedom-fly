# Freedom Fly — itch.io Launch Devlog & Release Notes (`v0.1.0`)

> Ready to publish as your first itch.io Devlog post immediately after flipping the page Public.

---

## Devlog Title
**Freedom Fly v0.1.0 — Free Browser 3D Flight Simulator Over Endless Mountains & Live Algeria**

## Devlog Post Body

**Freedom Fly** is now playable directly in your browser on itch.io!

No downloads, no installs, no timers or scoreboards — just a Cessna, real 6-DoF flight physics, an endless procedural mountain valley, and the whole of **Algeria** waiting to be explored in real time.

### What's in v0.1.0

- **Realistic 6-DoF Flight Model**: Powered by Rapier 3D (WASM) using JSBSim Cessna 182 aerodynamic & propeller tables, flaps, retractable gear, ground effect, stall buffet, airframe G-stress, and MIL-F-8785C turbulence. Toggle **Flight Assist** off in Settings for full aerobatics.
- **Endless Valley + Real Algiers & Algeria**:
  - Take off from the valley airstrip with a **spoken Air Traffic Control tower** (press `T` anytime for vectors home, takeoff/landing clearance, and terrain/gear warnings).
  - Fly over **Algiers** with 100,000+ buildings, the port, coastline, and hand-modelled landmarks (Djamaa el Djazaïr, Maqam Echahid, Notre-Dame d'Afrique, Grande Poste, Ketchaoua, El Aurassi).
  - Pick any of **558 Algerian towns or 45 civil airports** — real elevation, roads, buildings, stadiums, mosques, and place names stream live as you fly.
- **AAA Day/Night Cycle & Live Algeria Weather**:
  - In Algeria, **Live** mode tracks real **Algeria time (CET)** with accurate Sun & phased Moon astronomy, starfield, Milky Way, and live regional weather from **Open-Meteo** (plus coastal mist, Atlas showers, and Saharan dust haze).
  - Press **`C`** anytime to cycle `Live → Dawn → Day → Dusk → Night → Cycle`, and **`M`** to cycle `Live → Clear → Cloudy → Rain → Storm`.
  - **Night Storm Experience**: 4-layer GPU-wrapped 3D rain illuminated by your aircraft's volumetric landing beams, peripheral glass rain beads, wet tarmac puddles & urban streetlight reflections, glowing runway edge/PAPI/approach lights, 3D forked lightning, and distance-delayed thunder.
- **Physics-Driven Crash Breakup**: Every crash plays out differently across 19 jointed airframe parts with crumpled skin, fire, smoke, debris, and water splashes.
- **WebGPU-First with Automatic WebGL2 Fallback**: Runs smoothly across desktop GPUs, laptops, and mobile phones (with automatic touch controls and 4 weather quality tiers: `Low / Med / High / Ultra`).

### Feedback Welcome!
Let me know your favourite airport or town to fly over in Algeria, how it runs on your GPU/browser, and what aircraft or features you'd like to see next!

Source code is open on GitHub: https://github.com/skmercur/freedom-fly
