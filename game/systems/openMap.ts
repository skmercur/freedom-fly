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
