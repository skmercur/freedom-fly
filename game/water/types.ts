import type * as THREE from "three";
import type { Node } from "three/webgpu";

export type WaterPreset =
  | "tropical-ocean" | "deep-ocean" | "lake" | "river" | "swimming-pool" | "shallow-water" | "stormy-sea";
export type WaterResolution = "low" | "medium" | "high" | "ultra";
export type WaterDebugMode =
  | "off" | "normals" | "displacement" | "fresnel" | "reflection" | "refraction" | "depth-buffer" | "foam" | "water-depth";

type Rgb = readonly [number, number, number];

/** Everything that can change while the water runs. Metres, seconds, 1/metre. */
export interface WaterParams {
  /** Height of the largest waves above the mean level, at the reference wind (8 m/s). */
  amplitude: number;
  /** Longest wave. The others are shorter, down to about a tenth of it. */
  wavelength: number;
  /** 0 round sine waves .. 1 sharp crests about to break. */
  steepness: number;
  /** Time scale of the waves; 1 is deep water under real gravity. */
  speed: number;
  /** Angle between the outermost waves and the wind (radians). */
  spread: number;
  /** How much of the amplitude follows the wind, 0..1. */
  windResponse: number;
  /** Root-mean-square slope of the ripples from the normal layers. */
  ripple: number;
  /** Slope of the finest layer, visible close up. */
  micro: number;
  /** Width of the unresolved highlights, as in any PBR material. */
  roughness: number;
  /** Beer-Lambert absorption per metre of red, green and blue. */
  absorption: Rgb;
  /** Colour of light scattered back by the water itself. */
  scatter: Rgb;
  /** Bending of what is seen through the surface (1 = about that of water). */
  refraction: number;
  /** Water looks at least this deep; for surfaces without a real bed. */
  minDepth: number;
  /** Foam on breaking crests and along the shore, 0..1. */
  crestFoam: number;
  shoreFoam: number;
  /** Depth at which shore foam ends. */
  shoreDepth: number;
  /** Speed of the current; ripples and foam drift with it. */
  flow: readonly [number, number];
  /** Brightness of the light pattern on the bed. */
  caustics: number;
}

export interface WaterRipple {
  position: THREE.Vector3;
  /** Height of the disturbance in metres; negative pushes the surface down. */
  strength: number;
  radius: number;
  /** Foam left behind, 0..1. */
  foam?: number;
}

export interface WaterWake {
  /** The stern on the waterline. */
  position: THREE.Vector3;
  /** Direction of travel in radians from -Z, turning left. */
  heading: number;
  speed: number;
  width: number;
  length: number;
}

export interface WaterWind {
  direction: THREE.Vector2;
  /** Metres per second. */
  speed: number;
}

/** What the water reflects and is lit by. All values are linear radiance. */
export interface WaterSky {
  /** Light from a direction, seen from a place, blurred as `roughness` (0..1) asks. */
  radiance(direction: Node<"vec3">, from: Node<"vec3">, roughness: Node<"float">): Node<"vec3">;
  /** Unit vector toward the sun or the moon. */
  sunDirection: Node<"vec3">;
  /** Its light on a surface that faces it, shadows of clouds included. */
  sunLight(): Node<"vec3">;
}

/** Cost settings, fixed when a material is built. */
export interface WaterQuality {
  waves: number;
  reflection: "environment" | "screen" | "planar";
  /** Samples along a screen-space reflection. */
  steps: number;
  /** See through the surface; otherwise blend by depth. */
  refraction: boolean;
  /** Width of the interaction texture (pixels), 0 for none. */
  interaction: number;
  /** Size of the planar reflection as a share of the screen. */
  reflectionScale: number;
  /** Rings and spokes of the sheet that follows the camera. */
  rings: number;
  spokes: number;
  /** The finest ripples and the pattern of rain. */
  detail: boolean;
}

export interface WaterSurfaceOptions {
  preset?: WaterPreset;
  /** Overrides on top of the preset. */
  params?: Partial<WaterParams>;
  /** Width in metres of a square sheet, or the radius of one that follows the camera. */
  size?: number;
  follow?: boolean;
  resolution?: WaterResolution;
  /** Ready-made geometry in place of a sheet. `aSpacing`, the distance between its
   *  vertices, decides which waves it can carry; without it there are none. */
  geometry?: THREE.BufferGeometry;
  position?: THREE.Vector3;
  /** At least this much water lies below a place (world x and z). */
  depth?: (at: Node<"vec2">) => Node<"float">;
  /** 0 hides the surface, 1 shows it. */
  coverage?: (at: Node<"vec2">) => Node<"float">;
  /** 0 calms the waves, for instance along a shore. Runs per vertex. */
  exposure?: (at: Node<"vec2">) => Node<"float">;
  /** Coordinates in metres that ripples and foam move along, such as a river's course. */
  course?: Node<"vec2">;
  /** Moves the vertices before the waves do, for surfaces that lie on rough ground. */
  lift?: Node<"vec3">;
  /** Extra light filter, such as the shadows of clouds. */
  shadow?: (light: Node<"float">) => Node<"float">;
}
