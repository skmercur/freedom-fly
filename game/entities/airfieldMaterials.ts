import * as THREE from "three";
import { MeshStandardNodeMaterial, type Node } from "three/webgpu";
import {
  clamp,
  float,
  floor,
  Fn,
  fract,
  hash,
  mix,
  normalMap,
  positionWorld,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from "three/tsl";
import { cloudShadow } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { HOME_BASE_ELEVATION, RUNWAY_X, RUNWAY_Z } from "@/lib/constants";

/** Every building shares this one trim sheet; vertex colour holds the baked AO. */
export function createBuildingMaterial(
  albedo: THREE.Texture,
  normal: THREE.Texture,
  orm: THREE.Texture,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial();
  const ao = vertexColor().r;
  const surf = texture(orm, uv());
  // Dirt creeps up the walls from the ground.
  const grime = smoothstep(HOME_BASE_ELEVATION + 1.6, HOME_BASE_ELEVATION, positionWorld.y).mul(
    texture(noiseTexture(), positionWorld.xz.add(positionWorld.y).div(7)).r,
  );
  mat.colorNode = vec4(
    texture(albedo, uv())
      .rgb.mul(mix(vec3(1), vec3(0.5, 0.44, 0.36), grime.mul(0.8)))
      .mul(mix(0.55, 1, ao)),
    1,
  );
  mat.normalNode = normalMap(texture(normal, uv()), vec2(0.7));
  mat.roughnessNode = surf.g;
  mat.metalnessNode = surf.b;
  mat.aoNode = ao;
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(positionWorld.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}

/**
 * Runway, taxiways and apron. Markings are cut into the mesh, so paint is
 * coplanar with the tarmac and never z-fights. Vertex colour carries
 * r = paint, g = yellow paint, b = 0.5 if concrete, plus baked AO in 0..0.49.
 */
export function createTarmacMaterial(
  asphalt: THREE.Texture,
  asphaltNormal: THREE.Texture,
  concrete: THREE.Texture,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ metalness: 0 });
  const code = vertexColor();
  const isConcrete = step(0.498, code.b);
  const ao = clamp(fract(code.b.mul(2)).div(0.96), 0, 1);
  // World metres: local positions are quantised to the model's unit range.
  const p = positionWorld.xz.sub(vec2(RUNWAY_X, RUNWAY_Z)).toVar();
  const macro = texture(noiseTexture(), p.div(61));
  const fine = texture(noiseTexture(), p.div(5.3));

  const grain = texture(asphalt, p.div(7)).rgb;
  // Aggregate polished dark where tyres touch down, paler at the shoulders.
  const onRunway = step(p.x.abs(), 12);
  const touchdown = smoothstep(120, 200, p.y.abs()).mul(
    smoothstep(262, 225, p.y.abs()),
  );
  const tracks = smoothstep(2.6, 0.6, p.x.abs().sub(2.6).abs());
  const streaks = texture(noiseTexture(), vec2(p.x.div(3.1), p.y.div(160))).g;
  const rubber = onRunway.mul(touchdown).mul(tracks).mul(streaks.mul(0.9).add(0.25));
  const tar = grain
    .dot(vec3(0.33))
    .mul(vec3(1.02, 1.0, 0.97))
    .mul(macro.r.mul(0.5).add(0.72))
    .mul(rubber.mul(0.62).oneMinus());

  // Cast slabs every 6 m, each a slightly different pour.
  const cell = fract(p.div(6)).sub(0.5).abs();
  const joint = smoothstep(0.483, 0.493, cell.x.max(cell.y));
  const pour = hash(floor(p.x.div(6)).add(floor(p.y.div(6)).mul(57)).add(500));
  const slab = texture(concrete, p.div(4.1))
    .rgb.dot(vec3(0.33))
    .mul(vec3(1.55, 1.5, 1.4))
    .mul(macro.g.mul(0.25).add(0.8))
    .mul(pour.mul(0.16).add(0.9))
    .mul(joint.mul(0.55).oneMinus());

  const base = mix(tar, slab, isConcrete);
  const wear = smoothstep(0.3, 0.52, fine.r.mul(0.6).add(grain.r.mul(0.9)));
  const paint = mix(vec3(0.66, 0.66, 0.63), vec3(0.6, 0.38, 0.03), code.g);
  const painted = code.r
    .mul(wear.mul(0.35).add(0.62))
    .mul(rubber.mul(0.6).oneMinus());

  mat.colorNode = vec4(mix(base, paint, painted).mul(ao), 1);
  mat.normalNode = normalMap(
    texture(asphaltNormal, p.div(7)),
    vec2(isConcrete.mul(-0.5).add(0.8)),
  );
  mat.roughnessNode = mix(float(0.93), float(0.72), painted.max(rubber));
  mat.aoNode = ao;
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(positionWorld.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}
