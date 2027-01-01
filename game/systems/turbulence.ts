/**
 * Atmospheric turbulence and discrete gusts after MIL-F-8785C.
 *
 * Ported to TypeScript from JSBSim's FGWinds (src/models/atmosphere/FGWinds.cpp,
 * "Milspec" formulation).
 * Copyright (C) 2011 Jon S. Berndt (jon@jsbsim.org)
 * Modifications for Freedom Fly, 2027: TypeScript port, metric interface, seeded
 * random numbers, clamped filter gains, random gust scheduling.
 *
 * This file is free software; you can redistribute it and/or modify it under the
 * terms of the GNU Lesser General Public License as published by the Free
 * Software Foundation; either version 2.1 of the License, or (at your option) any
 * later version. It is distributed WITHOUT ANY WARRANTY. See licenses/LGPL-2.1.txt.
 */
const FT = 0.3048;

/** Turbulence state. Velocities in m/s, angular gusts in rad/s. */
export interface Turbulence {
  /** Along the mean wind, across it, and vertical. */
  u: number;
  v: number;
  w: number;
  /** Rolling, pitching and yawing gusts across the airframe. */
  p: number;
  q: number;
  r: number;
}

/** Probability-of-exceedance curves: RMS gust (ft/s) by severity and altitude. */
const POE_ALTITUDE = [500, 1750, 3750, 7500, 15000];
const POE_SIGMA = [
  [0, 0, 0, 0, 0],
  [3.2, 2.2, 1.5, 0, 0],
  [4.2, 3.6, 3.3, 1.6, 0],
  [6.6, 6.9, 7.4, 6.7, 4.6],
  [8.6, 9.6, 10.6, 10.1, 8.0],
  [11.8, 13.0, 16.0, 15.1, 11.6],
  [15.6, 17.6, 23.0, 23.6, 22.1],
  [18.7, 21.5, 28.4, 30.2, 30.7],
];

function sigmaAloft(severity: number, feet: number): number {
  const row = POE_SIGMA[severity];
  const last = POE_ALTITUDE.length - 1;
  if (feet <= POE_ALTITUDE[0]) return row[0];
  for (let i = 1; i <= last; i++) {
    if (feet <= POE_ALTITUDE[i]) {
      const t = (feet - POE_ALTITUDE[i - 1]) / (POE_ALTITUDE[i] - POE_ALTITUDE[i - 1]);
      return row[i - 1] + (row[i] - row[i - 1]) * t;
    }
  }
  return row[last];
}

let seed = 0;
let spare = 0;
let hasSpare = false;

/** Mulberry32: every flight sees the same air, so tests and replays repeat. */
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function gaussian(): number {
  if (hasSpare) {
    hasSpare = false;
    return spare;
  }
  let x = 0;
  let y = 0;
  let s = 0;
  do {
    x = random() * 2 - 1;
    y = random() * 2 - 1;
    s = x * x + y * y;
  } while (s >= 1 || s === 0);
  const k = Math.sqrt((-2 * Math.log(s)) / s);
  spare = y * k;
  hasSpare = true;
  return x * k;
}

// Filter states in the source's units: feet per second and radians per second.
let xu = 0;
let xv = 0;
let xw = 0;
let xp = 0;
let xq = 0;
let xr = 0;

export const turbulence: Turbulence = { u: 0, v: 0, w: 0, p: 0, q: 0, r: 0 };

// Discrete gust: 1 - cosine rise, hold, 1 - cosine fall.
const GUST_RISE = 1.4;
const GUST_HOLD = 1.6;
const GUST_FALL = 2.2;
let gustClock = 0;
let gustWait = 6;
let gustPeak = 0;

export function resetTurbulence(newSeed = 202701): void {
  seed = newSeed;
  hasSpare = false;
  xu = xv = xw = xp = xq = xr = 0;
  turbulence.u = turbulence.v = turbulence.w = 0;
  turbulence.p = turbulence.q = turbulence.r = 0;
  gustClock = 0;
  gustWait = 6;
  gustPeak = 0;
}

/**
 * Advance the filters by `dt`.
 * @param height    height above ground (m)
 * @param airspeed  true airspeed without turbulence (m/s)
 * @param span      wing span (m)
 * @param wind20    mean wind 20 ft above the ground (m/s)
 * @param severity  probability-of-exceedance row, 0 (none) to 7
 */
export function stepTurbulence(
  dt: number,
  height: number,
  airspeed: number,
  span: number,
  wind20: number,
  severity: number,
): void {
  const h = Math.max(10, height / FT);
  const b = span / FT;
  const V = Math.max(30, airspeed / FT);

  // Scale lengths and intensities: boundary layer, free air, and a blend.
  const k = 0.177 + 0.000823 * Math.min(h, 1000);
  const lowL = Math.min(h, 1000) / Math.pow(k, 1.2);
  const lowSigW = (0.1 * wind20) / FT;
  const lowSigU = lowSigW / Math.pow(k, 0.4);
  const aloft = Math.min(1, Math.max(0, (h - 1000) / 1000));
  const sigHigh = aloft > 0 ? sigmaAloft(severity, h) : 0;
  const Lu = lowL + (1750 - lowL) * aloft;
  const Lw = Math.min(h, 1000) + (1750 - Math.min(h, 1000)) * aloft;
  const sigU = lowSigU + (sigHigh - lowSigU) * aloft;
  const sigW = lowSigW + (sigHigh - lowSigW) * aloft;

  const Lp = Math.sqrt(Lw * b) / 2.6;
  const sigP = (1.9 / Math.sqrt(Lw * b)) * sigW;
  const gain = (tau: number) => Math.min(0.5, dt / tau);
  const gu = gain(Lu / V);
  const gw = gain(Lw / V);
  const gp = gain(Lp / V);
  const gq = gain((4 * b) / (Math.PI * V));
  const gr = gain((3 * b) / (Math.PI * V));

  const lastV = xv;
  const lastW = xw;
  xu = (1 - gu) * xu + sigU * Math.sqrt(2 * gu) * gaussian();
  xv = (1 - 2 * gu) * xv + sigU * Math.sqrt(4 * gu) * gaussian();
  xw = (1 - 2 * gw) * xw + sigW * Math.sqrt(4 * gw) * gaussian();
  xp = (1 - gp) * xp + sigP * Math.sqrt(2 * gp) * gaussian();
  xq = (1 - gq) * xq + (Math.PI / (4 * b)) * (xw - lastW);
  xr = (1 - gr) * xr + (Math.PI / (3 * b)) * (xv - lastV);

  turbulence.u = xu * FT;
  turbulence.v = xv * FT;
  turbulence.w = xw * FT;
  turbulence.p = xp;
  turbulence.q = xq;
  turbulence.r = xr;
}

/** Advance the discrete gusts; returns extra speed along the mean wind (m/s). */
export function stepGust(dt: number, maximum: number): number {
  gustClock += dt;
  if (gustClock < gustWait) return 0;
  if (gustPeak === 0) gustPeak = 0.45 + 0.55 * random();
  const t = gustClock - gustWait;
  let shape = 0;
  if (t < GUST_RISE) shape = (1 - Math.cos((Math.PI * t) / GUST_RISE)) / 2;
  else if (t < GUST_RISE + GUST_HOLD) shape = 1;
  else if (t < GUST_RISE + GUST_HOLD + GUST_FALL) {
    const d = (t - GUST_RISE - GUST_HOLD) / GUST_FALL;
    shape = 1 - (1 - Math.cos(Math.PI * d)) / 2;
  } else {
    gustClock = 0;
    gustWait = 5 + 12 * random();
    gustPeak = 0;
  }
  return maximum * gustPeak * shape;
}
