import {
  buildScatterCell,
  buildTerrainTile,
  type ScatterData,
  type TileData,
} from "@/game/systems/worldTiles";

/** Off-thread world builder: one request in, one reply out, buffers moved. */
export type WorldRequest =
  | { id: number; kind: "tile"; x: number; z: number; size: number }
  | { id: number; kind: "scatter"; cx: number; cz: number };

export type WorldReply =
  | { id: number; kind: "tile"; data: TileData }
  | { id: number; kind: "scatter"; data: ScatterData };

interface WorkerScope {
  onmessage: ((e: MessageEvent<WorldRequest>) => void) | null;
  postMessage(message: WorldReply, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  const req = e.data;
  if (req.kind === "tile") {
    const data = buildTerrainTile(req.x, req.z, req.size);
    scope.postMessage({ id: req.id, kind: "tile", data }, [
      data.position.buffer,
      data.normal.buffer,
      data.morph.buffer,
      data.mask.buffer,
      data.bake.buffer,
    ]);
  } else {
    const data = buildScatterCell(req.cx, req.cz);
    scope.postMessage({ id: req.id, kind: "scatter", data }, [
      data.trees.buffer,
      data.rocks.buffer,
    ]);
  }
};
