import { describe, expect, it } from "vitest";
import { AdaptiveResolution } from "@/game/systems/adaptiveResolution";
import { pickTier } from "@/game/systems/quality";
import { input, resetInput, setStickAxis } from "@/game/systems/input";
import { blend, renderExhaust, renderPropeller, RENDERED_RPM } from "@/lib/synth/engineModel";

describe("device profile", () => {
  it("gives phones and tablets the light profile", () => {
    expect(pickTier("auto", { coarsePointer: true, mobile: false })).toBe("light");
    expect(pickTier("auto", { coarsePointer: false, mobile: true })).toBe("light");
    expect(pickTier("auto", { coarsePointer: false, mobile: false })).toBe("full");
  });
  it("lets the player override it", () => {
    expect(pickTier("full", { coarsePointer: true, mobile: true })).toBe("full");
    expect(pickTier("light", { coarsePointer: false, mobile: false })).toBe("light");
  });
});

describe("adaptive resolution", () => {
  /** Run for some seconds with a frame rate that depends on the scale. */
  const run = (fps: (scale: number, detail: number) => number, seconds: number, min = 0.5) => {
    const a = new AdaptiveResolution(min);
    for (let t = 0; t < seconds * 1000; t += 1000 / fps(a.scale, a.detail)) a.frame(t);
    return a;
  };
  it("keeps full resolution at 60 fps", () => expect(run(() => 60, 60).scale).toBe(1));
  it("lowers it until the frame rate is good, within its limit", () => {
    const { scale, detail } = run((s) => Math.min(60, 30 / (s * s)), 60);
    expect(detail).toBe(1);
    expect(scale).toBeLessThan(0.9);
    expect(scale).toBeGreaterThanOrEqual(0.5);
  });
  it("does not blur the picture on a display capped at 30 Hz", () => {
    const a = run(() => 30, 60);
    expect(a.scale).toBeCloseTo(1);
    expect(a.detail).toBeCloseTo(1);
  });
  it("simplifies the scene, not the picture, when the processor is too slow", () => {
    const a = run((_, d) => 8 / d, 60);
    expect(a.scale).toBeCloseTo(1);
    expect(a.detail).toBeLessThan(0.6);
  });
  it("uses both when a phone is slow at everything", () => {
    const a = run((s, d) => 7 / (s * s * d), 90);
    expect(a.scale).toBe(0.5);
    expect(a.detail).toBeLessThan(0.7);
  });
});

describe("touch stick", () => {
  it("adds coordinated rudder to a bank", () => {
    resetInput();
    setStickAxis(1, 0);
    expect(Math.abs(input.yaw)).toBeCloseTo(0.2, 1);
    resetInput();
    expect(input.yaw).toBeCloseTo(0);
  });
});

describe("engine sound", () => {
  it("crossfades between neighbouring speeds at constant power", () => {
    const gains = new Float32Array(RENDERED_RPM.length);
    for (let rpm = 400; rpm < 3000; rpm += 37) {
      blend(rpm, RENDERED_RPM, gains);
      expect(gains.reduce((s, g) => s + g * g, 0)).toBeCloseTo(1, 1);
      expect(gains.filter((g) => g > 0.001).length).toBeLessThanOrEqual(2);
    }
  });
  it("renders loops without a seam or clipping", () => {
    for (const render of [renderExhaust, renderPropeller]) {
      const { left: data } = render(1550, 11025);
      let peak = 0;
      let jump = 0;
      for (let i = 1; i < data.length; i++) {
        peak = Math.max(peak, Math.abs(data[i]));
        jump = Math.max(jump, Math.abs(data[i] - data[i - 1]));
      }
      expect(peak).toBeGreaterThan(0.05);
      expect(Number.isFinite(peak)).toBe(true);
      expect(Math.abs(data[0] - data[data.length - 1])).toBeLessThanOrEqual(jump);
    }
  });
});
