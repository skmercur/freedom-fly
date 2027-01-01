import data from "@/lib/landmarks.json";

/** What a named place is; `landmarks.ts` has the words for it. */
export type LandmarkKind =
  | "stadium" | "mosque" | "church" | "ruins" | "castle" | "monument" | "museum" | "bridge" | "dam" | "lighthouse"
  | "theatre" | "garden" | "mountain" | "lake" | "waterfall" | "cave" | "island" | "cape" | "port" | "university"
  | "station" | "hospital" | "sight" | "hall" | "town" | "airport";

export interface Landmark {
  name: string;
  arabic: string;
  kind: LandmarkKind;
  lat: number;
  lon: number;
  /** Number of Wikipedia articles about it: how well known it is. */
  articles: number;
  /** Seats of a stadium; 0 if unknown. */
  capacity: number;
}

/** Well-known places of Algeria, from scripts/algeria/landmarks.mjs. */
export const LANDMARK_LIST: readonly Landmark[] = (
  data as [string, string, LandmarkKind, number, number, number, number][]
).map(([name, arabic, kind, lat, lon, articles, capacity]) => ({ name, arabic, kind, lat, lon, articles, capacity }));
