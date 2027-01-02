/**
 * AudioEngine: everything the game plays, generated with the Web Audio API.
 *
 * The engine and propeller, music and noise sources live in `lib/synth/`; this
 * class mixes them with wind, airframe, landing gear, flap, tyre and crash
 * sounds. Only the control tower plays recordings.
 */

import { clamp } from "@/lib/math";
import { RadioVoice } from "@/lib/radioVoice";
import { EngineSound, engineLoops } from "@/lib/synth/engineSound";
import { Music } from "@/lib/synth/music";
import { pinkNoise, valleyEcho } from "@/lib/synth/noise";

type OscType = OscillatorType;

export interface FlightAudioTelemetry {
  /** False silences the aircraft: paused, crashed or in the menu. */
  running: boolean;
  rpm: number;
  /** Throttle, 0..1. */
  load: number;
  /** Height above the ground (metres). */
  height: number;
  /** Airspeed over WIND_NOISE_SPEED. */
  speedFrac: number;
  /** Nearness of the stall: the horn sounds above 0, the airframe shakes at 1. */
  stallIntensity: number;
  overLimit: boolean;
  groundRollFrac: number;
  /** Extension of the landing gear and flaps, 0..1. */
  gear: number;
  flaps: number;
  gearMoving: boolean;
  flapsMoving: boolean;
}

/** One motor, heard while it runs. */
interface Motor {
  osc: OscillatorNode[];
  gain: GainNode;
  on: boolean;
}

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;

  private enabled = true;
  private musicEnabled = true;
  private volume = 0.7;

  private music: Music | null = null;
  private echo: ConvolverNode | null = null;
  private engine: EngineSound | null = null;

  // Air over the airframe, and the airframe itself
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private hissGain: GainNode | null = null;
  private dragGain: GainNode | null = null;
  private buffetGain: GainNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;
  private hornGain: GainNode | null = null;
  private stressGain: GainNode | null = null;
  private gearPump: Motor | null = null;
  private flapMotor: Motor | null = null;

  // Wreck: shared noise plus looping scrape and fire voices
  private noise: AudioBuffer | null = null;
  private scrapeGain: GainNode | null = null;
  private fireGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  // Control tower
  private radio: RadioVoice | null = null;
  private radioGain: GainNode | null = null;

  /** Create/resume the AudioContext. Must be called from a user gesture. */
  ensure(): void {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain.connect(this.master);
      this.sfxGain.connect(this.master);
      // Keeps a crash on top of a full-throttle climb from clipping.
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -9;
      limiter.knee.value = 9;
      limiter.ratio.value = 8;
      limiter.attack.value = 0.004;
      limiter.release.value = 0.22;
      this.master.connect(limiter).connect(this.ctx.destination);
      this.echo = this.ctx.createConvolver();
      this.echo.buffer = valleyEcho(this.ctx);
      const echoLevel = this.ctx.createGain();
      echoLevel.gain.value = 2;
      this.echo.connect(echoLevel).connect(this.master);
      this.music = new Music(this.ctx, this.musicGain, this.musicGain);
      this.createFlightSynth();
      this.applyGains();
    }
    this.wake();
  }

  /** Render the engine ahead of the first tap, once the world has loaded. */
  prepare(): void {
    void engineLoops();
  }

  get running(): boolean {
    return this.ctx?.state === "running";
  }

  /** Go on after a suspension, which on a phone may be a call or a locked screen. */
  wake(): void {
    if (this.ctx && !this.running) void this.ctx.resume().catch(() => undefined);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  private applyGains(): void {
    if (!this.master || !this.musicGain || !this.sfxGain) return;
    this.master.gain.value = this.volume;
    this.sfxGain.gain.value = this.enabled ? 0.9 : 0;
    this.musicGain.gain.value = this.musicEnabled ? 0.24 : 0;
  }

  /** Build the voices that always run, silent until the simulation feeds them. */
  private createFlightSynth(): void {
    if (!this.ctx || !this.sfxGain) return;
    const noise = pinkNoise(this.ctx, 5);
    this.noise = noise;
    this.engine = new EngineSound(this.ctx, this.sfxGain);

    this.scrapeGain = this.loopNoise(noise, "bandpass", 1350, 1.8, 1.7).gain;
    this.fireGain = this.loopNoise(noise, "lowpass", 480, 0.7, 0.55).gain;
    const rain = this.loopNoise(noise, "bandpass", 1800, 0.45, 1.35);
    this.rainFilter = rain.filter;
    this.rainGain = rain.gain;

    // Wind: a body that rises with speed, hiss over the glass near the limit,
    // and a low roar from whatever hangs in the airflow.
    const wind = this.loopNoise(noise, "bandpass", 420, 0.5, 1);
    this.windFilter = wind.filter;
    this.windGain = wind.gain;
    this.hissGain = this.loopNoise(noise, "highpass", 2600, 0.5, 1.13).gain;
    this.dragGain = this.loopNoise(noise, "bandpass", 210, 0.9, 0.87).gain;

    // Separated flow beats on the tail a few times a second.
    const buffet = this.loopNoise(noise, "lowpass", 130, 1.6, 0.7);
    this.buffetGain = buffet.gain;
    const beat = this.ctx.createOscillator();
    beat.frequency.value = 11;
    const beatDepth = this.ctx.createGain();
    beatDepth.gain.value = 0.6;
    const beaten = this.ctx.createGain();
    beat.connect(beatDepth).connect(beaten.gain);
    buffet.gain.disconnect();
    buffet.gain.connect(beaten).connect(this.sfxGain);
    beat.start();

    const roll = this.loopNoise(noise, "lowpass", 160, 1.1, 0.8);
    this.rollFilter = roll.filter;
    this.rollGain = roll.gain;

    // Cessna stall horn: a reed in the wing root, blown by the airflow.
    this.hornGain = this.reed([466, 469, 934], 1100, 3);
    // Overspeed and overload warning.
    this.stressGain = this.reed([840, 1260], 1500, 2);

    this.gearPump = this.motor([118, 236, 1180], 900);
    this.flapMotor = this.motor([205, 412], 1300);
  }

  /** A steady buzzing tone, silent until its gain is raised. */
  private reed(freqs: readonly number[], centre: number, q: number): GainNode {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = centre;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = f;
      osc.connect(filter);
      osc.start();
    }
    filter.connect(gain).connect(this.sfxGain!);
    return gain;
  }

  private motor(freqs: readonly number[], cutoff: number): Motor {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const osc = freqs.map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 0 ? "sawtooth" : "triangle";
      o.frequency.value = f;
      const level = ctx.createGain();
      level.gain.value = 1 / (1 + i * 1.6);
      o.connect(level).connect(filter);
      o.start();
      return o;
    });
    filter.connect(gain).connect(this.sfxGain!);
    return { osc, gain, on: false };
  }

  /** Spin a motor up or down; true on the frame it stops. */
  private runMotor(m: Motor, on: boolean, level: number): boolean {
    if (m.on === on) return false;
    m.on = on;
    const t = this.ctx!.currentTime;
    m.gain.gain.setTargetAtTime(on ? level : 0, t, on ? 0.05 : 0.035);
    for (const o of m.osc) {
      o.detune.cancelScheduledValues(t);
      if (on) o.detune.setValueAtTime(-900, t);
      o.detune.setTargetAtTime(on ? 0 : -900, t, on ? 0.09 : 0.06);
    }
    return !on;
  }

  /**
   * Play recorded tower phrases, with the engine turned down meanwhile.
   * Resolves with the length in seconds; 0 when nothing can be heard.
   */
  async transmit(urls: readonly string[]): Promise<number> {
    if (!this.ctx || !this.noise || !this.master || !this.sfxGain) return 0;
    if (!this.radio) {
      this.radioGain = this.ctx.createGain();
      this.radioGain.connect(this.master);
      this.radio = new RadioVoice(this.ctx, this.radioGain, this.noise);
    }
    if (!this.enabled) return 0;
    this.radioGain!.gain.value = 1;
    const seconds = await this.radio.play(urls);
    if (seconds > 0) {
      const t = this.ctx.currentTime;
      const g = this.sfxGain.gain;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0.5, t, 0.08);
      g.setTargetAtTime(this.enabled ? 0.9 : 0, t + seconds, 0.3);
    }
    return seconds;
  }

  /** Cut the tower off mid-sentence. */
  stopRadio(): void {
    this.radio?.stop();
    if (this.sfxGain) {
      this.sfxGain.gain.cancelScheduledValues(0);
      this.applyGains();
    }
  }

  /** Endless filtered noise, silent until its gain is raised. */
  private loopNoise(
    buffer: AudioBuffer, type: BiquadFilterType, freq: number, q: number, rate: number,
  ): { filter: BiquadFilterNode; gain: GainNode } {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = rate;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.sfxGain!);
    src.start();
    return { filter, gain };
  }

  /** One burst of filtered noise whose pitch falls from `from` to `to` Hz. */
  private burst(from: number, to: number, dur: number, peak: number, type: BiquadFilterType, q: number, echo = 0, when = 0): void {
    if (!this.ctx || !this.sfxGain || !this.noise) return;
    const t0 = this.ctx.currentTime + when;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(from, t0);
    filter.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(gain).connect(this.sfxGain);
    if (echo > 0 && this.echo) {
      const send = this.ctx.createGain();
      send.gain.value = echo;
      gain.connect(send).connect(this.echo);
    }
    src.start(t0, Math.random() * 2);
    src.stop(t0 + dur + 0.05);
  }

  /** Sliding wreckage and burning fuel, both 0..1. */
  setWreckAudio(scrape: number, fire: number): void {
    if (!this.ctx || !this.scrapeGain || !this.fireGain) return;
    const t = this.ctx.currentTime;
    this.scrapeGain.gain.setTargetAtTime(scrape * 0.55, t, 0.05);
    this.fireGain.gain.setTargetAtTime(fire * 0.3, t, 0.3);
  }

  /** Continuous rainfall ambience over the airframe, 0..1. */
  setWeatherAudio(rain: number, active: boolean): void {
    if (!this.ctx || !this.rainGain || !this.rainFilter) return;
    const t = this.ctx.currentTime;
    const level = active && this.enabled ? clamp(rain, 0, 1) : 0;
    this.rainFilter.frequency.setTargetAtTime(1250 + level * 1450, t, 0.15);
    this.rainGain.gain.setTargetAtTime(level * 0.28, t, 0.18);
  }

  /** Rolling distant-to-close thunderclap; `distance01` 0 = close, 1 = far. */
  thunder(distance01: number): void {
    if (!this.enabled || !this.sfxGain || !this.ctx) return;
    const d = clamp(distance01, 0, 1);
    const loud = 1 - d * 0.65;
    if (d < 0.42) {
      // Sharp overhead crack for close lightning strikes.
      this.burst(1900, 160, 0.55, 0.55 * loud, "bandpass", 0.7, 0.85, 0);
    }
    this.burst(340 - d * 140, 48, 2.2 + d * 1.4, 0.62 * loud, "lowpass", 0.65, 0.9, 0.04);
    this.burst(220, 42, 2.8 + d * 1.2, 0.42 * loud, "lowpass", 0.8, 0.75, 0.38);
    this.voice(44 - d * 10, 1.4, "sine", 0.38 * loud, this.sfxGain, 0.02);
  }

  /** Per-frame update. Every parameter glides, so nothing clicks. */
  setFlightAudio(s: FlightAudioTelemetry): void {
    if (!this.ctx || !this.engine) return;
    const t = this.ctx.currentTime;
    const ease = 0.06;
    this.engine.update(s);

    const wind = s.running ? clamp(s.speedFrac, 0, 1.2) : 0;
    // Gusts keep the wind alive.
    const gust = 1 + 0.12 * Math.sin(t * 0.9) + 0.08 * Math.sin(t * 2.3 + 2);
    this.windFilter!.frequency.setTargetAtTime(260 + wind * 1050, t, ease);
    this.windGain!.gain.setTargetAtTime(wind * wind * 1.1 * gust, t, ease);
    this.hissGain!.gain.setTargetAtTime(wind ** 3 * 0.42 * gust, t, ease);
    const drag = clamp(s.gear * 0.6 + s.flaps * 0.9, 0, 1.3);
    this.dragGain!.gain.setTargetAtTime(drag * wind * wind * 2.6, t, ease);

    const stall = s.running ? clamp(s.stallIntensity, 0, 1) : 0;
    this.hornGain!.gain.setTargetAtTime(stall > 0 ? 0.05 + 0.1 * stall : 0, t, 0.05);
    this.buffetGain!.gain.setTargetAtTime(stall > 0.7 ? (stall - 0.7) * 2.4 : 0, t, ease);

    const roll = s.running ? clamp(s.groundRollFrac, 0, 1) : 0;
    this.rollFilter!.frequency.setTargetAtTime(90 + roll * 260, t, ease);
    this.rollGain!.gain.setTargetAtTime(Math.sqrt(roll) * 0.5, t, ease);

    const pulse = s.overLimit && s.running && Math.sin(t * 24) > 0 ? 0.09 : 0;
    this.stressGain!.gain.setTargetAtTime(pulse, t, 0.02);

    if (this.runMotor(this.gearPump!, s.running && s.gearMoving, 0.15) && s.running) {
      // The uplocks or downlocks snap home.
      this.burst(1400, 240, 0.09, 0.5, "bandpass", 1.4);
      this.voice(88, 0.16, "sine", 0.5, this.sfxGain!);
    }
    this.runMotor(this.flapMotor!, s.running && s.flapsMoving, 0.1);
  }

  setVolume(v: number): void {
    this.volume = v;
    this.applyGains();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.applyGains();
    if (!on) this.stopRadio();
  }

  setMusicEnabled(on: boolean): void {
    this.musicEnabled = on;
    this.applyGains();
  }

  // --- low-level voice ----------------------------------------------------
  private voice(
    freq: number,
    dur: number,
    type: OscType,
    peak: number,
    dest: GainNode,
    when = 0,
    detune = 0,
  ): void {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    osc.detune.value = detune;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  // --- sound effects ------------------------------------------------------
  /** The impact: a deep blow, crushed metal, and its echo off the mountains. */
  crash(): void {
    if (!this.enabled || !this.sfxGain) return;
    this.voice(46, 1.1, "sine", 1, this.sfxGain);
    this.voice(71, 0.5, "triangle", 0.6, this.sfxGain, 0.01);
    this.burst(5200, 180, 0.9, 1, "lowpass", 0.5, 0.8);
    this.burst(2400, 700, 0.5, 0.7, "bandpass", 1.8, 0.5, 0.05);
    this.burst(3600, 1500, 0.35, 0.4, "bandpass", 3, 0.3, 0.16);
  }

  private lastMetal = 0;

  /** Sheet metal hitting or tearing. Rate-limited: a wreck makes many at once. */
  metal(strength: number, pitch: number): void {
    if (!this.enabled || !this.sfxGain || !this.ctx) return;
    if (this.ctx.currentTime - this.lastMetal < 0.045) return;
    this.lastMetal = this.ctx.currentTime;
    const f = pitch * (0.8 + Math.random() * 0.5);
    this.burst(f * 3.2, f, 0.18 + strength * 0.4, 0.15 + strength * 0.75, "bandpass", 2.2);
    this.voice(f * 0.23, 0.16 + strength * 0.25, "triangle", 0.5 * strength + 0.02, this.sfxGain);
  }

  /** Fuel going up: a deep thump under a long falling roar. */
  explosion(strength: number): void {
    if (!this.enabled || !this.sfxGain) return;
    this.burst(900, 70, 2.4, Math.min(1, 0.9 * strength), "lowpass", 0.6, 1);
    this.burst(3200, 300, 0.25, 0.6 * strength, "lowpass", 0.5, 0.6);
    this.voice(41, 1.3, "sine", 0.95, this.sfxGain);
  }

  splash(strength: number): void {
    if (!this.enabled) return;
    this.burst(2600, 420, 0.5 + strength, 0.2 + 0.6 * strength, "bandpass", 0.5);
  }

  /** Tyres spinning up on the ground, then the weight on them. `sink` in m/s. */
  touchdown(sink: number): void {
    if (!this.enabled || !this.sfxGain) return;
    const k = clamp(sink / 3, 0.15, 1);
    // The two main wheels never land at the same instant.
    for (const [when, pitch] of [[0, 1], [0.07, 1.12]]) {
      this.burst(1900 * pitch, 980 * pitch, 0.14, 0.22 + 0.3 * k, "bandpass", 7, 0, when);
      this.burst(420, 90, 0.2, 0.35 + 0.5 * k, "lowpass", 0.8, 0, when);
    }
    this.voice(58, 0.26, "sine", 0.25 + 0.6 * k, this.sfxGain, 0.01);
  }

  /** Small, soft switch. */
  click(): void {
    if (!this.enabled || !this.sfxGain) return;
    this.burst(3800, 1900, 0.028, 0.3, "bandpass", 1.2);
    this.voice(1150, 0.045, "sine", 0.07, this.sfxGain);
  }

  startMusic(): void {
    this.music?.start();
  }

  stopMusic(): void {
    this.music?.stop();
  }
}

let engine: AudioEngine | null = null;

/** Get the process-wide audio engine (created on first use). */
export const audio = (): AudioEngine => {
  if (!engine) engine = new AudioEngine();
  return engine;
};
