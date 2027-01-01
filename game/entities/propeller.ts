import * as THREE from "three";
import { PROP_CUT_X } from "@/lib/constants";

/**
 * Propeller binding & motion-blur disc controller.
 *
 * Preferred path (Blender-authored `cessna.glb`): binds directly to the named
 * `PIVOT_Propeller` node (oriented along glTF -Z, spinning on local Z) and
 * clones only the propeller's materials for opacity fade + motion-blur disc.
 *
 * Fallback path (legacy single-mesh GLBs): geometrically slices triangles
 * forward of `PROP_CUT_X` along local X.
 *
 * Every allocated geometry and cloned material is tracked for explicit
 * `dispose()` on unmount.
 */
export interface PropellerVisual {
  /** Group on the prop axis — spin its `axis` rotation to turn the prop. */
  pivot: THREE.Object3D;
  /** Local rotation axis of the prop shaft (`"z"` for Blender -Z nose, `"x"` legacy). */
  axis: "x" | "z";
  /** Cloned blade materials; fade their opacity out as rpm rises. */
  bladeMaterials: THREE.Material[];
  /** Motion-blur disc material; fade its opacity in as rpm rises. */
  discMaterial: THREE.MeshBasicMaterial;
  /** Dispose every cloned material and geometry created by this binding. */
  dispose: () => void;
}

const _rel = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _box = new THREE.Box3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _p = new THREE.Vector3();

/** Procedural translucent radial-streaked spinning propeller blur CanvasTexture. */
function makePropBlurTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;

  // Soft dark translucent disc ring
  const rad = ctx.createRadialGradient(c, c, c * 0.16, c, c, c * 0.98);
  rad.addColorStop(0.0, "rgba(24,28,34,0.0)");
  rad.addColorStop(0.22, "rgba(24,28,34,0.48)");
  rad.addColorStop(0.84, "rgba(30,34,40,0.28)");
  rad.addColorStop(0.92, "rgba(220,40,35,0.42)"); // blurred red safety tip ring!
  rad.addColorStop(0.97, "rgba(245,248,252,0.38)"); // crisp white tip streak
  rad.addColorStop(1.0, "rgba(245,248,252,0.0)");
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, size, size);

  // 3 swept semi-transparent motion-blur blade wedges (authentic photography look!)
  ctx.save();
  ctx.translate(c, c);
  for (let i = 0; i < 3; i++) {
    const a0 = (i / 3) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, c * 0.96, a0, a0 + 0.48);
    ctx.closePath();
    ctx.fillStyle = "rgba(240,244,248,0.22)";
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Bind to a Blender-authored `PIVOT_Propeller` node (glTF -Z forward). */
export function bindBlenderPropeller(
  pivot: THREE.Object3D,
): PropellerVisual | null {
  if (pivot.userData.propBound) return null;
  pivot.userData.propBound = true;

  const bladeMaterials: THREE.Material[] = [];
  let maxRadius = 0;
  let bladeZSum = 0;
  let bladeZCount = 0;

  pivot.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;

    // Clone materials so rpm fade never mutates shared loader cache
    if (Array.isArray(mesh.material)) {
      const cloned = mesh.material.map((m) => {
        const c = m.clone();
        c.transparent = true;
        bladeMaterials.push(c);
        return c;
      });
      mesh.material = cloned;
    } else if (mesh.material) {
      const c = mesh.material.clone();
      c.transparent = true;
      mesh.material = c;
      bladeMaterials.push(c);
    }

    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      if (r > maxRadius) maxRadius = r;
    }
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      if (r > maxRadius * 0.6) {
        bladeZSum += pos.getZ(i);
        bladeZCount++;
      }
    }
  });

  if (maxRadius <= 0.01) return null;

  const bladeZ = bladeZCount > 0 ? bladeZSum / bladeZCount : 0;
  const discGeo = new THREE.CircleGeometry(maxRadius, 48);
  const discTex = makePropBlurTexture();
  const discMaterial = new THREE.MeshBasicMaterial({
    map: discTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const disc = new THREE.Mesh(discGeo, discMaterial);
  disc.position.set(0, 0, bladeZ);
  pivot.add(disc);

  return {
    pivot,
    axis: "z",
    bladeMaterials,
    discMaterial,
    dispose: () => {
      pivot.remove(disc);
      discGeo.dispose();
      discTex.dispose();
      discMaterial.dispose();
      for (const m of bladeMaterials) m.dispose();
    },
  };
}

/**
 * Detach or bind the propeller from a loaded aircraft container.
 * Uses Blender `PIVOT_Propeller` when present; otherwise falls back to
 * geometric triangle slicing at `cutX`.
 */
export function extractPropeller(
  container: THREE.Object3D,
  cutX: number = PROP_CUT_X,
): PropellerVisual | null {
  const namedPivot = container.getObjectByName("PIVOT_Propeller");
  if (namedPivot) {
    return bindBlenderPropeller(namedPivot);
  }

  if (container.userData.propExtracted) return null;
  container.userData.propExtracted = true;

  const root = container.children[0];
  if (!root || root.scale.x <= 0) return null;
  const cut = root.scale.x * cutX + root.position.x;

  container.updateMatrixWorld(true);
  _inv.copy(container.matrixWorld).invert();

  interface Source {
    mesh: THREE.Mesh;
    rel: THREE.Matrix4;
    propIndices: number[];
    restIndices: number[];
  }
  const sources: Source[] = [];

  container.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (Array.isArray(mesh.material)) return;
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position;
    if (!pos) return;

    _rel.multiplyMatrices(_inv, mesh.matrixWorld);
    if (!geo.boundingBox) geo.computeBoundingBox();
    _box.copy(geo.boundingBox!).applyMatrix4(_rel);
    if (_box.min.x >= cut) return;

    const src: Source = {
      mesh,
      rel: _rel.clone(),
      propIndices: [],
      restIndices: [],
    };
    const index = geo.index;
    const vertAt = (t: number, k: number) =>
      index ? index.getX(t * 3 + k) : t * 3 + k;
    const triCount = (index ? index.count : pos.count) / 3;
    for (let t = 0; t < triCount; t++) {
      _a.fromBufferAttribute(pos, vertAt(t, 0)).applyMatrix4(_rel);
      _b.fromBufferAttribute(pos, vertAt(t, 1)).applyMatrix4(_rel);
      _c.fromBufferAttribute(pos, vertAt(t, 2)).applyMatrix4(_rel);
      const isProp = _a.x < cut && _b.x < cut && _c.x < cut;
      const out = isProp ? src.propIndices : src.restIndices;
      out.push(vertAt(t, 0), vertAt(t, 1), vertAt(t, 2));
    }
    if (src.propIndices.length > 0) sources.push(src);
  });

  if (sources.length === 0) return null;

  let tipX = Infinity;
  let hubY = 0;
  let hubZ = 0;
  for (const src of sources) {
    const pos = src.mesh.geometry.attributes.position;
    for (const i of src.propIndices) {
      _p.fromBufferAttribute(pos, i).applyMatrix4(src.rel);
      if (_p.x < tipX) {
        tipX = _p.x;
        hubY = _p.y;
        hubZ = _p.z;
      }
    }
  }
  let radius = 0;
  for (const src of sources) {
    const pos = src.mesh.geometry.attributes.position;
    for (const i of src.propIndices) {
      _p.fromBufferAttribute(pos, i).applyMatrix4(src.rel);
      radius = Math.max(radius, Math.hypot(_p.y - hubY, _p.z - hubZ));
    }
  }
  let bladeXSum = 0;
  let bladeXCount = 0;
  for (const src of sources) {
    const pos = src.mesh.geometry.attributes.position;
    for (const i of src.propIndices) {
      _p.fromBufferAttribute(pos, i).applyMatrix4(src.rel);
      if (Math.hypot(_p.y - hubY, _p.z - hubZ) > radius * 0.6) {
        bladeXSum += _p.x;
        bladeXCount++;
      }
    }
  }
  const bladeX = bladeXCount > 0 ? bladeXSum / bladeXCount : tipX;

  const pivot = new THREE.Group();
  pivot.name = "PropellerPivot";
  pivot.position.set(tipX, hubY, hubZ);
  container.add(pivot);

  const bladeMaterials: THREE.Material[] = [];
  const createdGeometries: THREE.BufferGeometry[] = [];
  const propMeshes: THREE.Mesh[] = [];

  for (const src of sources) {
    const geo = src.mesh.geometry;
    const slice = (indices: number[]): THREE.BufferGeometry => {
      const g = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(geo.attributes)) {
        g.setAttribute(name, attr);
      }
      g.setIndex(indices);
      createdGeometries.push(g);
      return g;
    };

    if (src.restIndices.length > 0) {
      src.mesh.geometry = slice(src.restIndices);
    } else {
      src.mesh.visible = false;
    }

    const bladeMat = (src.mesh.material as THREE.Material).clone();
    bladeMat.transparent = true;
    bladeMaterials.push(bladeMat);

    const propMesh = new THREE.Mesh(slice(src.propIndices), bladeMat);
    propMesh.castShadow = src.mesh.castShadow;
    propMesh.applyMatrix4(src.rel);
    container.add(propMesh);
    propMeshes.push(propMesh);
  }

  container.updateMatrixWorld(true);
  for (const propMesh of propMeshes) {
    pivot.attach(propMesh);
  }

  const discGeo = new THREE.CircleGeometry(radius, 40);
  createdGeometries.push(discGeo);
  const discMaterial = new THREE.MeshBasicMaterial({
    color: "#14181d",
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const disc = new THREE.Mesh(discGeo, discMaterial);
  disc.rotation.y = Math.PI / 2;
  disc.position.set(bladeX - tipX, 0, 0);
  pivot.add(disc);

  return {
    pivot,
    axis: "x",
    bladeMaterials,
    discMaterial,
    dispose: () => {
      for (const g of createdGeometries) g.dispose();
      for (const m of bladeMaterials) m.dispose();
      discMaterial.dispose();
    },
  };
}
