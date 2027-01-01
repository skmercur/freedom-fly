import type { MvtFeature } from "@/lib/mvt";
import type { LandmarkKind } from "@/game/systems/landmarkList";

/** A named place of a map tile: where it is in the tile (0..1) and what. */
export interface MapName {
  name: string;
  kind: LandmarkKind;
  u: number;
  v: number;
}

/** OpenMapTiles classes and subclasses worth a label. */
const KINDS: Readonly<Record<string, LandmarkKind>> = {
  stadium: "stadium", museum: "museum", castle: "castle", theatre: "theatre", arts_centre: "theatre",
  university: "university", college: "university", hospital: "hospital", townhall: "hall", town_hall: "hall",
  attraction: "sight", viewpoint: "sight", monument: "monument", memorial: "monument", archaeological_site: "ruins", ruins: "ruins",
  zoo: "garden", lighthouse: "lighthouse", ferry_terminal: "port", mosque: "mosque", muslim: "mosque", church: "church", christian: "church",
};
/** Left out: the game shows no military places. */
const MILITARY = /milit|casern|arm[ée]e|gendarm|garnison|barrack|defen[cs]e|عسكر|ثكنة|الجيش|الدرك/i;
/** Names longer than this are addresses or mistakes. */
const LONGEST = 44;

export function readNames(points: readonly MvtFeature[]): MapName[] {
  const out: MapName[] = [];
  for (const { tags, parts } of points) {
    const kind = KINDS[String(tags.subclass ?? "")] ?? KINDS[String(tags.class ?? "")];
    const raw = tags["name:latin"] ?? tags["name:fr"] ?? tags["name:en"] ?? tags.name;
    if (!kind || typeof raw !== "string") continue;
    const name = raw.trim();
    if (name.length < 3 || name.length > LONGEST || Object.values(tags).some((t) => typeof t === "string" && MILITARY.test(t))) continue;
    const u = parts[0][0] / 4096, v = parts[0][1] / 4096;
    // Tiles overlap a little: each point belongs to one.
    if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
    out.push({ name, kind, u, v });
  }
  return out;
}
