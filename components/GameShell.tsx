"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { useProgress } from "@react-three/drei";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useKeyboard } from "@/game/hooks/useKeyboard";
import { GameUI } from "@/game/ui/GameUI";
import { terrainReady } from "@/game/systems/terrain";
import { audio } from "@/lib/audio";
import { isTouchDevice, keepAwake, leaveFullScreen } from "@/lib/phone";

/**
 * The WebGL canvas is loaded with `ssr: false` so Three.js never touches the
 * server. Per Next 16, a dynamic import with `ssr: false` must live inside a
 * Client Component — which this is.
 */
const GameCanvas = dynamic(
  () => import("@/components/GameCanvas").then((m) => m.GameCanvas),
  { ssr: false },
);

/**
 * Top-level client orchestrator: owns the DOM/canvas layout, wires global
 * input, drives the loading→menu boot, and keeps the audio engine in sync with
 * settings. It intentionally holds no game state itself.
 */
export function GameShell() {
  const containerRef = useRef<HTMLDivElement>(null);
  const phase = useGameStore((s) => s.phase);
  const toMenu = useGameStore((s) => s.toMenu);
  const soundEnabled = useSettingsStore((s) => s.soundEnabled);
  const musicEnabled = useSettingsStore((s) => s.musicEnabled);
  const volume = useSettingsStore((s) => s.volume);

  // Global input: keyboard flight controls.
  useKeyboard();

  // Boot: hold the loading screen until the models have actually downloaded
  // (useProgress taps three's DefaultLoadingManager), with a floor so the
  // screen doesn't flash on cached loads and a ceiling so a stalled or failed
  // download can never trap the player on it.
  const { active, progress, total } = useProgress();
  const bootAt = useRef(0);
  useEffect(() => {
    bootAt.current = Date.now();
  }, []);
  useEffect(() => {
    if (phase !== "loading") return;
    const downloaded = total > 0 && progress >= 100 && !active;
    // Downloads finish before the workers have built the first terrain tiles.
    const id = setInterval(() => {
      const elapsed = Date.now() - bootAt.current;
      const ready = downloaded && terrainReady() && elapsed > 1200;
      if (ready || elapsed > 25000) toMenu();
    }, 150);
    return () => clearInterval(id);
  }, [phase, active, progress, total, toMenu]);

  // AudioContext can only start after a user gesture. Touch browsers accept the
  // end of a tap, not its start, and may stop the sound again after a call or an
  // app switch, so every gesture checks.
  useEffect(() => {
    const unlock = () => {
      const a = audio();
      if (a.running) return;
      a.ensure();
      if (useSettingsStore.getState().musicEnabled) a.startMusic();
    };
    const gestures = ["pointerdown", "pointerup", "keydown"] as const;
    for (const g of gestures) window.addEventListener(g, unlock);
    return () => {
      for (const g of gestures) window.removeEventListener(g, unlock);
    };
  }, []);

  // Another tab or app, or a locked phone: hold the flight and go quiet.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        useGameStore.getState().pause();
        audio().suspend();
      } else {
        audio().wake();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A thumb resting on the stick does not count as activity for the screen timer.
  const inFlight = phase === "flying" || phase === "crashed";
  useEffect(() => {
    if (inFlight && isTouchDevice()) return keepAwake();
  }, [inFlight]);
  useEffect(() => {
    if (phase !== "menu") return;
    leaveFullScreen();
    audio().prepare();
  }, [phase]);

  // Mirror settings into the audio engine.
  useEffect(() => {
    const a = audio();
    a.setEnabled(soundEnabled);
    a.setMusicEnabled(musicEnabled);
    a.setVolume(volume);
    if (musicEnabled) a.startMusic();
    else a.stopMusic();
  }, [soundEnabled, musicEnabled, volume]);

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 touch-none overflow-hidden select-none bg-[#05060f]"
    >
      <GameCanvas />
      <GameUI />
    </div>
  );
}
