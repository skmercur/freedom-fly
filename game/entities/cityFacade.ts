import * as THREE from "three";
import { createFacadeMaterial } from "@/game/entities/cityMaterials";
import { stripToArrayTexture } from "@/game/entities/terrainMaterial";
import { FACADE_LAYERS, type CityMesh } from "@/game/systems/cityBuilder";
import { quality } from "@/game/systems/quality";
import { assetUrl } from "@/lib/constants";

export function cityGeometry(m: CityMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(m.position, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(m.normal, 4, true));
  g.setAttribute("uv", new THREE.BufferAttribute(m.uv, 2));
  g.setAttribute("aInfo", new THREE.BufferAttribute(m.info, 4, true));
  g.setAttribute("aTint", new THREE.BufferAttribute(m.color, 4, true));
  g.setIndex(new THREE.BufferAttribute(m.index, 1));
  g.computeBoundingSphere();
  return g;
}

/**
 * Facade sheet and its material, shared by the modelled city and the live map.
 * Kept until the last owner has gone, which saves a compile on every visit.
 */
let made: Promise<{ sheet: THREE.Texture; material: THREE.Material }> | null = null;
let owners = 0;

async function make() {
  const Q = quality().city;
  const image = await new THREE.ImageBitmapLoader()
    .setOptions({ premultiplyAlpha: "none" })
    .loadAsync(assetUrl(`/textures/algiers_facades${Q.textures}.webp?v=1`));
  const sheet = stripToArrayTexture(image, true, 8, Q.facadeSize, FACADE_LAYERS);
  image.close();
  return { sheet, material: createFacadeMaterial(sheet) };
}

export class Facades {
  private held = false;

  async get(): Promise<THREE.Material> {
    if (!this.held) {
      this.held = true;
      owners++;
    }
    made ??= make().catch((error: unknown) => {
      made = null;
      throw error;
    });
    return (await made).material;
  }

  dispose(): void {
    if (!this.held) return;
    this.held = false;
    if (--owners > 0) return;
    void made?.then(({ sheet, material }) => {
      sheet.dispose();
      material.dispose();
    });
    made = null;
  }
}
