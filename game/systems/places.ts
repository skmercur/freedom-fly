import data from "@/lib/algeria.json";
import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";
import { ALGIERS_FRAME, geo, latToZ, lonToX, type GeoFrame } from "@/game/systems/geo";
import type { Place } from "@/types/game";

/**
 * Airports and towns of Algeria, from scripts/algeria/places.mjs.
 *
 * Civil airports only: the positions are Wikipedia's, the runway ends are
 * OpenStreetMap's.
 */
export interface Airport extends Place {
  icao: string;
  /** Latitude and longitude of both ends. */
  runway: readonly [number, number, number, number];
  width: number;
}

const M_PER_DEG = 111000;
/** Distance in metres; good enough for finding neighbours. */
export function between(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const shrink = Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(lat1 - lat2, (lon1 - lon2) * shrink) * M_PER_DEG;
}

export const AIRPORTS: readonly Airport[] = data.airports.map((a) => ({
  id: `airport:${a.icao || a.city}`,
  name: a.city,
  note: a.icao ? `${a.name} (${a.icao})` : a.name,
  icao: a.icao,
  lat: a.lat,
  lon: a.lon,
  runway: a.runway as [number, number, number, number],
  width: a.width,
}));

/** Towns, the largest first. */
export const TOWNS: readonly Place[] = (data.towns as [string, string, number, number][]).map(
  ([name, arabic, lat, lon], i) => ({ id: `town:${i}`, name, note: arabic, lat, lon }),
);

export const ALGIERS: Place = { id: "algiers", name: "Algiers", note: "الجزائر", ...ALGIERS_FRAME };

/** Places around Algiers share its frame, in which the modelled city stands. */
const ALGIERS_REACH = 60000;
/** Runways this close to an anchor are levelled. */
const STRIP_REACH = 320000;

/** The frame a flight from a place takes place in. */
export function frameAround(lat: number, lon: number): GeoFrame {
  const at = between(lat, lon, ALGIERS_FRAME.lat, ALGIERS_FRAME.lon) < ALGIERS_REACH ? ALGIERS_FRAME : { lat, lon };
  return {
    real: true,
    lat: at.lat,
    lon: at.lon,
    strips: AIRPORTS.filter((a) => between(a.lat, a.lon, at.lat, at.lon) < STRIP_REACH).map((a) => [...a.runway, a.width]),
  };
}

export const airportOf = (id: string): Airport | undefined => AIRPORTS.find((a) => a.id === id);

/** Closest airport to a position, for the instruments. */
export function nearestAirport(x: number, z: number): { airport: Airport; x: number; z: number } {
  let best = AIRPORTS[0];
  let least = Infinity;
  for (const a of AIRPORTS) {
    const d = Math.hypot(lonToX(a.lon) - x, latToZ(a.lat) - z);
    if (d < least) {
      least = d;
      best = a;
    }
  }
  return { airport: best, x: lonToX(best.lon), z: latToZ(best.lat) };
}

/** Flights this far from the anchor move it along (metres). */
export const FRAME_REACH = 200000;
export const fromAnchor = (x: number, z: number): number =>
  geo.real ? Math.hypot(x - ALGIERS_X, z - ALGIERS_Z) : 0;
