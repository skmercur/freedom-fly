import * as THREE from "three";
import { MeshStandardNodeMaterial, type Node } from "three/webgpu";
import {
  attribute, clamp, float, Fn, fract, int, max, mix, normalGeometry, positionWorld, smoothstep,
  step, texture, uv, varying, vec2, vec3, vec4,
} from "three/tsl";
import { cloudShadow } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";

const STREET = 5;
const ROOF = 6;

function underClouds(mat: MeshStandardNodeMaterial): void {
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(positionWorld.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
}

/**
 * All buildings of the city. `uv` counts bays and floors; the first floor of a
 * wall shows the street-level sheet, and glass reflects the sky.
 */
export function createFacadeMaterial(sheet: THREE.DataArrayTexture): MeshStandardNodeMaterial {
  const info = varying(attribute<"vec4">("aInfo", "vec4")).mul(255);
  const tint = varying(attribute<"vec4">("aTint", "vec4")).rgb;
  const wall = varying(float(1).sub(step(0.2, normalGeometry.y)));
  const layer = int(info.x.add(0.5));
  const at = uv();
  const noise = texture(noiseTexture());

  const sample = Fn(() => {
    const upper = texture(sheet, vec2(at.x, at.y.negate()).div(4)).depth(layer);
    const street = texture(
      sheet,
      vec2(at.x, info.y.add(clamp(at.y, 0.01, 0.99)).negate()).div(4),
    ).depth(int(STREET));
    const low = step(at.y, 1).mul(wall).mul(step(info.y, 200));
    return mix(upper, street, low);
  })().toVar();

  const mat = new MeshStandardNodeMaterial({ metalness: 0 });
  // The sheet keeps glass in the lower half of its alpha range: a canvas would
  // lose the colour of fully transparent pixels.
  const glass = clamp(float(1).sub(sample.a).mul(2), 0, 1).mul(wall);
  const wp = positionWorld;
  // Rain streaks and dust: walls darken toward the street and under the eaves.
  const dirt = noise.sample(vec2(wp.x.add(wp.z).div(23), wp.y.div(90))).r.mul(0.22).add(0.88);
  const street = mix(float(1), smoothstep(-0.3, 3.2, at.y).mul(0.42).add(0.58), wall);
  // Some panes have their curtains drawn.
  const pane = fract(at.x.floor().mul(0.731).add(at.y.floor().mul(0.377)).add(info.x.mul(0.1)));
  const colour = sample.rgb.mul(mix(tint, vec3(1), glass)).mul(mix(float(1), pane.mul(1.5).add(0.5), glass));
  mat.colorNode = vec4(colour.mul(dirt), 1);
  mat.aoNode = street;
  mat.roughnessNode = mix(mix(float(0.88), float(0.95), step(ROOF - 0.5, info.x)), float(0.12), glass);
  underClouds(mat);
  return mat;
}

/** Landmarks, ships and palms: colour and baked occlusion in the vertices. */
export function createPaintedMaterial(roughness: number): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ metalness: 0, roughness });
  const noise = texture(noiseTexture());
  const wp = positionWorld;
  const grain = noise.sample(vec2(wp.x.add(wp.z).div(31), wp.y.div(47))).g.mul(0.16).add(0.92);
  mat.colorNode = vec4(max(attribute<"vec4">("color", "vec4").rgb, 0).mul(grain), 1);
  underClouds(mat);
  return mat;
}
