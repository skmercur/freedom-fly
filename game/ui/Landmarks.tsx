"use client";

import { useEffect, useRef } from "react";
import type * as THREE from "three";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { describeLabel, landmarks } from "@/game/systems/landmarks";
import { LABELS } from "@/lib/constants";

/** Names of places over the landscape. Elements are reused and written only when they change. */
export function Landmarks() {
  const holder = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;
    const items = [...root.children].map((c) => {
      const el = c as HTMLElement;
      const [text, line] = [...el.children] as HTMLElement[];
      return { el, name: text.children[0] as HTMLElement, note: text.children[1] as HTMLElement, text, line, shown: "", said: "", lift: 0, opacity: -1 };
    });
    let width = root.clientWidth, height = root.clientHeight;
    const size = new ResizeObserver(() => {
      width = root.clientWidth;
      height = root.clientHeight;
    });
    size.observe(root);

    const unsub = registerFrameTask(FrameStage.EFFECTS, (state, dt) => {
      const small = width < 900;
      landmarks.update(dt, state.camera as THREE.PerspectiveCamera, width, height, small ? LABELS.marginSmall : LABELS.margin);
      for (let i = 0; i < items.length; i++) {
        const l = landmarks.labels[i], it = items[i];
        // Phones have room, and time, for fewer.
        const opacity = l.source && (!small || i < LABELS.mostSmall) ? Math.round(l.opacity * 10) / 10 : 0;
        if (opacity !== it.opacity) it.el.style.opacity = String((it.opacity = opacity));
        if (!l.source || opacity === 0) continue;
        it.el.style.transform = `translate3d(${l.x.toFixed(1)}px,${l.y.toFixed(1)}px,0)`;
        if (l.source.name !== it.shown) it.name.textContent = it.shown = l.source.name;
        const said = describeLabel(l.source, l.metres);
        if (said !== it.said) it.note.textContent = it.said = said;
        if (l.lift !== it.lift) {
          it.lift = l.lift;
          it.text.style.bottom = it.line.style.height = `${l.lift}px`;
        }
      }
    });
    return () => {
      unsub();
      size.disconnect();
      landmarks.clear();
    };
  }, []);

  return (
    <div ref={holder} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {Array.from({ length: LABELS.most }, (_, i) => (
        <div key={i} className="absolute left-0 top-0 opacity-0 transition-opacity duration-300 will-change-transform">
          <div className="absolute left-0 w-max -translate-x-1/2 text-center leading-tight text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.9),0_0_6px_rgb(0_0_0/0.7)]">
            <div className="text-[13px] font-semibold" />
            <div className="text-[11px] text-white/90 tabular-nums" />
          </div>
          <div className="absolute bottom-0 left-0 w-px -translate-x-1/2 bg-white/75" />
          <div className="absolute size-1.5 -translate-1/2 rounded-full bg-white" />
        </div>
      ))}
    </div>
  );
}
