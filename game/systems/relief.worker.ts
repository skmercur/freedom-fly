import { readTile, type MvtFeature } from "@/lib/mvt";
import { fetchElevation, fetchMapTile } from "@/game/systems/openMap";
import { RELIEF_SIZE, RELIEF_ZOOM, type ReliefTile } from "@/game/systems/relief";

/** Loads one relief tile per request: elevation, woods and sea. */
export interface ReliefRequest {
  x: number;
  y: number;
}
export interface ReliefReply {
  tile: ReliefTile;
  /** Nothing could be loaded: the tile is flat land. */
  failed: boolean;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ReliefRequest>) => void) | null;
  postMessage(message: ReliefReply, transfer: Transferable[]): void;
};
const S = RELIEF_SIZE;

function canvas(): OffscreenCanvasRenderingContext2D {
  return new OffscreenCanvas(S, S).getContext("2d", { willReadFrequently: true })!;
}

function paint(g: OffscreenCanvasRenderingContext2D, colour: string, features: MvtFeature[]): void {
  g.fillStyle = colour;
  for (const f of features) {
    g.beginPath();
    for (const p of f.parts) {
      for (let i = 0; i < p.length; i += 2) {
        g[i ? "lineTo" : "moveTo"]((p[i] / 4096) * S, (p[i + 1] / 4096) * S);
      }
      g.closePath();
    }
    g.fill("evenodd");
  }
}

async function load({ x, y }: ReliefRequest): Promise<ReliefReply> {
  const [heights, map] = await Promise.allSettled([
    fetchElevation(RELIEF_ZOOM, x, y),
    fetchMapTile(RELIEF_ZOOM, x, y),
  ]);
  const elevation = new Uint16Array(S * S).fill((2 + 1000) * 8);
  const cover = new Uint8Array(S * S);
  const image = heights.status === "fulfilled" ? heights.value : null;
  if (image) {
    const g = canvas();
    g.drawImage(image, 0, 0);
    image.close();
    const d = g.getImageData(0, 0, S, S).data;
    for (let i = 0; i < elevation.length; i++) {
      const metres = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      elevation[i] = Math.min(Math.max(metres, -999), 7000) * 8 + 8000;
    }
  }
  if (map.status === "fulfilled" && map.value) {
    const layers = readTile(map.value, ["landcover", "water"]);
    const g = canvas();
    g.globalCompositeOperation = "lighter";
    paint(g, "#f00", layers.landcover.filter((f) => f.tags.class === "wood"));
    paint(g, "#00f", layers.water.filter((f) => f.tags.class === "ocean"));
    const d = g.getImageData(0, 0, S, S).data;
    for (let i = 0; i < cover.length; i++) {
      cover[i] = (Math.round(d[i * 4] / 17) << 4) | Math.round(d[i * 4 + 2] / 17);
    }
  } else if (image) {
    for (let i = 0; i < cover.length; i++) cover[i] = elevation[i] <= 8000 ? 15 : 0;
  }
  return { tile: { x, y, elevation, cover }, failed: !image };
}

scope.onmessage = ({ data }) => {
  void load(data).then((reply) =>
    scope.postMessage(reply, [reply.tile.elevation.buffer, reply.tile.cover.buffer]),
  );
};
