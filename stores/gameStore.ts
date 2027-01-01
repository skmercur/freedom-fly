import { create } from "zustand";
import type { CrashReason, GamePhase, Place, SpawnPoint } from "@/types/game";
import { resetInput } from "@/game/systems/input";

interface GameState {
  phase: GamePhase;
  /** What ended the last flight (shown by the crash overlay). */
  crashReason: CrashReason;
  /** True once the player has taken off at least once (unlocks audio). */
  started: boolean;
  /**
   * Increments every time a *fresh* aircraft should be spawned (take-off,
   * respawn, restart). <FlightRig> keys its spawn effect on this, so resuming
   * from pause — which only flips the phase — never teleports the plane.
   */
  flightId: number;
  /** Where the current and next respawned flights begin. */
  spawnPoint: SpawnPoint;
  /** The real place to start from, with `spawnPoint` "place". */
  place: Place | null;
  /** The flight waits for the world around its start to load. */
  arriving: boolean;

  /** Menu → runway or air. The actual spawn is performed by <FlightRig>. */
  start: (from?: SpawnPoint, place?: Place) => void;
  /** End of flight (ground impact, airframe failure): freeze + overlay. */
  crash: (reason?: CrashReason) => void;
  /** Put a fresh aircraft back in the air after a crash. */
  respawn: () => void;
  /** Freeze the sim mid-flight. */
  pause: () => void;
  /** Continue exactly where the sim was frozen. */
  resume: () => void;
  /** Return to the title screen. */
  toMenu: () => void;
  /** Open the settings panel. */
  toSettings: () => void;
}

export const useGameStore = create<GameState>((set, get) => ({
  phase: "loading",
  crashReason: "terrain",
  started: false,
  flightId: 0,
  spawnPoint: "runway",
  place: null,
  arriving: false,

  start: (from, place) => {
    resetInput();
    set((s) => ({
      phase: "flying",
      started: true,
      flightId: s.flightId + 1,
      spawnPoint: from ?? s.spawnPoint,
      place: place ?? s.place,
      // A real place has to load; <FlightRig> clears this at once if it has.
      arriving: (from ?? s.spawnPoint) === "place",
    }));
  },

  crash: (reason = "terrain") => {
    if (get().phase !== "flying") return;
    set({ phase: "crashed", crashReason: reason });
  },

  respawn: () => {
    resetInput();
    set((s) => ({ phase: "flying", flightId: s.flightId + 1 }));
  },

  pause: () => {
    if (get().phase !== "flying") return;
    set({ phase: "paused" });
  },

  resume: () => {
    if (get().phase !== "paused") return;
    resetInput();
    set({ phase: "flying" });
  },

  // Leaving a flight starts a new demo flight behind the front page.
  toMenu: () => {
    resetInput();
    set((s) => ({
      phase: "menu",
      flightId: s.phase === "paused" ? s.flightId + 1 : s.flightId,
    }));
  },

  toSettings: () => set({ phase: "settings" }),
}));
