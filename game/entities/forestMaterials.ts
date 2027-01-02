import * as THREE from "three";
import {
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  PhysicalLightingModel,
  type LightingModelDirectInput,
  type Node,
} from "three/webgpu";
import {
  attribute,
  BRDF_Lambert,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  diffuseColor,
  dot,
  float,
  floor,
  Fn,
  fract,
  hash,
  mix,
  normalize,
  normalView,
  normalWorldGeometry,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  time,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from "three/tsl";
import {
  bakedShadowWeight,
  cloudShadow,
  groundWind,
  sunColor,
  sunDirection,
  sunIntensity,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { TREE_HEIGHTS as HEIGHTS } from "@/game/systems/obstacles";
import { ALGIERS_Z, SUN_INTENSITY } from "@/lib/constants";
import { quality } from "@/game/systems/quality";

const Q = quality();

/**
 * Sunlight on foliage: wrapped diffuse only. Three fixes f90 at 1 for direct
 * specular whatever `specularIntensity` says, which bleaches crowns seen at a
 * grazing angle, and needles scatter light around the terminator anyway.
 */
class FoliageLightingModel extends PhysicalLightingModel {
  direct({ lightDirection, lightColor, reflectedLight }: LightingModelDirectInput) {
    const wrapped = normalView
      .dot(lightDirection as Node<"vec3">)
      .add(WRAP)
      .div(1 + WRAP)
      .clamp();
    const lambert = BRDF_Lambert({
      diffuseColor: diffuseColor.rgb,
    }) as unknown as Node<"vec3">;
    const diffuse = lambert.mul(wrapped).mul(lightColor as Node<"vec3">);
    (reflectedLight.directDiffuse as typeof diffuseColor.rgb).addAssign(diffuse);
  }
}

class FoliageMaterial extends MeshPhysicalNodeMaterial {
  setupLightingModel() {
    return new FoliageLightingModel();
  }
}

const WRAP = 0.25;
const FOLIAGE_SPECULAR = 0.02;
/** Sunlight that filters through needles instead of stopping at the first. */
const LEAK = 0.45;
const AZIMUTHS = 4;
const SPECIES = 3;
/** Atlas rows are rendered at these view elevations (degrees). */
const ROW_SPLIT_LOW = Math.sin((16 * Math.PI) / 180);
const ROW_SPLIT_HIGH = Math.sin((50 * Math.PI) / 180);

/** Unpack `code` from `buildScatterCell`: species, scale, baked sunlight. */
function decode(code: Node<"float">) {
  const species = floor(code.div(1000)).toVar();
  const rest = code.sub(species.mul(1000)).toVar();
  return {
    species,
    scale: floor(rest).div(100),
    sun: clamp(fract(rest).div(0.99), 0, 1),
  };
}

/** Per-tree colour variation: some trees yellower, some bluer, some darker. */
const treeTint = Fn(([seed]: [Node<"float">]) =>
  mix(vec3(0.72, 0.78, 0.82), vec3(1.3, 1.1, 0.86), hash(seed)).mul(
    hash(seed.add(17)).mul(0.45).add(0.72),
  ),
);

/** Pines and olives of the coast are darker and greyer than valley trees. */
const climate = Fn(([z]: [Node<"float">]) =>
  mix(vec3(0.66, 0.54, 0.74), vec3(1), smoothstep(ALGIERS_Z + 7200, ALGIERS_Z + 9800, z)),
);

/** Light leaking through needles toward a viewer looking into the sun. */
function translucency(albedo: Node<"vec3">, lit: Node<"float">) {
  const view = normalize(positionWorld.sub(cameraPosition));
  const through = pow(clamp(dot(view, sunDirection), 0, 1), 4);
  return albedo
    .mul(vec3(1.5, 1.7, 0.6))
    .mul(sunColor)
    .mul(sunIntensity.div(SUN_INTENSITY))
    .mul(through)
    .mul(lit)
    .mul(0.45);
}

/**
 * Billboard impostors for every distant tree, expanded in the vertex shader from
 * one vec4 per tree. Picks the atlas tile by view azimuth and elevation and is
 * lit per pixel from the atlas normals, so it matches the meshes it replaces.
 */
export function createImpostorMaterial(
  albedoTex: THREE.Texture,
  normalTex: THREE.Texture,
): MeshPhysicalNodeMaterial {
  const inst = attribute<"vec4">("aTree", "vec4");
  const { species, scale, sun } = decode(inst.w);
  const seed = floor(inst.x.mul(7.13).add(inst.z.mul(3.71)).abs());

  const height = species
    .lessThan(0.5)
    .select(
      float(HEIGHTS[0]),
      species.lessThan(1.5).select(float(HEIGHTS[1]), float(HEIGHTS[2])),
    )
    .mul(scale);
  const centre = inst.xyz.add(vec3(0, height.mul(0.5), 0));
  const toCam = cameraPosition.sub(centre).toVar();
  const dist = toCam.length();
  const dir = toCam.div(dist).toVar();

  // Camera-facing frame that stays upright.
  const right = normalize(cross(vec3(0, 1, 0), dir).add(vec3(1e-5, 0, 0))).toVar();
  const up = cross(dir, right).toVar();

  // Shrink away at the far limit rather than popping.
  const fade = smoothstep(
    Q.trees.far,
    mix(float(Q.trees.full), float(Q.trees.far * 0.9), hash(seed.add(5))),
    dist,
  );
  // Survivors widen with distance so a thinned forest keeps its cover.
  const widen = mix(1, 1.5, smoothstep(1100, Q.trees.far, dist));
  const size = height.mul(1.06).mul(fade);
  const corner = positionGeometry.xy;
  const world = centre
    .add(right.mul(corner.x.mul(size).mul(widen)))
    .add(up.mul(corner.y.mul(size)));

  const yaw = floor(hash(seed.add(3)).mul(AZIMUTHS));
  const column = species.mul(AZIMUTHS).add(yaw);
  const row = dir.y
    .greaterThan(ROW_SPLIT_HIGH)
    .select(float(0), dir.y.greaterThan(ROW_SPLIT_LOW).select(float(1), float(2)));
  const atlasUv = varying(
    vec2(
      column.add(uv().x).div(AZIMUTHS * SPECIES),
      row.add(uv().y).div(3),
    ),
  );

  const vRight = varying(right);
  const vUp = varying(up);
  const vDir = varying(dir);
  const vSun = varying(sun);
  const vTint = varying(treeTint(seed).mul(climate(inst.z)));

  const sample = texture(albedoTex, atlasUv);
  const n = texture(normalTex, atlasUv).rgb.mul(2).sub(1);
  const albedo = sample.rgb.mul(vTint);

  const mat = new FoliageMaterial({
    metalness: 0,
    roughness: 0.95,
    specularIntensity: FOLIAGE_SPECULAR,
  });
  mat.positionNode = world;
  mat.colorNode = vec4(albedo, sample.a);
  // Mips average thin crowns below the cutoff; relax it with distance.
  mat.alphaTestNode = mix(0.42, 0.16, smoothstep(250, 2200, varying(dist)));
  const worldN = normalize(
    vRight.mul(n.x).add(vUp.mul(n.y)).add(vDir.mul(n.z.max(0.05))),
  );
  mat.normalNode = normalize(worldN.transformDirection(cameraViewMatrix));
  // Crown bases sit in the shade of their neighbours.
  const crown = varying(uv().y);
  const aoN = mix(0.35, 1, smoothstep(0.0, 0.65, crown));
  mat.aoNode = aoN;
  const bakedSun = mix(float(1), vSun, bakedShadowWeight);
  const lit = bakedSun.mul(cloudShadow(positionWorld.xz)).mul(mix(0.55, 1, aoN));
  mat.emissiveNode = translucency(albedo, lit);
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(1 - LEAK).add(LEAK).mul(lit),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}

/** Near trees: alpha-cut foliage cards with baked occlusion and wind sway. */
export function createFoliageMaterial(
  albedoTex: THREE.Texture,
  normalTex: THREE.Texture,
): MeshPhysicalNodeMaterial {
  const info = attribute<"vec2">("aInfo", "vec2"); // seed, sun
  const seed = info.x;
  const sample = texture(albedoTex, uv());
  const ao = vertexColor().r;
  const vTint = varying(treeTint(seed));
  // The atlas stores foliage at 3x for 8-bit precision. Bark is not tinted.
  const isBark = uv().x.greaterThan(0.505).and(uv().y.greaterThan(0.505));
  const albedo = sample.rgb
    .div(3)
    .mul(isBark.select(vec3(1), vTint.mul(climate(positionWorld.z))));

  const mat = new FoliageMaterial({
    metalness: 0,
    roughness: 0.9,
    specularIntensity: FOLIAGE_SPECULAR,
    side: THREE.DoubleSide,
  });
  const bend = pow(positionGeometry.y.div(20).max(0), 2);
  const reach = positionGeometry.xz.length().mul(0.02);
  // Crowns lean downwind and rock around that lean; stronger wind, more of both.
  const speed = groundWind.length();
  const phase = time.mul(1.3).add(seed);
  const rock = sin(phase).mul(0.7).add(sin(phase.mul(2.7)).mul(0.3));
  const along = groundWind.mul(rock.mul(0.035).add(0.045));
  const across = cos(phase.mul(0.8)).mul(speed.mul(0.014).add(0.03));
  const flutter = sin(time.mul(3.1).add(positionGeometry.y.mul(2)).add(seed)).mul(
    speed.mul(0.13).add(0.4),
  );
  mat.positionNode = positionLocal.add(
    vec3(
      bend.mul(along.x.add(across)),
      reach.mul(flutter),
      bend.mul(along.y.sub(across)),
    ),
  );
  mat.colorNode = vec4(albedo.mul(mix(0.55, 1, ao)), sample.a);
  mat.alphaTestNode = float(0.38);
  // Needles pass skylight on, so crowns never go fully dark inside.
  mat.aoNode = mix(0.45, 1, ao);
  // Crown-shaped vertex normals, not flipped on back faces.
  const detail = texture(normalTex, uv()).rgb.mul(2).sub(1);
  const wn = normalize(
    normalWorldGeometry.add(vec3(detail.x, 0, detail.y.negate()).mul(0.45)),
  );
  mat.normalNode = normalize(wn.transformDirection(cameraViewMatrix));
  const bakedSun = mix(float(1), varying(info.y), bakedShadowWeight);
  const lit = bakedSun.mul(cloudShadow(positionWorld.xz)).mul(mix(0.45, 1, ao));
  mat.emissiveNode = translucency(albedo, lit).mul(isBark.select(0, 1));
  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(1 - LEAK).add(LEAK).mul(lit),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}

/** Boulders textured by world projection from the terrain's rock layer. */
export function createRockMaterial(
  albedoStrip: THREE.Texture,
  normalStrip: THREE.Texture,
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ metalness: 0, roughness: 0.9 });
  const ao = vertexColor().r;
  const p = positionWorld;
  const w0 = pow(normalWorldGeometry.abs(), vec3(4));
  const w = w0.div(w0.x.add(w0.y).add(w0.z));
  const at = (t: THREE.Texture, s: number) =>
    texture(t, p.zy.div(s))
      .mul(w.x)
      .add(texture(t, p.xz.div(s)).mul(w.y))
      .add(texture(t, p.xy.div(s)).mul(w.z));
  const moss = smoothstep(
    0.55,
    0.85,
    normalWorldGeometry.y.mul(0.7).add(texture(noiseTexture(), p.xz.div(9)).r.mul(0.45)),
  ).mul(0.55);
  const stone = at(albedoStrip, 4.5).rgb.mul(1.05);
  mat.colorNode = vec4(
    mix(stone, vec3(0.07, 0.085, 0.03), moss).mul(mix(0.6, 1, ao)),
    1,
  );
  const d = at(normalStrip, 4.5).rg.mul(2).sub(1);
  const wn = normalize(normalWorldGeometry.add(vec3(d.x, d.y, d.x.negate()).mul(0.7)));
  mat.normalNode = normalize(wn.transformDirection(cameraViewMatrix));
  mat.aoNode = ao;
  return mat;
}
