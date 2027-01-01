import { clamp } from "@/lib/math";
import {
  blend,
  LOOP_RATE,
  RENDERED_RPM,
  renderEngineLoops,
  type EngineLoops,
  type RenderedLoop,
} from "@/lib/synth/engineModel";

// The worker imports only the model. If it imported this file, which starts it,
// the bundler would follow the loop for ever.
let loops: Promise<EngineLoops> | null = null;

/** The loops, rendered by a worker on the first call. */
export function engineLoops(): Promise<EngineLoops> {
  loops ??= new Promise((resolve) => {
    const here = () => resolve(renderEngineLoops());
    if (typeof Worker === "undefined") return here();
    try {
      const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<EngineLoops>) => {
        resolve(e.data);
        worker.terminate();
      };
      worker.onerror = () => {
        worker.terminate();
        here();
      };
    } catch {
      here();
    }
  });
  return loops;
}

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  rpm: number;
}

export interface EngineState {
  rpm: number;
  /** Throttle, 0..1: how hard the engine works at this speed. */
  load: number;
  /** Aircraft height above the ground (metres). */
  height: number;
  running: boolean;
}

const SPEED_OF_SOUND = 343;
/** Seconds over which every engine parameter glides. */
const GLIDE = 0.05;
/** Listener behind the aircraft, as the chase camera is (metres). */
const LISTENER_DISTANCE = 17;
const LISTENER_HEIGHT = 4;

export class EngineSound {
  /** Empty until the loops have been rendered. */
  private exhaust: Voice[] = [];
  private propeller: Voice[] = [];
  private readonly exhaustTone: BiquadFilterNode;
  private readonly exhaustGain: GainNode;
  private readonly propellerGain: GainNode;
  private readonly echo: DelayNode;
  private readonly echoGain: GainNode;
  private readonly out: GainNode;
  private speeds: number[] = [];
  private readonly shares = new Float32Array(RENDERED_RPM.length);

  constructor(
    private readonly ctx: AudioContext,
    destination: AudioNode,
  ) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;

    // An open throttle lets the high part of every explosion through.
    this.exhaustTone = ctx.createBiquadFilter();
    this.exhaustTone.type = "lowpass";
    this.exhaustTone.frequency.value = 900;
    this.exhaustTone.Q.value = 0.5;
    this.exhaustGain = ctx.createGain();
    this.propellerGain = ctx.createGain();

    const drive = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i - 512) / 512) * 1.7) / 1.7;
    drive.curve = curve;
    const mix = ctx.createGain();
    // The rasp of the exhaust, and what the small speaker of a phone can play.
    const rasp = ctx.createBiquadFilter();
    rasp.type = "peaking";
    rasp.frequency.value = 1050;
    rasp.Q.value = 0.45;
    rasp.gain.value = 10;
    this.exhaustTone.connect(this.exhaustGain).connect(drive).connect(rasp).connect(mix);
    this.propellerGain.connect(mix);
    mix.connect(this.out);

    // The runway reflects the sound a moment later, which colours it near the
    // ground and opens up as the aircraft climbs away.
    this.echo = ctx.createDelay(0.2);
    this.echoGain = ctx.createGain();
    this.echoGain.gain.value = 0;
    mix.connect(this.echo).connect(this.echoGain).connect(this.out);
    this.out.connect(destination);

    void engineLoops().then((rendered) => this.start(rendered));
  }

  private start(rendered: EngineLoops): void {
    const ctx = this.ctx;
    const start = ctx.currentTime + 0.02;
    const voices = (set: readonly RenderedLoop[], into: AudioNode): Voice[] =>
      set.map((loop) => {
        const buffer = ctx.createBuffer(2, loop.left.length, LOOP_RATE);
        buffer.getChannelData(0).set(loop.left);
        buffer.getChannelData(1).set(loop.right);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.playbackRate.value = RENDERED_RPM[0] / loop.rpm;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        source.connect(gain).connect(into);
        source.start(start);
        return { source, gain, rpm: loop.rpm };
      });
    this.exhaust = voices(rendered.exhaust, this.exhaustTone);
    this.propeller = voices(rendered.propeller, this.propellerGain);
    this.speeds = this.exhaust.map((v) => v.rpm);
  }

  update({ rpm, load, height, running }: EngineState): void {
    if (this.exhaust.length === 0) return;
    const t = this.ctx.currentTime;
    // No governor holds perfectly still.
    const turning = Math.max(60, rpm * (1 + 0.0035 * Math.sin(t * 1.9) + 0.0025 * Math.sin(t * 5.3 + 1)));
    blend(turning, this.speeds, this.shares);
    for (let i = 0; i < this.exhaust.length; i++) {
      for (const v of [this.exhaust[i], this.propeller[i]]) {
        v.source.playbackRate.setTargetAtTime(turning / v.rpm, t, GLIDE);
        v.gain.gain.setTargetAtTime(this.shares[i], t, GLIDE);
      }
    }

    const speed = clamp(rpm / 2700, 0, 1);
    const work = clamp(load, 0, 1);
    this.exhaustTone.frequency.setTargetAtTime(1300 + 1500 * speed + 4200 * work * work, t, GLIDE * 2);
    this.exhaustGain.gain.setTargetAtTime(0.5 + 0.35 * speed + 0.75 * work, t, GLIDE * 2);
    this.propellerGain.gain.setTargetAtTime(0.08 + 1.05 * speed ** 2.6, t, GLIDE);

    const h = Math.max(1, height);
    const direct = Math.hypot(LISTENER_DISTANCE, LISTENER_HEIGHT);
    const reflected = Math.hypot(LISTENER_DISTANCE, 2 * h + LISTENER_HEIGHT);
    this.echo.delayTime.setTargetAtTime(Math.min(0.19, (reflected - direct) / SPEED_OF_SOUND), t, 0.1);
    this.echoGain.gain.setTargetAtTime(h > 90 ? 0 : (0.5 * direct) / reflected, t, 0.1);
    this.out.gain.setTargetAtTime(running ? 0.55 * clamp(rpm / 500, 0, 1) : 0, t, running ? GLIDE : 0.12);
  }
}
