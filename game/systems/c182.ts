/**
 * Cessna 182S aerodynamic and propeller data from the JSBSim project
 * (aircraft/c182/c182.xml and engine/prop_81in2v.xml, commit 498e1d0).
 * See THIRD_PARTY_NOTICES.md for the terms that come with it.
 *
 * Angles are radians and coefficients are dimensionless, on JSBSim's reference
 * area, span and chord. Rows marked "ext" are not in the source: they carry the
 * curves through attitudes the original tables do not cover.
 */
type Table = readonly (readonly [number, number])[];

/** Linear interpolation, clamped at both ends. */
export function lookup(table: Table, x: number): number {
  const last = table.length - 1;
  if (x <= table[0][0]) return table[0][1];
  if (x >= table[last][0]) return table[last][1];
  let i = 1;
  while (table[i][0] < x) i++;
  const [x0, y0] = table[i - 1];
  const [x1, y1] = table[i];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** Geometry and inertia in SI units (174 ft², 35.8 ft; 1967 slug·ft²). */
export const WING_AREA = 16.165;
export const WING_SPAN = 10.912;
export const IZZ = 2667;

// --- Lift ----------------------------------------------------------------------
const CL0 = 0.307;
const CL_ALPHA: Table = [
  [-1.57, -0.307], // ext
  [-0.35, -1.1], // ext
  [-0.25, -1.3], // ext
  [-0.09, -0.527],
  [0, -0.057],
  [0.14, 0.713],
  [0.21, 0.945],
  [0.24, 1.047],
  [0.26, 1.133],
  [0.28, 1.159],
  [0.3, 1.125],
  [0.32, 1.074],
  [0.34, 0.991],
  [0.36, 0.663],
  [1.57, -0.307], // ext
];
const CL_FLAP: Table = [[0, 0], [10, 0.2], [20, 0.3], [30, 0.35]];
/** Lift multiplier against wing height over span. */
const LIFT_GROUND: Table = [
  [0, 1.203], [0.1, 1.127], [0.15, 1.09], [0.2, 1.073], [0.3, 1.046],
  [0.4, 1.055], [0.5, 1.019], [0.6, 1.013], [0.7, 1.008], [0.8, 1.006],
  [0.9, 1.003], [1, 1.002], [1.1, 1],
];
/** Angle of attack of peak lift. */
export const ALPHA_STALL = 0.28;

export function liftCoefficient(alpha: number, flapDeg: number): number {
  return CL0 + lookup(CL_ALPHA, alpha) + lookup(CL_FLAP, flapDeg);
}

/** Angle of attack that gives `cl`, below the stall. */
export function alphaForLift(cl: number, flapDeg: number): number {
  const want = cl - CL0 - lookup(CL_FLAP, flapDeg);
  for (let i = 3; i < CL_ALPHA.length; i++) {
    const [a0, y0] = CL_ALPHA[i - 1];
    const [a1, y1] = CL_ALPHA[i];
    if (a1 > ALPHA_STALL) break;
    if (want <= y1) return a0 + ((a1 - a0) * (want - y0)) / (y1 - y0);
  }
  return ALPHA_STALL;
}

export function groundLiftFactor(heightOverSpan: number): number {
  return lookup(LIFT_GROUND, heightOverSpan);
}

// --- Drag ----------------------------------------------------------------------
/** Source value, with the 182's fixed gear hanging in the wind. */
export const CD0_GEAR_DOWN = 0.027;
const CD_ALPHA: Table = [
  [-1.57, 1.2], // ext
  [-0.25, 0.09], // ext
  [-0.0873, 0.0041], [-0.0698, 0.0013], [-0.0524, 0.0001], [-0.0349, 0.0003],
  [-0.0175, 0.002], [0, 0.0052], [0.0175, 0.0099], [0.0349, 0.0162],
  [0.0524, 0.024], [0.0698, 0.0334], [0.0873, 0.0442], [0.1047, 0.0566],
  [0.1222, 0.0706], [0.1396, 0.086], [0.1571, 0.0962], [0.1745, 0.1069],
  [0.192, 0.118], [0.2094, 0.1298], [0.2269, 0.1424], [0.2443, 0.1565],
  [0.2618, 0.1727], [0.2793, 0.1782],
  [1.57, 1.2], // ext
];
/** Flap drag at 10, 20 and 30 degrees of flap. */
const CD_FLAP_10: Table = [[-0.0873, 0.003], [0, 0.0186], [0.0873, 0.0346], [0.1396, 0.0441], [0.2793, 0.059]];
const CD_FLAP_20: Table = [[-0.0873, 0.0084], [0, 0.0319], [0.0873, 0.0558], [0.1396, 0.0702], [0.2793, 0.0925]];
const CD_FLAP_30: Table = [[-0.0873, 0.0153], [0, 0.0427], [0.0873, 0.0706], [0.1396, 0.0873], [0.2793, 0.1133]];
const CD_BETA = 0.17;

/** Drag above CD0 that comes from making lift. */
export function dragDueToAlpha(alpha: number): number {
  return lookup(CD_ALPHA, alpha);
}

export function dragDueToFlaps(alpha: number, flapDeg: number): number {
  const d10 = lookup(CD_FLAP_10, alpha);
  if (flapDeg <= 10) return (d10 * flapDeg) / 10;
  const d20 = lookup(CD_FLAP_20, alpha);
  if (flapDeg <= 20) return d10 + ((d20 - d10) * (flapDeg - 10)) / 10;
  const d30 = lookup(CD_FLAP_30, alpha);
  return d20 + ((d30 - d20) * Math.min(10, flapDeg - 20)) / 10;
}

export function dragDueToSideslip(beta: number): number {
  return CD_BETA * Math.min(1.57, Math.abs(beta));
}

// --- Lateral and directional derivatives -----------------------------------------
/** Side force per radian of sideslip. */
export const CY_BETA = -0.393;
/** Roll moments: sideslip (dihedral effect), roll damping, aileron. */
export const CL_BETA = -0.0923;
export const CL_P = -0.484;
export const CL_AILERON = 0.15;
export const AILERON_MAX = 0.305;
/** Yaw moments: weathercock stability, yaw damping, aileron, rudder. */
export const CN_BETA = 0.0587;
export const CN_R = -0.0937;
export const CN_AILERON = -0.0216;
export const CN_RUDDER = -0.0645;
export const RUDDER_MAX = 0.279;

// --- Constant-speed propeller ------------------------------------------------------
/** 81 in, two blades, governed at 2400 rpm; 230 hp at full throttle. */
const PROP_DIAMETER = 2.0574;
const PROP_REV_PER_S = 40;
const ENGINE_POWER = 171_500;
const RHO0 = 1.225;
/** Columns: blade pitch 17, 21, 26 and 32 degrees. Rows: advance ratio. */
const PROP_J_STEP = 0.1;
const PROP_J_MIN = 0.1;
const C_THRUST: readonly (readonly number[])[] = [
  [0.0818, 0.091, 0.087, 0.095], [0.077, 0.09, 0.0889, 0.0925],
  [0.0702, 0.086, 0.089, 0.0908], [0.0612, 0.0801, 0.088, 0.0888],
  [0.05, 0.0708, 0.0845, 0.088], [0.033, 0.0591, 0.078, 0.087],
  [0.0175, 0.045, 0.0672, 0.083], [-0.001, 0.0294, 0.0547, 0.0752],
  [-0.001, -0.001, 0.0416, 0.0651], [-0.001, -0.001, 0.028, 0.053],
  [-0.001, -0.001, 0.0142, 0.0402], [-0.001, -0.001, -0.001, 0.027],
  [-0.001, -0.001, -0.001, 0.013], [-0.001, -0.001, -0.001, -0.001],
];
const C_POWER: readonly (readonly number[])[] = [
  [0.04, 0.052, 0.0769, 0.1055], [0.04, 0.0523, 0.074, 0.1],
  [0.0397, 0.0526, 0.0695, 0.095], [0.0384, 0.0528, 0.0663, 0.09],
  [0.0348, 0.0513, 0.0658, 0.0863], [0.0255, 0.0472, 0.0656, 0.0839],
  [0.0164, 0.0394, 0.062, 0.0822], [0, 0.0294, 0.0551, 0.0791],
  [0, 0, 0.0461, 0.0739], [0, 0, 0.0349, 0.0652],
  [0, 0, 0.0214, 0.0536], [0, 0, 0, 0.0398],
  [0, 0, 0, 0.024], [0, 0, 0, 0],
];
const PITCHES = 4;

/**
 * Sea-level thrust in newtons. The governor turns the blades to the pitch that
 * absorbs the engine's power at the current advance ratio; when even fine pitch
 * asks for more, the engine cannot hold its rpm and thrust falls with power.
 */
export function propellerThrust(throttle: number, airspeed: number): number {
  const nD = PROP_REV_PER_S * PROP_DIAMETER;
  const row = Math.max(0, (airspeed / nD - PROP_J_MIN) / PROP_J_STEP);
  const i = Math.min(C_THRUST.length - 2, Math.floor(row));
  const f = Math.min(1, row - i);
  const ct = (p: number) => C_THRUST[i][p] * (1 - f) + C_THRUST[i + 1][p] * f;
  const cp = (p: number) => C_POWER[i][p] * (1 - f) + C_POWER[i + 1][p] * f;

  const want =
    (throttle * ENGINE_POWER) /
    (RHO0 * PROP_REV_PER_S ** 3 * PROP_DIAMETER ** 5);
  const fine = cp(0);
  let coefficient = 0;
  if (want < fine) {
    coefficient = (ct(0) * want) / fine;
  } else {
    let p = 1;
    while (p < PITCHES - 1 && cp(p) < want) p++;
    const span = cp(p) - cp(p - 1);
    const t = span > 1e-6 ? Math.min(1, (want - cp(p - 1)) / span) : 1;
    coefficient = ct(p - 1) * (1 - t) + ct(p) * t;
  }
  return Math.max(0, coefficient * RHO0 * nD * nD * PROP_DIAMETER ** 2);
}
