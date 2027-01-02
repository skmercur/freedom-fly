import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  Fn,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  sin,
  smoothstep,
  sqrt,
  texture,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { applyHaze, skyHorizon, sunColor, sunDirection, sunIntensity } from "@/game/effects/atmosphere";
import { noiseTexture } from "@/game/effects/noiseTexture";
import { SUN_INTENSITY } from "@/lib/constants";

/** Floats per sprite: aPlace, aLook, aTint, aStretch (four vec4). */
export const SPRITE_STRIDE = 16;

/**
 * Smoke, dust, spray, fire and sparks in one draw.
 *
 * Premultiplied blending lets opaque smoke and glowing fire share a draw call and
 * sort against each other: `glow` scales how much a sprite hides what is behind.
 *   aPlace    xyz centre, w width
 *   aLook     age 0..1, random seed, opacity, glow 0..1
 *   aTint     rgb colour, a ground height under the sprite
 *   aStretch  xyz streak vector (sparks), w spin angle
 */
export function createCrashSpriteMaterial(): MeshBasicNodeMaterial {
  const place = attribute<"vec4">("aPlace", "vec4");
  const look = attribute<"vec4">("aLook", "vec4");
  const tint = attribute<"vec4">("aTint", "vec4");
  const stretch = attribute<"vec4">("aStretch", "vec4");

  const centre = place.xyz;
  const toCam = cameraPosition.sub(centre);
  const dist = toCam.length();
  const dir = toCam.div(max(dist, 0.001)).toVar();
  const right = normalize(cross(vec3(0, 1, 0), dir).add(vec3(1e-5, 0, 0))).toVar();
  const up = cross(dir, right).toVar();
  const spin = stretch.w;
  const c = positionGeometry.xy.mul(place.w);
  const turned = vec2(
    c.x.mul(cos(spin)).sub(c.y.mul(sin(spin))),
    c.x.mul(sin(spin)).add(c.y.mul(cos(spin))),
  );

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  mat.fog = false;
  mat.positionNode = centre
    .add(right.mul(turned.x))
    .add(up.mul(turned.y))
    .add(stretch.xyz.mul(positionGeometry.y));

  const vLook = varying(look);
  const vTint = varying(tint);
  const vSpin = varying(spin);
  const vWidth = varying(place.w);
  const nearFade = varying(smoothstep(place.w.mul(0.35).add(0.5), place.w.mul(1.2).add(1.5), dist));
  const sun = varying(vec3(dot(sunDirection, right), dot(sunDirection, up), dot(sunDirection, dir)));

  mat.colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2).toVar();
    const r2 = dot(p, p);
    const age = vLook.x;
    const n = texture(noiseTexture());
    const q = uv().mul(0.34).add(vec2(vLook.y, vLook.y.mul(7.31).fract()));
    const broad = n.sample(q).r;
    const fine = n.sample(q.mul(2.6).add(age.mul(0.12))).g;
    const body = clamp(r2.oneMinus(), 0, 1);
    // Puffs start dense and dissolve from their edges as they age.
    const field = body.mul(1.05).add(broad.mul(1.05)).add(fine.mul(0.75)).sub(1.02);
    const density = smoothstep(age.mul(0.62), age.mul(0.62).add(0.42), field)
      .mul(smoothstep(0, 0.25, body));

    // Lit like a ball of smoke; the spin is undone so light stays put.
    const px = p.x.mul(cos(vSpin)).sub(p.y.mul(sin(vSpin)));
    const py = p.x.mul(sin(vSpin)).add(p.y.mul(cos(vSpin)));
    const nz = sqrt(body.max(0.02));
    const bump = fine.sub(0.5).mul(1.1);
    const lambert = clamp(
      px.add(bump).mul(sun.x).add(py.add(bump).mul(sun.y)).add(nz.mul(sun.z)).mul(0.5).add(0.5), 0, 1,
    );
    const sunFrac = sunIntensity.div(SUN_INTENSITY);
    const ambLight = skyHorizon.mul(0.55).add(vec3(0.02, 0.025, 0.04));
    const directLight = sunColor.mul(sunFrac).mul(1.75).add(ambLight);
    const light = mix(ambLight, directLight, lambert);
    const smoke = applyHaze(vTint.rgb.mul(light));

    // Flames show their own structure: hot cores between darker, sooty folds.
    const heat = density
      .mul(age.oneMinus().mul(0.75).add(0.2))
      .mul(smoothstep(0.25, 0.8, fine.mul(0.75).add(broad.mul(0.45))).mul(0.85).add(0.2));
    const flame = mix(vec3(0.5, 0.035, 0.004), vec3(1, 0.3, 0.035), smoothstep(0.12, 0.45, heat))
      .add(vec3(0.9, 0.62, 0.25).mul(smoothstep(0.42, 0.9, heat)))
      .mul(vTint.rgb)
      .mul(4.2);

    const ground = smoothstep(vTint.a.sub(0.05), vTint.a.add(vWidth.mul(0.3)), positionWorld.y);
    const alpha = density.mul(vLook.z).mul(nearFade).mul(ground);
    const colour = mix(smoke, flame, vLook.w);
    return vec4(colour.mul(alpha), alpha.mul(vLook.w.oneMinus().mul(0.85).add(0.15)));
  })();
  return mat;
}

/**
 * Torn turf, skid marks and scorched ground. Multiplies what is already drawn, so
 * the marks keep the light, shadow and haze of the surface they lie on.
 */
export function createScarMaterial(): MeshBasicNodeMaterial {
  const look = varying(attribute<"vec4">("aScar", "vec4")); // light left (rgb), strength
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  });
  mat.fog = false;
  mat.colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2);
    const n = texture(noiseTexture(), positionWorld.xz.mul(0.19));
    const edge = dot(p, p).oneMinus().add(n.r.sub(0.5).mul(1.1)).add(n.a.sub(0.5).mul(0.5));
    const keep = look.rgb.mul(n.a.mul(0.8).add(0.6));
    return vec4(mix(vec3(1), keep, smoothstep(0.1, 0.75, edge).mul(look.w)), 1);
  })();
  return mat;
}
