<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

# Freedom Fly — Engineering & Architecture Guide (`AGENTS.md`)

> **Authoritative reference for human engineers and coding agents.**
> Read this file completely before modifying code, assets, build configuration, or architecture.

---

## 1. Project Overview

**Freedom Fly** (`freedom-fly`, v0.1.0) is an open-source, browser-based 3D flight simulator (`https://freedom-fly.online`) built for instant-play free flight over an endless mountainous landscape.

### Current Capabilities
- **6-DoF Flight Simulation**: Rapier 3D (`@dimforge/rapier3d-compat`, WASM) dynamic rigid-body integration driven by a custom aerodynamic model (wind-relative angle of attack and sideslip, stall curve, parasitic/induced/flap drag, ground effect, altitude-dependent air density, propeller thrust decay, adverse yaw, engine torque/P-factor, load factor, and structural airframe stress).
- **WebGPU-First Rendering with WebGL2 Fallback**: Three.js `WebGPURenderer` mounted via React Three Fiber, falling back automatically to WebGL2 when `navigator.gpu` is absent.
- **Endless Procedural World & Collision**: One analytical height function (`proceduralWorld.ts`) is the source for a quadtree terrain built in web workers, a river, scattered forest and rocks, and all ground collision. The home airfield (`airfield.glb`) adds a BVH ground collider. Tree collision uses the same scatter data the forest is drawn from.
- **Multi-Source Input & Zero-Re-render Runtime**: Keyboard (QWERTY + AZERTY), gamepad, mouse steering + right-click free-look, and mobile touch controls fused into a non-reactive input bus; per-frame game state lives in module singletons outside React.
- **Procedural Audio & Static Deployment**: 100% Web Audio API synthesized engine, wind, music, and SFX; built as a Next.js 16 static export (`output: "export"` → `out/`) deployed on Cloudflare Pages with no backend server.

---

## 2. Technology Stack

This section distinguishes **what is currently implemented in the repository** from the **target/preferred standards** that govern new subsystems and future migrations.

| Domain | Current Implementation | Target Standard / Evolution Policy |
| :--- | :--- | :--- |
| **Rendering** | **Three.js 0.185.1** via **React Three Fiber 9.6.1** (`@react-three/fiber`, `@react-three/drei`), `WebGPURenderer` (`three/webgpu`) with automatic WebGL2 fallback. | **Three.js + TypeScript**, WebGPU-first (`WebGPURenderer`), WebGL2 fallback. Never rely on raw GLSL `ShaderMaterial` (incompatible with WebGPU); use standard PBR materials, vertex colors, procedural `CanvasTexture`, or Three.js Shading Language (TSL). |
| **App Shell & Bundler** | **Next.js 16.5.3** (App Router, `output: "export"`, Turbopack), **TypeScript 7.1.2** (`@typescript/native` + `@typescript/typescript6` API side-by-side for `typescript-eslint`), **pnpm**. | Keep Next.js 16 static export working for the current web app (`out/`). Use **Vite** if extracting a standalone engine, editor, or migrating away from Next.js. |
| **Physics** | **`@dimforge/rapier3d-compat` 0.19.3** (WASM 6-DoF rigid body with fixed `1/60s` timestep + pose interpolation) + **`three-mesh-bvh` 0.9.11** (downward ground-probe raycasts) + custom TypeScript aerodynamics (`game/systems/flight.ts`) on JSBSim Cessna 182 data (`game/systems/c182.ts`). | **Rapier 3D** with a **fixed physics timestep** (`PHYSICS_FIXED_DT = 1 / 60`). Maintain strict separation between physics simulation and rendering. Do not introduce duplicate physics engines. |
| **Rust & WASM** | Only precompiled Rapier WASM (`@dimforge/rapier3d-compat`). **No custom Rust crates (`Cargo.toml`) exist yet.** | Introduce **Rust** (`wasm-bindgen` for browser WASM, native Rust for backend) when justified by heavy simulation, spatial queries, procedural terrain generation, or authoritative server logic. Minimize JS↔WASM boundary crossings and copies. |
| **3D Asset Pipeline** | GLB models in `public/models/` compressed with `gltf-transform` (`EXT_meshopt_compression`, `KHR_mesh_quantization`, `EXT_texture_webp`), decoded by `GLTFLoader` + `MeshoptDecoder`. Raw sources in `assets/`. | **Blender** for all 3D authoring → **GLB/glTF 2.0** interchange supporting skeletal animation, morph targets, and PBR. Optimize with **Meshopt** (preferred for runtime decode speed) or **Draco** where appropriate, and **KTX2** (BasisU) / WebP for textures. |
| **UI & State** | **React 19.2.4**, **Tailwind CSS 4**, **Framer Motion 12**, **Zustand 5** (`gameStore`, `settingsStore`). HUD updates via direct DOM refs in `requestAnimationFrame`. | TypeScript UI architecture. React is already established for menus, settings, and HUD overlays — keep it strictly decoupled from the 3D render loop and hot-path simulation state. |
| **Audio** | Procedural **Web Audio API** synthesizer (`lib/audio.ts`). | Keep audio decoupled from rendering and UI; support procedural synth and streamed audio buffers behind the `AudioEngine` boundary. |
| **Backend & Multiplayer** | **None.** 100% client-side static export on Cloudflare Pages (`pnpm build` → `out/`). A push does not build it: start a deployment of `master` for the Pages project `freedom-fly` in the Cloudflare dashboard or through its API. Response headers: `public/_headers`. | When server-side features (multiplayer, accounts, leaderboards, cloud saves) are required, implement an **authoritative Rust backend** with persistent storage and secure transport (TLS/WSS/WebTransport). |

---

## 3. Architecture Overview & Subsystem Boundaries

### Core Architectural Pattern: Dual-Layer State Split

Freedom Fly separates **coarse-grained UI/lifecycle state** from **60 FPS simulation state**:
1. **React + Zustand Layer (`stores/*`, `components/*`, `game/ui/*`)**: Owns application phase (`loading`, `menu`, `settings`, `flying`, `paused`, `crashed`), crash reason, `flightId`, persisted user settings, DOM overlays, and Canvas mounting (`ssr: false`).
2. **Non-Reactive Simulation & Scene Layer (`game/systems/*`, `game/entities/*`, `game/effects/*`, `lib/audio.ts`)**: Module-level mutable singletons stepped inside `useFrame` with pre-allocated scratch math objects (`THREE.Vector3`, `THREE.Quaternion`, `THREE.Matrix4`). React never re-renders during flight.

### System Architecture Diagram

```mermaid
flowchart TD
    subgraph NextApp["Next.js 16 Static Shell (app/ & components/)"]
        Page["app/page.tsx (Server)"] --> Shell["GameShell.tsx (Client, ssr:false)"]
        Shell --> Canvas["GameCanvas.tsx (R3F + WebGPURenderer)"]
        Shell --> UI["GameUI.tsx (DOM Overlay)"]
        Shell --> KB["useKeyboard.ts"]
    end

    subgraph Stores["Coarse React State (stores/)"]
        GS["gameStore (phase, flightId, crashReason)"]
        SS["settingsStore (audio, mouseSteering, volume)"]
    end

    subgraph InputBus["Input Layer"]
        KB --> Inp["game/systems/input.ts (Input Bus)"]
        GP["gamepad.ts (polled)"] --> Inp
        Touch["TouchControls.tsx"] --> Inp
        Mouse["FlightRig pointer handlers"] --> Inp
    end

    subgraph Sim["Simulation & Physics (Non-Reactive Singletons)"]
        Inp --> Flight["flight.ts (Aero Model + Stress)"]
        Wind["wind.ts (Wind Field)"] --> Flight
        Flight <--> Rapier["physics.ts (Rapier 3D WASM)"]
        TerrainReg["terrain.ts (three-mesh-bvh Colliders)"] --> Rig["FlightRig.tsx (Sim Driver & Chase Cam)"]
        Home["homeBase.ts (Flat-Patch Solver)"] --> Rig
        Flight <--> Rig
        Shake["shake.ts (Trauma Channel)"] <--> Rig
        Eng["engine.ts (Prop RPM & Blur)"] <--> Flight
    end

    subgraph SceneGraph["Three.js Scene (game/entities/ & game/effects/)"]
        Canvas --> Scene["Scene.tsx"]
        Scene --> Env["Environment.tsx (SkyDome, Sun, Shadow Light)"]
        Scene --> Ter["Terrain.tsx (Worker-Built Quadtree)"]
        Scene --> Land["Scenery.tsx (Forest + Rocks)"]
        Scene --> Rwy["Runway.tsx (Home Strip)"]
        Scene --> Cld["Clouds.tsx (Wrapping Sprite Field)"]
        Scene --> Rig
        Rig --> Air["Aircraft.tsx + propeller.ts"]
        Scene --> Burst["Wreckage.tsx + CrashEffects.tsx"]
        Ter -. "registerTerrain()" .-> TerrainReg
        Rwy -. "addGroundCollider()" .-> TerrainReg
    end

    subgraph Presentation["UI & Audio"]
        Flight -. "Direct Ref Reads (rAF)" .-> HUD["HUD.tsx"]
        Wind -. "Direct Ref Reads (rAF)" .-> HUD
        Eng --> Audio["lib/audio.ts (Web Audio Synth)"]
        Rig --> Audio
        UI --> HUD
        UI --> Menus["FrontPage / Settings / Pause / Crash"]
        UI --> Touch
    end

    GS <--> Rig
    GS <--> UI
    SS <--> Shell
    SS <--> Rig
```

### Per-Frame Runtime Flow

```mermaid
flowchart LR
    A["Poll Gamepad + Read Input Bus"] --> B["stepWind(dt)"]
    B --> C["stepFlight(dt): Compute Aero Forces & Torques"]
    C --> D["Rapier stepBody() & readBodyState()"]
    D --> E["Ground Probes (BVH Raycast) & Landing/Crash Resolution"]
    E --> F["Sync Aircraft Transform & stepEngine(dt)"]
    F --> G["Update Chase Camera, Ground Clamp, Shake & FOV"]
    G --> H["Select + Cull Terrain Tiles, Scenery, Clouds; Follow Sun/Sky"]
    H --> I["WebGPURenderer Frame + HUD rAF DOM Ref Push"]
```

> [!WARNING]
> **Frame order**: interdependent per-frame work registers with `game/systems/frameLoop.ts` in the SIM, WORLD, ENVIRONMENT or EFFECTS stage. Do not add default-priority `useFrame` hooks that read the aircraft or camera.

### 12 Subsystem Boundaries

Every module must belong to exactly one subsystem. Cross-subsystem calls must follow unidirectional dependencies (no circular imports).

| # | Subsystem | Current Ownership | Rules & Boundaries |
| :--- | :--- | :--- | :--- |
| **1** | **Rendering Engine** | `components/GameCanvas.tsx`, `game/systems/Scene.tsx`, `game/effects/Environment.tsx` | Owns `WebGPURenderer`, camera projection, lights, shadows, fog, and scene root. Must never contain gameplay rules or physics equations. |
| **2** | **Game Simulation** | `game/systems/flight.ts`, `game/systems/wind.ts`, `game/systems/homeBase.ts`, `game/systems/engine.ts` | Owns aerodynamic forces/torques, wind field, structural stress, engine RPM, and world rules. Must remain independent of React components and DOM APIs. |
| **3** | **Physics** | `game/systems/physics.ts`, `game/systems/terrain.ts` | Owns Rapier WASM world/rigid bodies and BVH terrain collision queries. Rendering reads transforms from simulation/physics; it never mutates physics internals directly. |
| **4** | **Input Handling** | `game/systems/input.ts`, `game/systems/gamepad.ts`, `game/hooks/useKeyboard.ts`, pointer handlers in `FlightRig.tsx`, `game/ui/TouchControls.tsx` | All hardware devices publish normalized `[-1, 1]` axes or discrete actions into `input.ts`. Simulation reads only the combined `input` bus. |
| **5** | **Animation** | `game/entities/propeller.ts`, `game/systems/engine.ts` | Owns procedural mesh animation (propeller spin/blur) and future `THREE.AnimationMixer` / skeletal rigs. Never drives physics state. |
| **6** | **Audio** | `lib/audio.ts` | Owns Web Audio graph, continuous flight drone/wind voices, music scheduler, and one-shot SFX. Consumes normalized parameters (`rpmFrac`, `speedFrac`) and discrete events (`touchdown`, `crash`, `click`). |
| **7** | **Gameplay Systems** | `game/systems/FlightRig.tsx`, `stores/gameStore.ts` | Coordinates flight lifecycle (spawn, landing vs. crash judgment, auto-respawn, pause/resume) and bridges simulation events to UI phase transitions. |
| **8** | **AI & Navigation** | *Not yet implemented* | Future AI traffic, ATC/waypoints, or navigation meshes must live under `game/ai/` and output control inputs or steering targets into the simulation layer rather than teleporting transforms. |
| **9** | **Asset Management** | `game/entities/GltfModel.tsx`, `public/models/*`, `assets/*` | Owns GLB loading, meshopt/Draco/KTX2 decoding, model normalization, and future streaming/cache eviction. |
| **10** | **UI & HUD** | `game/ui/*`, `components/GameShell.tsx` | Pure DOM/React layer over the canvas (`pointer-events-none` container). Reads telemetry via non-reactive refs or Zustand selectors; sends commands only through store actions or `input.ts`. |
| **11** | **Multiplayer Networking** | *Not yet implemented* | Future networking must live under `game/net/` (client) and a dedicated Rust server crate (`server/`). Server is authoritative; client performs prediction/reconciliation without coupling transport to rendering. |
| **12** | **Persistence & Save** | `lib/storage.ts`, `stores/settingsStore.ts` | SSR-safe versioned `localStorage` persistence for settings (and future local profiles/replays). Wrap all storage access in `try/catch` with schema-default merging. |

### Engineering Principles
- **Composition over inheritance**: Compose scene entities (`FlightRig` → `Aircraft` → `GltfModel`) and data structs rather than deep class hierarchies.
- **Dependency inversion**: Keep simulation modules (`flight.ts`, `wind.ts`, `input.ts`) free of React and DOM imports so they can be unit-tested in Node or ported to Rust/WASM.
- **Strong typing everywhere**: TypeScript `strict: true` (zero `any`, zero silent `@ts-ignore`); strong domain error enums and newtypes in Rust.
- **No monolithic files or unnecessary abstractions**: Split files when a module takes on more than one clear responsibility (e.g., `FlightRig.tsx` currently mixes spawn lifecycle, mouse input, ground collision, and chase camera — prefer extracting camera and ground-contact controllers rather than growing it further).
- **No circular dependencies**: Enforce strict layering: `types/` & `lib/` → `game/systems/` → `game/entities/` & `game/effects/` → `game/ui/` & `components/` → `app/`.
- **Explicit lifecycle & ownership**: Every allocated GPU resource, event listener, timer, `requestAnimationFrame`, and WASM object must have one clear owner responsible for cleanup.
- **Centralized tuning**: Place all gameplay, physics, camera, world, and sky constants in `lib/constants.ts`.
- **Deterministic simulation where practical**: Use pure deterministic hashes (`proceduralWorld.ts`, `worldTiles.ts`) and fixed timesteps for physics so replays, tests, and future multiplayer stay reproducible.

---

## 4. Directory Structure & Module Responsibilities

```text
freedom-fly/
├── app/                         # Next.js 16 App Router (static export entry)
│   ├── layout.tsx               # Metadata, viewport, JSON-LD, Geist font, root layout
│   ├── page.tsx                 # Server Component mounting <GameShell />
│   ├── globals.css              # Tailwind CSS v4 theme + game body rules
│   ├── robots.ts                # Static robots.txt (`dynamic = "force-static"`)
│   └── sitemap.ts               # Static sitemap.xml (`dynamic = "force-static"`)
├── components/                  # React/Next client glue
│   ├── GameShell.tsx            # Client boundary, dynamic ssr:false Canvas, boot timer, audio unlock
│   ├── GameCanvas.tsx           # R3F <Canvas> + async WebGPURenderer init + fog
│   └── ErrorBoundary.tsx        # Non-fatal fallback wrapper for 3D models
├── game/
│   ├── entities/                # 3D world entities & model loaders
│   │   ├── GltfModel.tsx        # Reusable GLTFLoader + MeshoptDecoder + auto-normalize
│   │   ├── Aircraft.tsx         # Player aircraft + propeller extraction hookup
│   │   ├── propeller.ts         # Propeller spin, blade fade and analytic motion blur
│   │   ├── windsock.ts          # Live windsock split out of the airfield mesh
│   │   ├── Terrain.tsx          # Quadtree terrain: worker-built, pooled, geomorphed tiles
│   │   ├── terrainMaterial.ts   # TSL terrain layers, baked light, cloud shadows
│   │   ├── RiverWater.tsx       # River geometry and depth for a `WaterSurface`
│   │   ├── Sea.tsx              # The Mediterranean as a `WaterSurface`: depth and coast
│   │   ├── City.tsx             # Algiers: streams building blocks, landmarks, ships, palms
│   │   ├── cityMaterials.ts     # Facade sheet and vertex-painted materials
│   │   ├── LiveMap.tsx          # Streams streets, buildings and satellite colours of Algeria
│   │   ├── groundClip.ts        # Ground textures that follow the camera
│   │   ├── roadMaterials.ts     # Lanes, crossings and runway markings, drawn into them
│   │   ├── cityFacade.ts        # Facade sheet shared by City and LiveMap
│   │   ├── aircraftMesh.ts      # Joins the aircraft's plain paints into one draw call
│   │   ├── cityGround.ts        # Lazily loaded city ground textures for the terrain material
│   │   ├── Wreckage.tsx         # Draws the torn parts: crumple morph, soot, broken glass
│   │   ├── Scenery.tsx          # Forest and rocks: instanced LOD0/LOD1 + one impostor draw
│   │   ├── forestMaterials.ts   # Foliage lighting model and impostor material
│   │   ├── airfieldMaterials.ts # Trim-sheet buildings and world-space tarmac
│   │   └── Runway.tsx           # Home airfield (3 LODs) + ground collider
│   ├── effects/                 # Visual & camera effects
│   │   ├── Environment.tsx      # Dynamic SkyDome (sun, phased moon, stars), PMREM IBL, sun/moon shadow light
│   │   ├── Clouds.tsx           # Six-way-lit cloud atlas, one depth-sorted instanced draw, dynamic cover & lighting
│   │   ├── Lightning.tsx        # Procedural 3D forked lightning bolts & intra-cloud arcs (1 draw call when flashing)
│   │   ├── Precipitation.tsx    # 4-layer GPU-wrapped volumetric rain, distant squall curtains & ground splashes
│   │   ├── WindshieldRain.tsx   # Airflow/gravity-driven peripheral glass rain droplets & streaks
│   │   ├── sunShadows.ts        # Three sun/moon shadow maps: aircraft, near, far (dynamic basis)
│   │   ├── atmosphere.ts        # Shared dynamic sky radiance, haze, cloud cover, wetness & night uniforms
│   │   ├── gameWater.ts         # The one `WaterSystem` of the flight scene
│   │   ├── WaterDriver.tsx      # Steps it; wind, downwash and splashes of the aircraft
│   │   ├── waterLight.ts        # What water reflects: sky, cirrus and cumulus; lakes in the terrain
│   │   ├── shoreMap.ts          # Distance to the shore around the camera, as a texture
│   │   ├── AircraftLights.tsx   # Navigation, strobe, beacon and landing lights
│   │   ├── CrashEffects.tsx     # Pooled fire, smoke, dust, spray, shards and ground scars
│   │   ├── crashMaterials.ts    # TSL sprite and ground-scar materials
│   │   └── shake.ts             # Trauma-squared camera shake channel
│   ├── water/                   # Reusable water package; knows nothing about the game but its noise texture
│   │   ├── WaterSystem.ts       # API: createSurface, setWind, addRipple, addWake, setRain, update, dispose
│   │   ├── WaterSurface.ts      # One body of water: sheet, settings, transitions between presets
│   │   ├── WaterMaterial.ts     # Puts light together: reflection, refraction, absorption, foam
│   │   ├── WaterShaders.ts      # TSL: Gerstner waves, ripples, Fresnel, Beer-Lambert, glint, caustics
│   │   ├── WaterSimulation.ts   # Wave state on the CPU (`heightAt`) and setting uniforms
│   │   ├── WaterReflection.ts   # Screen-space reflection, and a planar mirror for `ultra`
│   │   ├── WaterRefraction.ts   # Scene colour and depth behind the surface
│   │   ├── WaterFoam.ts         # Crests, surf and wakes
│   │   ├── WaterInteraction.ts  # Wave equation on the GPU: ripples, wakes, rain
│   │   ├── WaterFall.ts         # Falling sheet that stirs its pool
│   │   ├── WaterPresets.ts      # Seven presets and four quality tiers
│   │   └── WaterDebug.ts        # Debug views and statistics
│   ├── hooks/
│   │   └── useKeyboard.ts       # Window keyboard listeners (QWERTY + AZERTY) → input bus / store
│   ├── systems/                 # Simulation, physics, input, scene orchestration
│   │   ├── Scene.tsx            # Root R3F scene composition
│   │   ├── FlightRig.tsx        # Main useFrame driver: gamepad, flight step, ground probes, chase cam
│   │   ├── flight.ts            # 6-DoF aerodynamic model, flaps, stall, airframe stress
│   │   ├── physics.ts           # Rapier 3D WASM singleton world & rigid-body bridge
│   │   ├── groundContact.ts     # Landing, rolling, braking and every crash cause
│   │   ├── obstacles.ts         # Tree collision against the scatter data
│   │   ├── proceduralWorld.ts   # Height, river, masks and baked light as pure functions
│   │   ├── wreckParts.ts        # The 19 aircraft parts: mass, box, joint strength, fuel
│   │   ├── wreckage.ts          # Breakup physics in a Rapier world of its own
│   │   ├── atc.ts               # Control tower: what it says and when
│   │   ├── worldTiles.ts        # Terrain tile and scatter builders (run in workers)
│   │   ├── algiers.ts           # Real relief, coast, green and river course (lib/algiers.json)
│   │   ├── cityBuilder.ts       # Building file → merged meshes and roof outlines
│   │   ├── city.worker.ts       # Runs cityBuilder off the main thread
│   │   ├── cityLayout.ts        # Where landmarks, ships, cranes and palms stand
│   │   ├── cityState.ts         # Roof heights for the simulation; "city is loaded" flag
│   │   ├── geo.ts               # Where on Earth the world is; map tile arithmetic
│   │   ├── world.ts             # Switches between the home world and Algeria
│   │   ├── relief.ts            # Samples streamed relief (every thread)
│   │   ├── reliefStream.ts      # Loads relief on demand (relief.worker.ts) and shares it
│   │   ├── openMap.ts           # The only calls to open map services
│   │   ├── map.worker.ts        # Map tiles → buildings (mapTile.ts) and roads (roadBuilder.ts)
│   │   ├── places.ts            # Airports and towns of Algeria (lib/algeria.json)
│   │   ├── landmarkList.ts      # Well-known places (lib/landmarks.json)
│   │   ├── mapNames.ts          # Named places of a map tile
│   │   ├── landmarks.ts         # Chooses, places and hides the labels over the landscape
│   │   ├── structures.ts        # Map outlines → stadiums, pitches, mosques, churches, forts…
│   │   ├── structureBuilder.ts  # Meshes of those structures
│   │   ├── quality.ts           # Full or light graphics profile, chosen for the device
│   │   ├── adaptiveResolution.ts # Trades resolution, then detail, for frame rate on phones
│   │   ├── worldWorkers.ts      # Priority worker pool for world.worker.ts
│   │   ├── culling.ts           # Frustum and heightfield occlusion culling
│   │   ├── pool.ts              # Generic object pool
│   │   ├── frameLoop.ts         # Ordered SIM → WORLD → ENVIRONMENT → EFFECTS tasks
│   │   ├── devProbe.ts          # Development-only window.__ff inspection handle
│   │   ├── terrain.ts           # Ground height queries + BVH collider registry
│   │   ├── homeBase.ts          # Home airfield placement
│   │   ├── wind.ts              # Selectable mean wind, live Algeria wind override, boundary profile
│   │   ├── skyTime.ts           # Astronomical Algeria clock (CET), NOAA sun/moon & day/night sky palette
│   │   ├── weather.ts           # Open-Meteo live Algeria weather, diurnal climatology & thunderstorm state
│   │   ├── turbulence.ts        # MIL-F-8785C turbulence and gusts (JSBSim port, LGPL-2.1+)
│   │   ├── c182.ts              # JSBSim Cessna 182 aero tables and propeller
│   │   ├── engine.ts            # Prop RPM spool, blade-to-disc crossfade, flight audio feed
│   │   ├── input.ts             # Multi-source axis fusion bus (keyboard/gamepad/touch/mouse)
│   │   └── gamepad.ts           # Poll-only Gamepad API reader with deadzone & flap edge-trigger
│   └── ui/                      # React/Tailwind/Framer Motion HUD & menus
│       ├── GameUI.tsx           # Phase router, PauseOverlay, CrashOverlay
│       ├── HUD.tsx              # Direct-DOM rAF flight instruments + warnings + FPS counter
│       ├── FrontPage.tsx        # First page: in-game still, then the live demo flight; gallery, controls, repo link
│       ├── PlacePicker.tsx      # Search for a town or airport to fly from
│       ├── SettingsPanel.tsx    # Sound, music, mouse steering, volume controls
│       ├── Landmarks.tsx        # Draws the place names in reused elements
│       ├── Radio.tsx            # Plays tower calls and shows their captions
│       ├── TouchControls.tsx    # Coarse-pointer virtual stick + throttle rail
│       └── primitives.tsx       # GlassPanel and Button primitives
├── lib/                         # Shared framework-agnostic utilities & tunables
│   ├── constants.ts             # Single source of truth for all simulation/world/camera tunables
│   ├── audio.ts                 # Web Audio graph: telemetry in, sound out
│   ├── synth/                   # Engine model (firing order, exhaust, propeller), music, noise
│   ├── phone.ts                 # Full screen, orientation and wake lock
│   ├── algeria.json             # Generated by scripts/algeria/places.mjs
│   ├── landmarks.json           # Generated by scripts/algeria/landmarks.mjs
│   ├── mvt.ts                   # Vector tile reader
│   ├── algiers.json             # Generated by scripts/algiers/bake.mjs
│   ├── options.ts               # Wind and light option lists, labels and cycling
│   ├── math.ts                  # clamp, lerp, damp, randRange (note: randInt/weightedPick unused)
│   ├── storage.ts               # SSR-safe localStorage JSON helpers
│   ├── atcPhrases.ts            # Every tower phrase: spoken text and caption
│   ├── atcVoice.json            # Generated: version of each recorded phrase
│   └── radioVoice.ts            # VHF receiver: levels, joins and colours recordings
├── stores/                      # Zustand stores (React-facing state only)
│   ├── gameStore.ts             # phase, crashReason, started, flightId
│   └── settingsStore.ts         # Persisted audio & mouseSteering settings
├── types/
│   ├── game.ts                  # GamePhase, CrashReason
│   └── three-mesh-bvh.d.ts      # Module augmentation for BufferGeometry & Raycaster
├── assets/                      # Uncompressed source GLBs (not served at runtime)
│   ├── airplane/cessna_210a_centurion.glb
│   └── scenary/01/bromo_mountain_gunung_bromo.glb  # (existing folder spelling)
├── public/                      # Static web assets served at runtime
│   ├── models/                  # Runtime GLBs: cessna, airfield, trees, rocks
│   └── *.png, *.svg, site.webmanifest
├── next.config.ts               # `output: "export"` + pinned `turbopack.root`
├── netlify.toml                 # Previous host: Netlify build (`pnpm build` → `out/`) + immutable model caching
├── eslint.config.mjs            # ESLint 9 flat config (`eslint-config-next` core-web-vitals + ts)
├── tsconfig.json                # Strict TS, `@/*` and `@assets/*` path aliases
└── CLAUDE.md                    # Imports `@AGENTS.md`
```

---

## 5. Three.js & WebGPU Engineering Standards

### Renderer Configuration & WebGPU Compatibility
- **Async WebGPU init**: `components/GameCanvas.tsx` initializes `WebGPURenderer` with `antialias: true`, `powerPreference: "high-performance"`, and `await renderer.init()`. Always preserve automatic WebGL2 fallback.
- **DPR cap**: Keep `dpr={[1, 2]}` so 3×/4× mobile displays never oversample the framebuffer.
- **No raw GLSL shaders**: `THREE.ShaderMaterial` with raw GLSL fails on the WebGPU backend. Use built-in PBR/basic materials, vertex colors (as in `SkyDome`), procedural `CanvasTexture`s (as in `Clouds` and `SunRays`), or Three.js Node Materials (TSL).
- **Post-processing discipline**: Do not add bloom, SSAO, volumetric clouds, or screen-space reflections without measuring GPU frame time on both WebGPU and WebGL2 backends.

### Scene Lifecycle, Ownership & GPU Disposal
- **Never allocate GPU or math objects inside `useFrame`**: Reuse module-level scratch vectors/quaternions/matrices (`_forward`, `_camTarget`, etc.) and pre-allocated typed arrays. Never construct `new THREE.Vector3()`, `new THREE.BufferGeometry()`, `new THREE.Material()`, or `new THREE.Texture()` per frame.
- **Mandatory disposal on unmount**: Every geometry, material, texture, render target, and BVH tree created outside a shared loader cache **must** be disposed when its owner unmounts:
  - `geometry.disposeBoundsTree?.()` before `geometry.dispose()`
  - `material.dispose()` (and its owned maps if not shared)
  - `texture.dispose()` for procedural `CanvasTexture`s (`SkyDome`, `SunRays`, `Clouds`)
  - Remove window/DOM event listeners, cancel `requestAnimationFrame`, and clear `setTimeout`/`setInterval` handles.
- **Never mutate loader-cached materials or geometries in place**: `gltf.scene.clone(true)` clones `Object3D` nodes only — geometries and materials remain shared with `useLoader`'s cache. Clone a material before mutating properties like `.side`, `.transparent`, or `.opacity` (as `propeller.ts` does for blades; `Terrain.tsx` currently mutates cached material `.side` directly and should clone before mutating when touched).
- **Avoid React Compiler lint violations**: Do not mutate objects created inside `useMemo` from inside `useFrame`. Keep per-frame mutable scene pools/handles in refs or dedicated non-reactive controllers with explicit `init()` / `dispose()` methods.

### Camera, Lighting & Shadows
- **Camera frustum**: Keep `near >= 0.5` and `far <= 8000` (current `[0.5, 8000]`) to preserve depth-buffer precision and avoid Z-fighting on distant terrain and runway markings. Only call `camera.updateProjectionMatrix()` when `fov` changes above a threshold (`> 0.01`).
- **Sun shadows** (`sunShadows.ts`): three maps with separate casters, combined with a minimum. `AIRCRAFT` (±8 m, aircraft only, also holds its ground shadow), `NEAR` (±140 m) and `FAR` (±720 m, redrawn every 5 frames). Tune bias, normal bias and filter radius in its `SPECS` table.
- **Shadow casters opt in by layer**: call `castInto(mesh, ShadowLayer.NEAR, …)` instead of setting `castShadow`; a mesh with `castShadow` alone appears in no map. Terrain does not cast: its shading is baked per tile. Materials must fold baked light in through `receivedShadowNode`.

### Draw-Call Reduction, Instancing, LOD & Culling
- **Instanced rendering**: Prefer `THREE.InstancedMesh` (or batched buffer geometry) for repeated scenery, foliage, cloud puffs, and props (`Clouds.tsx` depth-sorts all cloud puffs into a single instanced draw call).
- **Frustum culling**: Leave `frustumCulled = true` on all static and pooled world geometry. Only disable it (`frustumCulled = false`) on dynamic vertex-updated effects like `CrashEffects` where bounding spheres aren't recomputed every frame.
- **Level of Detail (LOD)**: Large scenery assets and future AI aircraft must use `THREE.LOD` with simplified meshes at distance and distance fog (`fog` currently `1100..5200`) to hide pop-in and tile boundaries.
- **Spatial streaming & pooling**: Keep fixed-size object pools (`Terrain` tile meshes, `Scenery` instance batches) that re-home on integer cell transitions instead of allocating/destroying meshes as the player flies.

### Animation & Render Loop Ordering
- **Deterministic frame order**: Keep simulation stepping, physics, ground probes, camera update, and environment/world-wrap in a strict order. Do not scatter interdependent `useFrame` callbacks across components with implicit mount-order dependencies; drive dependent updates from a single ordered orchestrator or explicit update pipeline.
- **Animation mixers**: When skeletal/glTF animations are added, create one `THREE.AnimationMixer` per animated entity, step it with clamped `dt` (`Math.min(delta, 0.05)`), uncache clips/roots on unmount (`mixer.uncacheRoot(root)`), and drive animation blend weights from simulation state.

---

## 6. Physics & Simulation Standards

### Rapier 3D Integration (`game/systems/physics.ts`)
- **Single physics engine**: Rapier 3D (`@dimforge/rapier3d-compat`) is the sole rigid-body dynamics engine. Never re-implement parallel rigid-body integrators.
- **Fixed timestep**: `physics.ts` & `flight.ts` run a fixed timestep accumulator (`PHYSICS_FIXED_DT = 1 / 60`, max substeps `PHYSICS_MAX_SUBSTEPS = 4` to prevent spiral of death) with render transform interpolation (`alpha = accumulator / FIXED_DT`). Keep all physics stepping inside this fixed-step loop.
- **Coordinate & frame clarity**: Document and respect coordinate conventions everywhere:
  - World space: Right-handed, `+Y` up, `-Z` forward spawn heading, units ≈ meters.
  - Rapier uses world-space forces, torques, linear velocity, and angular velocity.
  - `flight.ts` computes aerodynamic torques and stores `flight.angularVelocity` in **body-local frame** (`+X` pitch up, `+Y` yaw left, `+Z` roll left — watch sign conventions with `input.pitch/roll/yaw`). Always convert cleanly at the Rapier boundary.
- **WASM async safety**: `initPhysics()` loads WASM asynchronously. Guard `stepFlight` with `physicsReady()` and reconcile spawn state once WASM resolves so bodies never materialize at stale pre-terrain coordinates.
- **Ground-probe efficiency**: Keep BVH trees (`three-mesh-bvh`) built once at collider registration with `_raycaster.firstHitOnly = true`. Reuse raycaster/vector scratch objects and avoid redundant identical probes in the same frame.

---

## 7. Rust Engineering Standards

> **Current status**: No custom Rust crates exist in this repository yet (only the precompiled `@dimforge/rapier3d-compat` npm package). Follow these standards whenever introducing a browser WASM crate (`crates/*` / `wasm/`) or an authoritative Rust backend (`server/`).

### Crate & Module Organization
- Use a Cargo workspace at the repository root (`Cargo.toml`) separating:
  - `crates/sim-core`: Pure, `#![no_std]`-friendly or platform-agnostic deterministic simulation, aerodynamics, and shared protocol types.
  - `crates/sim-wasm`: Thin `wasm-bindgen` adapter wrapping `sim-core` for the browser.
  - `crates/server`: Authoritative multiplayer/API server (when backend features are added).
- Keep modules cohesive and small; expose minimal `pub` API surfaces.

### Error Handling, Ownership & Safety
- **Typed errors**: Return `Result<T, E>` for all fallible operations. Use `thiserror` for library/domain error enums and `anyhow` only at binary/CLI entrypoints. Never use `.unwrap()` or `.expect()` in production simulation, WASM, or network paths.
- **Ownership & borrowing**: Prefer borrowing slices (`&[T]`, `&mut [T]`) over cloning `Vec`/`String`. Avoid `Rc<RefCell<T>>` / `Arc<Mutex<T>>` in tight simulation loops.
- **`unsafe` policy**: Avoid `unsafe` unless strictly required by FFI or verified bottlenecks. Every `unsafe` block **must** include an adjacent `// SAFETY: ...` comment stating the exact invariants upheld.

### WASM & FFI Boundaries
- **Tooling**: Use `wasm-bindgen` + `wasm-pack` (or `cargo build --target wasm32-unknown-unknown` + `wasm-bindgen-cli`).
- **Coarse-grained boundaries**: Batch per-frame state exchange into one call per step (e.g., pass input struct in, read packed `Float32Array` transform/telemetry buffer out). Never cross the JS↔WASM boundary per vertex, per ray, or per entity in a loop.
- **Zero-copy pragmatism**: Use typed-array views over WASM linear memory (`Float32Array` slices) where lifetimes are unambiguous (never hold a JS view across calls that can grow WASM memory). Never sacrifice safety or clarity for marginal micro-optimizations.

### Memory, Concurrency, Async & Serialization
- **Hot-loop allocation**: Pre-allocate pools and scratch buffers (`Vec::with_capacity`); target **zero heap allocations per simulation tick**.
- **Async runtime**: Use `tokio` for server network I/O and persistence. Keep the simulation tick loop synchronous on a dedicated thread/task communicating via bounded channels (`flume` / `tokio::sync::mpsc`) so I/O locks never stall physics.
- **Serialization**: Use `serde`. Use compact binary codecs (`postcard` or `bincode`) for network packets and replay snapshots; reserve JSON for external HTTP APIs and human-readable configs.

### Rust Verification & Profiling
- Mandatory gates before merging any Rust code:
  - `cargo fmt --all -- --check`
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `cargo test --workspace`
- Benchmark hot paths with `criterion` and profile with `cargo flamegraph` / `tracing` before optimizing.

---

## 8. Blender Asset Pipeline & 3D Content Standards

### Current Asset Inventory & Pipeline

```mermaid
flowchart LR
    Src["Blender (.blend) / Raw Source GLB\n(assets/ or local scratch)"] --> Export["Blender glTF 2.0 Export\n(GLB, Y-Up, -Z Forward, Applied Transforms)"]
    Export --> Opt["gltf-transform Optimization\n(Meshopt + Quantize + WebP/KTX2)"]
    Opt --> Val["Validation Checklist\n(Size, Meshes, Materials, Orientation, Bounds)"]
    Val --> Ship["public/models/*.glb\n(Immutable CDN Cache: 1 Year)"]
    Ship --> Load["Runtime GLTFLoader + MeshoptDecoder"]
```

#### Currently Shipped Runtime Models (`public/models/`)
| File | Size | Compression / Extensions | Meshes / Mats / Textures | Runtime Notes |
| :--- | :---: | :--- | :---: | :--- |
| `cessna.glb` | 0.25 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization`, `EXT_texture_webp` | 29 / 28 / 22 WebP | Compressed from `assets/airplane/cessna_210a_centurion.glb` (6.09 MB). Nose along `-Z`. The propeller (`SM_Prop_Blades`, `SM_Prop_Spinner`, `SM_Prop_Blur` under `PIVOT_Propeller`) is built by `scripts/blender/propeller.py`; the Algerian flag on the fin is painted into the livery by `scripts/aircraft_flag.py`. |
| `airfield.glb` | 0.14 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization` | 3 LODs, trim sheet | Built by `scripts/blender/airfield.py`. LOD0 is also the ground collider. |
| `trees.glb` | 0.09 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization` | 3 species × 2 LODs | Built by `scripts/blender/trees.py`, with the foliage and impostor atlases. |
| `algiers.glb` | 0.52 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization` | 6 landmarks, 2 ships, crane, palm | Built by `scripts/blender/algiers.py -- <raw.glb>`, then `gltf-transform meshopt --level medium`. Colour and occlusion are in the vertices. |
| `rocks.glb` | 0.04 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization` | 3 shapes × 2 LODs | Built by `scripts/blender/trees.py`. |
| `wreck.glb` | 0.62 MB | `EXT_meshopt_compression`, `KHR_mesh_quantization` | 19 parts, `Morph_Crumple` | Cut from `cessna.glb` by `scripts/blender/wreck.py -- <cessna.glb> <raw.glb>`, then `gltf-transform meshopt --level medium`. Borrows the liveries of `cessna.glb` at run time through the material names `M_C210_Fuselage` and `M_C210_Wing`. Rebuild it whenever `cessna.glb` changes. |

Textures live in `public/textures/` and are budgeted in `scripts/validate-models.mjs`. Terrain layers, bark, asphalt, concrete and corrugated iron start from Poly Haven materials (CC0). `terrain_albedo.webp` and `terrain_normal_rough.webp` are vertical strips of the terrain layers, assembled with ffmpeg. The cloud atlases come from `clouds_render.py` (Cycles, six light directions) and `clouds_pack.py`. `public/showcase/` holds front-page stills captured in the game; recapture them when the look of the world changes.

Blender scripts take their inputs after `--`, for example `blender -b --factory-startup -P scripts/blender/airfield.py -- <poly_haven_dir> <out_dir>`.

### Compression Pipeline (`gltf-transform`)
All production `.glb` files placed in `public/models/` should be optimized via `@gltf-transform/cli` (run ad-hoc via `pnpm dlx` or a dedicated offline pipeline — never commit raw >10 MB `.glb` files into `public/models/`):

```bash
# Standard meshopt + quantization + WebP optimization (matches the shipped models)
pnpm dlx @gltf-transform/cli optimize input.glb public/models/output.glb \
  --compress meshopt \
  --texture-compress webp \
  --texture-size 1024 \
  --simplify-error 0.001

# Alternative: KTX2 (BasisU ETC1S/UASTC) once KTX2Loader is wired into GltfModel.tsx
# pnpm dlx @gltf-transform/cli etc1s input.glb output.glb
```

> [!NOTE]
> `GLTFLoader` currently configures **only `MeshoptDecoder`**. Before shipping any asset that uses `KHR_draco_mesh_compression` or `KHR_texture_basisu` (KTX2), wire `DRACOLoader` or `KTX2Loader` (with self-hosted decoders under `public/decoders/`) into every loader call site — or centralize loading into a single shared loader factory.

### Blender Authoring Standards

1. **Naming Conventions**
   - Static meshes: `SM_<Category>_<Name>` (e.g., `SM_Aircraft_Cessna210`, `SM_Env_Runway`)
   - Skeletal meshes: `SK_<Category>_<Name>`
   - Moving sub-parts / pivots: `PIVOT_<Part>` (e.g., `PIVOT_Propeller`, `PIVOT_Aileron_L`, `PIVOT_Flap_R`) — **always separate moving parts in Blender** so they can be animated directly.
   - Collision proxies: `COL_<Name>` (low-poly convex or clean trimesh)
   - LOD meshes: `<Asset>_LOD0`, `<Asset>_LOD1`, `<Asset>_LOD2`
   - Materials: `M_<Asset>_<Surface>` (e.g., `M_Cessna_Fuselage`, `M_Terrain_Rock`)
   - Animations: `Anim_<Entity>_<Action>` (e.g., `Anim_Cessna_GearRetract`, `Anim_Cessna_FlapsDeploy`)

2. **Collections & Scene Hygiene**
   - Organize `.blend` files into top-level collections: `Visual`, `Collision`, `Rig`, `LODs`, `Reference` (excluded from export).
   - Remove unused data blocks, cameras, lights, and helper empties before export.

3. **Coordinate System, Scale & Pivots**
   - **Scale**: Real-world meters (`1.0 Blender unit = 1.0 m`). Apply Scale & Rotation (`Ctrl+A → Rotation & Scale`) on all exported meshes so node scales are `[1, 1, 1]`.
   - **Orientation**: Export glTF with `+Y Up`. Author aircraft with **nose pointing along `-Z`**, wings along `±X`, up along `+Y` (eliminates runtime `*_MODEL_ROTATION` fixups).
   - **Origin / Pivot**: Place aircraft origin at the **center of mass / aerodynamic reference center**; place ground structures (runways, buildings) with origin at ground deck center (`Y = 0` at deck level).

4. **Mesh Topology, UVs & Draw-Call Hygiene**
   - Clean, manifold geometry; no stray floating vertices, zero-area triangles, or inverted normals.
   - **Minimize material & mesh count**: Merge static parts sharing a material and bake textures into atlases. Target **≤ 4–6 materials/draw calls per hero aircraft** (existing `cessna.glb` has 29 meshes / 28 materials and should be atlased if reworked).
   - Triangle budgets (guidelines):
     - Hero aircraft `LOD0`: ≤ 40k tris (`LOD1`: ≤ 12k, `LOD2`: ≤ 3k)
     - Terrain tile: ≤ 60k tris (balanced for fast BVH build and smooth silhouettes)
     - Landmark / scenery prop: ≤ 20k tris (`LOD1`: ≤ 5k)
     - Runway / ground structure: ≤ 5k tris
   - UVs: Non-overlapping UV0 for PBR maps, consistent texel density, packed cleanly with ≥ 4 px padding at target mip resolution.

5. **PBR Materials & Textures**
   - Use standard glTF 2.0 Metallic-Roughness PBR (`Principled BSDF` in Blender). Avoid Blender-only procedural shader nodes unless baked to image textures.
   - Pack metallic/roughness/AO into ORM channels where supported.
   - Texture resolutions (power of two):
     - Hero aircraft atlas: max `2048×2048` (prefer `1024×1024` for secondary maps)
     - Terrain / landmark maps: `1024×1024` or `2048×2048`
     - Small props / decals: `256×256` – `512×512`
   - Preferred formats: WebP (currently supported everywhere) or KTX2/BasisU (once `KTX2Loader` is configured). Never ship uncompressed PNGs in `public/models/`.

6. **Skeletal Rigging & Morph Targets**
   - Keep bone count lean (≤ 32 bones for mechanical vehicles/aircraft; ≤ 64 for characters).
   - Limit vertex weights to ≤ 4 bone influences per vertex; avoid non-uniform bone scaling.
   - Name morph targets descriptively (`Morph_<Part>_<State>`) and strip zero-delta targets on export.

7. **Pre-Import Asset Validation Checklist**
   Before adding or updating a model in `public/models/`:
   - [ ] File size within budget (≤ 2.5 MB per major asset, total initial download ≤ 6 MB).
   - [ ] Extensions used (`extensionsRequired`) match runtime decoders (`EXT_meshopt_compression`, `KHR_mesh_quantization`, `EXT_texture_webp`).
   - [ ] Verified in-engine on both WebGPU and WebGL2 (normals, winding, shadows, transparency, no console warnings).
   - [ ] Verified bounding box, orientation, ground contact, and collision behavior.
   - [ ] `?v=` raised on the model URL in `lib/constants.ts` when a shipped file changes (`/models/*` is cached as immutable for a year).
   - [ ] Raw source kept out of `public/models/` (ignored in `.gitignore` if >10 MB).

---

## 9. Performance Budgets & Profiling

Target a steady **60 FPS** baseline (**16.67 ms** frame budget) on mid-range desktop GPUs and modern mobile devices; gracefully sustain ≥ 30 FPS on integrated/low-end hardware.

### Frame & Resource Budgets

| Metric | Target Budget | Notes / Current Baseline |
| :--- | :--- | :--- |
| **Total Frame Time** | **≤ 16.67 ms** (60 FPS) | P95 frame time must stay below 16.67 ms during flight. |
| **CPU Simulation + Physics + Raycasts** | **≤ 2.5 ms** | Rapier step + aero + BVH ground probes (currently 5–6 rays/frame). |
| **CPU Scene & React/UI Overhead** | **≤ 1.5 ms** | Zero React renders during `flying`; direct DOM ref updates only. |
| **GPU Render Time** | **≤ 10.0 ms** | Leave headroom for browser compositing and thermal throttling. |
| **Draw Calls** | **≤ 170** | Measured 61–149 depending on the view, shadow maps included; 95–118 over Algiers and its bay. |
| **Active Triangles** | **≤ 1.4M** visible | Measured 0.45–1.33M with 36–47k trees in view, at 61–76 FPS on the development machine. |
| **Initial Model Payload** | **≤ 6 MB** total | About 0.5 MB of models and 3.7 MB of textures. |
| **JS Heap Allocations in Loop** | **0 B / frame** target | Avoid GC pauses; reuse scratch math objects and typed arrays. |

### Profiling & Measurement Discipline
- **Measure before optimizing**: Never perform speculative micro-optimizations; require before/after profiling evidence for any performance-critical change.
- **Required profiling checks**:
  1. **Frame-time monitoring**: Observe the built-in HUD FPS counter and Chrome DevTools Performance trace (Main thread frame timeline + Long Tasks).
  2. **Draw-call & geometry inspection**: Inspect `renderer.info.render` (calls, triangles) and `renderer.info.memory` (geometries, textures) after mount and after phase transitions (`menu → flying → crashed → respawn → menu`) to verify zero leaks.
  3. **CPU profiling**: Flamechart `useFrame` callbacks (`FlightRig`, `Clouds`, `Terrain`, `Scenery`, `HUD` rAF).
  4. **GPU profiling**: Chrome DevTools GPU track / WebGPU Inspector (or SpectorJS on WebGL2 fallback) to inspect shadow pass cost, overdraw from transparent cloud sprites, and texture memory.
  5. **Physics & BVH profiling**: Time `stepFlight`, `stepBody`, `probeGround`, and `resolveHomeBase` startup search (currently up to 21×21×15 = 6,615 raycasts on first terrain-ready frame).
  6. **Asset loading benchmarks**: Measure cold-cache and warm-cache load time under Chrome DevTools "Fast 4G" throttling.
  7. **Network latency monitoring** *(when multiplayer is added)*: Track RTT, jitter, packet loss, and snapshot interpolation delay.

---

## 10. Coding Conventions & Quality Assurance

### TypeScript Conventions
- **Strict mode**: `tsconfig.json` enforces `"strict": true`. Never weaken compiler flags.
- **Path aliases**: Use `@/*` for project imports (`@/game/...`, `@/lib/...`, `@/stores/...`, `@/types/...`, `@/components/...`).
- **Module style**:
  - Client components require `"use client";` at line 1.
  - Keep pure math/simulation/audio modules free of `"use client"` and React imports where possible.
  - Prefix module-level scratch math objects with `_` (e.g., `_forward`, `_camTarget`, `_qInv`).
  - Document non-obvious physics formulas, coordinate transforms, and workarounds with concise inline comments explaining *why*.
- **No dead code**: Remove unused legacy helpers and dependencies when cleaning up touched modules rather than leaving stale APIs behind.

### Testing Standards

> **Current state**: Vitest (`pnpm test`, covering `tests/*.test.ts`), asset validation (`pnpm validate:assets`), ESLint (`pnpm lint`), and strict TypeScript (`pnpm exec tsc --noEmit`) are active. Prettier and GitHub Actions CI are not yet configured.

When adding or modifying logic, establish and maintain the following test pyramid (recommended TS runner: **Vitest** for unit/integration, **Playwright** for smoke/runtime verification):

1. **Unit Tests**: Pure simulation and utility modules (`flight.ts` aerodynamics/stall/stress, `wind.ts`, `input.ts` axis clamping/reset, `math.ts`, `storage.ts`, `homeBase.ts` scoring).
2. **Physics & Collision Tests**: Deterministic Rapier rigid-body integration tests, landing vs. crash threshold checks (`LANDING_MAX_SINK`, `LANDING_MIN_UP`, `LANDING_MAX_SLOPE`), and BVH raycast accuracy tests.
3. **Integration Tests**: Store state machine transitions (`loading → menu → flying → paused → flying → crashed → respawn`), `flightId` spawn invariants, and audio unlock/settings sync.
4. **Asset Validation Checks**: Automated script inspecting `public/models/*.glb` headers for file size limits, allowed glTF extensions, material/mesh counts, and WebP/KTX2 image formats.
5. **Gameplay Regression & Runtime Smoke Tests**: Verify WebGPU/WebGL2 boot without uncaught errors, terrain load, takeoff, stall warning, and crash/respawn cycle.
6. **Rust Tests** *(when crates exist)*: `cargo test` unit, property, and determinism tests.
7. **Multiplayer Sync Tests** *(when backend exists)*: Snapshot interpolation, reconciliation, and authority validation tests.

### Automated Formatting & Linting Gates

- **TypeScript (Current)**:
  - `pnpm lint` — ESLint 9 (`eslint-config-next/core-web-vitals` + `eslint-config-next/typescript`)
  - `pnpm exec tsc --noEmit` — Strict TypeScript type checking
  - **Prettier** *(recommended to adopt)*: Standardize formatting across `.ts`, `.tsx`, `.css`, `.md` once added to `devDependencies`.
- **Rust (When Added)**:
  - `cargo fmt --all -- --check`
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `cargo test --workspace`

---

## 11. Build, Run & Verification Commands

> **Package manager**: `pnpm` (locked by `pnpm-lock.yaml`; the Cloudflare Pages project pins its version in `PNPM_VERSION`).
> **Runtime**: Node.js `18.18+` (Next.js 16 requirement; `@types/node` 20).

| Command | Purpose |
| :--- | :--- |
| `pnpm install` | Install dependencies from `pnpm-lock.yaml` |
| `pnpm dev` | Start Next.js 16 Turbopack dev server at `http://localhost:3000` |
| `pnpm lint` | Run ESLint across the repository |
| `pnpm exec tsc --noEmit` | Run strict TypeScript type-check (no emit) |
| `pnpm test` | Run Vitest: `tests/engine.test.ts` (units) and `tests/gameplay.test.ts` (whole flights on real Rapier) |
| `pnpm validate:assets` | Validate shipped GLB compression, quantization, LODs, trim sheets & impostors |
| `node scripts/atc-voice.mjs --voice "<name>"` | Record new or changed tower phrases with the ElevenLabs CLI (`elevenlabs auth login` first; spends credits; `--dry-run` shows the cost) |
| `pnpm build` | Build static export into `out/` (same command run by Cloudflare Pages) |
| `pnpm start` | Note: `next start` does **not** serve `output: "export"` builds; serve `out/` with a static server (e.g., `pnpm dlx serve out`) to verify the production export locally |

### Static Export Rules (`next.config.ts`)
- `output: "export"` is enabled: **no** Server Actions, **no** dynamic runtime API routes, **no** Next.js server-side image optimization.
- Static metadata routes (`app/robots.ts`, `app/sitemap.ts`) must keep `export const dynamic = "force-static";`.
- All Three.js / WebGPU / Web Audio modules must only load on the client (`dynamic(..., { ssr: false })` inside a `"use client"` component such as `GameShell.tsx`).
- Keep `turbopack.root` pinned in `next.config.ts`.

---

## 12. Development Workflow

Follow this 10-step workflow for every non-trivial change:

1. **Inspect existing code**: Read all affected modules and callers before designing changes.
2. **Respect architectural boundaries**: Confirm which subsystem owns the change; never leak physics/simulation logic into React or rendering code.
3. **Define scope & acceptance criteria**: Name inputs, edge cases, failure modes, and measurable outcomes.
4. **Implement the smallest coherent solution**: Keep diffs minimal, focused, and easy to review; keep tunables in `lib/constants.ts`.
5. **Add or update tests**: Cover new or modified simulation/logic behavior (or add the test harness if none exists for that subsystem).
6. **Run formatting & static analysis**: Run `pnpm exec tsc --noEmit` and `pnpm lint` (plus `cargo fmt`/`clippy`/`test` if Rust is present).
7. **Build affected modules**: Run `pnpm build` and confirm static export to `out/` succeeds without warnings or broken routes.
8. **Verify runtime behavior**: Test in a real browser (both WebGPU and WebGL2 fallback if rendering/shaders/materials changed); verify zero console errors and clean phase transitions.
9. **Check performance & leaks**: Verify FPS/frame time, draw calls, and GPU resource disposal on mount/unmount and respawn cycles.
10. **Update documentation**: Update `AGENTS.md` (and `README.md` for user-facing controls/features) whenever architecture, controls, build commands, or asset rules change.

### Dependency Policy
- Do **not** add new npm or Cargo dependencies without explicitly stating: (1) the problem solved, (2) bundle/WASM size impact, (3) WebGPU/static-export compatibility, and (4) why existing libraries or a small local helper are insufficient.

---

## 13. Agent Behavior Rules

Every coding agent working in this repository **MUST**:

1. **Follow the game-development skill router**: For any game-development task, load the `router` skill first (`.agents/skills/router/SKILL.md` / `.claude/skills/router/SKILL.md`) and follow the skill it points to.
2. **Read `AGENTS.md` first** before inspecting or editing code, and follow the Next.js 16 rule (`node_modules/next/dist/docs/`) when touching Next.js APIs.
2. **Inspect before creating**: Search for existing utilities, constants, and systems before introducing new ones.
3. **Follow established conventions**: Match the dual-layer state architecture (non-reactive singletons for 60 FPS loops, Zustand for coarse UI state), scratch-object reuse, and `lib/constants.ts` centralization.
4. **Never blindly rewrite working systems**: Understand all callers, invariants, and side effects before refactoring.
5. **Never fabricate test, lint, or build results**: Report exact commands run and actual outputs; if `node_modules` or a tool is unavailable, state that explicitly.
6. **Never silently change architecture**: Surface trade-offs and risks before introducing major structural shifts (e.g., changing renderer, physics engine, bundler, or state boundaries).
7. **Deliver complete, functional implementations**: Never submit TODO-only stubs, half-wired placeholders, or unverified fixes presented as finished work.
8. **Maintain strict scope discipline**: Do not modify unrelated files, delete code without verifying it is unused, or install unrequested packages.
9. **Explain important technical decisions**: Document *why* non-obvious engineering choices were made in code comments and summaries.
10. **Keep `AGENTS.md` current**: Update this document whenever established architectural boundaries, tooling, asset pipelines, or build workflows materially change.

---

## 14. Architectural Status & Remaining Future Roadmap

All P0–P2 risks from the initial audit have been resolved:
- **Fixed Rapier Physics Timestep (`1/60s` + pose interpolation)**: Implemented in `game/systems/physics.ts` & `game/systems/flight.ts`.
- **Deterministic Ordered Frame Loop (`SIM → WORLD → ENVIRONMENT → EFFECTS`)**: Implemented in `game/systems/frameLoop.ts` & `game/systems/Scene.tsx`, eliminating the 1-frame sky/shadow/world-wrap lag.
- **GPU Resource Disposal & Zero Cache Mutation**: Explicit unmount `.dispose()` & `.disposeBoundsTree()` across `Aircraft`, `Runway`, `Terrain`, `Scenery`, `Clouds`, `Environment`, `Wreckage`, `CrashEffects`, and `propeller.ts`.
- **Frustum Culling, Horizon/Heightfield Occlusion Culling, Batching, Object Pooling & 8-Azimuth Blender Impostors**: Implemented in `game/systems/culling.ts`, `game/systems/pool.ts`, `game/systems/proceduralWorld.ts`, `game/entities/Terrain.tsx`, `game/entities/Scenery.tsx`, and `game/effects/Clouds.tsx`.
- **Blender Asset Pipeline (Trim Sheets, Cycles AO Light Baking, Multi-LODs, Mesh Quantization + Meshopt)**: Shipped `cessna.glb` (`PIVOT_Propeller` + `LOD0/1/2`), trim-sheeted `airfield.glb`, `trees.glb`, `rocks.glb` and the 8-azimuth tree impostor atlas in `public/textures/`.
- **Procedural Web Audio Synthesizer & Input/Raycast Hygiene**: Upgraded `lib/audio.ts` (RPM-tracked sub-oscillator, multi-harmonic piston + prop blade-pass AM, stall buffet, overstress warning, ground roll, flap actuator), gated keyboard shortcuts in `useKeyboard.ts`, zeroed disconnected gamepad axes in `gamepad.ts`, removed duplicate ground raycast in `FlightRig.tsx`, pruned unused `@react-three/postprocessing`/`postprocessing` & dead helpers, and added Vitest + `scripts/validate-models.mjs`.

### Gameplay Rules
- **Graphics profiles**: `QUALITY` in `lib/constants.ts` holds `full` and `light`; `quality()` picks one per page load (coarse pointer or mobile → `light`). Read sizes and ranges from it, never test for phones elsewhere. Portrait and touch layouts use the `touch`, `upright` and `safe-area` utilities of `globals.css`.
- **Engine sound**: `lib/synth/engineModel.ts` renders loops at five speeds in a worker; `engineSound.ts` crossfades them. `engine.worker.ts` may import only the model: a worker that imports the module creating it makes the bundler loop for ever. The same holds for `city.worker.ts`.
- **Algiers** lies at (`ALGIERS_X`, `ALGIERS_Z`), north = -Z, sea level = `RIVER_WATER_Y`. `sampleTerrainHeight` blends the real relief into the generated mountains, so terrain, trees, collision and the river agree everywhere. Roofs count as ground through `roofHeightAt`; landmarks are BVH ground colliders; contact far above bare ground is the crash reason `building`. The data loads within `CITY_LOAD_DISTANCE` and a flight that starts there waits for it (`gameStore.arriving`).
- **Two worlds** (`geo.ts`, `world.ts`): `geo.real` is false in the generated home world and true over Algeria, a flat frame whose anchor (latitude, longitude) lies at (`ALGIERS_X`, `ALGIERS_Z`). `enterWorld` switches; everything that keeps built ground subscribes with `onWorldChange` and drops it. `geo.baked` says the modelled Algiers stands in this frame; starts within 60 km of it share its frame. `FlightRig` moves the anchor along after `FRAME_REACH`. The home airfield, river and tower only exist in the home world.
- **Streamed ground**: `reliefStream.ts` loads relief tiles on demand and hands each one to every thread that samples the ground (`addReliefSink`). Anything that samples real ground must first wait with `whenRelief`. Runways in `geo.ground` are levelled in `proceduralWorld.ts`.
- **Live map** (`LiveMap.tsx`, `map.worker.ts`): OpenFreeMap tiles (zoom 14) become buildings through the same `cityBuilder.ts` as Algiers, and road ribbons (`roadBuilder.ts`). Ribbons are never drawn in the scene: `groundClip.ts` renders them into textures that follow the camera, and the terrain material reads those, so a road cannot float or flicker. Their channels are edge distance, paint, surface tone and pavement (`roadMaterials.ts`).
- **Open data services** are called only from `openMap.ts`. They are free and have no guarantee: every failure must leave a flyable world. Keep the credit line in the HUD.
- **Water** (`game/water/`): one opaque-looking sheet carries the refracted bed itself, so nothing depends on sorting. Use one shared node each for the copied scene colour and depth and call `.sample(uv)`: every new `viewportDepthTexture(uv)` copies the screen again and keeps the copy. `QUALITY.water` picks the tier; `low` (phones) has no screen copies and no ripples. The planar mirror draws the scene twice and is only for `ultra`. A material must never read a texture that it is being drawn into: lakes in the terrain use `lakeReflection`, which has no surroundings.
- **Water bench**: `pnpm dev`, then `/water-lab` (`?preset=&light=&quality=&debug=&wind=&rain=`). Pages that end in `.dev.tsx` exist in development only (`pageExtensions` in `next.config.ts`).
- **Place names**: `landmarks.ts` checks the height and line of sight of one place per frame, and re-chooses labels three times a second so that they do not flicker. `node scripts/algeria/landmarks.mjs <cache_dir>` rebuilds the list from Wikidata. Military places stay out of it, and out of `mapNames.ts`.
- **Places**: `node scripts/algeria/places.mjs <cache_dir>` rebuilds `lib/algeria.json` from Wikipedia's airport list and OpenStreetMap. Military and closed airfields stay out.
- **Phone frame rate**: draw calls cost the most there, then lights. `aircraftMesh.ts` joins plain paints into one mesh; `QUALITY.light` has no aircraft lamps and no near shadow map. `adaptiveResolution.ts` lowers resolution first and then `sceneDetail()`, which scales viewing distances: multiply new ranges by it. No `backdrop-blur` over the running game.
- **Rebuilding Algiers**: `python scripts/algiers/fetch.py <data_dir>`, then `node scripts/algiers/bake.mjs <data_dir>` and open http://127.0.0.1:4180 in a browser, `scripts/blender/facades.py -- <out_dir>` for the facade sheet (ship its alpha as `255 - alpha / 2`: a canvas loses the colour of transparent pixels). Raise the `?v=` of each changed file. Keep the OpenStreetMap and EOX credits on the front page and in `THIRD_PARTY_NOTICES.md`.
- **Aerodynamics**: coefficients live in `c182.ts` exactly as JSBSim has them; rows marked `ext` are ours. Balance the feel in `lib/constants.ts` (mass, `ENGINE_POWER_SCALE`, assist limits), not in the tables. `c182.ts` and `turbulence.ts` carry third-party terms: keep `THIRD_PARTY_NOTICES.md` and the file headers in step.
- **Day/Night & Algeria Weather** (`skyTime.ts`, `weather.ts`, `atmosphere.ts`, `Environment.tsx`, `Precipitation.tsx`): On the Algeria map in `Live` mode, the sky follows real Algeria time (CET, UTC+1) using NOAA solar/lunar astronomy at the aircraft's live `(lat, lon)` and fetches real regional weather from Open-Meteo via `openMap.ts` (falling back smoothly to a regional Mediterranean/Atlas/Sahara diurnal climatology model). Time (`Live`, `Dawn`, `Day`, `Dusk`, `Night`, `Cycle` — key `C`) and Weather (`Live`, `Clear`, `Cloudy`, `Rain`, `Storm` — key `M`) work on both worlds; the front-page demo stays in clear daylight. Night city streetlights, lit building windows, runway edge/threshold lamps, phased moon, starfield, wet tarmac sheen, and PMREM environment refreshes are all WebGPU/WebGL2 TSL-safe with zero extra city/terrain draw calls.
- **Wind**: `setWindLevel` picks the weather; randomness is seeded and restarts with each flight so tests repeat. Read `steadyWind` for instruments, `surfaceWind` for scenery, `deckWind` for clouds and `wind` only for aerodynamics.
- **Propeller**: turns clockwise from the cockpit (negative about the model's +Z). The visible step is capped at `PROP_MAX_STEP`, because past 60° a frame three blades look reversed.
- **Lights**: `settingsStore.lights` is `all`, `nav` or `off`. Switch lights by intensity, never by removing them: a change in light count recompiles every material.
- **Spawning is synchronous**: `FlightRig` respawns inside the SIM stage when `flightId` changes. Never move it to a React effect: a frame can run first with the wreck still in place, and the game sticks on the crash screen.
- **Front page**: phases `loading`, `menu` and `settings` show a demo flight, flown by the stick-free trim. The page is in the static HTML, so it must not wait for the engine.
- **Flight assist** (`settingsStore.flightAssist`, default on) limits bank, angle of attack and load. `flight.ts` only sees the `flight.assist` flag.
- **Crash causes** are decided in `groundContact.ts`: `terrain`, `trees`, `building`, `water`, `gear`, plus `overstress` from `flight.ts`. Every input device must be able to lower the gear.
- **Breakup**: a crash hands the aircraft to `wreckage.ts`, which builds a throwaway Rapier world of 19 jointed parts. Contact loads travel through the joints and tear those above the `strength` in `wreckParts.ts`, so the kind of crash decides what comes off. Tune strengths there and the rest in the `WRECK_*` constants; `tests/wreck.test.ts` holds the expected outcomes. `endWreck()` must free the world on every respawn.
- **Crash warm-up**: `Wreckage` and `CrashEffects` draw at zero size for `WARM_UP_FRAMES` frames behind the front page so that shaders compile before the first impact. A new crash material must take part in it.
- **Control tower**: `atc.ts` only reads the flight and sends lists of phrase ids; `Radio.tsx` turns them into sound and captions. North is -Z, so the home strip is runway 18/36. Mountains stand right behind its north end: take-offs go south (18), landings go north (36), and arrivals follow the river. `tests/atc.test.ts` flies a pilot who obeys every call over the real terrain. The voice is recorded ahead of time because a static site cannot hide an API key: never call ElevenLabs from the browser. After editing `say` in `atcPhrases.ts`, run `scripts/atc-voice.mjs`. The voice is a clone of a real person's: use it only for the tower.
- **After a crash** a new flight starts after `RESPAWN_DELAY`, or at once with "Fly again", Space, Enter or gamepad A.

### Remaining Future Enhancements
- Add Prettier & GitHub Actions CI running `tsc --noEmit`, `eslint`, `vitest`, `validate:assets`, and `pnpm build`.
- Atlas remaining `cessna.glb` interior/exterior material slots into a single PBR texture atlas if further reducing player aircraft draw calls.
- Introduce Rust/WASM (`crates/sim-core`) and authoritative Rust backend only when multiplayer or heavy procedural erosion warrants it.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
