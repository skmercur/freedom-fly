/**
 * Automated GLB & Impostor Asset Validator (`node scripts/validate-models.mjs`).
 *
 * Verifies every shipped runtime asset in `public/models/` and `public/textures/`:
 *   - File size budgets
 *   - Required Meshopt + Quantization extensions (`EXT_meshopt_compression`, `KHR_mesh_quantization`)
 *   - Expected multi-LOD node hierarchies (`*_LOD0`, `*_LOD1`, `*_LOD2`) & `PIVOT_Propeller`
 *   - WebP texture delivery (no uncompressed PNGs shipped in public/models or public/textures)
 */
import fs from "node:fs";
import path from "node:path";

const MODELS_DIR = path.resolve("public/models");
const TEXTURES_DIR = path.resolve("public/textures");

const REQUIRED_MODELS = [
  {
    file: "cessna.glb",
    maxKB: 650,
    requiredNodes: [
      "SM_Cessna_LOD0",
      "SM_Cessna_LOD1",
      "SM_Cessna_LOD2",
      "PIVOT_Propeller",
      "SM_Prop_Blades",
      "SM_Prop_Spinner",
      "SM_Prop_Blur",
      "PIVOT_Flap_L",
      "PIVOT_Flap_R",
      "PIVOT_Aileron_L",
      "PIVOT_Aileron_R",
      "PIVOT_Elevator",
      "PIVOT_Rudder",
      "PIVOT_Gear_Nose",
      "PIVOT_Gear_Left",
      "PIVOT_Gear_Right",
      "LIGHT_Nav_Port",
      "LIGHT_Nav_Starboard",
      "LIGHT_Strobe_Left",
      "LIGHT_Strobe_Right",
      "LIGHT_Nav_Tail",
      "LIGHT_Beacon_Top",
      "LIGHT_Landing_Left",
      "LIGHT_Taxi_Right",
      "LIGHT_Cockpit",
    ],
    requireWebP: true,
  },
  {
    file: "wreck.glb",
    maxKB: 700,
    requiredNodes: [
      "Cabin", "Nose", "Prop", "Tail", "Fin", "Rudder", "StabL", "StabR",
      "WingInL", "WingInR", "WingOutL", "WingOutR", "FlapL", "FlapR",
      "AileronL", "AileronR", "GearL", "GearR", "GearN",
    ].map((p) => `SM_Wreck_${p}`),
    requireWebP: false,
  },
  {
    file: "algiers.glb",
    maxKB: 600,
    requiredNodes: [
      "SM_Algiers_Maqam", "SM_Algiers_Mosque", "SM_Algiers_Basilica", "SM_Algiers_Poste",
      "SM_Algiers_Ketchaoua", "SM_Algiers_Aurassi", "SM_Ship_Container", "SM_Ship_Ferry",
      "SM_Port_Crane", "SM_Palm",
    ],
    requireWebP: false,
  },
  {
    file: "airfield.glb",
    maxKB: 200,
    requiredNodes: ["SM_Airfield_LOD0", "SM_Airfield_LOD1", "SM_Airfield_LOD2"],
    requireWebP: false,
  },
  {
    file: "trees.glb",
    maxKB: 130,
    requiredNodes: ["SpruceA", "SpruceB", "Broad"].flatMap((s) => [
      `SM_${s}_LOD0`,
      `SM_${s}_LOD1`,
    ]),
    requireWebP: false,
  },
  {
    file: "rocks.glb",
    maxKB: 60,
    requiredNodes: ["A", "B", "C"].flatMap((v) => [
      `SM_Rock${v}_LOD0`,
      `SM_Rock${v}_LOD1`,
    ]),
    requireWebP: false,
  },
];

/** [file, budget in KB] */
const REQUIRED_TEXTURES = [
  ["terrain_albedo_512.webp", 350],
  ["terrain_normal_rough_512.webp", 600],
  ["algiers_albedo.webp", 1500],
  ["algiers_albedo_half.webp", 500],
  ["algiers_mask.webp", 1800],
  ["algiers_mask_half.webp", 700],
  ["algiers_facades.webp", 600],
  ["algiers_facades_half.webp", 150],
  ["terrain_albedo.webp", 1000],
  ["terrain_normal_rough.webp", 1800],
  ["foliage_albedo.webp", 300],
  ["foliage_normal.webp", 120],
  ["tree_impostor_albedo.webp", 300],
  ["tree_impostor_normal.webp", 250],
  ["cloud_light_a.webp", 250],
  ["cloud_light_b.webp", 100],
  ["airfield_albedo.webp", 120],
  ["airfield_normal.webp", 80],
  ["airfield_orm.webp", 40],
  ["asphalt_albedo.webp", 120],
  ["asphalt_normal.webp", 60],
  ["concrete_albedo.webp", 120],
];

let failed = false;
const fail = (msg) => {
  console.error(`  [FAIL] ${msg}`);
  failed = true;
};
const pass = (msg) => console.log(`  [PASS] ${msg}`);

console.log("Validating shipped GLB models...");
for (const spec of REQUIRED_MODELS) {
  const full = path.join(MODELS_DIR, spec.file);
  if (!fs.existsSync(full)) {
    fail(`${spec.file} is missing`);
    continue;
  }
  const buf = fs.readFileSync(full);
  const kb = buf.length / 1024;
  if (kb > spec.maxKB) {
    fail(`${spec.file} is ${kb.toFixed(1)} KB (budget: ${spec.maxKB} KB)`);
  }

  const magic = buf.toString("ascii", 0, 4);
  if (magic !== "glTF") {
    fail(`${spec.file} is not a valid binary glTF`);
    continue;
  }

  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const exts = new Set(json.extensionsUsed || []);

  if (!exts.has("EXT_meshopt_compression")) {
    fail(`${spec.file} missing EXT_meshopt_compression`);
  }
  if (!exts.has("KHR_mesh_quantization")) {
    fail(`${spec.file} missing KHR_mesh_quantization`);
  }
  if (spec.requireWebP && !exts.has("EXT_texture_webp")) {
    fail(`${spec.file} missing EXT_texture_webp`);
  }

  const nodeNames = new Set((json.nodes || []).map((n) => n.name));
  for (const req of spec.requiredNodes) {
    if (!nodeNames.has(req)) {
      fail(`${spec.file} missing required node '${req}'`);
    }
  }

  const nonWebp = (json.images || []).filter(
    (img) => img.mimeType && img.mimeType !== "image/webp",
  );
  if (nonWebp.length > 0) {
    fail(`${spec.file} contains non-WebP images (${nonWebp.length})`);
  }

  pass(
    `${spec.file} (${kb.toFixed(1)} KB, ${spec.requiredNodes.length} LOD/pivot nodes, meshopt+quantized)`,
  );
}

console.log("\nValidating baked trim sheets & impostor atlases...");
for (const [tex, maxKB] of REQUIRED_TEXTURES) {
  const full = path.join(TEXTURES_DIR, tex);
  if (!fs.existsSync(full)) {
    fail(`${tex} is missing`);
    continue;
  }
  const kb = fs.statSync(full).size / 1024;
  if (kb > maxKB) {
    fail(`${tex} is ${kb.toFixed(1)} KB (budget: ${maxKB} KB)`);
    continue;
  }
  pass(`${tex} (${kb.toFixed(1)} KB)`);
}

if (fs.existsSync(TEXTURES_DIR)) {
  const strayPngs = fs
    .readdirSync(TEXTURES_DIR)
    .filter((f) => f.endsWith(".png"));
  if (strayPngs.length > 0) {
    fail(`Uncompressed PNGs left in public/textures/: ${strayPngs.join(", ")}`);
  }
}

if (failed) {
  console.error("\nAsset validation FAILED.");
  process.exit(1);
}
console.log("\nAll shipped 3D models, trim sheets, and impostor atlases passed validation!");
