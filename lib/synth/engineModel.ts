import { clamp } from "@/lib/math";

/**
 * Sound of a flat-six piston engine and its three-blade propeller.
 *
 * Both are modelled event by event: every cylinder firing sends a pressure pulse
 * through a ringing exhaust pipe, and every blade passing pushes air and tears
 * it. They are rendered once, as seamless stereo loops at a few engine speeds,
 * and played back blended. Each loop holds whole engine cycles and all of them
 * run at the same shaft speed, so they stay in phase and never beat.
 */
const CYLINDERS = 6;
const BLADES = 3;
/** Engine speeds that are rendered (rpm). */
export const RENDERED_RPM = [650, 1050, 1550, 2100, 2700] as const;
const LOOP_SECONDS = 1.6;

/** Fixed differences between cylinders: what makes an engine sound like one. */
const STRENGTH = [1, 0.84, 1.1, 0.93, 1.05, 0.79];
const TIMING = [0, 0.0035, -0.0025, 0.004, -0.0035, 0.002];

/** Exhaust pipe modes: frequency (Hz), decay (s), level. */
const PIPE: readonly (readonly [number, number, number])[] = [
  [88, 0.02, 1],
  [171, 0.016, 0.8],
  [287, 0.011, 0.55],
  [468, 0.008, 0.36],
  [790, 0.005, 0.22],
  [1420, 0.003, 0.12],
];

export interface RenderedLoop {
  /** Exact speed of the loop after rounding to whole samples (rpm). */
  rpm: number;
  left: Float32Array;
  right: Float32Array;
}

/** Small repeatable random generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyLoop(rpm: number, rate: number) {
  const cycles = Math.max(2, Math.round((LOOP_SECONDS * rpm) / 120));
  const length = Math.round((cycles * 120 * rate) / rpm);
  return {
    cycles,
    rpm: (cycles * 120 * rate) / length,
    left: new Float32Array(length),
    right: new Float32Array(length),
  };
}

/** Same loudness for every loop; the mixer decides the rest. */
function level(loop: RenderedLoop, rms: number): RenderedLoop {
  let sum = 0;
  let mean = 0;
  const n = loop.left.length;
  for (let i = 0; i < n; i++) mean += loop.left[i] + loop.right[i];
  mean /= 2 * n;
  for (let i = 0; i < n; i++) {
    loop.left[i] -= mean;
    loop.right[i] -= mean;
    sum += loop.left[i] ** 2 + loop.right[i] ** 2;
  }
  const k = rms / Math.sqrt(sum / (2 * n));
  for (let i = 0; i < n; i++) {
    loop.left[i] *= k;
    loop.right[i] *= k;
  }
  return loop;
}

export function renderExhaust(rpm: number, rate: number): RenderedLoop {
  const loop = emptyLoop(rpm, rate);
  const { left, right, cycles } = loop;
  const n = left.length;
  const rnd = random(Math.round(rpm));
  const idle = clamp((1500 - rpm) / 900, 0, 1);

  // Answer of the pipe to one firing: the blowdown pulse, then ringing.
  const ring = new Float32Array(Math.round(0.085 * rate));
  for (let i = 0; i < ring.length; i++) {
    const t = i / rate;
    let v = (1 - Math.exp(-t / 0.00035)) * (Math.exp(-t / 0.0022) - 0.32 * Math.exp(-t / 0.0068)) * 2.2;
    for (const [f, decay, a] of PIPE) v += a * Math.exp(-t / decay) * Math.sin(2 * Math.PI * f * t);
    ring[i] = v;
  }
  const hissLength = Math.round(0.014 * rate);

  for (let c = 0; c < cycles; c++) {
    for (let k = 0; k < CYLINDERS; k++) {
      // Combustion is never twice the same, least of all at idle.
      const late = TIMING[k] + (rnd() - 0.5) * (0.003 + idle * 0.007);
      const power = STRENGTH[k] * (1 + (rnd() - 0.5) * (0.16 + idle * 0.5));
      const at = ((c + k / CYLINDERS + late) / cycles) * n;
      const start = Math.floor(at) + n;
      const frac = at - Math.floor(at);
      // Cylinders fire alternately into a left and a right pipe.
      const near = k % 2 === 0 ? left : right;
      const far = k % 2 === 0 ? right : left;
      const cross = Math.round(0.0011 * rate);
      let last = 0;
      for (let i = 0; i < ring.length; i++) {
        const v = (ring[i] * (1 - frac) + last * frac) * power;
        last = ring[i];
        near[(start + i) % n] += v;
        far[(start + i + cross) % n] += v * 0.62;
      }
      let soft = 0;
      for (let i = 0; i < hissLength; i++) {
        soft += ((rnd() * 2 - 1) - soft) * 0.45;
        const v = soft * power * 0.85 * Math.exp(-i / (0.0032 * rate));
        near[(start + i) % n] += v;
        far[(start + i) % n] += v * 0.5;
      }
      // Valves and tappets, a light tick twice per firing.
      for (let tick = 0; tick < 2; tick++) {
        const p = start + Math.round(((tick + 0.4) / (2 * CYLINDERS * cycles)) * n);
        const a = 0.16 * (0.7 + rnd() * 0.6);
        for (let i = 0; i < 90; i++) {
          const v = a * Math.exp(-i / 16) * Math.sin(i * (0.46 + 0.05 * k));
          left[(p + i) % n] += v;
          right[(p + i) % n] += v * 0.8;
        }
      }
    }
  }
  return level(loop, 0.2);
}

export function renderPropeller(rpm: number, rate: number): RenderedLoop {
  const loop = emptyLoop(rpm, rate);
  const { left, right, cycles } = loop;
  const n = left.length;
  const rnd = random(Math.round(rpm) + 7);
  // Blade tips near the speed of sound make the pulse short and sharp.
  const sharp = rpm / 2700;
  const width = (0.0021 - 0.0014 * sharp) * rate;
  const reach = Math.ceil(width * 4);
  const passes = cycles * 2 * BLADES;
  const gap = n / passes;

  for (let b = 0; b < passes; b++) {
    const at = Math.round((b + 0.25) * gap) + n;
    const a = 1 + ((b % BLADES) - 1) * 0.07 + (rnd() - 0.5) * 0.08;
    for (let i = -reach; i <= reach; i++) {
      const u = i / width;
      const v = -u * Math.exp(-0.5 * u * u) * a;
      left[(at + i) % n] += v;
      right[(at + i + Math.round(0.0006 * rate)) % n] += v * 0.9;
    }
  }
  // Torn air: noise that swells as each blade goes by.
  let lowL = 0, lowR = 0, bandL = 0, bandR = 0;
  const warm = Math.round(0.05 * rate);
  const noise = new Float32Array(n * 2);
  for (let i = 0; i < noise.length; i++) noise[i] = rnd() * 2 - 1;
  for (let i = -warm; i < n; i++) {
    const j = (i + n) % n;
    lowL += (noise[j] - lowL) * 0.24;
    lowR += (noise[j + n] - lowR) * 0.24;
    bandL += (lowL - bandL) * 0.045;
    bandR += (lowR - bandR) * 0.045;
    if (i < 0) continue;
    const phase = ((j / gap - 0.25) % 1 + 1) % 1;
    const swell = 0.3 + 0.9 * Math.exp(-phase * 3.4) + 0.5 * Math.exp(-(1 - phase) * 14);
    left[j] += (lowL - bandL) * swell * (0.5 + 0.7 * sharp);
    right[j] += (lowR - bandR) * swell * (0.5 + 0.7 * sharp);
  }
  return level(loop, 0.2);
}

export interface EngineLoops {
  exhaust: RenderedLoop[];
  propeller: RenderedLoop[];
}

/** Sample rate of the loops; the browser resamples them to its own. */
export const LOOP_RATE = 44100;

export function renderEngineLoops(): EngineLoops {
  return {
    exhaust: RENDERED_RPM.map((rpm) => renderExhaust(rpm, LOOP_RATE)),
    propeller: RENDERED_RPM.map((rpm) => renderPropeller(rpm, LOOP_RATE)),
  };
}

/** Share of each rendered loop at a speed: equal power between neighbours. */
export function blend(rpm: number, speeds: readonly number[], out: Float32Array): void {
  out.fill(0);
  const last = speeds.length - 1;
  if (rpm <= speeds[0]) out[0] = 1;
  else if (rpm >= speeds[last]) out[last] = 1;
  else {
    let i = 0;
    while (rpm > speeds[i + 1]) i++;
    const t = (rpm - speeds[i]) / (speeds[i + 1] - speeds[i]);
    out[i] = Math.cos((t * Math.PI) / 2);
    out[i + 1] = Math.sin((t * Math.PI) / 2);
  }
}
