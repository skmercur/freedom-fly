/**
 * Central tuning table for the flight simulator.
 *
 * Everything that shapes how the aircraft flies, renders, culls, and generates
 * terrain lives here so the whole feel of the sim can be balanced in one file.
 * World units are treated as "roughly metres".
 */

// --- Models & Textures (served from /public) ------------------------------
/** Player aircraft (Blender multi-LOD + PIVOT_Propeller, nose along -Z). */
export const AIRCRAFT_MODEL_URL = "/models/cessna.glb";
/** Home airfield complex (Blender trim-sheeted multi-LOD, strip along Z). */
export const RUNWAY_MODEL_URL = "/models/airfield.glb";
export const AIRFIELD_ALBEDO_URL = "/textures/airfield_albedo.webp";
export const AIRFIELD_NORMAL_URL = "/textures/airfield_normal.webp";
export const AIRFIELD_ORM_URL = "/textures/airfield_orm.webp";
export const ASPHALT_ALBEDO_URL = "/textures/asphalt_albedo.webp";
export const ASPHALT_NORMAL_URL = "/textures/asphalt_normal.webp";
export const CONCRETE_ALBEDO_URL = "/textures/concrete_albedo.webp";
/** Conifer/broadleaf trees and boulders (Blender, multi-LOD, baked AO). */
export const TREES_MODEL_URL = "/models/trees.glb";
export const ROCKS_MODEL_URL = "/models/rocks.glb";
/** Foliage card atlas: spruce branch, leaf clump, bark (alpha = cut-out). */
export const FOLIAGE_ALBEDO_URL = "/textures/foliage_albedo.webp";
export const FOLIAGE_NORMAL_URL = "/textures/foliage_normal.webp";
/** Tree impostor atlas: 4 azimuths x 3 species across, 3 elevations down. */
export const TREE_IMPOSTOR_ALBEDO_URL = "/textures/tree_impostor_albedo.webp";
export const TREE_IMPOSTOR_NORMAL_URL = "/textures/tree_impostor_normal.webp";
/** Six-way-lit Cycles cloud sprites: RGB = lit from right/left/top, A = density. */
export const CLOUD_LIGHT_A_URL = "/textures/cloud_light_a.webp";
/** RGB = lit from bottom/front/back. */
export const CLOUD_LIGHT_B_URL = "/textures/cloud_light_b.webp";
/** Terrain layer strips (6 stacked 1024² tiles: see terrainMaterial.ts). */
export const TERRAIN_ALBEDO_URL = "/textures/terrain_albedo.webp";
export const TERRAIN_NORMAL_URL = "/textures/terrain_normal_rough.webp";

// --- Model Scaling & Alignment -------------------------------------------
/** Longest dimension the aircraft model is scaled to (world units). */
export const AIRCRAFT_SIZE = 10;
/**
 * Cessna is now pre-oriented in Blender with its nose along glTF -Z and
 * wingspan along X, so no runtime yaw fix-up is required.
 */
export const AIRCRAFT_MODEL_ROTATION: [number, number, number] = [0, 0, 0];

/** Airfield is authored in Blender with its strip along glTF Z (0 rotation). */
export const RUNWAY_ROTATION: [number, number, number] = [0, 0, 0];
/** Nominal home airfield center (world x/z). */
export const RUNWAY_X = 0;
export const RUNWAY_Z = 700;
/** Elevation of the levelled home airfield terrace above the river. */
export const HOME_BASE_ELEVATION = 98;

// --- Sun & atmosphere ------------------------------------------------------
/**
 * Unit vector toward the sun (34° elevation, off the right shoulder of the
 * spawn heading so ridges are side-lit). Shared by the key light, sky, terrain
 * shadow bake and cloud lighting: change it here and everything follows.
 */
export const SUN_DIRECTION: readonly [number, number, number] = [
  0.7558, 0.562, 0.3359,
];
export const SUN_INTENSITY = 5.2;
export const TONE_EXPOSURE = 0.95;
/** Atmospheric extinction length at valley level (metres). */
export const HAZE_DISTANCE = 15000;
/** Height over which haze density falls by 1/e (metres). */
export const HAZE_SCALE_HEIGHT = 1100;

// --- Procedural world: quadtree terrain -------------------------------------
/** Deterministic seed for mountains, biomes, and scenery. */
export const WORLD_SEED = 202701;
/** Edge length of the finest terrain tile (metres). */
export const TERRAIN_TILE_SIZE = 320;
/** Quadtree depth: tiles double in size per level (320 m … 5120 m). */
export const TERRAIN_LEVELS = 5;
/** Grid cells along a tile edge, the same at every level. */
export const TERRAIN_TILE_SEGS = 64;
/** A tile splits while the camera is closer than this many tile lengths. */
export const TERRAIN_SPLIT_FACTOR = 1.5;
/** Root tiles kept around the camera (radius in root-tile units). */
export const TERRAIN_ROOT_RADIUS = 3;
/** Built tiles kept in memory before the least recently used are recycled. */
export const TERRAIN_CACHE_TILES = 420;

// --- Forest & rocks -----------------------------------------------------------
/** Scatter cell edge (metres). */
export const SCENERY_CELL_SIZE = 320;
/** Candidate tree spacing inside a cell (metres). */
export const TREE_SPACING = 9.4;
/** Trees are drawn as meshes up to these distances, then as impostors. */
export const TREE_LOD0_DIST = 110;
export const TREE_LOD1_DIST = 260;
/** Full-density impostor range; density then thins to zero at the far range. */
export const TREE_FULL_DIST = 1700;
export const TREE_FAR_DIST = 3900;
/** Rock mesh LOD and cut-off distances. */
export const ROCK_LOD0_DIST = 160;
export const ROCK_LOD1_DIST = 480;
export const ROCK_FAR_DIST = 1300;

/** Terrain must rise this far above a sightline to count as an occluder (m). */
export const OCCLUSION_MARGIN = 45;
/** Minimum distance before occlusion culling is evaluated. */
export const OCCLUSION_MIN_DIST = 450;

// --- Propeller -----------------------------------------------------------
/** Fallback triangle cut plane if an aircraft lacks a named PIVOT_Propeller. */
export const PROP_CUT_X = -3.55;
/** Prop rpm at idle throttle (engine "running" but stopped in the menu). */
export const PROP_RPM_IDLE = 650;
/** Prop rpm at full throttle (Cessna 210 redline is ~2700). */
export const PROP_RPM_MAX = 2700;
/** How quickly the engine spools toward its target rpm (per second). */
export const PROP_RPM_SPOOL = 1.4;
/** Rpm fraction (0..1 of max) at which the blades start dissolving… */
export const PROP_BLUR_START = 0.3;
/** …and the fraction at which the motion-blur disc reaches full strength. */
export const PROP_BLUR_FULL = 0.85;
/** Peak opacity of the motion-blur disc that stands in for the fast blades. */
export const PROP_BLUR_DISC_OPACITY = 0.42;

// --- Physics Fixed Timestep ----------------------------------------------
/** Fixed Rapier physics timestep (60 Hz) for frame-rate independent simulation. */
export const PHYSICS_FIXED_DT = 1 / 60;
/** Cap substeps per rendered frame to prevent spiral-of-death stalls. */
export const PHYSICS_MAX_SUBSTEPS = 4;

// --- Flight physics ------------------------------------------------------
/** Gravitational acceleration (units/s²). */
export const GRAVITY = 9.8;
/** Static propeller thrust acceleration at full throttle (units/s²). */
export const THRUST_MAX = 7;
/** Airspeed at which propeller thrust has fallen to ~30% of static. */
export const THRUST_SPEED_DROP = 180;
/** Atmospheric scale height: air density falls off as e^(-alt / H). */
export const AIR_DENSITY_H = 8500;

// --- Wind ------------------------------------------------------------------
/** Mean wind speed (units/s). The live wind wanders around this. */
export const WIND_BASE_SPEED = 4;
/** Peak extra speed the gust envelope can add on top of the mean. */
export const WIND_GUST = 3.5;
/** Amplitude of the gentle vertical turbulence component (units/s). */
export const WIND_VERTICAL = 1.4;

// --- Airframe stress -------------------------------------------------------
export const G_LIMIT_POS = 4.4;
export const G_LIMIT_NEG = -1.8;
export const STRESS_RATE = 0.5;
export const STRESS_RECOVER = 0.35;

// --- Flaps & gear ----------------------------------------------------------
export const FLAP_NOTCH_DEG = [0, 10, 25, 40] as const;
export const FLAP_CL = 0.006;
export const FLAP_CD = 0.0016;
export const FLAP_SPEED = 0.35;
export const FLAP_MAX_SPEED = 62;
export const FLAP_OVERSPEED_STRESS = 0.25;
export const GEAR_CD = 0.0003;

// --- Wing: lift & drag coefficients --------------------------------------
/** Lift slope per radian; level flight at 80 m/s needs about 3 degrees. */
export const CL_ALPHA = 0.065;
export const CL_MAX = 0.016;
export const CL_RECOVER = 0.01;
export const STALL_ALPHA = 14;
/** Parasitic and induced drag: best glide ratio is about 8:1 near 55 m/s. */
export const DRAG_K = 0.0006;
export const DRAG_INDUCED_K = 6;

// --- Ground effect --------------------------------------------------------
export const GROUND_EFFECT_SPAN = 11;
export const LIFT_GROUND_EFFECT = 0.15;

// --- Control laws ------------------------------------------------------------
export const CONTROL_REF_Q = 2000;
export const INERTIA_PITCH = 1.2;
export const INERTIA_ROLL = 0.7;
export const INERTIA_YAW = 1.5;
/** Stick commands angle of attack; this spring pulls the wing to it. */
export const ALPHA_STIFFNESS = 6;
export const PITCH_DAMPING = 2.5;
/** Stick-free: holds the pitch that balances thrust at the trim speed. */
export const PITCH_HOLD = 2.4;
export const TRIM_SPEED = 80;
/** Trim speed falls by this much with full flaps (m/s). */
export const TRIM_SPEED_FLAPS = 32;
/** AoA at full stick in degrees: past the stall without assist. */
export const ALPHA_FULL_UP = 18;
export const ALPHA_FULL_DOWN = -5;
/** Flight assist: AoA, load, bank and attitude it will not exceed. */
export const ASSIST_ALPHA = 12;
export const ASSIST_G = 3.6;
export const ASSIST_BANK = 1.05;
export const ASSIST_PITCH = 0.6;
/** Peak roll rate at full stick (rad/s), and with assist. */
export const ROLL_RATE = 2.1;
export const ASSIST_ROLL_RATE = 1.35;
export const ROLL_RESPONSE = 5;
export const YAW_RATE = 0.55;
export const YAW_DAMPING = 1.3;
export const YAW_STABILITY = 2.2;
export const ADVERSE_YAW = 0.08;
export const TORQUE_FACTOR = 0.02;
export const THROTTLE_RESPONSE = 0.6;
export const STALL_BUFFET = 0.6;

// --- Starting state ------------------------------------------------------
export const START_THROTTLE = 0.46;
export const ROTATE_SPEED = 38;
/** Airborne start: over the river, looking up the valley it leaves clear. */
export const AIR_START = {
  x: -640,
  z: 900,
  altitude: 300,
  heading: 0.12,
  speed: 80,
} as const;
/** Runway start: north threshold, facing the open southern valley. */
export const RUNWAY_START = { x: 0, z: 448, heading: Math.PI } as const;

// --- Ground contact: landing vs crashing ---------------------------------
/** Aircraft origin above the ground with the wheels down (model: 1.41 m). */
export const GROUND_CLEARANCE = 1.42;
export const GROUND_PROBE_HEIGHT = 4000;
export const RESPAWN_DELAY = 2.2;
export const LANDING_MAX_SINK = 6;
export const LANDING_MIN_UP = 0.88;
export const LANDING_MAX_SLOPE = 3;
export const ROLLING_FRICTION = 0.35;
/** Wheel brakes come on when the throttle target is below this. */
export const BRAKE_THROTTLE = 0.05;
export const BRAKE_DECEL = 5;
/** How fast tyres kill sideways motion (1/s). */
export const TIRE_GRIP = 6;
export const PROBE_NOSE = 4;
export const PROBE_WING = 5;

// --- Sky ------------------------------------------------------------------
/** Flat-bottom altitude of the cumulus deck (metres). */
export const CLOUD_BASE = 1500;
/** Spacing of candidate cloud positions (metres). */
export const CLOUD_CELL = 720;
/** Clouds fade out completely at this distance (metres). */
export const CLOUD_RANGE = 12500;

// --- Chase camera --------------------------------------------------------
export const CAMERA_DISTANCE = 17;
export const CAMERA_HEIGHT = 4.2;
export const CAMERA_LOOK_AHEAD = 10;
export const CAMERA_SMOOTH = 5;
export const CAMERA_MIN_GROUND = 1.6;
export const FOV_BASE = 62;
export const FOV_SPEED_KICK = 11;
export const FOV_SPEED_RANGE = 90;

// --- Palette -------------------------------------------------------------
export const COLORS = {
  skyHorizon: "#bfe0ff",
} as const;
