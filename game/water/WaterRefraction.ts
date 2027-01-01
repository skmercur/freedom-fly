import {
  cameraFar, cameraNear, cameraViewMatrix, clamp, float, Fn, max, perspectiveDepthToViewZ, positionView, positionWorld, screenUV, step,
  vec2, vec4, viewportDepthTexture, viewportSharedTexture, cameraPosition,
} from "three/tsl";
import type { Float, Vec2, Vec3, Vec4 } from "./WaterSimulation";

/**
 * The scene below and around the water. The renderer copies its colour and depth
 * once, before the first water is drawn: every surface shares the two textures.
 */

// One node each, sampled many times: every further node would copy the screen again
// and keep that copy for good.
const colour = viewportSharedTexture();
const depth = viewportDepthTexture();

/** Distance of the scene behind a screen position, along the view axis (metres). */
export const sceneDistance = (at: Vec2): Float =>
  perspectiveDepthToViewZ(depth.sample(at).r, cameraNear, cameraFar).negate() as unknown as Float;

export const sceneColour = (at: Vec2): Vec3 => colour.sample(at).rgb as unknown as Vec3;

/**
 * Where to look up the scene through a tilted surface (xy), the metres of water
 * in between (z) and the raw depth straight behind this pixel (w).
 */
export function refracted(normal: Vec3, strength: Float): Vec4 {
  return Fn(() => {
    const here = positionView.z.negate().toVar();
    const stretch = positionWorld.distance(cameraPosition).div(max(here, 0.1)).toVar();
    const straight = max(sceneDistance(screenUV).sub(here), 0).mul(stretch).toVar();
    // Snell's law for small slopes: rays turn by a quarter of the tilt. The shift
    // on screen grows with the water in between and shrinks with distance.
    const tilt = cameraViewMatrix.mul(vec4(normal.x, 0, normal.z, 0)).xy;
    const shift = tilt.mul(0.25).mul(strength).mul(clamp(straight, 0, 12)).div(max(here, 1)).mul(1.4);
    const at = clamp(screenUV.add(vec2(shift.x, shift.y.negate())), 0.001, 0.999).toVar();
    const bent = sceneDistance(at).sub(here).mul(stretch).toVar();
    // Whatever stands in front of the water must not bleed into it.
    const valid = step(0, bent);
    return vec4(screenUV.mul(valid.oneMinus()).add(at.mul(valid)), max(bent, 0).mul(valid).add(straight.mul(valid.oneMinus())), straight);
  })() as unknown as Vec4;
}

/** Height of the bed seen at the end of a path through the water. */
export const bedPoint = (path: Float): Vec3 => {
  const ray = positionWorld.sub(cameraPosition);
  return positionWorld.add(ray.div(max(ray.length(), float(0.01))).mul(path)) as unknown as Vec3;
};
