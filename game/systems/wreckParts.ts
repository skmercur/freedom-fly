/**
 * How the aircraft comes apart: every piece with its mass, collision box and the
 * load its joint takes before it tears. Boxes are in the aircraft's own frame
 * (+X right, +Y up, -Z forward) and follow the cuts of scripts/blender/wreck.py;
 * `name` matches the mesh SM_Wreck_<name>.
 */
export interface WreckPart {
  name: string;
  /** Index of the part this one is bolted to; -1 for the cabin. */
  parent: number;
  /** kg */
  mass: number;
  centre: readonly [number, number, number];
  half: readonly [number, number, number];
  /** Force that tears the joint to the parent (N, as felt over one step). */
  strength: number;
  /** Landing gear: absent from the wreck when retracted. */
  gear?: boolean;
  /** Carries fuel, so it can burn. */
  fuel?: boolean;
}

interface Row extends Omit<WreckPart, "parent"> {
  parent: string | null;
}

const mirrored = (row: Row): Row[] =>
  (["L", "R"] as const).map((side) => ({
    ...row,
    name: row.name + side,
    parent: row.parent?.replace("*", side) ?? null,
    centre: [side === "L" ? -row.centre[0] : row.centre[0], row.centre[1], row.centre[2]],
  }));

const KN = 1000;

const ROWS: Row[] = [
  { name: "Cabin", parent: null, mass: 520, centre: [0, 0.2, -0.1], half: [0.56, 0.66, 1.8], strength: Infinity, fuel: true },
  { name: "Nose", parent: "Cabin", mass: 330, centre: [0, -0.08, -2.6], half: [0.46, 0.46, 0.68], strength: 620 * KN },
  { name: "Prop", parent: "Nose", mass: 35, centre: [0, 0, -3.58], half: [0.4, 0.4, 0.16], strength: 90 * KN },
  { name: "Tail", parent: "Cabin", mass: 75, centre: [0, 0.16, 2.95], half: [0.22, 0.26, 1.2], strength: 175 * KN },
  { name: "Fin", parent: "Tail", mass: 18, centre: [0, 1.3, 3.25], half: [0.05, 0.68, 0.55], strength: 42 * KN },
  { name: "Rudder", parent: "Fin", mass: 10, centre: [0, 1.1, 3.78], half: [0.04, 0.72, 0.26], strength: 14 * KN },
  ...mirrored({ name: "Stab", parent: "Tail", mass: 16, centre: [1, 0.26, 3.4], half: [0.68, 0.06, 0.55], strength: 38 * KN }),
  ...mirrored({ name: "WingIn", parent: "Cabin", mass: 95, centre: [1.55, 0.9, -0.62], half: [0.88, 0.11, 0.74], strength: 215 * KN, fuel: true }),
  ...mirrored({ name: "WingOut", parent: "WingIn*", mass: 60, centre: [3.9, 0.9, -0.78], half: [1.45, 0.09, 0.58], strength: 105 * KN }),
  ...mirrored({ name: "Flap", parent: "WingIn*", mass: 9, centre: [1.54, 0.86, 0.05], half: [0.86, 0.05, 0.23], strength: 13 * KN }),
  ...mirrored({ name: "Aileron", parent: "WingOut*", mass: 7, centre: [3.48, 0.93, 0], half: [1.02, 0.04, 0.23], strength: 11 * KN }),
  ...mirrored({ name: "Gear", parent: "Cabin", mass: 25, centre: [0.8, -0.9, -0.22], half: [0.4, 0.5, 0.24], strength: 230 * KN, gear: true }),
  { name: "GearN", parent: "Nose", mass: 20, centre: [0, -0.9, -2.6], half: [0.08, 0.47, 0.28], strength: 130 * KN, gear: true },
];

const index = (name: string) => ROWS.findIndex((r) => r.name === name);

/** Parents always come before their children. */
export const WRECK_PARTS: readonly WreckPart[] = ROWS.map((r) => ({
  ...r,
  parent: r.parent === null ? -1 : index(r.parent),
}));

export const CABIN = 0;

/** For each part, itself and everything that hangs off it. */
export const SUBTREES: readonly (readonly number[])[] = WRECK_PARTS.map((_, root) => {
  const out = [root];
  WRECK_PARTS.forEach((p, i) => {
    if (out.includes(p.parent)) out.push(i);
  });
  return out;
});

export function partIndex(name: string): number {
  return WRECK_PARTS.findIndex((p) => p.name === name);
}
