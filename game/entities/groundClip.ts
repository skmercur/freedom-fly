import * as THREE from "three";
import { RenderTarget, type Node, type Renderer } from "three/webgpu";
import { texture, uniform } from "three/tsl";
import { quality } from "@/game/systems/quality";

/**
 * A square texture of the ground that follows the camera.
 *
 * Things that lie flat on the terrain (roads, satellite pictures) are drawn into
 * it from above, and the terrain material reads it by world position. It is only
 * drawn again once the camera has moved a good part of its width, and its centre
 * moves in steps of whole texels, so its content never shimmers.
 */
const TARGET = {
  depthBuffer: false,
  generateMipmaps: true,
  magFilter: THREE.LinearFilter,
  minFilter: THREE.LinearMipmapLinearFilter,
  colorSpace: THREE.NoColorSpace,
  anisotropy: quality().terrainTexture.anisotropy,
} as const;
/** Centre steps in texels: keeps the first mipmaps in place as well. */
const STEP = 16;
/** Draw again when the wanted centre is this share of the width away. */
const DRIFT = 0.09;
/** New content waits at least this long between two draws (seconds). */
const REFRESH = 0.35;

const _black = new THREE.Color(0, 0, 0);
const _clear = new THREE.Color();

export class GroundClip {
  readonly scene = new THREE.Scene();
  /** Size of a texel in metres, for edges of constant sharpness. */
  readonly texel = uniform(1);
  /** North-west corner in the world. */
  private readonly corner = uniform(new THREE.Vector2());
  private readonly blank = new RenderTarget(4, 4, TARGET);
  private target: RenderTarget | null = null;
  private readonly map = texture(this.blank.texture);
  private readonly camera = new THREE.OrthographicCamera();
  private x = Infinity;
  private z = Infinity;
  private dirty = false;
  private age = 0;
  private cleared = false;

  /** `size` is the width in metres. */
  constructor(readonly size: number) {
    const h = size / 2;
    Object.assign(this.camera, { left: -h, right: h, top: h, bottom: -h, near: 1, far: 100 });
    this.camera.up.set(0, 0, -1);
    this.camera.updateProjectionMatrix();
  }

  /** Texture coordinates of a world position. */
  uv(xz: Node<"vec2">): Node<"vec2"> {
    return xz.sub(this.corner).div(this.size);
  }
  sample(xz: Node<"vec2">): Node<"vec4"> {
    return this.map.sample(this.uv(xz)) as unknown as Node<"vec4">;
  }

  /** Something inside the covered square changed. */
  touch(x0: number, z0: number, x1: number, z1: number): void {
    const h = this.size / 2;
    if (x1 > this.x - h && x0 < this.x + h && z1 > this.z - h && z0 < this.z + h) this.dirty = true;
  }

  /**
   * Keep the square around (x, z). `show` prepares the scene for the square it
   * is given. Returns true if the texture was drawn.
   */
  update(renderer: Renderer, pixels: number, x: number, z: number, dt: number, show: (x0: number, z0: number, x1: number, z1: number) => void): boolean {
    if (!this.target) {
      this.target = new RenderTarget(pixels, pixels, TARGET);
      this.texel.value = this.size / pixels;
      this.map.value = this.target.texture;
    }
    this.age += dt;
    const moved = Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) > this.size * DRIFT;
    if (!moved && !(this.dirty && this.age > REFRESH)) return false;
    if (moved) {
      const step = (this.size / pixels) * STEP;
      this.x = Math.round(x / step) * step;
      this.z = Math.round(z / step) * step;
    }
    this.dirty = false;
    this.age = 0;
    const h = this.size / 2;
    show(this.x - h, this.z - h, this.x + h, this.z + h);
    this.camera.position.set(this.x, 50, this.z);
    this.camera.lookAt(this.x, 0, this.z);
    this.corner.value.set(this.x - h, this.z - h);
    this.draw(renderer, this.target);
    return true;
  }

  /** The material may sample the texture before there is anything to show. */
  prepare(renderer: Renderer): void {
    if (this.cleared) return;
    this.cleared = true;
    this.draw(renderer, this.blank);
  }

  private draw(renderer: Renderer, target: RenderTarget): void {
    const before = renderer.getRenderTarget();
    renderer.getClearColor(_clear as never);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(_black, 0);
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(before);
    renderer.setClearColor(_clear, alpha);
  }

  /** Give the large texture back until the next `update`. */
  release(): void {
    this.map.value = this.blank.texture;
    this.target?.dispose();
    this.target = null;
    this.x = this.z = Infinity;
  }

  dispose(): void {
    this.release();
    this.blank.dispose();
    // The module keeps this object: be ready for another mount.
    this.cleared = false;
  }
}

/** Streets with their markings around the aircraft, then plainer further out. */
export const roadsNear = new GroundClip(640);
export const roadsFar = new GroundClip(3072);
/** Satellite colours with the streets drawn in, then satellite colours alone. */
export const groundNear = new GroundClip(12288);
export const groundFar = new GroundClip(49152);
/** 1 while the live map has something to show. */
export const roadsShown = uniform(0);
export const groundShown = uniform(0);
/** 1 in the real world; in the home world only Algiers has streets. */
export const everywhere = uniform(0);
/** 1 while the baked textures of Algiers lie at their place. */
export const algiersShown = uniform(1);
