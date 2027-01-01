/**
 * Reader for Mapbox Vector Tiles, the format OpenFreeMap serves OpenStreetMap
 * in. Only what the game needs: chosen layers, scalar tags, integer geometry.
 */
export type MvtValue = string | number | boolean;

export interface MvtFeature {
  /** 1 = points, 2 = lines, 3 = polygons. */
  type: number;
  tags: Record<string, MvtValue>;
  /** One x, y list per point, line or ring. Rings are open: the first point is not repeated. */
  parts: Int32Array[];
}

const text = new TextDecoder();

class Reader {
  at = 0;
  constructor(readonly bytes: Uint8Array) {}

  varint(): number {
    let v = 0;
    let scale = 1;
    let b: number;
    do {
      b = this.bytes[this.at++];
      v += (b & 127) * scale;
      scale *= 128;
    } while (b > 127);
    return v;
  }

  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.at += 8;
    else if (wire === 2) this.at += this.varint();
    else if (wire === 5) this.at += 4;
    else throw new Error(`Bad vector tile: wire type ${wire}`);
  }

  /** Visit each field of a message that ends at `end`. */
  fields(end: number, visit: (field: number, wire: number) => boolean): void {
    while (this.at < end) {
      const tag = this.varint();
      if (!visit(tag >> 3, tag & 7)) this.skip(tag & 7);
    }
  }
}

const unzigzag = (n: number): number => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

function readValue(r: Reader, end: number): MvtValue {
  const view = new DataView(r.bytes.buffer, r.bytes.byteOffset);
  let out: MvtValue = "";
  r.fields(end, (field) => {
    if (field === 1) {
      const n = r.varint();
      out = text.decode(r.bytes.subarray(r.at, r.at + n));
      r.at += n;
    } else if (field === 2) {
      out = view.getFloat32(r.at, true);
      r.at += 4;
    } else if (field === 3) {
      out = view.getFloat64(r.at, true);
      r.at += 8;
    } else if (field === 4 || field === 5) out = r.varint();
    else if (field === 6) out = unzigzag(r.varint());
    else if (field === 7) out = r.varint() !== 0;
    else return false;
    return true;
  });
  return out;
}

/** `least` is the number of values below which a part is no shape of its type. */
function readGeometry(r: Reader, end: number, least: number): Int32Array[] {
  const parts: Int32Array[] = [];
  let points: number[] = [];
  let x = 0;
  let y = 0;
  const flush = () => {
    if (points.length >= least) parts.push(Int32Array.from(points));
    points = [];
  };
  while (r.at < end) {
    const command = r.varint();
    const kind = command & 7;
    const count = command >> 3;
    if (kind === 7) continue;
    for (let i = 0; i < count; i++) {
      if (kind === 1) flush();
      x += unzigzag(r.varint());
      y += unzigzag(r.varint());
      points.push(x, y);
    }
  }
  flush();
  return parts;
}

/** Decode the layers named in `wanted`. Coordinates are scaled to an extent of 4096. */
export function readTile<L extends string>(bytes: Uint8Array, wanted: readonly L[]): Record<L, MvtFeature[]> {
  const out = Object.fromEntries(wanted.map((l) => [l, [] as MvtFeature[]])) as Record<L, MvtFeature[]>;
  const r = new Reader(bytes);
  r.fields(bytes.length, (field) => {
    if (field !== 3) return false;
    const end = r.varint() + r.at;
    let name = "";
    let extent = 4096;
    const keys: string[] = [];
    const values: MvtValue[] = [];
    const spans: [number, number][] = [];
    r.fields(end, (f) => {
      if (f === 5) {
        extent = r.varint();
        return true;
      }
      if (f < 1 || f > 4) return false;
      const n = r.varint();
      const stop = r.at + n;
      if (f === 1) name = text.decode(r.bytes.subarray(r.at, stop));
      else if (f === 2) spans.push([r.at, stop]);
      else if (f === 3) keys.push(text.decode(r.bytes.subarray(r.at, stop)));
      else values.push(readValue(r, stop));
      r.at = stop;
      return true;
    });
    if (wanted.includes(name as L)) {
      for (const [start, stop] of spans) {
        r.at = start;
        const feature: MvtFeature = { type: 0, tags: {}, parts: [] };
        let shape: [number, number] = [0, 0];
        r.fields(stop, (f) => {
          if (f === 3) feature.type = r.varint();
          else if (f === 2) {
            const to = r.varint() + r.at;
            while (r.at < to) {
              const k = keys[r.varint()];
              feature.tags[k] = values[r.varint()];
            }
          } else if (f === 4) {
            const n = r.varint();
            shape = [r.at, r.at + n];
            r.at += n;
          } else return false;
          return true;
        });
        r.at = shape[0];
        feature.parts = readGeometry(r, shape[1], feature.type * 2);
        if (extent !== 4096) {
          for (const p of feature.parts) for (let i = 0; i < p.length; i++) p[i] *= 4096 / extent;
        }
        out[name as L].push(feature);
      }
    }
    r.at = end;
    return true;
  });
  return out;
}
