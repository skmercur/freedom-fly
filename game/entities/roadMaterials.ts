import * as THREE from "three";
import { MeshBasicNodeMaterial, type Node } from "three/webgpu";
import { abs, attribute, clamp, float, Fn, fract, length, max, min, mix, mod, round, smoothstep, step, varying, vec3, vec4, texture } from "three/tsl";
import { RoadStyle } from "@/game/systems/roadBuilder";

/** Metres of distance to the road edge that the texture can hold either way. */
export const EDGE_RANGE = 8;

/** What the ribbons of roadBuilder.ts carry, decoded. */
function ribbon() {
  const lane = varying(attribute<"vec4">("aLane", "vec4"));
  const kind = varying(attribute<"vec4">("aKind", "vec4")).mul(255);
  const look = varying(attribute<"vec4">("aLook", "vec4"));
  const half = kind.x.div(4);
  const across = lane.x;
  const cap = look.y;
  const reach = mix(abs(across), length(lane.xy), step(0.5, cap));
  return { across, along: lane.y, d0: lane.z, d1: lane.w, half, style: round(kind.y), lanes: round(kind.z), oneway: kind.w, tone: look.x, cap, walk: look.z, crossing: look.w, edge: half.sub(reach) };
}

/** Value of the edge channel in inland water: below that of any road's surroundings. */
export const WATER_EDGE = 0.12;
/** Alpha of the far ground's picture where there is water. */
export const WATER_ALPHA = 0.3;

const is = (style: Node<"float">, value: number) => step(abs(style.sub(value)), 0.5);

/**
 * Draws ribbons as data, several roads merging by maximum:
 * R distance to the edge, G paint, B surface tone, A pavement.
 */
export function createRoadMaterial(texel: Node<"float">): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  mat.fragmentNode = Fn(() => {
    const r = ribbon();
    /** Coverage of a stripe `w` metres wide whose middle is `d` metres away. */
    const stripe = (d: Node<"float">, w: number) => {
      // Lines thinner than a texel are drawn one texel wide and fainter instead.
      const wide = max(float(w), texel.mul(1.1)).toVar();
      return clamp(wide.mul(0.5).sub(d).div(texel.mul(1.7)).add(0.5), 0, 1).mul(clamp(float(w * 1.3).div(texel), 0, 1));
    };
    const dashed = (on: number, period: number) => step(mod(r.along, period), on);
    const end = min(r.d0, r.d1).toVar();
    const highway = is(r.style, RoadStyle.HIGHWAY);
    const street = is(r.style, RoadStyle.STREET);

    // Lanes: lines between them, and at the edges of the larger roads.
    const shoulder = mix(float(0.35), float(0.9), highway);
    const laneWidth = r.half.sub(shoulder).mul(2).div(r.lanes);
    const u = r.across.add(r.half).sub(shoulder).div(laneWidth).toVar();
    const k = clamp(round(u), 0, r.lanes).toVar();
    const off = abs(u.sub(k)).mul(laneWidth);
    const outer = max(step(k, 0.5), step(r.lanes.sub(0.5), k));
    const middle = step(abs(k.sub(r.lanes.div(2))), 0.25).mul(step(r.oneway, 0.5));
    const solid = max(outer, middle.mul(step(end, 30)));
    const line = mix(mix(dashed(3, 9), dashed(3, 12), highway), float(1), solid)
      .mul(mix(float(1), highway, outer));
    const clear = mix(float(0), float(5.6), r.crossing);
    const lanes = stripe(off, 0.28).mul(line).mul(step(clear, end)).mul(max(highway, street));

    // Zebra crossing and stop line where a street meets its equal.
    const bars = stripe(abs(fract(r.across.sub(0.25)).sub(0.5)), 0.5)
      .mul(step(0.5, end)).mul(step(end, 3.5)).mul(step(abs(r.across), r.half.sub(0.4)));
    const arriving = mix(step(r.across, 0), step(0, r.across), step(r.d1, r.d0));
    const stop = stripe(abs(end.sub(4.7)), 0.45).mul(step(abs(r.across), r.half.sub(0.4)))
      .mul(mix(arriving, step(r.d1, r.d0), step(0.5, r.oneway)));
    const crossing = max(bars, stop).mul(r.crossing).mul(street);

    // Runway: centreline, edges, threshold bars and aiming points.
    const a = abs(r.across);
    const runway = max(
      max(stripe(a, 0.9).mul(dashed(30, 50)).mul(step(45, end)), stripe(abs(a.sub(r.half.sub(1.2))), 0.9)),
      max(
        stripe(abs(fract(a.div(3.6)).sub(0.5)).mul(3.6), 1.8).mul(step(6, end)).mul(step(end, 36)).mul(step(1.8, a)).mul(step(a, r.half.sub(3))),
        stripe(abs(a.sub(9)), 6).mul(step(300, end)).mul(step(end, 345)),
      ),
    ).mul(is(r.style, RoadStyle.RUNWAY));
    const taxi = stripe(a, 0.3).mul(0.75).mul(is(r.style, RoadStyle.TAXIWAY));
    const rails = stripe(abs(a.sub(0.72)), 0.14).mul(0.55).mul(is(r.style, RoadStyle.RAIL));

    const paved = step(r.cap, 0.5);
    const paint = max(max(lanes, crossing), max(max(runway, taxi), rails)).mul(paved);
    const inside = clamp(r.edge.div(texel).add(0.5), 0, 1);
    // Tyres darken two tracks per lane.
    const tracks = smoothstep(0.35, 0, abs(abs(fract(u).sub(0.5)).mul(laneWidth).sub(0.85))).mul(max(highway, street)).mul(0.12);
    const wet = is(r.style, RoadStyle.WATER).toVar();
    return mix(vec4(
      r.edge.div(EDGE_RANGE * 2).add(0.5),
      paint,
      r.tone.mul(tracks.add(0.88)).mul(inside),
      r.walk.mul(clamp(r.edge.add(2.4).div(texel).add(0.5), 0, 1)),
    ), vec4(WATER_EDGE, 0, 0, 0), wet);
  })();
  return mat;
}

/** The same ribbons as plain colour, for the satellite picture of the far ground. */
export function createRoadOverlay(texel: Node<"float">): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  mat.fragmentNode = Fn(() => {
    const r = ribbon();
    const inside = clamp(r.edge.div(texel).add(0.5), 0, 1).mul(min(r.half.mul(2).div(texel).add(0.25), 1));
    const dirt = vec3(0.66, 0.58, 0.47);
    const asphalt = vec3(0.47, 0.465, 0.46);
    return vec4(mix(dirt, asphalt, step(0.3, r.tone)), inside.mul(mix(float(0.45), float(0.85), step(0.3, r.tone))).mul(is(r.style, RoadStyle.WATER).oneMinus()));
  })();
  return mat;
}

/** Inland water in the same picture, drawn before the roads: only its alpha counts. */
export function createWaterOverlay(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NoBlending });
  mat.fragmentNode = Fn(() => {
    is(ribbon().style, RoadStyle.WATER).lessThan(0.5).discard();
    return vec4(vec3(WATER_ALPHA * 0.2), WATER_ALPHA);
  })();
  return mat;
}

/** One satellite tile, brought back from display colours to those of the ground. */
export function createPictureMaterial(map: THREE.Texture): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  mat.fragmentNode = Fn(() => {
    const c = texture(map).rgb;
    const y = c.dot(vec3(0.3, 0.6, 0.1));
    return vec4(clamp(mix(vec3(y), c, 0.62).mul(vec3(1.1, 1.12, 1.16)).add(6 / 255), 0, 1), 1);
  })();
  return mat;
}
