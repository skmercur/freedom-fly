/** Open data services behind the real world. All allow browsers and need no key. */
const TILEJSON = "https://tiles.openfreemap.org/planet";

let template: Promise<string> | null = null;

/** Address pattern of the current OpenStreetMap extract (it changes weekly). */
function mapTemplate(): Promise<string> {
  template ??= fetch(TILEJSON)
    .then((r) => {
      if (!r.ok) throw new Error(`${TILEJSON}: ${r.status}`);
      return r.json() as Promise<{ tiles: string[] }>;
    })
    .then((j) => j.tiles[0])
    .catch((error: unknown) => {
      template = null;
      throw error;
    });
  return template;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Fetch with two more tries. Null means the tile does not exist. */
async function get(url: string): Promise<Response | null> {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (r.ok && r.status !== 204) return r;
      if (r.status === 204 || r.status === 404) return null;
      throw new Error(`${url}: ${r.status}`);
    } catch (error) {
      if (i === 2) throw error;
      await wait(600 * 3 ** i);
    }
  }
}

/** OpenStreetMap as a vector tile (OpenFreeMap, OpenMapTiles schema). */
export async function fetchMapTile(z: number, x: number, y: number): Promise<Uint8Array | null> {
  const url = (await mapTemplate()).replace("{z}", `${z}`).replace("{x}", `${x}`).replace("{y}", `${y}`);
  const r = await get(url);
  return r ? new Uint8Array(await r.arrayBuffer()) : null;
}

const RAW: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };

/** Elevation in the Terrarium encoding (AWS Open Data terrain tiles). */
export async function fetchElevation(z: number, x: number, y: number): Promise<ImageBitmap | null> {
  const r = await get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
  return r ? createImageBitmap(await r.blob(), RAW) : null;
}

/** Cloudless Sentinel-2 picture of the ground (EOX, 2016 edition). */
export async function fetchPicture(z: number, x: number, y: number): Promise<ImageBitmap | null> {
  const r = await get(`https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`);
  return r ? createImageBitmap(await r.blob(), RAW) : null;
}

/** Current meteorological snapshot returned by Open-Meteo for a point in Algeria. */
export interface LiveWeatherSample {
  weatherCode: number;
  /** Cloud cover fraction, 0..1. */
  cloudCover: number;
  /** Total precipitation rate (mm/h). */
  precipitationMm: number;
  /** Rain rate (mm/h). */
  rainMm: number;
  temperatureC: number;
  /** Relative humidity, 0..1. */
  humidity: number;
  /** 10 m wind speed (m/s). */
  windSpeedMs: number;
  /** Meteorological wind direction (degrees FROM which wind blows, 0 = N, 90 = E). */
  windDirectionDeg: number;
  /** 10 m wind gusts (m/s). */
  windGustMs: number;
}

interface OpenMeteoResponse {
  current?: {
    weather_code?: number;
    cloud_cover?: number;
    precipitation?: number;
    rain?: number;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    wind_gusts_10m?: number;
  };
}

/** Live weather for a point in Algeria (Open-Meteo, CC BY 4.0, no API key). */
export async function fetchWeather(lat: number, lon: number): Promise<LiveWeatherSample | null> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
    "&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m" +
    "&wind_speed_unit=ms&timezone=Africa%2FAlgiers";
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const data = (await r.json()) as OpenMeteoResponse;
    const c = data.current;
    if (!c) return null;
    return {
      weatherCode: c.weather_code ?? 0,
      cloudCover: Math.max(0, Math.min(1, (c.cloud_cover ?? 0) / 100)),
      precipitationMm: Math.max(0, c.precipitation ?? 0),
      rainMm: Math.max(0, c.rain ?? 0),
      temperatureC: c.temperature_2m ?? 20,
      humidity: Math.max(0, Math.min(1, (c.relative_humidity_2m ?? 50) / 100)),
      windSpeedMs: Math.max(0, c.wind_speed_10m ?? 3),
      windDirectionDeg: c.wind_direction_10m ?? 0,
      windGustMs: Math.max(0, c.wind_gusts_10m ?? 0),
    };
  } catch {
    return null;
  }
}
