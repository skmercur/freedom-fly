import {
  buildCity,
  CityFile,
  type CityCell,
  type CityLod,
  type CityMesh,
} from "@/game/systems/cityBuilder";

/** Builds the city off the main thread: first the file, then cells on request. */
export type CityRequest =
  | { kind: "open"; file: ArrayBuffer }
  | { kind: "cells"; id: number; cells: CityCell[]; lod: CityLod; x: number; z: number };
export type CityReply =
  | { kind: "opened"; cells: CityCell[] }
  | { kind: "cell"; id: number; mesh: CityMesh };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<CityRequest>) => void) | null;
  postMessage(message: CityReply, transfer: Transferable[]): void;
};
let file: CityFile | null = null;

scope.onmessage = ({ data }) => {
  if (data.kind === "open") {
    file = new CityFile(data.file);
    scope.postMessage({ kind: "opened", cells: file.cells }, []);
  } else if (file) {
    const mesh = buildCity(file, data.cells, data.lod, data.x, data.z);
    scope.postMessage({ kind: "cell", id: data.id, mesh }, [
      mesh.position.buffer, mesh.normal.buffer, mesh.uv.buffer, mesh.info.buffer,
      mesh.color.buffer, mesh.index.buffer, mesh.solids.buffer, mesh.corners.buffer,
    ]);
  }
};
