"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { flight } from "@/game/systems/flight";
import { skyState } from "@/game/systems/skyTime";
import { weather } from "@/game/systems/weather";
import { steadyWind } from "@/game/systems/wind";
import { geo } from "@/game/systems/geo";
import { nearestAirport } from "@/game/systems/places";
import { homeBase } from "@/game/systems/homeBase";
import { cullingStats } from "@/game/systems/culling";
import { FLAP_NOTCH_DEG } from "@/lib/constants";
import { LIGHT_LABELS, WEATHER_KIND_LABELS, WIND_LABELS } from "@/lib/options";
import { useSettingsStore } from "@/stores/settingsStore";

/** World units are ~metres; convert for aviation-style instruments. */
const MS_TO_KT = 1.94384;
const M_TO_FT = 3.28084;
/** Time between two updates of the instruments (milliseconds). */
const REFRESH_MS = 48;

const _fwd = new THREE.Vector3();

/** Text that has not changed must not cost the browser a new layout. */
function write(ref: React.RefObject<HTMLElement | null>, text: string): void {
  const el = ref.current;
  if (el && el.textContent !== text) el.textContent = text;
}

function Gauge({
  label,
  unit,
  valueRef,
  align = "left",
  className = "",
}: {
  label: string;
  unit: string;
  valueRef: React.RefObject<HTMLSpanElement | null>;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <div className={`${align === "right" ? "text-right" : "text-left"} touch:text-center ${className}`}>
      <div className="text-[10px] uppercase tracking-[0.2em] text-white/85">
        {label}
      </div>
      <div className="font-mono text-3xl touch:text-xl font-bold tabular-nums text-white drop-shadow">
        <span ref={valueRef}>0</span>
        <span className="ml-1 text-sm font-medium text-white/85">{unit}</span>
      </div>
    </div>
  );
}

/**
 * Flight instruments + lightweight live culling/LOD telemetry.
 * Values are pushed straight from non-reactive singletons via direct DOM refs
 * in requestAnimationFrame, incurring zero React re-renders.
 */
export function HUD() {
  const speedRef = useRef<HTMLSpanElement>(null);
  const altRef = useRef<HTMLSpanElement>(null);
  const thrRef = useRef<HTMLSpanElement>(null);
  const gRef = useRef<HTMLSpanElement>(null);
  const flapsRef = useRef<HTMLSpanElement>(null);
  const gearRef = useRef<HTMLSpanElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const windSpeedRef = useRef<HTMLSpanElement>(null);
  const windLevelRef = useRef<HTMLSpanElement>(null);
  const skyClockRef = useRef<HTMLSpanElement>(null);
  const weatherRef = useRef<HTMLSpanElement>(null);
  const lightsRef = useRef<HTMLSpanElement>(null);
  const windArrowRef = useRef<HTMLSpanElement>(null);
  const stallRef = useRef<HTMLDivElement>(null);
  const stressRef = useRef<HTMLDivElement>(null);
  const groundRef = useRef<HTMLDivElement>(null);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const vsRef = useRef<HTMLSpanElement>(null);
  const homeArrowRef = useRef<HTMLSpanElement>(null);
  const homeNameRef = useRef<HTMLDivElement>(null);
  const creditRef = useRef<HTMLDivElement>(null);
  const homeDistRef = useRef<HTMLSpanElement>(null);
  const gearWarnRef = useRef<HTMLDivElement>(null);
  const cullRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let frames = 0;
    let target: { x: number; z: number } = homeBase;
    let targetAge = 0;
    let fpsWindowStart = performance.now();
    let drawn = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      frames++;
      const now = performance.now();
      // New text makes the browser lay out and paint; nobody reads faster than this.
      if (now - drawn < REFRESH_MS) return;
      drawn = now;
      if (now - fpsWindowStart >= 500) {
        write(fpsRef, Math.round(
            (frames * 1000) / (now - fpsWindowStart),
          ).toString());
        if (cullRef.current) {
          write(cullRef, `LOD ${cullingStats.lod0}/${cullingStats.lod1}/${cullingStats.lod2} · IMP ${cullingStats.impostors} · CULL F:${cullingStats.frustumCulled} O:${cullingStats.occlusionCulled}`);
        }
        frames = 0;
        fpsWindowStart = now;
      }
      write(speedRef, Math.round(
          flight.airspeed * MS_TO_KT,
        ).toString());
      write(altRef, Math.max(
          0,
          Math.round(flight.altitude * M_TO_FT),
        ).toString());
      write(thrRef, Math.round(flight.throttle * 100).toString());
      write(gRef, flight.gForce.toFixed(1));
      write(flapsRef, FLAP_NOTCH_DEG[flight.flapNotch].toString());
      write(gearRef, flight.gear > 0.95 ? "DN" : flight.gear < 0.05 ? "UP" : "TR");
      const settings = useSettingsStore.getState();
      write(windLevelRef, weather.liveWindSpeedMs !== null ? "Live" : WIND_LABELS[settings.windLevel]);
      write(lightsRef, LIGHT_LABELS[settings.lights]);
      write(
        skyClockRef,
        geo.real ? `${skyState.hhmm} CET` : skyState.hhmm,
      );
      write(
        weatherRef,
        geo.real
          ? `${WEATHER_KIND_LABELS[weather.kind]} · ${Math.round(weather.temperatureC)}°C`
          : WEATHER_KIND_LABELS[weather.kind],
      );
      write(windSpeedRef, Math.round(
          steadyWind.length() * MS_TO_KT,
        ).toString());
      if (windArrowRef.current) {
        _fwd.set(0, 0, -1).applyQuaternion(flight.renderQuaternion);
        const heading = Math.atan2(-_fwd.x, -_fwd.z);
        const windTo = Math.atan2(-steadyWind.x, -steadyWind.z);
        windArrowRef.current.style.transform = `rotate(${windTo - heading}rad)`;
      }
      write(vsRef, (
          Math.round((flight.velocity.y * M_TO_FT * 60) / 50) * 50
        ).toString());
      if (homeArrowRef.current && homeDistRef.current) {
        if (targetAge-- <= 0) {
          targetAge = 20;
          const near = geo.real ? nearestAirport(flight.renderPosition.x, flight.renderPosition.z) : null;
          target = near ?? homeBase;
          write(homeNameRef, near ? `${near.airport.name} airport` : "Airfield");
          if (creditRef.current) creditRef.current.hidden = !geo.real;
        }
        const dx = target.x - flight.renderPosition.x;
        const dz = target.z - flight.renderPosition.z;
        _fwd.set(0, 0, -1).applyQuaternion(flight.renderQuaternion);
        const turn = Math.atan2(-_fwd.x, -_fwd.z) - Math.atan2(-dx, -dz);
        homeArrowRef.current.style.transform = `rotate(${turn}rad)`;
        write(homeDistRef, (Math.hypot(dx, dz) / 1000).toFixed(1));
      }
      if (gearWarnRef.current) {
        const landing =
          flight.gear < 0.95 &&
          flight.altitude < 70 &&
          flight.airspeed < 62 &&
          flight.velocity.y < 1;
        gearWarnRef.current.style.opacity = landing ? "1" : "0";
      }
      if (timeRef.current) {
        const t = Math.floor(flight.flightTime);
        const m = Math.floor(t / 60);
        const s = (t % 60).toString().padStart(2, "0");
        write(timeRef, `${m}:${s}`);
      }
      if (stallRef.current)
        stallRef.current.style.opacity = flight.stalling ? "1" : "0";
      if (stressRef.current)
        stressRef.current.style.opacity = flight.overLimit ? "1" : "0";
      if (groundRef.current)
        groundRef.current.style.opacity = flight.grounded ? "1" : "0";
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="pointer-events-none absolute inset-0 [text-shadow:0_1px_3px_rgb(0_0_0/0.75)]">
      {/* Top-left: flight time + wind */}
      <div className="absolute left-6 top-6 text-left touch:left-4 touch:top-3">
        <div className="text-[10px] uppercase tracking-[0.2em] text-white/85">
          Flight time
        </div>
        <div className="font-mono text-xl font-bold tabular-nums text-white/85 drop-shadow">
          <span ref={timeRef}>0:00</span>
        </div>
        <div className="mt-2 text-[10px] uppercase tracking-[0.2em] text-white/85">
          Wind <span ref={windLevelRef} className="normal-case tracking-normal" />
        </div>
        <div className="font-mono text-sm font-bold tabular-nums text-white/75 drop-shadow">
          <span
            ref={windArrowRef}
            className="mr-1 inline-block"
            style={{ transform: "rotate(0rad)" }}
          >
            ↑
          </span>
          <span ref={windSpeedRef}>0</span>
          <span className="ml-1 font-medium text-white/85">kt</span>
        </div>
        <div className="mt-2 text-[10px] uppercase tracking-[0.2em] text-white/85">
          Sky <span ref={skyClockRef} className="normal-case tracking-normal" />
        </div>
        <div className="font-mono text-xs font-semibold tabular-nums text-white/80 drop-shadow">
          <span ref={weatherRef}>Scattered</span>
        </div>
        <div ref={homeNameRef} className="mt-2 text-[10px] uppercase tracking-[0.2em] text-white/85">
          Airfield
        </div>
        <div className="font-mono text-sm font-bold tabular-nums text-white/75 drop-shadow">
          <span ref={homeArrowRef} className="mr-1 inline-block">
            ↑
          </span>
          <span ref={homeDistRef}>0</span>
          <span className="ml-1 font-medium text-white/85">km</span>
        </div>
      </div>

      {/* Two groups in the bottom corners; on touch screens one row between the
          thumbs, without what the throttle and buttons already show. */}
      <div className="absolute inset-x-6 bottom-6 flex items-end justify-between touch:bottom-2 touch:justify-center touch:gap-5 touch:pr-14 upright:pr-0 upright:bottom-[17rem]">
      <div className="flex items-end gap-6">
        <Gauge label="Airspeed" unit="kt" valueRef={speedRef} />
        <Gauge label="Throttle" unit="%" valueRef={thrRef} className="touch:hidden" />
        <Gauge label="Load" unit="g" valueRef={gRef} className="touch:hidden" />
      </div>

      <div className="flex items-end gap-6 touch:gap-5">
        <Gauge label="Lights" unit="" valueRef={lightsRef} align="right" className="touch:hidden" />
        <Gauge label="Gear" unit="" valueRef={gearRef} align="right" className="touch:hidden" />
        <Gauge label="Flaps" unit="°" valueRef={flapsRef} align="right" className="touch:hidden" />
        <Gauge label="Climb" unit="fpm" valueRef={vsRef} align="right" />
        <Gauge label="Height" unit="ft" valueRef={altRef} align="right" />
      </div>
      </div>

      {/* Center: stall warning */}
      <div
        ref={stallRef}
        style={{ opacity: 0, transition: "opacity 120ms" }}
        className="absolute left-1/2 top-24 whitespace-nowrap upright:top-64 -translate-x-1/2 rounded-lg border border-red-400/40 bg-red-500/20 px-4 py-1.5 text-sm font-bold uppercase tracking-widest text-red-200"
      >
        Stall — lower the nose
      </div>

      {/* Center: gear-up warning on approach */}
      <div
        ref={gearWarnRef}
        style={{ opacity: 0, transition: "opacity 120ms" }}
        className="absolute left-1/2 top-36 whitespace-nowrap upright:top-76 -translate-x-1/2 rounded-lg bg-amber-950/70 px-4 py-1.5 text-sm font-bold text-amber-100"
      >
        Gear is up<span className="touch:hidden">. Press U</span>
      </div>

      {/* Center: airframe overstress warning */}
      <div
        ref={stressRef}
        style={{ opacity: 0, transition: "opacity 120ms" }}
        className="absolute left-1/2 top-48 whitespace-nowrap upright:top-88 -translate-x-1/2 rounded-lg border border-amber-300/40 bg-amber-400/15 px-4 py-1.5 text-sm font-bold uppercase tracking-widest text-amber-100"
      >
        Overstress — ease off
      </div>

      {/* Center-bottom: on-ground hint */}
      <div
        ref={groundRef}
        style={{ opacity: 0, transition: "opacity 200ms" }}
        className="absolute bottom-28 left-1/2 -translate-x-1/2 rounded-lg bg-black/30 px-4 py-1.5 text-center text-xs uppercase tracking-widest text-white/70 touch:bottom-16 touch:w-max touch:max-w-64 touch:bg-black/45 touch:text-sm touch:normal-case touch:tracking-normal touch:text-white upright:bottom-[21rem]"
      >
        <span className="touch:hidden">
          Full throttle (4), then pull up at 75 kt. Idle (1) brakes.
        </span>
        <span className="hidden touch:inline">
          Throttle to the top. At 75 kt, slide the stick up. Throttle down to
          brake.
        </span>
      </div>

      <div
        ref={creditRef}
        hidden
        className="absolute inset-x-0 bottom-0 text-center text-[9px] leading-tight text-white/75"
      >
        OpenFreeMap © OpenMapTiles, data from OpenStreetMap. Sentinel-2 cloudless by EOX. Weather by Open-Meteo.
      </div>

      {/* Top-right: fps + culling/LOD stats + pause hint */}
      <div className="absolute right-6 top-6 text-right touch:hidden">
        <div className="font-mono text-xs tabular-nums text-white/85">
          <span ref={fpsRef}>—</span>
          <span className="ml-1 text-white/85">fps</span>
        </div>
        {process.env.NODE_ENV !== "production" && (
          <div
            ref={cullRef}
            className="mt-0.5 font-mono text-[10px] tabular-nums text-white/70"
          />
        )}
        <div className="mt-1 text-[11px] uppercase tracking-widest text-white/85">
          Esc — pause
        </div>
        <a
          href="https://github.com/skmercur/"
          target="_blank"
          rel="noreferrer"
          className="pointer-events-auto mt-1 block text-[10px] tracking-widest text-white/85 transition hover:text-white/60"
        >
          Created by Sofiane KHOUDOUR
        </a>
      </div>
    </div>
  );
}
