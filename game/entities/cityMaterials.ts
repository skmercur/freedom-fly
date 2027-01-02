import * as THREE from "three";
import { MeshStandardNodeMaterial, type Node } from "three/webgpu";
import {
  abs, attribute, clamp, float, Fn, fract, fwidth, If, int, length, max, mix, sin, normalGeometry, positionWorld, smoothstep,
  step, texture, time, uv, varying, vec2, vec3, vec4,
} from "three/tsl";
import { cloudShadow, nightFactor, rainWetness } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { Paint } from "@/game/systems/cityBuilder";

const STREET = 5;
const ROOF = 6;

function underClouds(mat: MeshStandardNodeMaterial): void {
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(positionWorld.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
}

/**
 * Fields, stands and arcades of structureBuilder.ts: `at` is in metres, lanes or
 * seats, whatever the paint counts in, and `half` the size of a field.
 */
const paintedSurface = Fn(([at, paint, tint, half, worn]: [Node<"vec2">, Node<"float">, Node<"vec3">, Node<"vec2">, Node<"float">]) => {
  const px = max(fwidth(at.x), fwidth(at.y)).toVar();
  const col = tint.toVar();
  /** A line `w` wide at distance `d`, fainter where it is thinner than a pixel. */
  const line = (d: Node<"float">, w: number) =>
    clamp(max(float(w), px).mul(0.5).sub(abs(d)).div(px).add(0.5), 0, 1).mul(clamp(float(w * 1.6).div(px), 0, 1));
  const a = abs(at).toVar();
  const edge = half.sub(0.6).toVar();
  const within = (x: Node<"float">, z: Node<"float">) => step(a.x, x).mul(step(a.y, z));
  const frame = max(line(a.x.sub(edge.x), 0.16).mul(step(a.y, edge.y)), line(a.y.sub(edge.y), 0.16).mul(step(a.x, edge.x)));

  If(paint.greaterThan(Paint.FOOTBALL - 0.5).and(paint.lessThan(Paint.FOOTBALL + 0.5)), () => {
    // Mown in stripes, worn in front of the goals.
    const mown = step(0.5, fract(at.x.div(11))).mul(0.16).add(0.92);
    const bare = smoothstep(9, 2, length(vec2(a.x.sub(edge.x.sub(4)), at.y)));
    col.assign(mix(col.mul(mown).mul(worn.mul(0.5).add(0.75)), vec3(0.3, 0.24, 0.14), bare.mul(0.45)));
    const box = (depth: number, wide: number) => max(
      line(a.x.sub(edge.x.sub(depth)), 0.16).mul(step(a.y, wide)),
      line(a.y.sub(wide), 0.16).mul(step(edge.x.sub(depth), a.x)).mul(step(a.x, edge.x)),
    );
    const marks = max(max(frame, max(line(at.x, 0.16).mul(step(a.y, edge.y)), line(length(at).sub(9.15), 0.16))), max(box(16.5, 20.2), box(5.5, 9.2)));
    col.assign(mix(col, vec3(0.85), marks.mul(0.85)));
  }).ElseIf(paint.greaterThan(Paint.COURT - 0.5).and(paint.lessThan(Paint.COURT + 0.5)), () => {
    col.assign(mix(col, col.mul(0.72), within(edge.x, edge.y).oneMinus()));
    col.assign(mix(col, vec3(0.85), max(frame, line(at.x, 0.1).mul(step(a.y, edge.y))).mul(0.85)));
  }).ElseIf(paint.greaterThan(Paint.TRACK - 0.5).and(paint.lessThan(Paint.TRACK + 0.5)), () => {
    col.assign(mix(col.mul(worn.mul(0.3).add(0.85)), vec3(0.85), line(abs(fract(at.x).sub(0.5)).sub(0.5), 0.06).mul(0.8)));
  }).ElseIf(paint.greaterThan(Paint.SEATS - 0.5).and(paint.lessThan(Paint.SEATS + 0.5)), () => {
    const row = mix(float(0.78), step(0.38, fract(at.y)).mul(0.5).add(0.5), smoothstep(0.9, 0.3, px));
    const aisle = smoothstep(0.06, 0.03, abs(fract(at.x).sub(0.5)));
    col.assign(mix(col.mul(row), vec3(0.45, 0.44, 0.42).mul(row), aisle));
  }).ElseIf(paint.greaterThan(Paint.ARCHES - 0.5).and(paint.lessThan(Paint.ARCHES + 0.5)), () => {
    // Openings with round tops, one storey of them every four metres.
    const u = fract(at.x).sub(0.5).mul(3.4);
    const v = fract(at.y.sub(1).div(4)).mul(4);
    const arch = length(vec2(u, max(v.sub(2.1), 0))).sub(0.85);
    const open = clamp(arch.negate().div(max(px.mul(1.5), 0.02)).add(0.5), 0, 1).mul(step(0.5, v)).mul(step(1, at.y));
    col.assign(mix(col, col.mul(vec3(0.16, 0.18, 0.21)), open.mul(0.9)));
  }).ElseIf(paint.greaterThan(Paint.WATER - 0.5), () => {
    const wave = sin(positionWorld.x.mul(2.1).add(time.mul(1.3))).add(sin(positionWorld.z.mul(2.7).sub(time.mul(1.1)))).mul(0.06);
    col.assign(col.mul(wave.add(1)));
  });
  return col;
});

/**
 * All buildings of the city. `uv` counts bays and floors; the first floor of a
 * wall shows the street-level sheet, and glass reflects the sky.
 */
export function createFacadeMaterial(sheet: THREE.DataArrayTexture): MeshStandardNodeMaterial {
  const info = varying(attribute<"vec4">("aInfo", "vec4")).mul(255);
  const tone = varying(attribute<"vec4">("aTint", "vec4"));
  const tint = tone.rgb;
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
  const paint = info.z;
  const painted = step(0.5, paint);
  const ground = paintedSurface(at, paint, tint, vec2(info.w, tone.a.mul(255)).div(2), noise.sample(wp.xz.div(37)).g);
  const wetRoof = mix(float(1), float(0.78), rainWetness.mul(wall.oneMinus()));
  mat.colorNode = vec4(mix(colour, ground, painted).mul(dirt).mul(wetRoof), 1);
  mat.aoNode = mix(street, float(1), painted);
  const baseRough = mix(
    mix(mix(float(0.88), float(0.95), step(ROOF - 0.5, info.x)), float(0.12), glass),
    mix(float(0.86), float(0.1), step(Paint.WATER - 0.5, paint)),
    painted,
  );
  mat.roughnessNode = mix(baseRough, baseRough.mul(0.5), rainWetness.mul(wall.oneMinus()));

  // Night-time lit building windows (restrained natural HDR luminance) and floodlit pitches.
  const nightOn = smoothstep(0.14, 0.8, nightFactor);
  const bldgSeed = fract(wp.x.mul(0.031).add(wp.z.mul(0.047)));
  const winHash = fract(pane.mul(7.13).add(bldgSeed.mul(3.71)));
  // Ground-floor shops stay lit more often than upper apartments.
  const isShop = step(at.y, 1.05).mul(wall);
  const litThreshold = mix(float(0.64), float(0.38), isShop);
  const windowLit = smoothstep(litThreshold, litThreshold.add(0.08), winHash)
    .mul(glass)
    .mul(painted.oneMinus());
  const winColor = mix(
    vec3(1.0, 0.66, 0.28),
    mix(vec3(1.0, 0.88, 0.66), vec3(0.76, 0.88, 1.0), smoothstep(0.78, 0.98, pane)),
    pane,
  );
  const isPitch = paint.greaterThan(Paint.FOOTBALL - 0.5).and(paint.lessThan(Paint.FOOTBALL + 0.5)).select(float(1), float(0));
  const pitchGlow = vec3(0.22, 0.3, 0.16).mul(isPitch).mul(0.32);
  mat.emissiveNode = winColor.mul(windowLit).mul(0.72).add(pitchGlow).mul(nightOn);
  underClouds(mat);
  return mat;
}

/** Landmarks, ships and palms: colour and baked occlusion in the vertices. */
export function createPaintedMaterial(roughness: number): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ metalness: 0, roughness });
  const noise = texture(noiseTexture());
  const wp = positionWorld;
  const grain = noise.sample(vec2(wp.x.add(wp.z).div(31), wp.y.div(47))).g.mul(0.16).add(0.92);
  const baseCol = max(attribute<"vec4">("color", "vec4").rgb, 0).mul(grain);
  mat.colorNode = vec4(baseCol.mul(mix(float(1), float(0.86), rainWetness)), 1);
  mat.roughnessNode = mix(float(roughness), float(roughness * 0.62), rainWetness);

  // Subtle, stately architectural uplighting on Algiers stone monuments & port ships
  // (never over-saturated or glowing neon red on hilltop landmarks).
  const nightOn = smoothstep(0.16, 0.82, nightFactor);
  const isStone = smoothstep(0.06, 0.0, baseCol.g.sub(baseCol.r.max(baseCol.b)));
  const monumentGlow = baseCol.mul(vec3(0.95, 0.72, 0.42)).mul(0.1).mul(isStone);
  mat.emissiveNode = monumentGlow.mul(nightOn);
  underClouds(mat);
  return mat;
}
