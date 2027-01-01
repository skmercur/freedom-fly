"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AIRPORTS, ALGIERS, TOWNS } from "@/game/systems/places";
import type { Place } from "@/types/game";

const MOST = 40;
/** Without accents and case, so "bejaia" finds Béjaïa. */
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function match(places: readonly Place[], words: string): Place[] {
  if (!words) return places.slice(0, MOST);
  const hits = places.filter((p) => plain(`${p.name} ${p.note}`).includes(words));
  const starts = (p: Place) => (plain(p.name).startsWith(words) ? 0 : 1);
  return hits.sort((a, b) => starts(a) - starts(b)).slice(0, MOST);
}

function List({ title, places, onPick }: { title: string; places: Place[]; onPick: (p: Place) => void }) {
  if (places.length === 0) return null;
  return (
    <section>
      <h3 className="px-3 pt-4 pb-2 font-semibold">{title}</h3>
      <ul className="grid sm:grid-cols-2">
        {places.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(p)}
              className="flex min-h-12 w-full flex-col justify-center rounded-lg px-3 py-2 text-left outline-offset-[-2px] hover:bg-chart-deep focus-visible:outline-2"
            >
              <span className="font-medium">{p.name}</span>
              <span className="text-sm text-chart-muted">
                <bdi>{p.note}</bdi>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Choose where in Algeria to fly. */
export function PlacePicker({ onPick, onClose }: { onPick: (p: Place) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const words = plain(text.trim());
  const towns = useMemo(() => match([ALGIERS, ...TOWNS.filter((t) => t.name !== ALGIERS.name)], words), [words]);
  const airports = useMemo(() => match(AIRPORTS, words), [words]);

  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="place-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
      className="pointer-events-auto m-auto h-[min(40rem,92dvh)] w-[min(42rem,94vw)] overflow-hidden rounded-xl bg-chart text-chart-ink backdrop:bg-black/60"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 border-b border-chart-deep p-4 short:p-2">
          <h2 id="place-title" className="text-xl font-bold short:sr-only">
            Fly over Algeria
          </h2>
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Town or airport"
            aria-label="Search for a town or an airport"
            className="min-h-11 min-w-0 flex-1 rounded-lg bg-chart-deep px-4 text-base outline-offset-2 placeholder:text-chart-muted focus-visible:outline-2"
          />
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-lg px-4 font-medium outline-offset-2 hover:bg-chart-deep focus-visible:outline-2"
          >
            Close
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain p-2 pb-6">
          <List title="Start in the air over a town" places={words ? towns : towns.slice(0, 12)} onPick={onPick} />
          <List title="Take off from an airport" places={words ? airports : [...AIRPORTS]} onPick={onPick} />
          {towns.length + airports.length === 0 && (
            <p className="px-3 py-8 text-chart-muted">No town or civil airport by that name.</p>
          )}
        </div>
      </div>
    </dialog>
  );
}
