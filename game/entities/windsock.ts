import * as THREE from "three";
import { clamp, damp } from "@/lib/math";
import { surfaceWind } from "@/game/systems/wind";
import { WINDSOCK_FULL } from "@/lib/constants";

/**
 * Live windsock. The airfield model carries a static one in its merged building
 * mesh; its triangles are lifted out into a mesh that hangs from the mast.
 * Coordinates are metres in the airfield's own frame.
 */
const MAST = new THREE.Vector3(-26, 6.25, -40);
const SOCK = new THREE.Box3(
  new THREE.Vector3(-30, 5.2, -41),
  new THREE.Vector3(-26.2, 7, -39),
);

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _rel = new THREE.Matrix4();

/** Split the sock's triangles out of `mesh`; null if it has none. */
function splitSock(
  mesh: THREE.Mesh,
  frame: THREE.Object3D,
): { rest: THREE.BufferGeometry; sock: THREE.BufferGeometry } | null {
  const geo = mesh.geometry;
  const index = geo.index;
  const pos = geo.getAttribute("position");
  if (!index) return null;
  _rel.copy(frame.matrixWorld).invert().multiply(mesh.matrixWorld);
  const rest: number[] = [];
  const sock: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const ia = index.getX(i);
    const ib = index.getX(i + 1);
    const ic = index.getX(i + 2);
    _a.fromBufferAttribute(pos, ia).applyMatrix4(_rel);
    _b.fromBufferAttribute(pos, ib).applyMatrix4(_rel);
    _c.fromBufferAttribute(pos, ic).applyMatrix4(_rel);
    const inside =
      SOCK.containsPoint(_a) && SOCK.containsPoint(_b) && SOCK.containsPoint(_c);
    (inside ? sock : rest).push(ia, ib, ic);
  }
  if (sock.length === 0) return null;
  const part = (indices: number[]) => {
    const g = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(geo.attributes)) g.setAttribute(name, attr);
    g.setIndex(indices);
    return g;
  };
  return { rest: part(rest), sock: part(sock) };
}

export interface Windsock {
  update: (dt: number) => void;
  dispose: () => void;
}

/** Replace the modelled sock in every LOD with one that follows the wind. */
export function createWindsock(
  frame: THREE.Object3D,
  tiers: THREE.Object3D[],
): Windsock | null {
  const owned: THREE.BufferGeometry[] = [];
  const pivot = new THREE.Group();
  pivot.position.copy(MAST);
  pivot.rotation.order = "YZX";

  frame.updateMatrixWorld(true);
  for (const tier of tiers) {
    tier.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const split = splitSock(mesh, frame);
      if (!split) return;
      owned.push(split.rest, split.sock);
      mesh.geometry = split.rest;
      if (pivot.children.length > 0) return;
      const sock = new THREE.Mesh(split.sock, mesh.material);
      sock.castShadow = mesh.castShadow;
      sock.receiveShadow = true;
      sock.layers.mask = mesh.layers.mask;
      _rel.copy(frame.matrixWorld).invert().multiply(mesh.matrixWorld);
      _rel.premultiply(new THREE.Matrix4().makeTranslation(-MAST.x, -MAST.y, -MAST.z));
      sock.applyMatrix4(_rel);
      pivot.add(sock);
    });
  }
  if (pivot.children.length === 0) return null;
  frame.add(pivot);

  let fill = 0;
  let clock = 0;
  return {
    update: (dt) => {
      clock += dt;
      const speed = Math.hypot(surfaceWind.x, surfaceWind.z);
      fill = damp(fill, clamp(speed / WINDSOCK_FULL, 0, 1), 1.5, dt);
      // The sock is modelled along -X. Empty it hangs; full it streams out.
      if (speed > 0.05) pivot.rotation.y = Math.atan2(surfaceWind.z, -surfaceWind.x);
      pivot.rotation.y += Math.sin(clock * 2.3) * 0.08 * fill;
      pivot.rotation.z = (1 - fill) * 1.35 + Math.sin(clock * 6.1) * 0.05 * fill;
    },
    dispose: () => {
      frame.remove(pivot);
      for (const g of owned) g.dispose();
    },
  };
}
