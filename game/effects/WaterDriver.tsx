"use client";

import { useEffect } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { releaseWater, takeWater } from "@/game/effects/gameWater";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { weather } from "@/game/systems/weather";
import { surfaceWind } from "@/game/systems/wind";
import { DOWNWASH_HEIGHT } from "@/lib/constants";
import { useGameStore } from "@/stores/gameStore";

/** Distance between the ripples of a streak (metres), and the most of them in one frame. */
const STREAK_SPACING = 1.2;
const STREAK_STEPS = 6;
const SIDES = [-4, 4] as const;

const _direction = new THREE.Vector2();
const _spot = new THREE.Vector3();

/** Steps the water once a frame, and lets the aircraft stir it. Mount it last. */
export function WaterDriver() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    const water = takeWater(gl, scene, camera);
    let travelled = 0;
    let splashed = false;
    const unsub = registerFrameTask(FrameStage.EFFECTS, (_, dt) => {
      water.setWind({ direction: _direction.set(surfaceWind.x, surfaceWind.z), speed: _direction.length() });
      water.setRain(weather.rain);
      const p = flight.position;
      const { phase, crashReason } = useGameStore.getState();
      const height = p.y - RIVER_WATER_Y;
      if (phase === "flying" && height > 0 && height < DOWNWASH_HEIGHT && sampleTerrainHeight(p.x, p.z) < RIVER_WATER_Y) {
        // Low over water, wing tips and propeller leave two streaks of ripples.
        // At flying speed a frame covers metres: fill them, or the streaks fall apart into spots.
        const speed = flight.velocity.length();
        const push = 1 - height / DOWNWASH_HEIGHT;
        travelled = Math.min(travelled + speed * dt, STREAK_SPACING * STREAK_STEPS);
        while (travelled >= STREAK_SPACING) {
          travelled -= STREAK_SPACING;
          for (const side of SIDES) {
            _spot.set(side, 0, 0).applyQuaternion(flight.quaternion).add(p).addScaledVector(flight.velocity, -travelled / speed);
            water.addRipple({ position: _spot, strength: -0.06 * push, radius: 1.5 });
          }
        }
      } else travelled = 0;
      if (phase !== "crashed") splashed = false;
      else if (!splashed) {
        splashed = true;
        if (crashReason === "water") {
          water.addRipple({ position: p, strength: -2.2, radius: 4, foam: 0.6 });
          water.addRipple({ position: p, strength: -0.8, radius: 9, foam: 0.38 });
        }
      }
      water.update(dt, p);
    });
    return () => {
      unsub();
      releaseWater();
    };
  }, [gl, scene, camera]);
  return null;
}
