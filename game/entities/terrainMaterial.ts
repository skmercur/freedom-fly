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
  smoothstep,
  struct,
  texture,
  varying,
  vec2,
  vec3,
  vec4,
  modelWorldMatrix,
} from "three/tsl";
import { cloudShadow } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { TERRAIN_SPLIT_FACTOR, TREE_FAR_DIST, TREE_FULL_DIST } from "@/lib/constants";

/** Layer order inside the stacked terrain texture strips. */
const LAYER = { grass: 0, forest: 1, rock: 2, gravel: 3, dry: 4, snow: 5 } as const;
const LAYERS = 6;
const TILE = 1024;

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

const Surface = struct({ col: "vec3", nrm: "vec3", rough: "float" });
interface SurfaceNode {
  get(name: "col" | "nrm"): Node<"vec3">;
  get(name: "rough"): Node<"float">;
}

/** Slice a vertically stacked strip image into an array texture. */
export function stripToArrayTexture(
  image: CanvasImageSource,
  srgb: boolean,
  anisotropy: number,
): THREE.DataArrayTexture {
  const canvas = document.createElement("canvas");
  canvas.width = TILE;
  canvas.height = TILE * LAYERS;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, TILE, TILE * LAYERS).data;
  const tex = new THREE.DataArrayTexture(
    new Uint8Array(pixels.buffer),
    TILE,
    TILE,
    LAYERS,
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
  const range = morph.w.mul(2 * TERRAIN_SPLIT_FACTOR);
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
    const grassB = albedo("grass", xz.yx.div(173).add(0.37));
    const grass = mix(grassB, grassA, near.mul(0.5).add(0.25)).toVar();
    const dry = mix(
      albedo("dry", xz.yx.div(97).add(0.61)),
      albedo("dry", xz.div(17)),
      near.mul(0.6).add(0.15),
    );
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
    const farT = smoothstep(TREE_FULL_DIST, TREE_FAR_DIST, dist);
    const forest = mix(understory, canopy, farT.mul(0.9).add(0.1));
    const forestT = smoothstep(
      0.25,
      0.6,
      mask.x.add(micro.r.sub(0.5).mul(0.3)),
    ).toVar();

    const gravelD = detail("gravel", xz.div(5.5));
    const gravel = mix(
      albedo("gravel", xz.div(37)),
      albedo("gravel", xz.div(5.5)),
      near,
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
    const rock = rockAt(150)
      .mul(rockAt(680).div(0.255))
      .mul(mix(vec3(1), rockAt(23).div(0.255), near.mul(0.7).add(0.3)))
      .toVar();
    // Sediment bands and mineral staining.
    const strata = noise.sample(
      vec2(wp.y.div(260).add(macro.r.mul(0.5)), macro.g.mul(0.3)),
    ).r;
    rock.mulAssign(mix(vec3(0.72, 0.7, 0.7), vec3(1.22, 1.14, 1.02), strata));
    const rx = detail("rock", uvX.div(23));
    const rz = detail("rock", uvZ.div(23));
    const bx = detail("rock", uvX.div(150));
    const bz = detail("rock", uvZ.div(150));
    // Crag-scale relief keeps far faces broken up where the mesh is coarse.
    const cx = detail("rock", uvX.div(680));
    const cz = detail("rock", uvZ.div(680));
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

    return Surface(col, nrm, det.z);
  });

  const material = new MeshStandardNodeMaterial({ metalness: 0 });
  // One evaluation shared by the colour, normal and roughness slots.
  const s = surface() as unknown as SurfaceNode;
  material.positionNode = positionLocal.add(vec3(0, morph.z.mul(t), 0));
  material.colorNode = vec4(s.get("col"), 1);
  material.normalNode = normalize(s.get("nrm").transformDirection(cameraViewMatrix));
  material.roughnessNode = clamp(s.get("rough"), 0.45, 1);
  material.aoNode = bake.x;
  material.receivedShadowNode = Fn(([shadow]: [Node<"float">]) =>
    shadow.mul(bake.y).mul(cloudShadow(wp.xz)),
  ) as unknown as typeof material.receivedShadowNode;
  return material;
}
