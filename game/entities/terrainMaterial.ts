import * as THREE from "three";
import { MeshStandardNodeMaterial, type Node } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  float,
  Fn,
  int,
  max,
  mix,
  normalLocal,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  If,
  smoothstep,
  step,
  struct,
  uniform,
  texture,
  time,
  varying,
  vec2,
  vec3,
  vec4,
  modelWorldMatrix,
} from "three/tsl";
import {
  aircraftBeamFactor,
  bakedShadowWeight,
  cloudShadow,
  groundWind,
  nightFactor,
  rainIntensity,
  rainWetness,
} from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { lakeReflection } from "@/game/effects/waterLight";
import { quality, weatherQuality } from "@/game/systems/quality";
import { groundRect } from "@/game/systems/algiers";
import { cityAlbedo, cityMask, cityShown } from "@/game/entities/cityGround";
import {
  algiersShown, everywhere, groundFar, groundNear, groundShown, roadsFar, roadsNear, roadsShown, type GroundClip,
} from "@/game/entities/groundClip";
import { EDGE_RANGE, WATER_ALPHA, WATER_EDGE } from "@/game/entities/roadMaterials";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";

const Q = quality();
const WQ = weatherQuality();
/** Tiles split when closer than this many times their size. */
export const terrainSplit = uniform(Q.terrainSplit);

/** Layer order inside the stacked terrain texture strips. */
const LAYER = { grass: 0, forest: 1, rock: 2, gravel: 3, dry: 4, snow: 5 } as const;
const LAYERS = 6;
const TILE = Q.terrainTexture.size;

/** Mean linear colour of each source photo, divided out so layers can be graded. */
const MEAN: Record<keyof typeof LAYER, [number, number, number]> = {
  grass: [0.078, 0.074, 0.0123],
  forest: [0.0685, 0.058, 0.0232],
  rock: [0.292, 0.258, 0.227],
  gravel: [0.205, 0.175, 0.144],
  dry: [0.171, 0.12, 0.0168],
  snow: [0.347, 0.386, 0.424],
};

/** Target linear albedo per layer. */
const GRADE: Record<keyof typeof LAYER, [number, number, number]> = {
  grass: [0.1, 0.122, 0.034],
  forest: [0.03, 0.035, 0.015],
  rock: [0.215, 0.208, 0.2],
  gravel: [0.34, 0.325, 0.295],
  dry: [0.205, 0.175, 0.078],
  snow: [0.8, 0.85, 0.92],
};

const Surface = struct({ col: "vec3", nrm: "vec3", rough: "float", glow: "vec3" });
interface SurfaceNode {
  get(name: "col" | "nrm" | "glow"): Node<"vec3">;
  get(name: "rough"): Node<"float">;
}

/** Slice a vertically stacked strip image into an array texture. */
export function stripToArrayTexture(
  image: CanvasImageSource,
  srgb: boolean,
  anisotropy: number,
  tile: number = TILE,
  layers: number = LAYERS,
): THREE.DataArrayTexture {
  const canvas = document.createElement("canvas");
  canvas.width = tile;
  canvas.height = tile * layers;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, tile, tile * layers).data;
  const tex = new THREE.DataArrayTexture(
    new Uint8Array(pixels.buffer),
    tile,
    tile,
    layers,
  );
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Six-layer photoscanned terrain material.
 *
 * Vertex stage geomorphs each tile toward its parent LOD. Fragment stage picks
 * layers from baked biome masks plus the per-pixel slope, projects rock from the
 * sides so cliffs never stretch, and mixes two texture scales to break tiling.
 * Sun visibility baked by the worker joins the shadow term, so mountains shade
 * their valleys at any distance.
 */
export function createTerrainMaterial(
  albedoArr: THREE.DataArrayTexture,
  normalArr: THREE.DataArrayTexture,
): MeshStandardNodeMaterial {
  const morph = attribute<"vec4">("aMorph", "vec4");
  const mask = varying(attribute<"vec4">("aMask", "vec4"));
  const bake = varying(attribute<"vec4">("aBake", "vec4"));

  // This tile's parent takes over at SPLIT * parentSize; finish morphing there.
  const world0 = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const range = morph.w.mul(terrainSplit.mul(2));
  const t = clamp(
    world0.distance(cameraPosition).div(range).sub(0.72).div(0.25),
    0,
    1,
  ).toVar();
  const parentN = vec3(
    morph.x,
    max(float(1).sub(morph.x.mul(morph.x)).sub(morph.y.mul(morph.y)), 0.0001).sqrt(),
    morph.y,
  );
  const vNormal = varying(mix(normalLocal, parentN, t));

  const noise = texture(noiseTexture());
  const wp = positionWorld;
  const dist = wp.distance(cameraPosition);

  const albedo = (layer: keyof typeof LAYER, uv: Node<"vec2">) => {
    const d = texture(albedoArr, uv)
      .depth(int(LAYER[layer]))
      .rgb.div(vec3(...MEAN[layer]));
    // Keep the photo's light/dark detail but only a third of its hue swings,
    // which the normalisation would otherwise exaggerate.
    const luma = d.dot(vec3(0.4, 0.5, 0.1));
    return mix(vec3(luma), d, 0.35).mul(vec3(...GRADE[layer]));
  };
  /** xy = tangent-space slope, z = roughness. */
  const detail = (layer: keyof typeof LAYER, uv: Node<"vec2">) => {
    const s = texture(normalArr, uv).depth(int(LAYER[layer]));
    return vec3(s.rg.mul(2).sub(1), s.b);
  };

  // Algiers: satellite colours and the street map, faded out at the edges.
  const cityUv = wp.xz
    .sub(vec2(ALGIERS_X + groundRect.x, ALGIERS_Z + groundRect.z))
    .div(vec2(groundRect.w, groundRect.h));
  const cityEdge = cityUv.min(cityUv.oneMinus()).mul(vec2(groundRect.w, groundRect.h));
  const cityT = smoothstep(0, 420, cityEdge.x.min(cityEdge.y)).mul(cityShown).mul(algiersShown);
  /** 1 well inside a ground texture, 0 at its edge. */
  const within = (clip: GroundClip) => {
    const d = clip.uv(wp.xz).sub(0.5).abs();
    return smoothstep(0.5, 0.44, max(d.x, d.y));
  };

  const surface = Fn(() => {
    const N = normalize(vNormal).toVar();
    const xz = wp.xz;
    const macro = noise.sample(xz.div(1900)).toVar();
    const meso = noise.sample(xz.div(210)).toVar();
    const micro = noise.sample(xz.div(31)).toVar();
    const near = smoothstep(900, 120, dist).toVar();

    // --- Ground layers, projected from above -----------------------------
    const gUv = xz.div(46);
    const grassA = albedo("grass", gUv);
    const grass = (
      Q.terrainDetail
        ? mix(albedo("grass", xz.yx.div(173).add(0.37)), grassA, near.mul(0.5).add(0.25))
        : grassA
    ).toVar();
    const dryA = albedo("dry", xz.div(17));
    const dry = Q.terrainDetail
      ? mix(albedo("dry", xz.yx.div(97).add(0.61)), dryA, near.mul(0.6).add(0.15))
      : dryA;
    const dryT = smoothstep(
      0.3,
      0.75,
      mask.w.add(meso.r.sub(0.5).mul(0.55)).add(macro.g.sub(0.5).mul(0.35)),
    );
    const turf = mix(grass, dry, dryT).mul(
      mix(vec3(0.66, 0.78, 0.68), vec3(1.34, 1.16, 1.0), macro.r.mul(0.6).add(meso.g.mul(0.4))),
    );
    const turfD = mix(detail("grass", gUv), detail("dry", xz.div(17)), dryT);

    const forestD = detail("forest", xz.div(13));
    const understory = albedo("forest", xz.div(13));
    // Past the last impostors the ground itself has to read as a canopy.
    const canopyBump = noise.sample(xz.div(290)).b;
    const canopy = mix(
      vec3(0.014, 0.024, 0.009),
      vec3(0.05, 0.072, 0.024),
      canopyBump.mul(meso.g.mul(0.5).add(0.6)),
    );
    const farT = smoothstep(Q.trees.full, Q.trees.far, dist);
    const forest = mix(understory, canopy, farT.mul(0.9).add(0.1));
    const forestT = smoothstep(
      0.25,
      0.6,
      mask.x.add(micro.r.sub(0.5).mul(0.3)),
    ).toVar();

    const gravelD = detail("gravel", xz.div(5.5));
    const gravelA = albedo("gravel", xz.div(5.5));
    const gravel = (
      Q.terrainDetail ? mix(albedo("gravel", xz.div(37)), gravelA, near) : gravelA
    ).mul(meso.r.mul(0.35).add(0.82));
    const gravelT = smoothstep(
      0.35,
      0.62,
      mask.z.add(micro.g.sub(0.5).mul(0.45)),
    ).toVar();

    const col = mix(turf, forest, forestT).toVar();
    const det = mix(turfD, forestD, forestT).toVar();
    col.assign(mix(col, gravel, gravelT));
    det.assign(mix(det, gravelD, gravelT));
    // Wet stones darken at the waterline.
    col.mulAssign(smoothstep(73.2, 76.2, wp.y.add(micro.r)).mul(0.55).add(0.45));

    const nrm = normalize(
      N.add(vec3(det.x, 0, det.y.negate()).mul(0.75)),
    ).toVar();

    // --- Rock, projected from both sides -----------------------------------
    const slopeN = N.y.add(meso.g.sub(0.5).mul(0.2)).add(micro.r.sub(0.5).mul(0.12));
    const rockT = smoothstep(0.79, 0.67, slopeN.add(mask.x.mul(0.05))).toVar();
    const side = pow(N.xz.abs(), vec2(3)).toVar();
    side.divAssign(side.x.add(side.y).add(0.0001));
    const uvX = vec2(wp.z, wp.y.negate());
    const uvZ = vec2(wp.x, wp.y.negate());
    const rockAt = (s: number) =>
      albedo("rock", uvX.div(s))
        .mul(side.x)
        .add(albedo("rock", uvZ.div(s)).mul(side.y));
    const rock = (
      Q.terrainDetail
        ? rockAt(150)
            .mul(rockAt(680).div(0.255))
            .mul(mix(vec3(1), rockAt(23).div(0.255), near.mul(0.7).add(0.3)))
        : rockAt(150)
    ).toVar();
    // Sediment bands and mineral staining.
    const strata = noise.sample(
      vec2(wp.y.div(260).add(macro.r.mul(0.5)), macro.g.mul(0.3)),
    ).r;
    rock.mulAssign(mix(vec3(0.72, 0.7, 0.7), vec3(1.22, 1.14, 1.02), strata));
    const bx = detail("rock", uvX.div(150));
    const bz = detail("rock", uvZ.div(150));
    // Crag-scale relief keeps far faces broken up where the mesh is coarse.
    const rx = Q.terrainDetail ? detail("rock", uvX.div(23)) : bx;
    const rz = Q.terrainDetail ? detail("rock", uvZ.div(23)) : bz;
    const cx = Q.terrainDetail ? detail("rock", uvX.div(680)) : bx;
    const cz = Q.terrainDetail ? detail("rock", uvZ.div(680)) : bz;
    const sx = rx.xy.mul(0.6).add(bx.xy).add(cx.xy.mul(1.1));
    const sz = rz.xy.mul(0.6).add(bz.xy).add(cz.xy.mul(1.1));
    const rockN = normalize(
      N.add(vec3(0, sx.y, sx.x).mul(side.x))
        .add(vec3(sz.x, sz.y, 0).mul(side.y)),
    );
    col.assign(mix(col, rock, rockT));
    nrm.assign(normalize(mix(nrm, rockN, rockT)));
    det.z.assign(mix(det.z, rx.z, rockT));

    // --- Snow settles on whatever is flat enough ------------------------------
    const snowT = smoothstep(
      0.42,
      0.62,
      mask.y
        .add(micro.r.sub(0.5).mul(0.35))
        .sub(smoothstep(0.82, 0.55, nrm.y).mul(0.55)),
    ).toVar();
    const snow = albedo("snow", xz.div(21));
    col.assign(mix(col, mix(snow, vec3(...GRADE.snow), 0.7), snowT));
    nrm.assign(normalize(mix(nrm, N, snowT.mul(0.75))));
    det.z.assign(mix(det.z, 0.55, snowT));

    // --- Algiers -------------------------------------------------------------
    // Skipped as a whole in the home valley, which phones notice.
    const glow = vec3(0).toVar();
    If(cityShown.mul(algiersShown).add(groundShown).add(roadsShown).greaterThan(0), () => {
      // Elsewhere in Algeria both come from the live map.
      const wide = vec4(0).toVar();
      const close = vec4(0).toVar();
      If(groundShown.greaterThan(0), () => {
        wide.assign(groundFar.sample(xz));
        close.assign(groundNear.sample(xz));
      });
      const live = mix(wide.rgb, close.rgb.div(max(close.a, 0.01)), close.a.mul(within(groundNear)));
      const liveT = max(wide.a.mul(within(groundFar)), close.a.mul(within(groundNear))).mul(groundShown).toVar();
      const photo = mix(pow(live, vec3(2.2)), cityAlbedo.sample(cityUv).rgb, cityT).mul(0.58).toVar();
      const street = mix(vec4(0, 1, 1, 1), cityMask.sample(cityUv), cityT).toVar();
      const planted = smoothstep(0.004, 0.03, photo.g.sub(photo.r.mul(0.98)));
      const grit = gravelA.g.div(0.325).mul(0.55).add(0.45);
      const leaf = grassA.g.div(0.122);
      const ground = photo.mul(mix(float(1), mix(grit, leaf, planted), near.mul(0.85).add(0.1))).toVar();
      // Where the picture shows water, the ground is a quay or a rocky shore.
      const wet = smoothstep(0, 0.012, photo.b.sub(photo.r)).mul(smoothstep(88, 80, wp.y));
      ground.assign(mix(ground, vec3(0.2, 0.19, 0.17).mul(grit).mul(meso.r.mul(0.6).add(0.7)), wet));
      // Dark ground is scrub: the picture is too coarse to show its green.
      const scrub = smoothstep(0.075, 0.03, photo.g).mul(wet.oneMinus()).mul(0.7);
      ground.assign(mix(ground, grass.mul(0.72), scrub));
      ground.assign(mix(ground, forest.mul(1.3), forestT.mul(0.85)));
      // Far streets of Algiers, from its baked map.
      const edge = street.r.mul(255).sub(128).div(7.9).toVar();
      const roadsIn = within(roadsFar).mul(roadsShown).mul(max(everywhere, step(0.5, cityT))).toVar();
      const crisp = smoothstep(2600, 900, dist).mul(roadsIn.oneMinus());
      const kerb = smoothstep(-2.5, -2.1, edge).mul(crisp);
      const lane = smoothstep(-0.55, 0.45, edge).mul(crisp);
      ground.assign(mix(ground, vec3(0.36, 0.345, 0.32).mul(grit), kerb.mul(0.75)));
      ground.assign(mix(ground, vec3(0.088, 0.088, 0.092).mul(micro.g.mul(0.5).add(0.75)), lane));
      const built = max(cityT, liveT).mul(rockT.mul(mix(float(0.6), float(0.35), everywhere)).oneMinus()).toVar();
      col.assign(mix(col, ground, built));

      // --- Streets, drawn by LiveMap ---------------------------------------------
      const road = vec4(0).toVar();
      If(roadsShown.greaterThan(0), () => {
        road.assign(mix(roadsFar.sample(xz), roadsNear.sample(xz), within(roadsNear)));
      });
      const inset = road.r.sub(0.5).mul(EDGE_RANGE * 2);
      const surfaceT = smoothstep(0.3, 0.7, road.b.div(0.14)).mul(smoothstep(-0.5, 0.15, inset)).mul(roadsIn).toVar();
      // Worn asphalt: patches, oil and dust, and a fine grain up close.
      const grain = mix(float(1), noise.sample(xz.div(2.3)).g.mul(0.5).add(0.75), smoothstep(160, 20, dist));
      const wear = micro.g.mul(0.34).add(noise.sample(xz.div(9.7)).r.mul(0.3)).add(0.68).mul(grain);
      const asphalt = mix(vec3(0.2, 0.192, 0.18), vec3(0.062, 0.063, 0.067), smoothstep(0.3, 0.95, road.b)).mul(wear);
      const dirt = vec3(0.34, 0.265, 0.18).mul(grit).mul(wear);
      const paving = vec3(0.33, 0.315, 0.29).mul(grit.mul(0.5).add(0.5));
      // A pale kerbstone, and the gutter's shadow beside it.
      const gutter = smoothstep(0.9, 0.1, inset).mul(road.a).mul(0.35).oneMinus();
      const kerbstone = smoothstep(-0.5, -0.3, inset).mul(smoothstep(0.1, -0.1, inset)).mul(road.a);
      col.assign(mix(col, mix(paving, vec3(0.46, 0.45, 0.43), kerbstone.mul(0.7)), road.a.mul(roadsIn).mul(0.85)));
      const paved = smoothstep(0.24, 0.32, road.b);
      col.assign(mix(col, mix(dirt, asphalt.mul(gutter), paved), surfaceT));
      col.assign(mix(col, vec3(0.6, 0.6, 0.58).mul(wear.mul(0.35).add(0.68)), road.g.mul(surfaceT).mul(0.9)));
      nrm.assign(normalize(mix(nrm, N, surfaceT)));
      det.z.assign(mix(det.z, mix(float(0.95), float(0.78), paved), surfaceT));
      col.mulAssign(mix(float(1), street.g.mul(0.75).add(0.25), cityT));
      nrm.assign(normalize(mix(nrm, N, built.mul(0.75))));
      det.z.assign(mix(det.z, 0.88, built));

      // --- Lakes and rivers, part of the same ground textures ----------------------
      const wetNear = smoothstep(WATER_EDGE * 0.35, WATER_EDGE * 0.65, road.r).mul(smoothstep(WATER_EDGE * 1.6, WATER_EDGE * 1.25, road.r));
      const wetFar = smoothstep(WATER_ALPHA * 0.3, WATER_ALPHA * 0.7, close.a).mul(smoothstep(0.75, 0.5, close.a)).mul(within(groundNear)).mul(groundShown);
      const lakeT = mix(wetFar, wetNear, roadsIn).toVar();

      // Physically plausible wet tarmac & shallow rain puddles (no mirror-chrome artifacts).
      const puddleFactor = float(WQ.puddles ? 1 : 0);
      const puddleNoise = noise.sample(xz.div(19)).r.mul(0.65).add(noise.sample(xz.div(6.2)).g.mul(0.35));
      const puddle = smoothstep(0.58, 0.76, puddleNoise)
        .mul(rainWetness)
        .mul(surfaceT)
        .mul(paved)
        .mul(smoothstep(0.96, 0.995, N.y))
        .mul(puddleFactor);
      col.mulAssign(mix(float(1), float(0.72), rainWetness.mul(surfaceT)));
      det.z.assign(
        mix(det.z, mix(float(0.34), float(0.14), puddle), rainWetness.mul(surfaceT).mul(paved)),
      );
      const dropRip = noise
        .sample(xz.div(0.7).add(vec2(time.mul(0.85), time.mul(-1.05))))
        .rg.sub(0.5)
        .mul(0.05)
        .mul(rainIntensity)
        .mul(puddle);
      nrm.assign(normalize(nrm.add(vec3(dropRip.x, 0, dropRip.y))));

      // --- Realistic Night Streetlights & Wet Road Reflections across Algeria ---
      const nightOn = smoothstep(0.14, 0.8, nightFactor).toVar();
      If(nightOn.greaterThan(0.005), () => {
        // Irregularly spaced warm sodium/LED streetlamps strictly along urban curbs
        // (`road.a` marks urban sidewalks; rural/desert roads stay dark).
        const cellCoord = xz.div(34);
        const cellId = cellCoord.floor();
        const jitter = noise.sample(cellId.div(19)).rg.sub(0.5).mul(0.45);
        const lampDist = cellCoord.fract().sub(0.5).sub(jitter).length();
        const lampPool = smoothstep(0.42, 0.04, lampDist);
        const lampBulb = smoothstep(0.09, 0.015, lampDist);

        // Concentrate pools along road edges/sidewalks so asphalt center stays dark and legible.
        const curbBand = smoothstep(5.5, 0.6, inset.abs()).mul(smoothstep(-2.4, -0.2, inset));
        const urbanStreet = roadsIn.mul(paved).mul(smoothstep(0.15, 0.55, road.a));
        const wetFresnel = pow(
          clamp(cameraPosition.sub(wp).normalize().y, 0, 1).oneMinus(),
          3,
        ).mul(rainWetness);
        // Wet asphalt stretches subtle warm streetlight reflections toward the camera.
        const roadPool = urbanStreet
          .mul(curbBand)
          .mul(lampPool.mul(0.16).add(lampBulb.mul(0.38)))
          .mul(wetFresnel.mul(0.9).add(1));

        // Baked Algiers streets & distant city blocks (restrained realistic urban glow).
        const bakedLampNoise = noise.sample(xz.div(31)).r;
        const bakedStreetGlow = lane
          .mul(cityT)
          .mul(smoothstep(0.38, 0.82, bakedLampNoise))
          .mul(0.19);
        const urbanCluster = noise.sample(xz.div(155)).r.mul(noise.sample(xz.div(43)).g.mul(0.65).add(0.35));
        const distantUrban = built
          .mul(lakeT.oneMinus())
          .mul(wet.oneMinus())
          .mul(smoothstep(0.24, 0.78, urbanCluster))
          .mul(smoothstep(450, 2200, dist).mul(0.45).add(0.08))
          .mul(0.16);

        const amber = vec3(1.0, 0.6, 0.22);
        const warmWhite = vec3(1.0, 0.84, 0.58);
        const lampCol = mix(amber, warmWhite, noise.sample(xz.div(210)).b);
        const cityGlow = lampCol
          .mul(roadPool.add(bakedStreetGlow).add(distantUrban))
          .mul(nightOn);
        glow.addAssign(cityGlow);
      });

      If(lakeT.greaterThan(0.01), () => {
        const wave = (size: number, speed: number) => noise.sample(xz.add(time.mul(speed)).div(size)).rg.sub(0.5);
        const slope = wave(23, 0.9).mul(0.07).add(wave(7.1, 0.6).mul(0.08)).mul(smoothstep(2500, 60, dist).mul(0.85).add(0.15))
          .mul(groundWind.length().mul(0.06).add(0.5));
        const level = normalize(vec3(slope.x, 1, slope.y));
        const shine = lakeReflection(level, mix(0.08, 0.24, smoothstep(200, 4000, dist)));
        glow.addAssign(shine.rgb.mul(shine.a).mul(lakeT));
        col.assign(mix(col, vec3(0.022, 0.07, 0.066).mul(shine.a.oneMinus()), lakeT));
        nrm.assign(normalize(mix(nrm, vec3(0, 1, 0), lakeT)));
        det.z.assign(mix(det.z, 1, lakeT));
      });
    });

    // Aircraft landing-light beam illuminating terrain & wet roads ahead on approach.
    const beam = aircraftBeamFactor(wp);
    const wetBounce = mix(float(0.65), float(1.35), rainWetness);
    glow.addAssign(col.mul(vec3(1.0, 0.92, 0.76)).mul(beam).mul(wetBounce).mul(1.8));

    return Surface(col, nrm, det.z, glow);
  });

  const material = new MeshStandardNodeMaterial({ metalness: 0 });
  // One evaluation shared by the colour, normal and roughness slots.
  const s = surface() as unknown as SurfaceNode;
  // General rain darkening & restrained sheen on exposed rock/soil.
  const wetShade = mix(float(1), float(0.86), rainWetness);
  material.positionNode = positionLocal.add(vec3(0, morph.z.mul(t), 0));
  material.colorNode = vec4(s.get("col").mul(wetShade), 1);
  material.normalNode = normalize(s.get("nrm").transformDirection(cameraViewMatrix));
  material.roughnessNode = clamp(mix(s.get("rough"), s.get("rough").mul(0.65), rainWetness), 0.14, 1);
  material.emissiveNode = s.get("glow");
  material.aoNode = bake.x;
  material.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow
      .mul(mix(float(1), bake.y, bakedShadowWeight))
      // Past the shadow maps, buildings shade the ground through the street map.
      .mul(mix(float(1), cityMask.sample(cityUv).b, cityT.mul(smoothstep(520, 700, dist)).mul(bakedShadowWeight)))
      .mul(cloudShadow(wp.xz)),
  ) as unknown as typeof material.receivedShadowNode;
  return material;
}
