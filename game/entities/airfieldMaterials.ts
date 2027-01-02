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
  time,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from "three/tsl";
import {
  aircraftBeamFactor,
  cloudOvercast,
  cloudShadow,
  nightFactor,
  rainIntensity,
  rainWetness,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { weatherQuality } from "@/game/systems/quality";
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
      .mul(mix(0.55, 1, ao))
      .mul(mix(float(1), float(0.82), rainWetness)),
    1,
  );
  mat.normalNode = normalMap(texture(normal, uv()), vec2(0.7));
  mat.roughnessNode = mix(surf.g, surf.g.mul(0.55), rainWetness);
  mat.metalnessNode = surf.b;
  mat.aoNode = ao;
  // Subtle warm hangar interior/apron glow at dusk & night.
  const towerWindow = smoothstep(HOME_BASE_ELEVATION + 2.2, HOME_BASE_ELEVATION + 6.5, positionWorld.y)
    .mul(step(surf.g, 0.35));
  mat.emissiveNode = vec3(1.0, 0.78, 0.45).mul(towerWindow).mul(smoothstep(0.15, 0.8, nightFactor)).mul(0.9);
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

  // Rain puddles across tarmac & apron: realistic wet asphalt sheen + raindrop ripples.
  const puddleFactor = float(weatherQuality().puddles ? 1 : 0);
  const puddleMask = smoothstep(0.56, 0.74, macro.r.mul(0.6).add(fine.g.mul(0.4)))
    .mul(rainWetness)
    .mul(puddleFactor);
  const wetDark = mix(float(1), mix(float(0.72), float(0.56), puddleMask), rainWetness);
  const surfaceCol = mix(base, paint, painted).mul(ao).mul(wetDark);
  mat.colorNode = vec4(surfaceCol, 1);
  const rippleUv = p.div(0.7).add(vec2(time.mul(0.8), time.mul(-1.05)));
  const rippleBump = texture(noiseTexture(), rippleUv).rg.sub(0.5).mul(0.14).mul(rainIntensity).mul(puddleMask);
  const baseNorm = texture(asphaltNormal, p.div(7));
  mat.normalNode = normalMap(
    vec4(baseNorm.r.add(rippleBump.x), baseNorm.g.add(rippleBump.y), baseNorm.b, 1),
    vec2(mix(isConcrete.mul(-0.5).add(0.8), float(0.24), puddleMask)),
  );
  const dryRough = mix(float(0.93), float(0.72), painted.max(rubber));
  mat.roughnessNode = mix(dryRough, mix(float(0.32), float(0.12), puddleMask), rainWetness);
  mat.aoNode = ao;

  // Runway edge, centerline, PAPI glidepath, threshold, and crisp sequenced approach lights.
  const rwyLightsOn = clamp(
    smoothstep(0.08, 0.65, nightFactor).add(cloudOvercast.mul(0.45)),
    0,
    1,
  );
  const alongRwy = step(p.y.abs(), 252);
  const edgeX = p.x.abs().sub(11.8).abs();
  const edgeZ = fract(p.y.div(32).add(0.5)).sub(0.5).abs().mul(32);
  const edgeDist = edgeX.mul(edgeX).add(edgeZ.mul(edgeZ)).sqrt();
  const edgeBulb = smoothstep(0.65, 0.14, edgeDist).mul(alongRwy);
  const edgeWetHalo = smoothstep(3.2, 0.35, edgeDist).mul(alongRwy).mul(rainWetness.mul(0.22).add(0.06));
  // Last 70 m of the strip switch edge lamps to amber caution, like real ICAO runways.
  const endZone = smoothstep(175, 195, p.y.abs());
  const edgeCol = mix(vec3(1.0, 0.94, 0.78), vec3(1.0, 0.68, 0.18), endZone);
  // Threshold green bar lights at both ends.
  const threshZ = p.y.abs().sub(248).abs();
  const threshX = fract(p.x.div(3.2).add(0.5)).sub(0.5).abs().mul(3.2);
  const threshDist = threshX.mul(threshX).add(threshZ.mul(threshZ)).sqrt();
  const threshBulb = smoothstep(0.58, 0.12, threshDist).mul(step(p.x.abs(), 11));
  const threshHalo = smoothstep(2.4, 0.3, threshDist).mul(step(p.x.abs(), 11)).mul(rainWetness.mul(0.22).add(0.06));
  const threshCol = vec3(0.18, 1.0, 0.42);
  // Centerline guide lights every 32 m.
  const centerBulb = smoothstep(0.45, 0.1, p.x.mul(p.x).add(edgeZ.mul(edgeZ)).sqrt()).mul(alongRwy);
  // PAPI (Precision Approach Path Indicator) 4-lamp bar left of touchdown zone (2 white, 2 red).
  const papiZ = p.y.sub(195).abs();
  const papiX = p.x.sub(-17.5);
  const papiCell = fract(papiX.div(2.2).add(0.5)).sub(0.5).abs().mul(2.2);
  const papiBulb = smoothstep(0.55, 0.12, papiCell.mul(papiCell).add(papiZ.mul(papiZ)).sqrt())
    .mul(step(papiX.abs(), 4.5));
  const papiCol = mix(vec3(1.0, 0.96, 0.88), vec3(1.0, 0.16, 0.1), step(0, papiX));
  // Crisp sequenced lead-in flasher ("rabbit") along runway 36 approach centerline.
  const rabbitIdx = floor(fract(time.mul(2.2)).mul(4));
  const rabbitY = float(268).sub(rabbitIdx.mul(6.5));
  const rabbitDist = p.x.mul(p.x).add(p.y.sub(rabbitY).mul(p.y.sub(rabbitY))).sqrt();
  const rabbitBulb = smoothstep(0.55, 0.1, rabbitDist);

  // Aircraft landing light beam reflecting off the wet runway deck.
  const beam = aircraftBeamFactor(positionWorld);
  const landingGlow = surfaceCol
    .add(vec3(0.08, 0.08, 0.08).mul(rainWetness))
    .mul(vec3(1.0, 0.93, 0.78))
    .mul(beam)
    .mul(2.6);

  mat.emissiveNode = edgeCol
    .mul(edgeBulb.mul(2.6).add(edgeWetHalo))
    .add(threshCol.mul(threshBulb.mul(3.0).add(threshHalo)))
    .add(vec3(0.95, 0.95, 0.88).mul(centerBulb.mul(1.1)))
    .add(papiCol.mul(papiBulb.mul(3.2)))
    .add(vec3(1.0, 0.98, 0.95).mul(rabbitBulb.mul(3.8)))
    .mul(rwyLightsOn)
    .add(landingGlow);

  mat.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(cloudShadow(positionWorld.xz)),
  ) as unknown as typeof mat.receivedShadowNode;
  return mat;
}
