import { readTile } from "@/lib/mvt";
import { buildCity, type CityLod, type CityMesh } from "@/game/systems/cityBuilder";
import { setGeoFrame } from "@/game/systems/geo";
import { readNames, type MapName } from "@/game/systems/mapNames";
import { MAP_ZOOM, MapBuildings, tileRect } from "@/game/systems/mapTile";
import { fetchMapTile } from "@/game/systems/openMap";
import { addReliefTile, clearRelief } from "@/game/systems/relief";
import { buildRoads, type RoadMesh } from "@/game/systems/roadBuilder";
import type { WorldUpdate } from "@/game/systems/world.worker";

/** Loads OpenStreetMap tiles and builds their roads and buildings. */
export type MapRequest =
  | WorldUpdate
  | { kind: "load"; id: number; x: number; y: number }
  /** Buildings of one quarter, or of the whole tile (-1). Needs relief below it. */
  | { kind: "build"; id: number; tile: number; quarter: number; lod: CityLod }
  | { kind: "drop"; tile: number };

export type MapReply =
  | { kind: "loaded"; id: number; roads: RoadMesh | null; counts: number[]; names: MapName[]; failed: boolean }
  | { kind: "built"; id: number; mesh: CityMesh };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<MapRequest>) => void) | null;
  postMessage(message: MapReply, transfer: Transferable[]): void;
};

const tiles = new Map<number, { buildings: MapBuildings; x0: number; z0: number }>();
let epoch = 0;

async function load(id: number, x: number, y: number): Promise<void> {
  const from = epoch;
  let bytes: Uint8Array | null = null;
  let failed = false;
  try {
    bytes = await fetchMapTile(MAP_ZOOM, x, y);
  } catch {
    failed = true;
  }
  if (from !== epoch) return;
  if (!bytes) {
    scope.postMessage({ kind: "loaded", id, roads: null, counts: [0, 0, 0, 0], names: [], failed }, []);
    return;
  }
  const rect = tileRect(x, y);
  const layers = readTile(bytes, ["building", "transportation", "aeroway", "landuse", "poi", "water"]);
  const buildings = new MapBuildings(layers.building, x, y, rect, layers);
  tiles.set(id, { buildings, x0: rect.x0, z0: rect.z0 });
  const roads = buildRoads(layers.transportation, layers.aeroway, rect.w, rect.h, layers.water);
  scope.postMessage({ kind: "loaded", id, roads, counts: buildings.cells.map((c) => c.count), names: readNames(layers.poi), failed }, [
    roads.position.buffer, roads.lane.buffer, roads.kind.buffer, roads.look.buffer, roads.index.buffer,
  ]);
}

scope.onmessage = ({ data }) => {
  if (data.kind === "frame") {
    setGeoFrame(data.frame);
    tiles.clear();
    epoch++;
  } else if (data.kind === "relief") {
    if (data.tile) addReliefTile(data.tile);
    else clearRelief();
  } else if (data.kind === "load") void load(data.id, data.x, data.y);
  else if (data.kind === "drop") tiles.delete(data.tile);
  else {
    const t = tiles.get(data.tile);
    if (!t) return;
    const cells = data.quarter < 0 ? t.buildings.cells : [t.buildings.cells[data.quarter]];
    const mesh = buildCity(t.buildings, cells, data.lod, t.x0, t.z0);
    scope.postMessage({ kind: "built", id: data.id, mesh }, [
      mesh.position.buffer, mesh.normal.buffer, mesh.uv.buffer, mesh.info.buffer,
      mesh.color.buffer, mesh.index.buffer, mesh.solids.buffer, mesh.corners.buffer,
    ]);
  }
};
