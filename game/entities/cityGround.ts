import * as THREE from "three";
import { texture, uniform } from "three/tsl";
import { quality } from "@/game/systems/quality";
import { assetUrl } from "@/lib/constants";

/**
 * Ground textures of Algiers, shared by the terrain material. They start as one
 * grey pixel and are swapped once the city is near, so the terrain shader never
 * has to be compiled again.
 */
function pixel(srgb: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([128, 255, 255, 255]), 1, 1);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // The sampler outlives the swap, so it needs the final filters from the start.
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

const blankAlbedo = pixel(true);
const blankMask = pixel(false);
export const cityAlbedo = texture(blankAlbedo);
/** R = distance to the road edge, G = light between buildings, B = their shadow. */
export const cityMask = texture(blankMask);
/** 0 until the textures have arrived. */
export const cityShown = uniform(0);

export async function loadCityGround(): Promise<() => void> {
  const loader = new THREE.TextureLoader();
  const suffix = quality().city.textures;
  const [albedo, mask] = await Promise.all(
    ["albedo", "mask"].map((n) => loader.loadAsync(assetUrl(`/textures/algiers_${n}${suffix}.webp?v=1`))),
  );
  albedo.colorSpace = THREE.SRGBColorSpace;
  for (const t of [albedo, mask]) {
    t.flipY = false;
    t.anisotropy = 8;
    t.needsUpdate = true;
  }
  cityAlbedo.value = albedo;
  cityMask.value = mask;
  cityShown.value = 1;
  return () => {
    cityShown.value = 0;
    cityAlbedo.value = blankAlbedo;
    cityMask.value = blankMask;
    albedo.dispose();
    mask.dispose();
  };
}
