import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { attribute, varying } from "three/tsl";

/**
 * The aircraft comes as one mesh per paint. Each mesh is a draw call, and another
 * one in its shadow map, which a phone cannot afford. Plain paints only differ in
 * colour, metalness and roughness: written into the vertices, one mesh has them all.
 */
const Y_UP = ["position", "normal"] as const;

function isPlain(m: THREE.Mesh, skip: ReadonlySet<string>): boolean {
  const mat = m.material as THREE.MeshStandardMaterial;
  return (
    !Array.isArray(m.material) && mat.isMeshStandardMaterial === true &&
    !mat.map && !mat.normalMap && !mat.transparent && !skip.has(mat.name)
  );
}

/** Join meshes in the space of `root`, whose matrices must be up to date. */
function join(root: THREE.Object3D, meshes: THREE.Mesh[], paint: boolean): THREE.BufferGeometry {
  const toRoot = root.matrixWorld.clone().invert();
  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const data = { position: [] as number[], normal: [] as number[] };
  const tint: number[] = [];
  const surface: number[] = [];
  const index: number[] = [];
  for (const m of meshes) {
    const first = data.position.length / 3;
    matrix.multiplyMatrices(toRoot, m.matrixWorld);
    normalMatrix.getNormalMatrix(matrix);
    const count = m.geometry.getAttribute("position").count;
    const mat = m.material as THREE.MeshStandardMaterial;
    for (const name of Y_UP) {
      const a = m.geometry.getAttribute(name);
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(a, i);
        if (name === "position") v.applyMatrix4(matrix);
        else v.applyMatrix3(normalMatrix).normalize();
        data[name].push(v.x, v.y, v.z);
      }
    }
    if (paint) {
      for (let i = 0; i < count; i++) {
        tint.push(mat.color.r, mat.color.g, mat.color.b);
        surface.push(mat.metalness, mat.roughness);
      }
    }
    const idx = m.geometry.index;
    for (let i = 0; i < (idx ? idx.count : count); i++) index.push(first + (idx ? idx.getX(i) : i));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(data.position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(data.normal, 3));
  if (paint) {
    g.setAttribute("aPaint", new THREE.Float32BufferAttribute(tint, 3));
    g.setAttribute("aSurface", new THREE.Float32BufferAttribute(surface, 2));
  }
  g.setIndex(index);
  return g;
}

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

export class AircraftMeshes {
  private readonly paint = new MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  private readonly shade = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  private readonly geometries: THREE.BufferGeometry[] = [];

  constructor() {
    const surface = varying(attribute<"vec2">("aSurface", "vec2"));
    this.paint.colorNode = varying(attribute<"vec3">("aPaint", "vec3"));
    this.paint.metalnessNode = surface.x;
    this.paint.roughnessNode = surface.y;
  }

  /** Replace the plainly painted meshes below `root` by a single one. */
  merge(root: THREE.Object3D, skip: ReadonlySet<string>): void {
    const plain = meshesOf(root).filter((m) => isPlain(m, skip));
    if (plain.length < 2) return;
    const geometry = join(root, plain, true);
    this.geometries.push(geometry);
    for (const m of plain) {
      // `root` itself can be one of them; then only its own drawing goes.
      if (m === root) return;
      m.removeFromParent();
    }
    const mesh = new THREE.Mesh(geometry, this.paint);
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  /** One mesh in the outline of all `parts` of `root`, for their shadow only. */
  shadowOf(root: THREE.Object3D, parts: THREE.Object3D[], layer: number): THREE.Mesh {
    const geometry = join(root, parts.flatMap(meshesOf), false);
    this.geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, this.shade);
    mesh.castShadow = true;
    mesh.layers.set(layer);
    return mesh;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.paint.dispose();
    this.shade.dispose();
  }
}
