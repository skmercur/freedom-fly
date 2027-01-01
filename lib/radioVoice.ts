import { clamp } from "@/lib/math";

/** Silence kept around a recording when its ends are trimmed (seconds). */
const MARGIN = 0.03;
/** Pause between two phrases of one transmission (seconds). */
const GAP = 0.07;
const TARGET_RMS = 0.16;

interface Clip {
  buffer: AudioBuffer;
  /** Spoken part of the recording (seconds). */
  from: number;
  length: number;
  gain: number;
}

/** Find the spoken part and a gain that puts every recording at one level. */
function analyse(buffer: AudioBuffer): Clip {
  const data = buffer.getChannelData(0);
  const quiet = 0.012;
  let a = 0;
  let b = data.length - 1;
  while (a < b && Math.abs(data[a]) < quiet) a++;
  while (b > a && Math.abs(data[b]) < quiet) b--;
  let sum = 0;
  for (let i = a; i <= b; i++) sum += data[i] * data[i];
  const rms = Math.sqrt(sum / Math.max(1, b - a));
  const from = Math.max(0, a / buffer.sampleRate - MARGIN);
  return {
    buffer,
    from,
    length: Math.min(buffer.duration, b / buffer.sampleRate + MARGIN) - from,
    gain: clamp(TARGET_RMS / Math.max(rms, 1e-3), 0.3, 4),
  };
}

/**
 * A VHF receiver: plays recorded phrases back to back through a narrow band,
 * light overdrive and carrier hiss, with a squelch tail at the end.
 */
export class RadioVoice {
  private readonly input: GainNode;
  private readonly hiss: GainNode;
  private readonly clips = new Map<string, Promise<Clip | null>>();
  private playing: AudioBufferSourceNode[] = [];
  /** Raised by every new or cancelled transmission; late downloads check it. */
  private ticket = 0;

  constructor(
    private readonly ctx: AudioContext,
    out: AudioNode,
    noise: AudioBuffer,
  ) {
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = 380;
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 2900;
    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 1700;
    presence.gain.value = 5;
    const drive = ctx.createWaveShaper();
    const curve = new Float32Array(257);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i - 128) / 128) * 2.6) * 0.72;
    drive.curve = curve;

    this.input = ctx.createGain();
    this.input.connect(high).connect(drive).connect(presence).connect(low).connect(out);

    this.hiss = ctx.createGain();
    this.hiss.gain.value = 0;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    src.connect(this.hiss).connect(high);
    src.start();
  }

  /** Download and decode ahead of time; a failed clip is tried again later. */
  load(url: string): Promise<Clip | null> {
    let clip = this.clips.get(url);
    if (!clip) {
      clip = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((data) => this.ctx.decodeAudioData(data))
        .then(analyse)
        .catch(() => {
          this.clips.delete(url);
          return null;
        });
      this.clips.set(url, clip);
    }
    return clip;
  }

  /** Transmit; resolves with its length in seconds, or 0 if it was cut off. */
  async play(urls: readonly string[]): Promise<number> {
    this.stop();
    const ticket = this.ticket;
    const clips = await Promise.all(urls.map((u) => this.load(u)));
    if (ticket !== this.ticket) return 0;

    const start = this.ctx.currentTime + 0.05;
    let t = start + 0.12;
    for (const clip of clips) {
      if (!clip) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = clip.buffer;
      const gain = this.ctx.createGain();
      gain.gain.value = clip.gain;
      src.connect(gain).connect(this.input);
      src.start(t, clip.from, clip.length);
      src.onended = () => gain.disconnect();
      this.playing.push(src);
      t += clip.length + GAP;
    }
    if (this.playing.length === 0) return 0;

    const hiss = this.hiss.gain;
    hiss.setValueAtTime(0.03, start);
    hiss.setValueAtTime(0.16, t);
    hiss.setValueAtTime(0, t + 0.09);
    return t + 0.1 - this.ctx.currentTime;
  }

  stop(): void {
    this.ticket++;
    for (const src of this.playing) src.stop();
    this.playing = [];
    this.hiss.gain.cancelScheduledValues(0);
    this.hiss.gain.value = 0;
  }
}
