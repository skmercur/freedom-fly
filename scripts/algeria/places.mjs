/**
 * Writes lib/algeria.json: where flights over Algeria can start.
 *
 *   node scripts/algeria/places.mjs <cache_dir>
 *
 * Airports and their coordinates come from Wikipedia's "List of airports in
 * Algeria" (CC BY-SA 4.0) without the military ones. Runway ends and towns come
 * from OpenStreetMap (ODbL) through the Overpass API. Downloads are kept in
 * <cache_dir>; delete a file there to fetch it again.
 */
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.argv[2] ?? "data");
fs.mkdirSync(dir, { recursive: true });
const AREA = 'area["ISO3166-1"="DZ"][admin_level=2]->.a;';

async function cached(file, url, body) {
  const to = path.join(dir, file);
  if (!fs.existsSync(to)) {
    const r = await fetch(url, { method: body ? "POST" : "GET", body, headers: { "user-agent": "flight-sim-build/1.0" } });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    fs.writeFileSync(to, await r.text());
  }
  return fs.readFileSync(to, "utf8");
}
const overpass = async (file, query) =>
  JSON.parse(await cached(file, "https://overpass-api.de/api/interpreter",
    new URLSearchParams({ data: `[out:json][timeout:80];${AREA}${query}` }))).elements;

const [wiki, towns, runways] = await Promise.all([
  cached("wiki.txt", "https://en.wikipedia.org/w/index.php?title=List_of_airports_in_Algeria&action=raw"),
  overpass("places.json", 'node["place"~"^(city|town)$"](area.a);out tags center qt;'),
  overpass("runways.json", 'way["aeroway"="runway"](area.a);out tags geom qt;'),
]);

/** Air bases that the list files under "other" instead of "military". */
const AIR_BASES = new Set(["DAAB"]); // Blida
const round = (v) => Math.round(v * 1e5) / 1e5;
const text = (s) => s.replace(/<[^>]+>/g, "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/'{2,}/g, "").trim();
const metres = (a, b) => Math.hypot((a.lat - b.lat) * 110980, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));

/** The longest runway near an airport, joined up from its OpenStreetMap ways. */
function runwayAt(at) {
  const groups = new Map();
  for (const w of runways) {
    if (metres(at, w.geometry[0]) > 6000) continue;
    const key = w.tags.ref ?? `way ${w.id}`;
    const g = groups.get(key) ?? { points: [], width: 0, paved: true };
    // Areas trace the outline; only centrelines give an axis.
    const closed = w.geometry.length > 3 && metres(w.geometry[0], w.geometry.at(-1)) < 1;
    if (closed) continue;
    g.points.push(...w.geometry);
    g.width = Math.max(g.width, parseFloat(w.tags.width) || 0);
    if (/ground|dirt|sand|gravel|unpaved|grass|compacted|earth/.test(w.tags.surface ?? "")) g.paved = false;
    groups.set(key, g);
  }
  let best = null;
  for (const g of groups.values()) {
    for (const a of g.points) for (const b of g.points) {
      const length = metres(a, b);
      const score = length * (g.paved ? 1 : 0.5);
      if (!best || score > best.score) best = { score, length, ends: [round(a.lat), round(a.lon), round(b.lat), round(b.lon)], width: g.width || 45 };
    }
  }
  return best && best.length > 500 ? best : null;
}

const airports = [];
let section = "";
for (const row of wiki.split(/\n\|-/)) {
  const heading = row.match(/colspan="6"\s*\|\s*(.+)/);
  if (heading) { section = heading[1].trim(); continue; }
  const c = row.match(/\{\{coord\|(\d+)\|(\d+)\|(\d+)\|([NS])\|(\d+)\|(\d+)\|(\d+)\|([EW])/);
  if (!c || /military/i.test(section) || / - Closed/i.test(row)) continue;
  const cols = row.split("\n").filter((l) => l.startsWith("|")).map((l) => text(l.slice(1)));
  const at = cols.findIndex((v) => v.includes("{{coord"));
  const [city, , icao, , name] = cols.slice(at - 5, at);
  if (AIR_BASES.has(icao)) continue;
  const lat = (+c[1] + c[2] / 60 + c[3] / 3600) * (c[4] === "S" ? -1 : 1);
  const lon = (+c[5] + c[6] / 60 + c[7] / 3600) * (c[8] === "W" ? -1 : 1);
  const runway = runwayAt({ lat, lon });
  airports.push({ city, icao, name, lat: round(lat), lon: round(lon), runway: runway?.ends ?? null, width: runway?.width ?? 0 });
  console.log(section.padEnd(24), icao, city, "-", name, runway ? `${Math.round(runway.length)} m` : "NO RUNWAY IN OSM");
}

const list = towns
  .filter((e) => e.tags.capital || e.tags.place === "city" || +e.tags.population > 0)
  .map((e) => ({
    name: e.tags["name:fr"] ?? e.tags["name:en"] ?? e.tags.name,
    ar: e.tags["name:ar"] ?? "",
    lat: round(e.lat), lon: round(e.lon),
    rank: (e.tags.place === "city" ? 1e7 : 0) + (+e.tags.population || 0),
  }))
  .sort((a, b) => b.rank - a.rank)
  .map(({ name, ar, lat, lon }) => [name, ar, lat, lon]);

fs.writeFileSync(path.resolve(import.meta.dirname, "../../lib/algeria.json"),
  JSON.stringify({ airports, towns: list }).replace(/(\{"city"|\],\[|"towns")/g, "\n$1") + "\n");
console.log(airports.length, "airports,", list.length, "towns; first:", list.slice(0, 12).map((t) => t[0]).join(", "));
