/**
 * Writes lib/landmarks.json: well-known places that are named in flight.
 *
 *   node scripts/algeria/landmarks.mjs <cache_dir>
 *
 * Everything comes from Wikidata (CC0). The number of Wikipedia articles about
 * a place ranks it; stadiums keep their capacity. Military sites, prisons and
 * events are left out: only the kinds below are taken. The download is kept in
 * <cache_dir>; delete it there to fetch it again.
 */
import fs from "node:fs";
import path from "node:path";

/** Wikidata classes by the kind shown in the game; the first match wins. */
const KINDS = {
  stadium: ["stadium", "association football venue", "sports venue", "multi-purpose stadium"],
  mosque: ["mosque", "zawiya", "congregational mosque"],
  church: ["church building", "Catholic cathedral", "cathedral", "minor basilica", "basilica"],
  ruins: ["archaeological site", "ancient city", "Roman city", "ancient Roman structure", "thermae", "Roman theatre", "triumphal arch", "Roman colony", "castrum", "Roman amphitheatre"],
  castle: ["fort", "castle", "palace", "citadel", "casbah", "ksar", "fortress"],
  monument: ["monument", "mausoleum", "memorial", "city gate", "pyramid", "tomb"],
  museum: ["museum", "archaeological museum", "art museum", "national museum"],
  bridge: ["bridge", "road bridge", "suspension bridge", "cable-stayed bridge", "viaduct", "footbridge"],
  dam: ["dam", "embankment dam", "gravity dam", "arch dam", "reservoir"],
  lighthouse: ["lighthouse"],
  theatre: ["theatre building", "opera house"],
  garden: ["botanical garden", "garden", "zoo", "urban park"],
  mountain: ["mountain", "volcano", "hill", "summit"],
  lake: ["lake", "salt lake", "sabkha", "lagoon"],
  waterfall: ["waterfall"],
  cave: ["cave"],
  island: ["island"],
  cape: ["cape"],
  port: ["port", "fishing port"],
  university: ["university", "public university"],
  station: ["railway station"],
};
const NEVER = /military|air ?base|barracks|prison|camp|battle|massacre|attack/i;
/** Articles a place needs to be listed, where the default would let in too many. */
const LEAST = { mountain: 4, station: 3, university: 3, lake: 3, island: 3, cape: 3, port: 3 };

const dir = path.resolve(process.argv[2] ?? "data");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "wikidata.json");
if (!fs.existsSync(file)) {
  const query = `SELECT ?item ?coord ?links ?cap ?en ?fr ?ar (GROUP_CONCAT(DISTINCT ?cl;separator="|") AS ?classes) WHERE {
    ?item wdt:P17 wd:Q262; wdt:P625 ?coord; wikibase:sitelinks ?links; wdt:P31 ?ci. FILTER(?links >= 2)
    OPTIONAL { ?ci rdfs:label ?cl FILTER(LANG(?cl) = "en") } OPTIONAL { ?item wdt:P1083 ?cap }
    OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") } OPTIONAL { ?item rdfs:label ?fr FILTER(LANG(?fr) = "fr") }
    OPTIONAL { ?item rdfs:label ?ar FILTER(LANG(?ar) = "ar") }
  } GROUP BY ?item ?coord ?links ?cap ?en ?fr ?ar`;
  const r = await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, {
    headers: { "user-agent": "flight-sim-build/1.0", accept: "application/sparql-results+json" },
  });
  if (!r.ok) throw new Error(`Wikidata: ${r.status}`);
  fs.writeFileSync(file, await r.text());
}

const byItem = new Map();
for (const row of JSON.parse(fs.readFileSync(file, "utf8")).results.bindings) {
  const v = (k) => row[k]?.value ?? "";
  const classes = v("classes").split("|");
  if (classes.some((c) => NEVER.test(c))) continue;
  const kind = Object.keys(KINDS).find((k) => classes.some((c) => KINDS[k].includes(c)));
  const name = v("en") || v("fr");
  if (!kind || !name || /^Q\d+$/.test(name) || NEVER.test(name)) continue;
  const links = Number(v("links"));
  if (links < (LEAST[kind] ?? 2)) continue;
  const [lon, lat] = v("coord").match(/-?[\d.]+/g).map(Number);
  if (lat < 18.9 || lat > 37.3 || lon < -8.8 || lon > 12.1) continue;
  const old = byItem.get(v("item"));
  const capacity = Math.max(Number(v("cap")) || 0, old?.[6] ?? 0);
  const arabic = v("ar");
  byItem.set(v("item"), [name[0].toUpperCase() + name.slice(1), arabic === name ? "" : arabic, kind, Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5, links, capacity]);
}
const list = [...byItem.values()].sort((a, b) => b[5] - a[5] || a[0].localeCompare(b[0]));
fs.writeFileSync(new URL("../../lib/landmarks.json", import.meta.url), `[\n${list.map((l) => JSON.stringify(l)).join(",\n")}\n]\n`);
const count = {};
for (const l of list) count[l[2]] = (count[l[2]] ?? 0) + 1;
console.log(list.length, "landmarks", count);
