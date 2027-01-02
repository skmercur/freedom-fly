"use client";

import { useEffect, useRef } from "react";
import { onAtc } from "@/game/systems/atc";
import { ATC_PHRASES } from "@/lib/atcPhrases";
import voice from "@/lib/atcVoice.json";
import { audio } from "@/lib/audio";
import { assetUrl } from "@/lib/constants";
import { useSettingsStore } from "@/stores/settingsStore";

/** Recording of each phrase; the version lets browsers cache it for good. */
const RECORDED: Readonly<Record<string, string>> = voice;
const urlOf = (id: string) => assetUrl(`/audio/atc/${id}.mp3?v=${RECORDED[id]}`);

/** Caption for one call: phrases joined, capitals after each full stop. */
function caption(call: readonly string[]): string {
  const text = call.map((id) => ATC_PHRASES[id].show).join(" ").replace(/,$/, ".");
  return text.replace(/(^|[.!?] )([a-z])/g, (m) => m.toUpperCase());
}

/** The cockpit radio: plays tower calls and shows them as captions. */
export function Radio() {
  const enabled = useSettingsStore((s) => s.towerRadio);
  const box = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const panel = box.current;
    let hide: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    const off = onAtc((call) => {
      if (!panel || !line.current) return;
      const mine = ++latest;
      const text = caption(call);
      line.current.textContent = text;
      panel.style.opacity = "1";
      const close = (seconds: number) => {
        clearTimeout(hide);
        hide = setTimeout(() => {
          panel.style.opacity = "0";
        }, seconds * 1000);
      };
      // Long enough to read, even when there is nothing to hear.
      const reading = 1.8 + text.length * 0.055;
      close(reading);
      void audio()
        .transmit(call.filter((id) => RECORDED[id]).map(urlOf))
        .then((spoken) => {
          if (mine === latest) close(Math.max(reading, spoken + 0.8));
        });
    });
    return () => {
      off();
      latest++;
      clearTimeout(hide);
      if (panel) panel.style.opacity = "0";
      audio().stopRadio();
    };
  }, [enabled]);

  return (
    <div
      ref={box}
      role="status"
      style={{ opacity: 0, transition: "opacity 180ms" }}
      className="absolute left-1/2 top-5 w-max max-w-[min(30rem,48vw)] upright:top-40 upright:max-w-[calc(100vw-2rem)] touch:text-sm -translate-x-1/2 rounded-lg bg-black/55 px-4 py-2 text-center text-sm text-balance text-white sm:text-base"
    >
      <span className="mr-2 font-semibold text-teal-300">Tower</span>
      <span ref={line} />
    </div>
  );
}
