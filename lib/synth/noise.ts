/** Stereo pink noise whose channels have nothing in common, as a seamless loop. */
export function pinkNoise(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.round(ctx.sampleRate * seconds);
  const overlap = Math.round(ctx.sampleRate * 0.25);
  const buffer = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(n + overlap);
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      a = 0.99765 * a + w * 0.099046;
      b = 0.963 * b + w * 0.2965164;
      c = 0.57 * c + w * 1.0526913;
      raw[i] = (a + b + c + w * 0.1848) * 0.16;
    }
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < n; i++) data[i] = raw[i];
    // Fade what follows the end into the start, so the seam is silent.
    for (let i = 0; i < overlap; i++) {
      const t = (i / overlap) * (Math.PI / 2);
      data[i] = raw[i] * Math.sin(t) + raw[n + i] * Math.cos(t);
    }
  }
  return buffer;
}

/** Echo of a wide valley: a few late reflections inside a long soft tail. */
export function valleyEcho(ctx: BaseAudioContext): AudioBuffer {
  const n = Math.round(ctx.sampleRate * 2.6);
  const buffer = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let soft = 0;
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate;
      // Air swallows the high notes first.
      soft += (Math.random() * 2 - 1 - soft) * (0.06 + 0.5 * Math.exp(-t * 2.2));
      let level = 0.5 * Math.exp(-t * 2.4) * Math.min(1, t / 0.03);
      for (const [at, strength] of [[0.31, 0.9], [0.52, 0.6], [0.87, 0.4], [1.3, 0.22]]) {
        const d = t - at - ch * 0.023;
        if (d > 0) level += strength * Math.exp(-d * 26);
      }
      data[i] = soft * level;
    }
  }
  return buffer;
}
