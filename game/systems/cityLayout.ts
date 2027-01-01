import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { algiersShore, groundRect } from "@/game/systems/algiers";
import { hash2D, RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";

/** Sea level; the generated river runs at the same height. */
export const SEA_Y = RIVER_WATER_Y;

/** World position of a place, moved by metres east and north. */
export function place(lat: number, lon: number, east = 0, north = 0): [number, number] {
  return [
    ALGIERS_X + (lon - 3.075) * 111320 * Math.cos((36.765 * Math.PI) / 180) + east,
    ALGIERS_Z - (lat - 36.765) * 110980 - north,
  ];
}

/** Hand-made buildings of `algiers.glb`, drawn up to `range` metres away. */
export const LANDMARKS: { node: string; at: [number, number]; range: number }[] = [
  { node: "SM_Algiers_Maqam", at: place(36.7458, 3.0699, -11, -5), range: 16000 },
  { node: "SM_Algiers_Mosque", at: place(36.7355, 3.1385, -45, 33), range: 20000 },
  { node: "SM_Algiers_Basilica", at: place(36.8011, 3.0429, -25, -5), range: 9000 },
  { node: "SM_Algiers_Poste", at: place(36.7729, 3.0588), range: 6000 },
  { node: "SM_Algiers_Ketchaoua", at: place(36.78518, 3.06045), range: 6000 },
  { node: "SM_Algiers_Aurassi", at: place(36.77597, 3.0502, 65, 26), range: 9000 },
];

/** x, y, z and heading (radians, anticlockwise from north) of each copy. */
export type Placement = [number, number, number, number];

const EAST = -Math.PI / 2;
const at = (u: number, v: number, y: number, heading: number): Placement => [
  ALGIERS_X + u, SEA_Y + y, ALGIERS_Z + v, heading];

/** Palms of the seafront, 40 m from the water. */
function palms(): Placement[] {
  const out: Placement[] = [];
  for (let u = -100; u < 5400; u += 13) {
    let v = groundRect.z + groundRect.h * 0.75;
    while (v > -1500 && algiersShore(ALGIERS_X + u, ALGIERS_Z + v) > 46) v -= 10;
    const r = hash2D(u, 3, 71);
    if (v < 150 || r < 0.18) continue;
    const x = ALGIERS_X + u + r * 4;
    const z = ALGIERS_Z + v + hash2D(u, 5, 72) * 9;
    out.push([x, sampleTerrainHeight(x, z) - 0.1, z, r * 40]);
  }
  return out;
}

export const COPIES: { node: string; range: number; places: () => Placement[] }[] = [
  {
    node: "SM_Ship_Container",
    range: 14000,
    places: () => [
      at(-358, 545, 0, 0), at(-22, 560, 0, Math.PI), at(1900, -2100, 0, 0.9),
      at(3900, -900, 0, 1.3), at(5200, -3100, 0, 0.7), at(2600, -4300, 0, 2.4),
    ],
  },
  { node: "SM_Ship_Ferry", range: 11000, places: () => [at(-985, -1476, 0, EAST), at(1100, -3300, 0, -2.3)] },
  {
    node: "SM_Port_Crane",
    range: 7000,
    places: () => [
      ...[440, 505, 590].map((v) => at(-400, v, 1.8, EAST)),
      ...[470, 540, 625].map((v) => at(-64, v, 1.8, EAST)),
    ],
  },
  { node: "SM_Palm", range: 2600, places: palms },
];
