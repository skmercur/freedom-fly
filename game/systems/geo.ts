import { ALGIERS_X, ALGIERS_Z } from "@/lib/constants";

/**
 * Where on Earth the world is.
 *
 * The home world is made up, apart from Algiers. The real world is Algeria on a
 * flat frame: an anchor in latitude and longitude lies at (ALGIERS_X,
 * ALGIERS_Z), x runs east and z south, both in metres. Long flights move the
 * anchor along, so positions stay small enough for 32-bit floats.
 *
 * Pure module state, one copy per thread: `world.ts` sets it on the main thread
 * and passes it on to the workers.
 */
export interface GeoFrame {
  /** False in the home world, whose only real place is Algiers. */
  real: boolean;
  lat: number;
  lon: number;
  /** Runways to level: latitude and longitude of both ends, and the width. */
  strips?: readonly (readonly number[])[];
}

export const ALGIERS_FRAME = { lat: 36.765, lon: 3.075 } as const;
const M_LAT = 110980;
const M_LON = 111320;
const RAD = Math.PI / 180;

/** A runway on the ground: both ends, and half its width (metres). */
export interface Strip {
  x: number;
  z: number;
  dx: number;
  dz: number;
  length: number;
  half: number;
}

export const geo: GeoFrame & { mLon: number; baked: boolean; ground: Strip[] } = {
  real: false,
  ...ALGIERS_FRAME,
  mLon: M_LON * Math.cos(ALGIERS_FRAME.lat * RAD),
  /** The modelled city of Algiers stands at its place in this frame. */
  baked: true,
  ground: [],
};

export function setGeoFrame(frame: GeoFrame): void {
  geo.real = frame.real;
  geo.lat = frame.lat;
  geo.lon = frame.lon;
  geo.mLon = M_LON * Math.cos(frame.lat * RAD);
  geo.baked = !frame.real || (frame.lat === ALGIERS_FRAME.lat && frame.lon === ALGIERS_FRAME.lon);
  geo.strips = frame.strips;
  geo.ground = (frame.strips ?? []).map(([lat1, lon1, lat2, lon2, width]) => {
    const x = lonToX(lon1);
    const z = latToZ(lat1);
    const length = Math.hypot(lonToX(lon2) - x, latToZ(lat2) - z);
    return { x, z, dx: (lonToX(lon2) - x) / length, dz: (latToZ(lat2) - z) / length, length, half: width / 2 };
  });
}

export const lonToX = (lon: number): number => ALGIERS_X + (lon - geo.lon) * geo.mLon;
export const latToZ = (lat: number): number => ALGIERS_Z - (lat - geo.lat) * M_LAT;
export const xToLon = (x: number): number => geo.lon + (x - ALGIERS_X) / geo.mLon;
export const zToLat = (z: number): number => geo.lat - (z - ALGIERS_Z) / M_LAT;

// --- Web Mercator tiles -----------------------------------------------------------

/** World x and z to fractional tile coordinates at zoom level `zoom`. */
export const tileU = (x: number, zoom: number): number => ((xToLon(x) + 180) / 360) * 2 ** zoom;
export const tileV = (z: number, zoom: number): number => {
  const t = Math.tan(zToLat(z) * RAD);
  return ((1 - Math.log(t + Math.sqrt(t * t + 1)) / Math.PI) / 2) * 2 ** zoom;
};
/** Fractional tile coordinates back to the world. */
export const tileX = (u: number, zoom: number): number => lonToX((u / 2 ** zoom) * 360 - 180);
export const tileZ = (v: number, zoom: number): number =>
  latToZ(Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / 2 ** zoom))) / RAD);
