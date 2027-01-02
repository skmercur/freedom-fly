"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { audio } from "@/lib/audio";
import {
  LIGHT_LABELS,
  LIGHT_MODES,
  TIME_LABELS,
  TIME_MODES,
  WEATHER_LABELS,
  WEATHER_MODES,
  WIND_LABELS,
  WIND_ORDER,
} from "@/lib/options";
import { useSettingsStore } from "@/stores/settingsStore";

/** Frosted-glass container used by every menu panel. */
export function GlassPanel({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-3xl border border-white/10 bg-white/[0.06] shadow-2xl shadow-black/40 backdrop-blur-2xl touch:bg-slate-900/85 touch:backdrop-blur-none ${className}`}
    >
      {children}
    </div>
  );
}

/** A labelled row of mutually exclusive choices. */
export function Choice<T extends string>({
  label,
  options,
  labels,
  value,
  onChange,
}: {
  label: string;
  options: readonly T[];
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="rounded-2xl bg-white/5 px-4 py-3">
      <div className="mb-2 text-left font-medium text-white/85">{label}</div>
      <div role="group" aria-label={label} className="flex gap-1">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={o === value}
            onClick={() => onChange(o)}
            className={`min-h-9 flex-1 rounded-lg px-1 text-xs sm:text-sm font-medium transition-colors ${
              o === value
                ? "bg-teal-400 text-slate-900"
                : "bg-white/10 text-white/85 hover:bg-white/20"
            }`}
          >
            {labels[o]}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Wind, time, weather and light switches, shown in the settings and while paused. */
export function FlightOptions() {
  const timeMode = useSettingsStore((s) => s.timeMode);
  const weatherMode = useSettingsStore((s) => s.weatherMode);
  const windLevel = useSettingsStore((s) => s.windLevel);
  const lights = useSettingsStore((s) => s.lights);
  const setTimeMode = useSettingsStore((s) => s.setTimeMode);
  const setWeatherMode = useSettingsStore((s) => s.setWeatherMode);
  const setWindLevel = useSettingsStore((s) => s.setWindLevel);
  const setLights = useSettingsStore((s) => s.setLights);
  return (
    <>
      <Choice
        label="Time of day"
        options={TIME_MODES}
        labels={TIME_LABELS}
        value={timeMode}
        onChange={setTimeMode}
      />
      <Choice
        label="Weather"
        options={WEATHER_MODES}
        labels={WEATHER_LABELS}
        value={weatherMode}
        onChange={setWeatherMode}
      />
      <Choice
        label="Wind"
        options={WIND_ORDER}
        labels={WIND_LABELS}
        value={windLevel}
        onChange={setWindLevel}
      />
      <Choice
        label="Aircraft lights"
        options={LIGHT_MODES}
        labels={LIGHT_LABELS}
        value={lights}
        onChange={setLights}
      />
    </>
  );
}

type Variant = "primary" | "ghost" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-gradient-to-r from-teal-400 to-cyan-500 text-slate-900 shadow-lg shadow-cyan-500/30 hover:from-teal-300 hover:to-cyan-400",
  ghost:
    "bg-white/5 text-white/90 border border-white/15 hover:bg-white/10",
  danger:
    "bg-gradient-to-r from-rose-500 to-red-500 text-white shadow-lg shadow-rose-500/30 hover:from-rose-400 hover:to-red-400",
};

/** Animated button that plays a click SFX. */
export function Button({
  children,
  onClick,
  variant = "primary",
  className = "",
  disabled = false,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: Variant;
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <motion.button
      type={type}
      disabled={disabled}
      whileHover={disabled ? undefined : { scale: 1.04 }}
      whileTap={disabled ? undefined : { scale: 0.96 }}
      onClick={() => {
        if (disabled) return;
        audio().click();
        onClick?.();
      }}
      className={`rounded-2xl px-6 py-3 text-base font-semibold tracking-wide transition-colors disabled:opacity-40 ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </motion.button>
  );
}
