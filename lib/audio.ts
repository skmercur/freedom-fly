/**
 * AudioEngine — Procedural Web Audio API Aviation Synthesizer.
 *
 * Synthesizes 100% of engine, propeller blade-pass, aerodynamic wind shear,
 * stall buffet rumble, overstress warning, wheel ground roll, flap actuator,
 * touchdown, crashes (impacts, tearing, scraping, fire), UI clicks, and ambient music with zero audio file downloads.
 */

import { RadioVoice } from "@/lib/radioVoice";

type OscType = OscillatorType;

export interface FlightAudioTelemetry {
  rpmFrac: number;
  speedFrac: number;
  stallIntensity: number;
  overLimit: boolean;
  groundRollFrac: number;
}

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;

  private enabled = true;
  private musicEnabled = true;
  private volume = 0.7;

  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private nextNoteTime = 0;
  private step = 0;

  // Continuous multi-harmonic piston + propeller voices
  private engineOsc: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineHarm: OscillatorNode | null = null;
  private propLfo: OscillatorNode | null = null;
  private propLfoDepth: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  // Aerodynamic wind + stall buffet + ground roll + overstress warning
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private buffetFilter: BiquadFilterNode | null = null;
  private buffetGain: GainNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;
  private stressOsc: OscillatorNode | null = null;
  private stressGain: GainNode | null = null;

  // Wreck: shared noise plus looping scrape and fire voices
  private noise: AudioBuffer | null = null;
  private scrapeGain: GainNode | null = null;
  private fireGain: GainNode | null = null;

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
      this.master.connect(this.ctx.destination);
      this.createFlightSynth();
      this.applyGains();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private applyGains(): void {
    if (!this.master || !this.musicGain || !this.sfxGain) return;
    this.master.gain.value = this.volume;
    this.sfxGain.gain.value = this.enabled ? 0.9 : 0;
    this.musicGain.gain.value = this.musicEnabled ? 0.24 : 0;
  }

  /**
   * Build the always-running procedural aviation audio graph (silent until the
   * sim feeds telemetry).
   */
  private createFlightSynth(): void {
    if (!this.ctx || !this.sfxGain) return;
    const t0 = this.ctx.currentTime;

    // 1. Multi-harmonic piston + blade-pass AM propeller synth
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    // Modulated amp stage for propeller blade-pass flutter
    const propModGain = this.ctx.createGain();
    propModGain.gain.value = 0.85;
    this.propLfo = this.ctx.createOscillator();
    this.propLfo.type = "sine";
    this.propLfo.frequency.value = 22;
    this.propLfoDepth = this.ctx.createGain();
    this.propLfoDepth.gain.value = 0.14;
    this.propLfo.connect(this.propLfoDepth).connect(propModGain.gain);

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 220;
    this.engineFilter.Q.value = 1.4;

    // Fundamental piston sawtooth
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = "sawtooth";
    this.engineOsc.frequency.value = 48;

    // RPM-tracked sub-harmonic square (fixed: now tracks engineOsc frequency!)
    this.engineSub = this.ctx.createOscillator();
    this.engineSub.type = "square";
    this.engineSub.frequency.value = 24;
    this.engineSub.detune.value = 7;
    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.36;

    // 2nd harmonic cylinder firing buzz
    this.engineHarm = this.ctx.createOscillator();
    this.engineHarm.type = "triangle";
    this.engineHarm.frequency.value = 96;
    const harmGain = this.ctx.createGain();
    harmGain.gain.value = 0.28;

    this.engineOsc.connect(this.engineFilter);
    this.engineSub.connect(subGain).connect(this.engineFilter);
    this.engineHarm.connect(harmGain).connect(this.engineFilter);
    this.engineFilter
      .connect(propModGain)
      .connect(this.engineGain)
      .connect(this.sfxGain);

    this.engineOsc.start(t0);
    this.engineSub.start(t0);
    this.engineHarm.start(t0);
    this.propLfo.start(t0);

    // 2. Shared looped pink-ish noise buffer (wind, stall buffet, ground roll)
    const seconds = 2;
    const len = this.ctx.sampleRate * seconds;
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 1.4));
    }

    this.noise = buffer;
    this.scrapeGain = this.loopNoise(buffer, "bandpass", 1350, 1.8, 1.7);
    this.fireGain = this.loopNoise(buffer, "lowpass", 480, 0.7, 0.55);

    // Wind rush bandpass
    const windNoise = this.ctx.createBufferSource();
    windNoise.buffer = buffer;
    windNoise.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.frequency.value = 500;
    this.windFilter.Q.value = 0.65;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    windNoise
      .connect(this.windFilter)
      .connect(this.windGain)
      .connect(this.sfxGain);
    windNoise.start(t0);

    // Stall aerodynamic buffet rumble (lowpass turbulent shudder)
    const buffetNoise = this.ctx.createBufferSource();
    buffetNoise.buffer = buffer;
    buffetNoise.loop = true;
    this.buffetFilter = this.ctx.createBiquadFilter();
    this.buffetFilter.type = "lowpass";
    this.buffetFilter.frequency.value = 115;
    this.buffetFilter.Q.value = 2.6;
    this.buffetGain = this.ctx.createGain();
    this.buffetGain.gain.value = 0;
    buffetNoise
      .connect(this.buffetFilter)
      .connect(this.buffetGain)
      .connect(this.sfxGain);
    buffetNoise.start(t0);

    // Landing gear / runway rolling rumble
    const rollNoise = this.ctx.createBufferSource();
    rollNoise.buffer = buffer;
    rollNoise.loop = true;
    this.rollFilter = this.ctx.createBiquadFilter();
    this.rollFilter.type = "bandpass";
    this.rollFilter.frequency.value = 90;
    this.rollFilter.Q.value = 1.1;
    this.rollGain = this.ctx.createGain();
    this.rollGain.gain.value = 0;
    rollNoise
      .connect(this.rollFilter)
      .connect(this.rollGain)
      .connect(this.sfxGain);
    rollNoise.start(t0);

    // Airframe overstress / stall caution tone (subtle pulsing horn)
    this.stressOsc = this.ctx.createOscillator();
    this.stressOsc.type = "sawtooth";
    this.stressOsc.frequency.value = 840;
    const stressFilter = this.ctx.createBiquadFilter();
    stressFilter.type = "bandpass";
    stressFilter.frequency.value = 1100;
    this.stressGain = this.ctx.createGain();
    this.stressGain.gain.value = 0;
    this.stressOsc
      .connect(stressFilter)
      .connect(this.stressGain)
      .connect(this.sfxGain);
    this.stressOsc.start(t0);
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
  ): GainNode {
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
    return gain;
  }

  /** One burst of filtered noise whose pitch falls from `from` to `to` Hz. */
  private burst(from: number, to: number, dur: number, peak: number, type: BiquadFilterType, q: number): void {
    if (!this.ctx || !this.sfxGain || !this.noise) return;
    const t0 = this.ctx.currentTime;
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
    src.start(t0, Math.random() * 1.2);
    src.stop(t0 + dur + 0.05);
  }

  /** Sliding wreckage and burning fuel, both 0..1. */
  setWreckAudio(scrape: number, fire: number): void {
    if (!this.ctx || !this.scrapeGain || !this.fireGain) return;
    const t = this.ctx.currentTime;
    this.scrapeGain.gain.setTargetAtTime(scrape * 0.55, t, 0.05);
    this.fireGain.gain.setTargetAtTime(fire * 0.3, t, 0.3);
  }

  /**
   * Per-frame update from the engine/sim. Uses exponential `setTargetAtTime`
   * smoothing so parameters never zipper-click.
   */
  setFlightAudio(telemetry: FlightAudioTelemetry): void {
    if (!this.ctx || !this.engineOsc) return;
    const { rpmFrac, speedFrac, stallIntensity, overLimit, groundRollFrac } =
      telemetry;
    const t = this.ctx.currentTime;
    const ease = 0.055;
    const running = rpmFrac > 0.02;

    const fundFreq = 40 + rpmFrac * 78;
    this.engineOsc.frequency.setTargetAtTime(fundFreq, t, ease);
    this.engineSub!.frequency.setTargetAtTime(fundFreq * 0.5, t, ease);
    this.engineHarm!.frequency.setTargetAtTime(fundFreq * 2.0, t, ease);
    // 2-blade prop blade-pass frequency (RPM/60 * 2 ≈ 21..90 Hz)
    this.propLfo!.frequency.setTargetAtTime(18 + rpmFrac * 68, t, ease);
    this.propLfoDepth!.gain.setTargetAtTime(0.08 + rpmFrac * 0.14, t, ease);

    this.engineFilter!.frequency.setTargetAtTime(170 + rpmFrac * 760, t, ease);
    this.engineGain!.gain.setTargetAtTime(
      running ? 0.07 + 0.25 * rpmFrac : 0,
      t,
      ease,
    );

    const wind = Math.min(1, Math.max(0, speedFrac));
    this.windFilter!.frequency.setTargetAtTime(360 + wind * 1850, t, ease);
    this.windGain!.gain.setTargetAtTime(wind * wind * 0.28, t, ease);

    const buffet = running ? Math.min(1, Math.max(0, stallIntensity)) : 0;
    this.buffetFilter!.frequency.setTargetAtTime(85 + buffet * 95, t, ease);
    this.buffetGain!.gain.setTargetAtTime(buffet * 0.34, t, ease);

    const roll = running ? Math.min(1, Math.max(0, groundRollFrac)) : 0;
    this.rollFilter!.frequency.setTargetAtTime(65 + roll * 110, t, ease);
    this.rollGain!.gain.setTargetAtTime(roll * 0.26, t, ease);

    // Subtle pulsing caution tone when exceeding G-limits or flap VFE
    const pulse = overLimit && running ? (Math.sin(t * 24) > 0 ? 0.065 : 0.01) : 0;
    this.stressGain!.gain.setTargetAtTime(pulse, t, 0.025);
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
  /** Electric flap actuator servo hum on notch change. */
  flapMove(extending: boolean): void {
    if (!this.enabled || !this.sfxGain || !this.ctx) return;
    const t0 = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(extending ? 240 : 300, t0);
    osc.frequency.linearRampToValueAtTime(extending ? 195 : 345, t0 + 0.24);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
    osc.connect(gain).connect(this.sfxGain);
    osc.start(t0);
    osc.stop(t0 + 0.28);
  }

  /** Electro-hydraulic landing gear pump & uplock clunk (Cessna 210). */
  gearMove(extending: boolean): void {
    if (!this.enabled || !this.sfxGain || !this.ctx) return;
    const t0 = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sawtooth";
    const filt = this.ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.frequency.value = 420;
    osc.frequency.setValueAtTime(extending ? 145 : 175, t0);
    osc.frequency.linearRampToValueAtTime(extending ? 120 : 195, t0 + 0.65);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.68);
    osc.connect(filt).connect(gain).connect(this.sfxGain);
    osc.start(t0);
    osc.stop(t0 + 0.72);
    // Mechanical downlock / uplock clunk
    this.voice(95, 0.14, "sine", 0.45, this.sfxGain, 0.66);
  }

  /** Terrain impact: layered low-end boom with metallic crunch tail. */
  crash(): void {
    if (!this.enabled || !this.sfxGain) return;
    this.voice(56, 0.95, "sine", 0.9, this.sfxGain);
    this.voice(132, 0.52, "sawtooth", 0.7, this.sfxGain, 0.01);
    this.voice(94, 0.72, "square", 0.35, this.sfxGain, 0.05);
    this.voice(310, 0.28, "sawtooth", 0.3, this.sfxGain, 0.03);
    this.voice(480, 0.16, "triangle", 0.22, this.sfxGain, 0.07);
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
    this.burst(900, 70, 2.4, Math.min(1, 0.75 * strength), "lowpass", 0.6);
    this.voice(41, 1.3, "sine", 0.95, this.sfxGain);
  }

  splash(strength: number): void {
    if (!this.enabled) return;
    this.burst(2600, 420, 0.5 + strength, 0.2 + 0.6 * strength, "bandpass", 0.5);
  }

  /** Wheels-on-ground thump for a successful landing. */
  touchdown(): void {
    if (!this.enabled || !this.sfxGain) return;
    this.voice(72, 0.24, "sine", 0.62, this.sfxGain);
    this.voice(190, 0.12, "triangle", 0.28, this.sfxGain, 0.02);
  }

  /** Crisp UI click feedback. */
  click(): void {
    if (!this.enabled || !this.sfxGain) return;
    this.voice(660, 0.075, "square", 0.28, this.sfxGain);
  }

  // --- background music ---------------------------------------------------
  private static readonly PATTERN = [
    // Am - F - C - G soaring arpeggio (16 steps)
    220, 261.6, 329.6, 261.6, 174.6, 220, 261.6, 220, 261.6, 329.6, 392, 329.6,
    196, 246.9, 293.7, 246.9,
  ];

  startMusic(): void {
    if (!this.ctx || this.musicTimer) return;
    this.nextNoteTime = this.ctx.currentTime;
    this.step = 0;
    this.musicTimer = setInterval(() => this.schedule(), 25);
  }

  stopMusic(): void {
    if (this.musicTimer) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private schedule(): void {
    if (!this.ctx || !this.musicGain) return;
    const spb = 0.16;
    while (this.nextNoteTime < this.ctx.currentTime + 0.1) {
      const note = AudioEngine.PATTERN[this.step % AudioEngine.PATTERN.length];
      const when = this.nextNoteTime - this.ctx.currentTime;
      this.voice(note, 0.24, "triangle", 0.45, this.musicGain, when);
      if (this.step % 4 === 0) {
        this.voice(note / 2, 0.55, "sine", 0.55, this.musicGain, when);
      }
      this.step += 1;
      this.nextNoteTime += spb;
    }
  }
}

let engine: AudioEngine | null = null;

/** Get the process-wide audio engine (created on first use). */
export const audio = (): AudioEngine => {
  if (!engine) engine = new AudioEngine();
  return engine;
};
