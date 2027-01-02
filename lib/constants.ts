/**
 * Central tuning table for the flight simulator.
 *
 * Everything that shapes how the aircraft flies, renders, culls, and generates
 * terrain lives here so the whole feel of the sim can be balanced in one file.
 * World units are treated as "roughly metres".
 */

// --- Models & Textures (served from /public) ------------------------------
/** Prefix public asset URLs with `.` when building for itch.io's subfolder CDN. */
export const assetUrl = (path: string): string =>
  process.env.NEXT_PUBLIC_ITCH_BUILD === "1" ? `.${path}` : path;

/** Player aircraft (Blender multi-LOD + PIVOT_Propeller, nose along -Z). */
// Models are cached as immutable for a year: raise `v` whenever the file changes.
export const AIRCRAFT_MODEL_URL = assetUrl("/models/cessna.glb?v=3");
/** The same aircraft torn into parts (scripts/blender/wreck.py). */
export const WRECK_MODEL_URL = assetUrl("/models/wreck.glb?v=2");
/** Home airfield complex (Blender trim-sheeted multi-LOD, strip along Z). */
export const RUNWAY_MODEL_URL = assetUrl("/models/airfield.glb");
export const AIRFIELD_ALBEDO_URL = assetUrl("/textures/airfield_albedo.webp");
export const AIRFIELD_NORMAL_URL = assetUrl("/textures/airfield_normal.webp");
export const AIRFIELD_ORM_URL = assetUrl("/textures/airfield_orm.webp");
export const ASPHALT_ALBEDO_URL = assetUrl("/textures/asphalt_albedo.webp");
export const ASPHALT_NORMAL_URL = assetUrl("/textures/asphalt_normal.webp");
export const CONCRETE_ALBEDO_URL = assetUrl("/textures/concrete_albedo.webp");
/** Conifer/broadleaf trees and boulders (Blender, multi-LOD, baked AO). */
export const TREES_MODEL_URL = assetUrl("/models/trees.glb");
export const ROCKS_MODEL_URL = assetUrl("/models/rocks.glb");
/** Foliage card atlas: spruce branch, leaf clump, bark (alpha = cut-out). */
export const FOLIAGE_ALBEDO_URL = assetUrl("/textures/foliage_albedo.webp");
export const FOLIAGE_NORMAL_URL = assetUrl("/textures/foliage_normal.webp");
/** Tree impostor atlas: 4 azimuths x 3 species across, 3 elevations down. */
export const TREE_IMPOSTOR_ALBEDO_URL = assetUrl("/textures/tree_impostor_albedo.webp");
export const TREE_IMPOSTOR_NORMAL_URL = assetUrl("/textures/tree_impostor_normal.webp");
/** Six-way-lit Cycles cloud sprites: RGB = lit from right/left/top, A = density. */
export const CLOUD_LIGHT_A_URL = assetUrl("/textures/cloud_light_a.webp");
/** RGB = lit from bottom/front/back. */
export const CLOUD_LIGHT_B_URL = assetUrl("/textures/cloud_light_b.webp");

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
/** Root tiles kept around the camera (radius in root-tile units). */
export const TERRAIN_ROOT_RADIUS = 3;

// --- Algiers ------------------------------------------------------------------
/**
 * Where 36.765° N, 3.075° E lies in the world. North is -Z, so the city is a
 * five-minute flight up the valley, and the river runs into its bay.
 */
export const ALGIERS_X = -4000;
export const ALGIERS_Z = -20000;
/** Flights that start here are released over the bay, facing the old town. */
export const ALGIERS_START = {
  x: ALGIERS_X + 3300,
  z: ALGIERS_Z - 2700,
  altitude: 330,
  heading: 1.72,
  speed: 72,
} as const;
/** Flights over a real town start beside it, those from an airport on its runway. */
export const TOWN_START = {
  /** Metres east and south of the town centre, and above the highest ground ahead. */
  east: 900,
  south: 2400,
  altitude: 300,
  speed: 72,
  /** Metres in from the runway end. */
  runwayOffset: 60,
} as const;
/** The city is loaded once the camera is this close to its centre (metres). */
export const CITY_LOAD_DISTANCE = 17000;
export const CITY_DATA_URL = assetUrl("/data/algiers.bin?v=1");
export const CITY_MODEL_URL = assetUrl("/models/algiers.glb?v=1");

// --- Forest & rocks -----------------------------------------------------------
/** Scatter cell edge (metres). */
export const SCENERY_CELL_SIZE = 320;
/** Candidate tree spacing inside a cell (metres). */
export const TREE_SPACING = 9.4;

/** Terrain must rise this far above a sightline to count as an occluder (m). */
export const OCCLUSION_MARGIN = 45;
/** Minimum distance before occlusion culling is evaluated. */
export const OCCLUSION_MIN_DIST = 450;

// --- Graphics profiles -------------------------------------------------------
interface GraphicsProfile {
  /** Most device pixels per CSS pixel, and the least as a share of that. */
  maxDpr: number;
  minScale: number;
  antialias: boolean;
  /** Terrain layer strips: 6 stacked square tiles of this size. */
  terrainTexture: { size: number; albedo: string; normal: string; anisotropy: number };
  /** Blend three rock scales and two ground scales instead of one of each. */
  terrainDetail: boolean;
  /** A tile splits while the camera is closer than this many tile lengths. */
  terrainSplit: number;
  /** Built tiles kept in memory before the least recently used are recycled. */
  terrainCache: number;
  /** Threads that build terrain. */
  maxWorkers: number;
  /** Trees are meshes up to lod0 and lod1, then impostors: all of them up to
   *  `full`, thinning out to `far` (metres). */
  trees: { lod0: number; lod1: number; full: number; far: number; maxImpostors: number };
  /** Rock mesh LOD and cut-off distances (metres). */
  rocks: { lod0: number; lod1: number; far: number };
  /** Clouds fade out completely at this distance (metres). */
  cloudRange: number;
  city: {
    /** Suffix of the texture files, and the facade tile size (pixels). */
    textures: "" | "_half";
    facadeSize: number;
    /** Every wall and roof edge up to `near`, plain boxes up to `mid`, then
     *  only the large buildings; the ground texture shows the rest (metres). */
    near: number;
    mid: number;
    far: number;
  };
  /** Live map: `reach` is how far streets and buildings are loaded (metres);
   *  the others are the sizes of its ground textures (pixels). */
  map: { reach: number; roads: number; ground: number; pictureZoom: number };
  /** Tier of `WATER_QUALITY`: reflections, refraction, waves and ripples. */
  water: "low" | "medium" | "high";
  /** Aircraft lights shine on their surroundings. */
  lamps: boolean;
  shadows: {
    aircraftMap: number;
    /** 0 leaves the near map out; the far map then covers its ground. */
    nearMap: number;
    /** Half-width of the near map and how far ahead it is centred (metres). */
    nearExtent: number;
    nearAhead: number;
    farMap: number;
    farExtent: number;
    farAhead: number;
    /** Frames between redraws of the far map. */
    farInterval: number;
  };
}

/** `light` is for phones and tablets; quality.ts picks one per page load. */
export const QUALITY: Record<"full" | "light", GraphicsProfile> = {
  full: {
    maxDpr: 2,
    minScale: 1,
    antialias: true,
    terrainTexture: {
      size: 1024,
      albedo: assetUrl("/textures/terrain_albedo.webp"),
      normal: assetUrl("/textures/terrain_normal_rough.webp"),
      anisotropy: 8,
    },
    terrainDetail: true,
    terrainSplit: 1.5,
    terrainCache: 420,
    maxWorkers: 5,
    trees: { lod0: 110, lod1: 260, full: 1700, far: 3900, maxImpostors: 120_000 },
    rocks: { lod0: 160, lod1: 480, far: 1300 },
    cloudRange: 12500,
    city: { textures: "", facadeSize: 512, near: 1250, mid: 5000, far: 13000 },
    map: { reach: 6000, roads: 2048, ground: 2048, pictureZoom: 14 },
    water: "high",
    lamps: true,
    shadows: {
      aircraftMap: 1024,
      nearMap: 2048,
      nearExtent: 140,
      nearAhead: 85,
      farMap: 2048,
      farExtent: 720,
      farAhead: 430,
      farInterval: 5,
    },
  },
  light: {
    maxDpr: 1.5,
    minScale: 0.5,
    antialias: false,
    terrainTexture: {
      size: 512,
      albedo: assetUrl("/textures/terrain_albedo_512.webp"),
      normal: assetUrl("/textures/terrain_normal_rough_512.webp"),
      anisotropy: 2,
    },
    terrainDetail: false,
    terrainSplit: 0.9,
    terrainCache: 220,
    maxWorkers: 2,
    trees: { lod0: 40, lod1: 130, full: 900, far: 2400, maxImpostors: 36_000 },
    rocks: { lod0: 60, lod1: 240, far: 700 },
    cloudRange: 9500,
    city: { textures: "_half", facadeSize: 256, near: 650, mid: 2400, far: 7000 },
    map: { reach: 2600, roads: 1024, ground: 1024, pictureZoom: 13 },
    water: "low",
    lamps: false,
    shadows: {
      aircraftMap: 512,
      nearMap: 0,
      nearExtent: 90,
      nearAhead: 55,
      farMap: 1024,
      farExtent: 300,
      farAhead: 190,
      farInterval: 6,
    },
  },
};

// --- Weather & Atmosphere Quality Tiers (LOW / MEDIUM / HIGH / ULTRA) ------
export interface WeatherQualityProfile {
  /** Near-field high-detail 3D rain streaks around the camera & aircraft. */
  nearDrops: number;
  /** Mid-field volumetric rain streaks bridging near rain into haze. */
  midDrops: number;
  /** Distant slanted volumetric rain curtains/squall shafts. */
  rainSheets: number;
  /** Ground, runway & water rain impact splash particles. */
  splashes: number;
  /** Dynamic airflow windshield/lens water droplets & rivulets. */
  windshield: boolean;
  /** Dual-layer volumetric landing-light beams with rain scattering. */
  volumetricBeams: boolean;
  /** Wet tarmac puddles & animated raindrop ripple normals. */
  puddles: boolean;
  /** Max lightning bolt branching segments per strike. */
  lightningSegments: number;
  /** Secondary intra-cloud lightning arcs alongside main bolts. */
  cloudArcs: boolean;
}

export const WEATHER_QUALITY: Record<"low" | "medium" | "high" | "ultra", WeatherQualityProfile> = {
  low: {
    nearDrops: 650,
    midDrops: 450,
    rainSheets: 8,
    splashes: 0,
    windshield: false,
    volumetricBeams: false,
    puddles: false,
    lightningSegments: 36,
    cloudArcs: false,
  },
  medium: {
    nearDrops: 1800,
    midDrops: 1600,
    rainSheets: 20,
    splashes: 140,
    windshield: true,
    volumetricBeams: true,
    puddles: true,
    lightningSegments: 64,
    cloudArcs: false,
  },
  high: {
    nearDrops: 3800,
    midDrops: 3200,
    rainSheets: 36,
    splashes: 320,
    windshield: true,
    volumetricBeams: true,
    puddles: true,
    lightningSegments: 96,
    cloudArcs: true,
  },
  ultra: {
    nearDrops: 6200,
    midDrops: 5400,
    rainSheets: 54,
    splashes: 520,
    windshield: true,
    volumetricBeams: true,
    puddles: true,
    lightningSegments: 128,
    cloudArcs: true,
  },
};

// --- Water ---------------------------------------------------------------
/** The aircraft's own air stirs the water below this height (metres). */
export const DOWNWASH_HEIGHT = 9;

// --- Place names over the landscape --------------------------------------
export const LABELS = {
  /** Labels shown at once, on large and on small screens. */
  most: 14,
  mostSmall: 6,
  /** The label points this high above the ground or roof (metres). */
  above: 6,
  /** Kept free for the instruments (pixels). */
  margin: { top: 60, bottom: 130, cornerWidth: 190, cornerHeight: 190 },
  marginSmall: { top: 24, bottom: 90, cornerWidth: 130, cornerHeight: 170 },
} as const;

// --- Propeller -----------------------------------------------------------
/** Prop rpm at idle throttle. */
export const PROP_RPM_IDLE = 650;
/** Prop rpm at full throttle (Cessna 210 redline is ~2700). */
export const PROP_RPM_MAX = 2700;
/** How quickly the engine spools toward its target rpm (per second). */
export const PROP_RPM_SPOOL = 1.4;
/** Airspeed at which the wind is at full loudness (m/s). */
export const WIND_NOISE_SPEED = 95;
/** Exposure of the imaginary camera that smears the blades (seconds). */
export const PROP_SHUTTER = 1 / 120;
/**
 * Largest visible turn per frame (radians). Three blades repeat every 120°, so
 * a true step near or past 60° would look frozen or backwards on screen.
 */
export const PROP_MAX_STEP = 0.6;
/** Smear angles (radians) between which solid blades give way to the blur. */
export const PROP_BLUR_START = 0.06;
export const PROP_BLUR_FULL = 0.35;
/** Opacity of the blades themselves once the blur has taken over. */
export const PROP_GHOST = 0.3;
/** Blur opacity relative to true blade coverage, which is only ~8%. */
export const PROP_BLUR_GAIN = 2;

// --- Physics Fixed Timestep ----------------------------------------------
/** Fixed Rapier physics timestep (60 Hz) for frame-rate independent simulation. */
export const PHYSICS_FIXED_DT = 1 / 60;
/** Cap substeps per rendered frame to prevent spiral-of-death stalls. */
export const PHYSICS_MAX_SUBSTEPS = 4;

// --- Flight physics ------------------------------------------------------
/** Gravitational acceleration (units/s²). */
export const GRAVITY = 9.8;
/** Gross weight used with the JSBSim Cessna 182 data (kg). */
export const AIRCRAFT_MASS = 1406;
/** Sea-level air density (kg/m³). */
export const AIR_DENSITY = 1.225;
/**
 * Engine power relative to the 182's 230 hp. 2.05 is about the 450 hp turbine
 * conversions of the Cessna 210: enough to out-climb these mountains.
 */
export const ENGINE_POWER_SCALE = 2.05;
/** Atmospheric scale height: air density falls off as e^(-alt / H). */
export const AIR_DENSITY_H = 8500;

// --- Wind ------------------------------------------------------------------
/**
 * Selectable weather. `speed` is the mean wind 20 ft up and `gust` the largest
 * discrete gust (m/s); `severity` picks the MIL-F-8785C turbulence curve aloft.
 */
export const WIND_LEVELS = {
  calm: { speed: 0, gust: 0, severity: 0 },
  light: { speed: 3, gust: 1.5, severity: 1 },
  moderate: { speed: 6.5, gust: 4, severity: 3 },
  strong: { speed: 11, gust: 7, severity: 4 },
} as const;
/** Reference height (20 ft) and surface roughness of the wind profile (m). */
export const WIND_REFERENCE_HEIGHT = 6.1;
export const WIND_ROUGHNESS = 0.046;
/** Surface wind that holds the windsock straight out (m/s, about 15 kt). */
export const WINDSOCK_FULL = 7.7;

// --- Airframe stress -------------------------------------------------------
export const G_LIMIT_POS = 4.4;
export const G_LIMIT_NEG = -1.8;
export const STRESS_RATE = 0.5;
export const STRESS_RECOVER = 0.35;

// --- Flaps & gear ----------------------------------------------------------
export const FLAP_NOTCH_DEG = [0, 10, 20, 30] as const;
export const FLAP_SPEED = 0.35;
export const FLAP_MAX_SPEED = 62;
export const FLAP_OVERSPEED_STRESS = 0.25;
/** Drag of the extended gear; the JSBSim data includes it in CD0. */
export const GEAR_CD = 0.006;

// --- Ground effect --------------------------------------------------------
/** Height of the wing above the aircraft origin (m). */
export const WING_HEIGHT = 0.95;
/** Share of induced drag the ground cancels at touchdown. */
export const GROUND_EFFECT_DRAG = 0.45;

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
export const ALPHA_FULL_UP = 20;
export const ALPHA_FULL_DOWN = -5;
/** Flight assist: AoA, load, bank and attitude it will not exceed. */
export const ASSIST_ALPHA = 12;
export const ASSIST_G = 3.6;
export const ASSIST_BANK = 1.05;
export const ASSIST_PITCH = 0.6;
/** Roll rate limit with assist (rad/s). */
export const ASSIST_ROLL_RATE = 1.35;
export const ROLL_RESPONSE = 5;
/** Yaw damper: multiplies the airframe's own damping, which lets it waggle. */
export const YAW_DAMPER = 3;
export const TORQUE_FACTOR = 0.02;
export const THROTTLE_RESPONSE = 0.6;
export const STALL_BUFFET = 0.6;

// --- Control tower -------------------------------------------------------
/** Runway length and half width that count as the airfield (metres). */
export const ATC_AIRFIELD_LENGTH = 560;
export const ATC_AIRFIELD_WIDTH = 45;
/** Beyond this distance the tower loses the aircraft (metres). */
export const ATC_AIRSPACE = 15000;
/** Arrivals turn back towards the runway this far south of it (metres). */
export const ATC_FINAL_FIX = 2600;
/** How far down the river an arrival is pointed (metres). */
export const ATC_RIVER_LEAD = 1100;
/** Gear still up this close to the threshold earns a warning (metres). */
export const ATC_GEAR_CHECK = 1300;
/** Seconds between two steering corrections. */
export const ATC_VECTOR_EVERY = 11;
/** Too high, fast (m/s) or far to the side this close in: go around. */
export const ATC_GO_AROUND = { distance: 350, height: 110, speed: 68, side: 55 } as const;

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
/** Time to watch the wreck before a new aircraft appears (seconds). */
export const RESPAWN_DELAY = 9;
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

// --- Crash breakup ---------------------------------------------------------
/** Half the flight step: fast pieces need finer contact than the flight model. */
export const WRECK_FIXED_DT = 1 / 120;
export const WRECK_MAX_SUBSTEPS = 6;
export const WRECK_FRICTION = 0.62;
export const WRECK_RESTITUTION = 0.12;
/** Collision ground laid out around the wreck (metres). */
export const WRECK_PATCH_SIZE = 288;
export const WRECK_PATCH_CELL = 4;
/** Speed change that crushes a part completely (m/s). */
export const WRECK_CRUMPLE_SPEED = 30;
/** Impact speed at which the fuel is certain to catch fire (m/s). */
export const WRECK_BURN_ENERGY = 62;
export const WRECK_CAMERA_DISTANCE = 20;
export const WRECK_CAMERA_HEIGHT = 6.5;
/** Extra camera height when trees hide the wreck (metres). */
export const WRECK_CAMERA_LIFT = 21;

// --- Sky ------------------------------------------------------------------
/** Flat-bottom altitude of the cumulus deck (metres). */
export const CLOUD_BASE = 1500;
/** Spacing of candidate cloud positions (metres). */
export const CLOUD_CELL = 720;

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
