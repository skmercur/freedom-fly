"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useProgress } from "@react-three/drei";
import { useGameStore } from "@/stores/gameStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { FrontPage } from "./FrontPage";
import { SettingsPanel } from "./SettingsPanel";
import { HUD } from "./HUD";
import { Radio } from "./Radio";
import { Landmarks } from "./Landmarks";
import { TouchControls } from "./TouchControls";
import { Button, FlightOptions, GlassPanel } from "./primitives";

const CRASH_TEXT = {
  terrain: {
    title: "Terrain contact",
    detail: "Land slowly, wings level, on flat ground.",
  },
  trees: {
    title: "Hit the trees",
    detail: "Leave more height over the forest.",
  },
  building: {
    title: "Hit a building",
    detail: "Stay above the rooftops and the minarets.",
  },
  water: {
    title: "Ditched in the water",
    detail: "The aircraft is not a seaplane.",
  },
  gear: {
    title: "Gear-up landing",
    detail: "Lower the gear before landing.",
  },
  overstress: {
    title: "Airframe failure",
    detail: "Too much load. Pull more gently at high speed.",
  },
} as const;

/** Names the cause once the first impact has been seen; skips the wait. */
function CrashOverlay() {
  const reason = useGameStore((s) => s.crashReason);
  const respawn = useGameStore((s) => s.respawn);
  const text = CRASH_TEXT[reason];
  return (
    <motion.div
      key="crashed"
      className="pointer-events-none absolute inset-0 flex items-end justify-center px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { delay: 1.1, duration: 0.35 } }}
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
    >
      <div className="pointer-events-auto flex items-center gap-6 rounded-2xl border border-white/10 bg-black/60 py-3 pr-3 pl-6">
        <div>
          <div className="text-lg font-bold tracking-tight text-white">
            {text.title}
          </div>
          <div className="text-sm text-white/85">{text.detail}</div>
        </div>
        <Button onClick={respawn}>Fly again</Button>
      </div>
    </motion.div>
  );
}

/** Mid-flight pause: resume where you were, restart the flight, or bail out. */
function PauseOverlay() {
  const resume = useGameStore((s) => s.resume);
  const restart = useGameStore((s) => s.start);
  const toMenu = useGameStore((s) => s.toMenu);

  return (
    <motion.div
      key="paused"
      className="pointer-events-auto absolute inset-0 flex overflow-y-auto bg-black/30 p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
    >
      <GlassPanel className="m-auto w-full max-w-sm p-6 text-center sm:p-8">
        <h2 className="mb-6 text-3xl font-bold text-white">Paused</h2>
        <div className="mb-5 flex flex-col gap-3">
          <FlightOptions />
        </div>
        <div className="flex flex-col gap-3">
          <Button onClick={resume}>Resume</Button>
          <Button variant="ghost" onClick={() => restart()}>
            Restart flight
          </Button>
          <Button variant="ghost" onClick={toMenu}>
            Quit to menu
          </Button>
        </div>
        <p className="mt-5 text-[11px] text-white/35 touch:hidden">Esc also resumes</p>
      </GlassPanel>
    </motion.div>
  );
}

/**
 * The DOM overlay above the WebGL canvas. It swaps screens based on the current
 * phase. The layer is `pointer-events-none` so the canvas keeps input; panels
 * opt back into pointer events themselves.
 */
export function GameUI() {
  const phase = useGameStore((s) => s.phase);
  const placeNames = useSettingsStore((s) => s.placeNames);
  const arriving = useGameStore((s) => s.arriving);
  const { progress } = useProgress();
  // The instruments go dark with the aircraft, leaving the wreck in clear view.
  const inFlight = phase === "flying" || phase === "paused";

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden font-sans text-white">
      <div className="safe-area">
        {inFlight && placeNames && <Landmarks />}
        {inFlight && <HUD />}
        {(inFlight || phase === "crashed") && <Radio />}
        {phase === "flying" && <TouchControls />}
      </div>

      {phase === "flying" && arriving && (
        <div
          role="status"
          className="absolute inset-0 flex items-center justify-center bg-chart text-2xl font-semibold text-chart-ink"
        >
          Loading the landscape…
        </div>
      )}

      {/* `initial={false}`: the static HTML must show the page, not opacity 0. */}
      <AnimatePresence mode="wait" initial={false}>
        {(phase === "loading" || phase === "menu") && (
          <FrontPage key="front" progress={progress} />
        )}
        {phase === "settings" && <SettingsPanel key="settings" />}
        {phase === "paused" && <PauseOverlay key="paused" />}
        {phase === "crashed" && <CrashOverlay key="crashed" />}
      </AnimatePresence>
    </div>
  );
}
