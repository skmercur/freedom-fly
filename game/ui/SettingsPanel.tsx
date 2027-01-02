"use client";

import { motion } from "framer-motion";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  GRAPHICS_LABELS,
  GRAPHICS_MODES,
  WEATHER_QUALITY_LABELS,
  WEATHER_QUALITY_MODES,
} from "@/lib/options";
import { Button, Choice, FlightOptions, GlassPanel } from "./primitives";

/** A labelled on/off pill switch. */
function Toggle({
  label,
  on,
  onToggle,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3">
      <span className="font-medium text-white/85">{label}</span>
      <button
        onClick={onToggle}
        aria-pressed={on}
        className={`relative h-7 w-12 rounded-full transition-colors ${
          on ? "bg-teal-400" : "bg-white/15"
        }`}
      >
        <motion.span
          layout
          transition={{ type: "spring", stiffness: 500, damping: 32 }}
          className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow ${
            on ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
}

/** Settings: sound, steering, assist, wind, lights and master volume. */
export function SettingsPanel() {
  const toMenu = useGameStore((s) => s.toMenu);
  const {
    soundEnabled,
    musicEnabled,
    mouseSteering,
    flightAssist,
    towerRadio,
    placeNames,
    graphics,
    weatherQuality,
    volume,
    toggleSound,
    toggleMusic,
    toggleMouseSteering,
    toggleFlightAssist,
    toggleTowerRadio,
    togglePlaceNames,
    setGraphics,
    setWeatherQuality,
    setVolume,
  } = useSettingsStore();

  return (
    <motion.div
      className="pointer-events-auto absolute inset-0 flex overflow-y-auto p-6"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ duration: 0.3 }}
    >
      <GlassPanel className="m-auto w-full max-w-md p-6 sm:p-8">
        <h2 className="mb-6 text-center text-3xl font-bold text-white">
          Settings
        </h2>

        <div className="flex flex-col gap-3">
          <Toggle
            label="Sound Effects"
            on={soundEnabled}
            onToggle={toggleSound}
          />
          <Toggle
            label="Music"
            on={musicEnabled}
            onToggle={toggleMusic}
          />
          <div className="touch:hidden">
            <Toggle
              label="Mouse Steering"
              on={mouseSteering}
              onToggle={toggleMouseSteering}
            />
          </div>
          <Toggle
            label="Flight Assist"
            on={flightAssist}
            onToggle={toggleFlightAssist}
          />
          <p className="-mt-1 px-4 text-xs text-white/50">
            Assist levels the wings and prevents stalls. Turn it off for loops
            and rolls.
          </p>
          <Toggle
            label="Tower Radio"
            on={towerRadio}
            onToggle={toggleTowerRadio}
          />
          <Toggle
            label="Place Names"
            on={placeNames}
            onToggle={togglePlaceNames}
          />
          <FlightOptions />
          <Choice
            label="Graphics"
            options={GRAPHICS_MODES}
            labels={GRAPHICS_LABELS}
            value={graphics}
            onChange={(mode) => {
              if (mode === graphics) return;
              setGraphics(mode);
              window.location.reload();
            }}
          />
          <Choice
            label="Weather detail"
            options={WEATHER_QUALITY_MODES}
            labels={WEATHER_QUALITY_LABELS}
            value={weatherQuality}
            onChange={(mode) => {
              if (mode === weatherQuality) return;
              setWeatherQuality(mode);
              window.location.reload();
            }}
          />
          <p className="-mt-1 px-4 text-xs text-white/50">
            Auto picks what suits this device. Graphics or weather detail changes reload the game.
          </p>

          <div className="rounded-2xl bg-white/5 px-4 py-3">
            <div className="mb-2 flex items-center justify-between font-medium text-white/85">
              <span>Volume</span>
              <span className="text-white/50">{Math.round(volume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="h-2 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-teal-400"
            />
          </div>
        </div>

        <div className="mt-8 flex justify-center">
          <Button variant="ghost" onClick={toMenu}>
            Back
          </Button>
        </div>
      </GlassPanel>
    </motion.div>
  );
}
