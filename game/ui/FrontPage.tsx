"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { motion } from "framer-motion";
import { useGameStore } from "@/stores/gameStore";
import { audio } from "@/lib/audio";
import { assetUrl } from "@/lib/constants";
import { enterFullScreen } from "@/lib/phone";
import type { Place, SpawnPoint } from "@/types/game";

const PlacePicker = dynamic(() => import("./PlacePicker").then((m) => m.PlacePicker), { ssr: false });

const REPO_URL = "https://github.com/skmercur/freedom-fly";

const SHOTS = [
  {
    src: assetUrl("/showcase/algiers.webp"),
    alt: "The aircraft above the bay of Algiers, with the white city climbing the hills behind the port",
    title: "Fly over Algiers",
    text: "The real coast, hills and 100,000 buildings, from the Casbah to the Djamaa el Djazaïr. Start above the bay, facing the old town.",
  },
  {
    src: assetUrl("/showcase/algeria.webp"),
    alt: "The aircraft above the streets and earth-coloured houses of Ghardaïa in the M'zab valley",
    title: "Cross the whole of Algeria",
    text: "Pick any of 558 towns, or take off from one of 45 civil airports. Streets, buildings and relief load as you fly, and landmarks are named along the way.",
  },
  {
    src: assetUrl("/showcase/above-the-clouds.webp"),
    alt: "A white and blue Cessna flying level with a bank of cumulus above a river valley",
    title: "Climb to the cloud base",
    text: "Full throttle gets you there in about two minutes. The clouds drift with the wind and shade the ground below.",
  },
  {
    src: assetUrl("/showcase/ridge.webp"),
    alt: "The aircraft passing bare rock peaks with patches of snow",
    title: "Fly between the peaks",
    text: "The mountains are generated as you go, so there is no edge to reach.",
  },
  {
    src: assetUrl("/showcase/approach.webp"),
    alt: "The aircraft on final approach with flaps down, a river on the left and the runway ahead",
    title: "Bring it back",
    text: "An arrow points to the airfield from anywhere. Come in slow, wheels down, wings level.",
  },
  {
    src: assetUrl("/showcase/runway.webp"),
    alt: "The aircraft parked beside the runway below a grassy hill",
    title: "Or start from the runway",
    text: "Trees, water and hard landings all end a flight. Watch the wreck, or fly again at once.",
  },
] as const;

const TAKE_OFF = [
  "Press 4 for full throttle.",
  "At 75 knots, hold ↑ or aim the mouse up.",
  "Press U to raise the gear.",
] as const;

const LAND = [
  "Press 2 to slow down, U for the gear and F for flaps.",
  "Line up, and keep the descent under 500 feet a minute.",
  "Once the wheels touch, press 1 to brake.",
] as const;

const CONTROLS: readonly (readonly [string, string])[] = [
  ["Mouse", "Steer"],
  ["↑ ↓", "Climb, dive"],
  ["← →", "Bank"],
  ["W S", "Throttle"],
  ["A D", "Rudder"],
  ["1 2 3 4", "Idle, 50, 75, 100%"],
  ["F G", "Flaps down, up"],
  ["U", "Landing gear"],
  ["L", "Lights: all, nav, off"],
  ["C", "Time of day (live / dawn / day / dusk / night / cycle)"],
  ["M", "Weather (live / clear / cloudy / rain / storm)"],
  ["V", "Wind strength"],
  ["N", "Place names"],
  ["T", "Call the tower"],
  ["Right mouse", "Look around"],
  ["Esc", "Pause"],
];

const TAKE_OFF_TOUCH = [
  "Slide the throttle on the right to the top.",
  "At 75 knots, slide the stick up.",
  "Tap Gear to raise the wheels.",
] as const;

const LAND_TOUCH = [
  "Throttle to half, then tap Gear and Flaps.",
  "Line up, and keep the descent under 500 feet a minute.",
  "Once the wheels touch, slide the throttle down to brake.",
] as const;

const CONTROLS_TOUCH: readonly (readonly [string, string])[] = [
  ["Left stick", "Up to climb, sideways to turn"],
  ["Right slider", "Throttle, and brakes at the bottom"],
  ["Gear, Flaps", "Show their position as you tap"],
  ["Lights", "All, nav, off"],
  ["Tower", "Call for directions home"],
  ["Drag the view", "Look around"],
];

function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function Controls({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-8 gap-y-2">
      {rows.map(([keys, action]) => (
        <div key={keys} className="contents">
          <dt className="font-semibold whitespace-nowrap">{keys}</dt>
          <dd className="text-chart-muted">{action}</dd>
        </div>
      ))}
    </dl>
  );
}

function Steps({ title, steps }: { title: string; steps: readonly string[] }) {
  return (
    <div>
      <h3 className="text-lg font-semibold">{title}</h3>
      <ol className="mt-3 list-decimal space-y-2 pl-5 leading-relaxed text-chart-muted marker:text-chart-ink">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The front page. It is part of the static HTML, so it shows a still from the
 * game at once; when the engine is ready the still fades and the demo flight
 * behind the page takes over.
 */
export function FrontPage({ progress }: { progress: number }) {
  const ready = useGameStore((s) => s.phase !== "loading");
  const moving = useGameStore((s) => s.arriving);
  const start = useGameStore((s) => s.start);
  const [choosing, setChoosing] = useState(false);
  const toSettings = useGameStore((s) => s.toSettings);

  const act = (action: () => void) => () => {
    audio().click();
    action();
  };
  const fly = (from: SpawnPoint, place?: Place) =>
    act(() => {
      void enterFullScreen();
      start(from, place);
    });

  return (
    <motion.div
      className="pointer-events-auto absolute inset-0 touch-pan-y overflow-y-auto overflow-x-hidden"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
    >
      <section className="relative flex min-h-[calc(100svh-3.5rem)] flex-col justify-between">
        <Image
          src={assetUrl("/showcase/hero.webp")}
          alt="A Cessna flying up a river valley between forested mountains"
          fill
          preload
          unoptimized
          sizes="100vw"
          className={`object-cover object-[70%_50%] transition-opacity duration-1000 motion-reduce:opacity-100 ${
            ready && !moving ? "opacity-0" : "opacity-100"
          }`}
        />
        <div className="absolute inset-0 bg-linear-to-t from-black/75 via-black/15 to-black/35 lg:bg-linear-to-r lg:from-black/65 lg:via-black/20 lg:to-transparent" />

        <header className="relative mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-10">
          <Image
            src={assetUrl("/web-app-manifest-192x192.png")}
            alt=""
            width={40}
            height={40}
            unoptimized
            className="rounded-lg"
          />
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-lg bg-black/45 px-4 py-2.5 font-medium text-white outline-offset-2 hover:bg-black/60 focus-visible:outline-2"
          >
            <GitHubMark />
            Source on GitHub
          </a>
        </header>

        <div className="relative mx-auto w-full max-w-6xl px-5 pb-12 sm:px-10 sm:pb-16">
          <h1 className="text-5xl font-bold tracking-tight text-balance sm:text-7xl short:text-4xl">
            Freedom Fly
          </h1>
          <p className="mt-4 max-w-md text-lg leading-relaxed text-white/90 short:mt-2 short:max-w-xl short:text-base short:leading-normal">
            A free flight simulator that runs in your browser. Take a Cessna off
            a valley airstrip, or fly over any town in Algeria.
          </p>

          <div className="mt-7 flex flex-wrap gap-3 short:mt-4">
            <button
              type="button"
              disabled={!ready}
              onClick={fly("runway")}
              className="relative min-w-44 overflow-hidden short:min-w-32 short:px-5 short:py-3 rounded-lg bg-windsock px-7 py-3.5 text-lg font-semibold text-chart-ink outline-offset-2 transition-transform hover:brightness-110 focus-visible:outline-2 active:scale-[0.98] disabled:bg-white/25 disabled:text-white"
            >
              {!ready && (
                <span
                  aria-hidden
                  className="absolute inset-0 origin-left bg-white/25 transition-transform duration-300"
                  style={{ transform: `scaleX(${progress / 100})` }}
                />
              )}
              <span className="relative">{ready ? "Take off" : "Loading…"}</span>
            </button>
            <button
              type="button"
              disabled={!ready}
              onClick={fly("air")}
              className="rounded-lg bg-black/45 px-5 py-3.5 font-medium short:px-4 short:py-3 outline-offset-2 hover:bg-black/60 focus-visible:outline-2 disabled:opacity-60"
            >
              Start in the air
            </button>
            <button
              type="button"
              disabled={!ready}
              onClick={act(() => setChoosing(true))}
              className="rounded-lg bg-black/45 px-5 py-3.5 font-medium short:px-4 short:py-3 outline-offset-2 hover:bg-black/60 focus-visible:outline-2 disabled:opacity-60"
            >
              Fly over Algeria
            </button>
            <button
              type="button"
              disabled={!ready}
              onClick={act(toSettings)}
              className="rounded-lg bg-black/45 px-5 py-3.5 font-medium short:px-4 short:py-3 outline-offset-2 hover:bg-black/60 focus-visible:outline-2 disabled:opacity-60"
            >
              Settings
            </button>
          </div>
        </div>
      </section>

      {choosing && (
        <PlacePicker onPick={(p) => fly("place", p)()} onClose={() => setChoosing(false)} />
      )}

      <div className="relative bg-chart text-chart-ink">
        <section className="mx-auto max-w-6xl px-5 pb-20 pt-4 sm:px-10">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
            Shot in the game
          </h2>
          <div className="mt-8 grid gap-x-8 gap-y-12 md:grid-cols-2">
            {SHOTS.map((shot) => (
              <figure key={shot.src}>
                <Image
                  src={shot.src}
                  alt={shot.alt}
                  width={1280}
                  height={720}
                  unoptimized
                  className="h-auto w-full rounded-lg"
                />
                <figcaption className="mt-4">
                  <h3 className="text-lg font-semibold">{shot.title}</h3>
                  <p className="mt-1 max-w-[52ch] leading-relaxed text-chart-muted">
                    {shot.text}
                  </p>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section className="bg-chart-deep">
          <div className="mx-auto max-w-6xl px-5 py-20 sm:px-10">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
              How to fly
            </h2>
            <div className="mt-8 grid gap-12 md:grid-cols-2">
              <div className="space-y-10">
                <div className="space-y-10 touch:hidden">
                  <Steps title="Taking off" steps={TAKE_OFF} />
                  <Steps title="Landing" steps={LAND} />
                </div>
                <div className="hidden space-y-10 touch:block">
                  <Steps title="Taking off" steps={TAKE_OFF_TOUCH} />
                  <Steps title="Landing" steps={LAND_TOUCH} />
                </div>
                <p className="max-w-[52ch] leading-relaxed text-chart-muted">
                  Flight assist levels the wings when you let go and keeps you
                  out of a stall. Turn it off in Settings for loops and rolls.
                </p>
              </div>
              <div>
                <div className="touch:hidden">
                  <h3 className="text-lg font-semibold">Keys</h3>
                  <Controls rows={CONTROLS} />
                  <p className="mt-6 leading-relaxed text-chart-muted">
                    A gamepad works too. On a phone you get a stick and a
                    throttle.
                  </p>
                </div>
                <div className="hidden touch:block">
                  <h3 className="text-lg font-semibold">On the screen</h3>
                  <Controls rows={CONTROLS_TOUCH} />
                  <p className="mt-6 leading-relaxed text-chart-muted">
                    Hold the phone sideways for the widest view. A gamepad works
                    too.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6 px-5 py-14 sm:px-10">
          <div>
            <h2 className="text-xl font-bold">The code is open</h2>
            <p className="mt-1 max-w-[52ch] leading-relaxed text-chart-muted">
              Read how it works, report a bug or send a change. Made by{" "}
              <a
                href="https://github.com/skmercur"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Sofiane Khoudour
              </a>
              .
            </p>
            <p className="mt-3 max-w-[62ch] text-sm leading-relaxed text-chart-muted">
              Map data ©{" "}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                OpenStreetMap contributors
              </a>
              , served by{" "}
              <a href="https://openfreemap.org" target="_blank" rel="noreferrer" className="underline underline-offset-4">
                OpenFreeMap
              </a>{" "}
              (©{" "}
              <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer" className="underline underline-offset-4">
                OpenMapTiles
              </a>
              ). Relief:{" "}
              <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer" className="underline underline-offset-4">
                Terrain Tiles
              </a>
              . Airports:{" "}
              <a href="https://en.wikipedia.org/wiki/List_of_airports_in_Algeria" target="_blank" rel="noreferrer" className="underline underline-offset-4">
                Wikipedia
              </a>
              , CC BY-SA 4.0. Ground colours:{" "}
              <a
                href="https://s2maps.eu"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Sentinel-2 cloudless
              </a>{" "}
              by EOX IT Services GmbH (contains modified Copernicus Sentinel data
              2016 &amp; 2017), CC BY 4.0. Weather:{" "}
              <a
                href="https://open-meteo.com"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Open-Meteo
              </a>
              , CC BY 4.0.
            </p>
          </div>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-lg bg-chart-ink px-5 py-3 font-semibold text-chart outline-offset-2 hover:opacity-90 focus-visible:outline-2"
          >
            <GitHubMark />
            skmercur/freedom-fly
          </a>
        </footer>
      </div>
    </motion.div>
  );
}
