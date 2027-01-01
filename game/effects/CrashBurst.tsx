"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { flight } from "@/game/systems/flight";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { useGameStore } from "@/stores/gameStore";

const COUNT = 80;
const DURATION = 1.35; // seconds
const GRAVITY = 22;

interface BurstState {
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  position: THREE.BufferAttribute;
  material: THREE.PointsMaterial;
  velocities: Float32Array;
  age: number;
}

/**
 * Pooled one-shot debris/dust burst at the crash point.
 * Owns its GPU resources cleanly and disposes them on unmount.
 */
export function CrashBurst() {
  const holder = useRef<THREE.Group>(null);
  const burstRef = useRef<BurstState | null>(null);
  const phase = useGameStore((s) => s.phase);

  useEffect(() => {
    const h = holder.current;
    if (!h) return;

    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3);
    geometry.setAttribute("position", position);

    const colors = new Float32Array(COUNT * 3);
    const dust = new THREE.Color("#6b5843");
    const ember = new THREE.Color("#ff8c3b");
    const c = new THREE.Color();
    for (let i = 0; i < COUNT; i++) {
      c.copy(dust).lerp(ember, Math.random() < 0.28 ? Math.random() : 0);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
      size: 2.4,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    const points = new THREE.Points(geometry, material);
    points.visible = false;
    points.frustumCulled = false;
    h.add(points);

    const state: BurstState = {
      points,
      geometry,
      position,
      material,
      velocities: new Float32Array(COUNT * 3),
      age: Infinity,
    };
    burstRef.current = state;

    const unsub = registerFrameTask(FrameStage.EFFECTS, (_, dt) => {
      if (state.age > DURATION) return;
      state.age += dt;
      for (let i = 0; i < COUNT; i++) {
        state.velocities[i * 3 + 1] -= GRAVITY * dt;
        state.position.setXYZ(
          i,
          state.position.getX(i) + state.velocities[i * 3] * dt,
          state.position.getY(i) + state.velocities[i * 3 + 1] * dt,
          state.position.getZ(i) + state.velocities[i * 3 + 2] * dt,
        );
      }
      state.position.needsUpdate = true;
      state.material.opacity = Math.max(0, 1 - state.age / DURATION);
      if (state.age > DURATION) state.points.visible = false;
    });

    return () => {
      unsub();
      h.remove(points);
      geometry.dispose();
      material.dispose();
      burstRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (phase !== "crashed") return;
    const b = burstRef.current;
    if (!b) return;
    for (let i = 0; i < COUNT; i++) {
      b.position.setXYZ(
        i,
        flight.position.x,
        flight.position.y,
        flight.position.z,
      );
      b.velocities[i * 3] = (Math.random() - 0.5) * 34;
      b.velocities[i * 3 + 1] = 6 + Math.random() * 26;
      b.velocities[i * 3 + 2] = (Math.random() - 0.5) * 34;
    }
    b.position.needsUpdate = true;
    b.age = 0;
    b.points.visible = true;
  }, [phase]);

  return <group ref={holder} />;
}
