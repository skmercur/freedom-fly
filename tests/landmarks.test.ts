import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { ALGIERS_X, ALGIERS_Z, LABELS } from "@/lib/constants";
import { worldCuller } from "@/game/systems/culling";
import { setGeoFrame } from "@/game/systems/geo";
import { LANDMARK_LIST } from "@/game/systems/landmarkList";
import { describeLabel, knownLabels, Landmarks } from "@/game/systems/landmarks";
import { readNames } from "@/game/systems/mapNames";
import { frameAround } from "@/game/systems/places";

const MILITARY = /milit|barrack|caserne|air base|prison|arm[ée]e/i;

describe("landmark list", () => {
  it("lies in Algeria and holds nothing military", () => {
    expect(LANDMARK_LIST.length).toBeGreaterThan(400);
    for (const l of LANDMARK_LIST) {
      expect(l.lat, l.name).toBeGreaterThan(18.9);
      expect(l.lat, l.name).toBeLessThan(37.5);
      expect(l.lon, l.name).toBeGreaterThan(-8.8);
      expect(l.lon, l.name).toBeLessThan(12.1);
      expect(l.name).not.toMatch(MILITARY);
    }
  });
  it("names a place once: a ruin and a town of one name do not compete", () => {
    const of = (name: string) => knownLabels().filter((l) => l.name === name && (l.kind === "town" || l.kind === "ruins")).map((l) => l.kind);
    expect(of("Timgad")).toEqual(["ruins"]);
    expect(of("Biskra")).toEqual(["town"]);
  });
});

describe("names of map tiles", () => {
  const point = (tags: Record<string, string>, x = 100, y = 200) => ({ type: 1, tags, parts: [Int32Array.of(x, y)] });
  it("keep public places and drop the rest", () => {
    const names = readNames([
      point({ class: "stadium", name: "ملعب", "name:latin": "Stade Municipal" }),
      point({ class: "place_of_worship", subclass: "muslim", name: "Mosquée En-Nour" }),
      point({ class: "shop", name: "Épicerie" }),
      point({ class: "hospital", name: "Hôpital militaire" }),
      point({ class: "stadium", name: "Next tile" }, 5000, 10),
      point({ class: "museum" }),
    ]);
    expect(names.map((n) => [n.name, n.kind])).toEqual([["Stade Municipal", "stadium"], ["Mosquée En-Nour", "mosque"]]);
  });
});

describe("labels on screen", () => {
  const camera = new THREE.PerspectiveCamera(60, 1600 / 900, 0.5, 30000);
  beforeAll(() => {
    setGeoFrame(frameAround(36.765, 3.075));
    camera.position.set(ALGIERS_X + 2500, 700, ALGIERS_Z + 3500);
    camera.lookAt(ALGIERS_X - 500, 100, ALGIERS_Z - 800);
    camera.updateMatrixWorld();
    worldCuller.beginFrame(camera);
  });
  const margins = LABELS.margin;
  const settle = (l: Landmarks) => {
    for (let i = 0; i < 400; i++) l.update(1 / 60, camera, 1600, 900, margins);
  };

  it("name what is in view, without covering each other", () => {
    const l = new Landmarks(14);
    settle(l);
    const up = l.labels.filter((x) => x.source && x.opacity > 0);
    expect(up.length).toBeGreaterThan(4);
    for (const a of up) {
      expect(a.y - a.lift).toBeGreaterThan(margins.top);
      expect(a.y).toBeLessThan(900 - margins.bottom + 1);
      for (const b of up) {
        if (a === b) continue;
        const wide = ((a.source!.name.length + b.source!.name.length) * 7) / 2;
        expect(Math.abs(a.x - b.x) > wide || Math.abs(a.y - a.lift - (b.y - b.lift)) >= 35, `${a.source!.name} / ${b.source!.name}`).toBe(true);
      }
    }
  });
  it("stay in their element while they are shown", () => {
    const l = new Landmarks(14);
    settle(l);
    const before = l.labels.map((x) => x.source);
    settle(l);
    expect(l.labels.map((x) => x.source)).toEqual(before);
  });
  it("say what a place is and how far", () => {
    const s = knownLabels().find((k) => k.kind === "stadium")!;
    expect(describeLabel(s, 3240)).toBe("Stadium · 3.2 km");
    expect(describeLabel(s, 12600)).toBe("Stadium · 13 km");
  });
});
