import { geo, setGeoFrame, type GeoFrame } from "@/game/systems/geo";

/**
 * Which world is loaded: the home valley, or Algeria around an anchor. Systems
 * that keep built ground subscribe and drop it when the world changes.
 */
type Listener = (frame: GeoFrame) => void;
const listeners = new Set<Listener>();

export const HOME_WORLD: GeoFrame = { real: false, lat: 36.765, lon: 3.075 };

/** Subscribers run in order, before any new ground is asked for. */
export function onWorldChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function currentFrame(): GeoFrame {
  return { real: geo.real, lat: geo.lat, lon: geo.lon, strips: geo.strips };
}

/** Returns true if this replaced the world. */
export function enterWorld(frame: GeoFrame): boolean {
  if (frame.real === geo.real && frame.lat === geo.lat && frame.lon === geo.lon) return false;
  setGeoFrame(frame);
  for (const fn of listeners) fn(frame);
  return true;
}
