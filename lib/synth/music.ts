/**
 * Background music: slow chords under a few plucked notes, never quite the same
 * twice. Notes are scheduled a little ahead of time from a timer.
 */
const BAR = 6.4;
const AHEAD = 0.6;
/** Chords as MIDI notes, bass first: Fmaj9, C, Am7, G. */
const CHORDS: readonly (readonly number[])[] = [
  [41, 57, 60, 64, 67],
  [36, 55, 60, 64, 71],
  [45, 55, 60, 64, 72],
  [43, 55, 59, 62, 69],
];
/** C major pentatonic, which fits every chord above. */
const MELODY = [72, 74, 76, 79, 81, 84] as const;
const hz = (note: number): number => 440 * 2 ** ((note - 69) / 12);

export class Music {
  private timer: ReturnType<typeof setInterval> | null = null;
  private next = 0;
  private bar = 0;
  private step = 2;
  private readonly pad: BiquadFilterNode;
  private readonly pluck: GainNode;

  constructor(
    private readonly ctx: AudioContext,
    out: AudioNode,
    hall: AudioNode,
  ) {
    this.pad = ctx.createBiquadFilter();
    this.pad.type = "lowpass";
    this.pad.frequency.value = 950;
    this.pad.Q.value = 0.4;
    this.pad.connect(out);
    this.pluck = ctx.createGain();
    this.pluck.connect(out);
    const echo = ctx.createDelay(1);
    echo.delayTime.value = BAR / 16;
    const repeat = ctx.createGain();
    repeat.gain.value = 0.38;
    this.pluck.connect(echo).connect(repeat).connect(echo);
    repeat.connect(out);
    const send = ctx.createGain();
    send.gain.value = 0.5;
    this.pad.connect(send);
    this.pluck.connect(send);
    send.connect(hall);
  }

  start(): void {
    if (this.timer) return;
    this.next = this.ctx.currentTime + 0.1;
    this.timer = setInterval(() => this.schedule(), 200);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    // After a suspended tab, carry on from now instead of catching up.
    if (this.next < this.ctx.currentTime) this.next = this.ctx.currentTime + 0.1;
    while (this.next < this.ctx.currentTime + AHEAD) {
      const chord = CHORDS[this.bar % CHORDS.length];
      chord.forEach((note, i) => {
        const level = i === 0 ? 0.34 : 0.13;
        for (const cents of i === 0 ? [0] : [-6, 6]) {
          this.note(hz(note), this.next, BAR * 1.25, BAR * 0.3, level, i === 0 ? "sine" : "sawtooth", this.pad, cents);
        }
      });
      // Silence on some bars lets the landscape breathe.
      if (this.bar % 4 !== 3) {
        for (let k = 0; k < 8; k++) {
          if (Math.random() > 0.42) continue;
          this.step = Math.max(0, Math.min(MELODY.length - 1, this.step + Math.floor(Math.random() * 5) - 2));
          this.note(hz(MELODY[this.step]), this.next + (k * BAR) / 8, 1.5, 0.006, 0.2, "triangle", this.pluck, 0);
        }
      }
      this.bar++;
      this.next += BAR;
    }
  }

  private note(
    freq: number, at: number, length: number, attack: number, level: number,
    type: OscillatorType, out: AudioNode, cents: number,
  ): void {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    osc.detune.value = cents;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + attack);
    gain.gain.setTargetAtTime(0, at + Math.max(attack, length * 0.6), length * 0.13);
    if (attack < 0.05) {
      gain.gain.cancelScheduledValues(at + attack);
      gain.gain.setTargetAtTime(0, at + attack, length * 0.2);
    }
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + length * 1.3);
    osc.onended = () => gain.disconnect();
  }
}
