"use client";

import { Suspense, useEffect, useRef } from "react";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  clamp,
  cross,
  dot,
  floor,
  Fn,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  smoothstep,
  texture,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  cloudCoverAt,
  cloudDrift,
  cloudLift,
  cloudOvercast,
  lightningFlash,
  lightningPos,
  moonColor,
  moonDirection,
  moonIntensity,
  nightFactor,
  skyHorizon,
  skyZenith,
  sunColor,
  sunDirection,
  sunIntensity,
  twilightFactor,
} from "@/game/effects/atmosphere";
import { weather } from "@/game/systems/weather";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { cullingStats, worldCuller } from "@/game/systems/culling";
import { hash2D } from "@/game/systems/proceduralWorld";
import { deckWind } from "@/game/systems/wind";
import {
  CLOUD_BASE,
  CLOUD_CELL,
  CLOUD_LIGHT_A_URL,
  CLOUD_LIGHT_B_URL,
  SUN_INTENSITY,
} from "@/lib/constants";
import { quality } from "@/game/systems/quality";

const Q = quality();

/**
 * Cumulus deck from Cycles-rendered volumetric sprites.
 *
 * Every sprite stores its density plus how it looks lit from six directions; the
 * shader blends those by the real sun direction in the sprite's frame, so clouds
 * shade correctly from any angle. Clouds sit where `cloudCoverAt` is high: the
 * same field that darkens the ground, so each cloud owns the shadow below it.
 * All sprites are depth-sorted into one pooled instance buffer (one draw call).
 */
const MAX_SPRITES = Q.terrainDetail ? 1200 : 750;
const STRIDE = 8;
const COLS = 4;
const ROWS = 2;

function createCloudMaterial(a: THREE.Texture, b: THREE.Texture) {
  const place = attribute<"vec4">("aPlace", "vec4"); // xyz centre, w width
  const look = attribute<"vec4">("aLook", "vec4"); // tile, mirror, density, shade

  const centre = place.xyz;
  const toCam = cameraPosition.sub(centre);
  const dist = toCam.length();
  const dir = toCam.div(dist).toVar();
  const right = normalize(cross(vec3(0, 1, 0), dir).add(vec3(1e-5, 0, 0))).toVar();
  const up = cross(dir, right).toVar();
  const c = positionGeometry.xy.mul(place.w);

  const mirrored = look.y.greaterThan(0.5);
  const u = mirrored.select(uv().x.oneMinus(), uv().x);
  const col = look.x.mod(COLS);
  const row = floor(look.x.div(COLS));
  const atlas = varying(
    vec2(col.add(u).div(COLS), row.oneMinus().add(uv().y).div(ROWS)),
  );

  // Sun (or Moon at night) direction in the sprite's frame; squares of a unit vector sum to one.
  const l = vec3(
    dot(sunDirection, right).mul(mirrored.select(-1, 1)),
    dot(sunDirection, up),
    dot(sunDirection, dir),
  );
  const ml = vec3(
    dot(moonDirection, right).mul(mirrored.select(-1, 1)),
    dot(moonDirection, up),
    dot(moonDirection, dir),
  );
  const pos = varying(l.max(0).mul(l.max(0)));
  const neg = varying(l.min(0).mul(l.min(0)));
  const mPos = varying(ml.max(0).mul(ml.max(0)));
  const mNeg = varying(ml.min(0).mul(ml.min(0)));
  // Forward Mie silver-lining alignment (looking through a cloud toward the sun).
  const backLit = varying(pow(max(dot(dir.negate(), sunDirection), 0), 5));
  // Localized proximity to the active storm lightning flash (brightest near the bolt).
  const boltProximity = varying(smoothstep(4800, 350, length(centre.sub(lightningPos))));
  const vLook = varying(look);
  // Thin out sprites the camera is about to enter.
  const nearFade = varying(smoothstep(place.w.mul(0.12), place.w.mul(0.6), dist));
  const farFade = varying(smoothstep(Q.cloudRange, Q.cloudRange * 0.72, dist));

  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  mat.positionNode = centre.add(right.mul(c.x)).add(up.mul(c.y));
  mat.colorNode = Fn(() => {
    const ta = texture(a, atlas).toVar();
    const tb = texture(b, atlas).rgb.toVar();
    const A = ta.rgb.mul(ta.rgb).mul(0.8); // right, left, top
    const B = tb.mul(tb).mul(0.8); // bottom, front, back
    const direct = A.x
      .mul(pos.x)
      .add(A.y.mul(neg.x))
      .add(A.z.mul(pos.y))
      .add(B.x.mul(neg.y))
      .add(B.y.mul(pos.z))
      .add(B.z.mul(neg.z).mul(0.62));
    const moonDirect = A.x
      .mul(mPos.x)
      .add(A.y.mul(mNeg.x))
      .add(A.z.mul(mPos.y))
      .add(B.x.mul(mNeg.y))
      .add(B.y.mul(mPos.z))
      .add(B.z.mul(mNeg.z).mul(0.62));
    const skylight = A.z.mul(0.75).add(B.y.mul(0.35)).add(0.07);
    const bounce = B.x.mul(0.3);

    const sunStrength = sunIntensity.div(SUN_INTENSITY);
    // Silver lining along thinner cloud rims when looking toward the sun.
    const rim = ta.a.oneMinus().mul(smoothstep(0.08, 0.55, ta.a));
    const silverLining = sunColor.mul(backLit).mul(rim.mul(1.8).add(B.z.mul(0.65))).mul(sunStrength).mul(2.4);
    // Alpenglow: high sunlit cloud crowns glow warm amber-rose during twilight.
    const alpenglow = vec3(1.15, 0.42, 0.22).mul(A.z).mul(twilightFactor).mul(cloudOvercast.mul(0.6).oneMinus()).mul(1.35);

    const skyAmb = mix(skyHorizon, skyZenith.mul(1.6), 0.38);
    // Night clouds read as brooding slate-indigo silhouettes with subtle silver moonlit rims,
    // never glowing white like daytime cumulus.
    const stormDarken = mix(1.0, 0.34, cloudOvercast);
    const groundCol = mix(vec3(0.42, 0.44, 0.36), vec3(0.008, 0.011, 0.018), nightFactor);
    const skyFillScale = mix(1.85, 0.52, nightFactor);
    const flashLocal = boltProximity.mul(3.4).add(0.4);
    const flash = vec3(0.74, 0.86, 1.0)
      .mul(lightningFlash)
      .mul(flashLocal)
      .mul(A.z.add(B.y).add(0.35))
      .mul(2.4);

    const lit = sunColor
      .mul(direct.mul(4.4).mul(sunStrength))
      .add(silverLining)
      .add(alpenglow)
      .add(moonColor.mul(moonDirect.mul(moonIntensity).mul(0.58)))
      .add(skyAmb.mul(skylight.mul(skyFillScale)))
      .add(groundCol.mul(bounce))
      .mul(stormDarken)
      .add(flash);
    const alpha = ta.a.mul(vLook.z).mul(nearFade).mul(farFade);
    return vec4(lit.mul(mix(0.82, 1.08, vLook.w)), clamp(alpha, 0, 1));
  })();
  return mat;
}

function CloudDeck() {
  const maps = useLoader(THREE.TextureLoader, [
    CLOUD_LIGHT_A_URL,
    CLOUD_LIGHT_B_URL,
  ]);
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    const [a, b] = maps.map((t) => {
      const c = t.clone();
      c.colorSpace = THREE.NoColorSpace;
      c.needsUpdate = true;
      return c;
    });
    const material = createCloudMaterial(a, b);

    const quad = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(quad.index);
    for (const n of ["position", "normal", "uv"]) {
      geometry.setAttribute(n, quad.getAttribute(n));
    }
    const data = new THREE.InstancedInterleavedBuffer(
      new Float32Array(MAX_SPRITES * STRIDE),
      STRIDE,
      1,
    );
    data.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("aPlace", new THREE.InterleavedBufferAttribute(data, 4, 0));
    geometry.setAttribute("aLook", new THREE.InterleavedBufferAttribute(data, 4, 4));
    geometry.instanceCount = 0;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    root.add(mesh);

    // Sprite pool in deck space (world minus drift), rebuilt on cell crossings.
    const sprites = new Float32Array(MAX_SPRITES * STRIDE);
    const order = Array.from({ length: MAX_SPRITES }, (_, i) => i);
    const depth = new Float32Array(MAX_SPRITES);
    let total = 0;
    let lastCx = Infinity;
    let lastCz = Infinity;
    let lastCoverTier = -1;

    const populate = (cx: number, cz: number, coverFactor: number) => {
      total = 0;
      const minCover = coverFactor > 0.7 ? 0.14 : coverFactor < 0.18 ? 0.56 : 0.3;
      const R = Math.ceil(Q.cloudRange / CLOUD_CELL);
      for (let j = cz - R; j <= cz + R; j++) {
        for (let i = cx - R; i <= cx + R; i++) {
          if ((i - cx) ** 2 + (j - cz) ** 2 > R * R) continue;
          const x = (i + hash2D(i, j, 60)) * CLOUD_CELL;
          const z = (j + hash2D(i, j, 61)) * CLOUD_CELL;
          const cover = cloudCoverAt(x, z);
          if (cover < minCover) continue;
          const puffs = 1 + Math.floor(cover * (2.6 + coverFactor * 1.6) * hash2D(i, j, 62) + cover);
          for (let k = 0; k < puffs && total < MAX_SPRITES; k++) {
            const r = (salt: number) => hash2D(i * 7 + k, j * 13 - k, salt);
            const main = k === 0;
            const width =
              CLOUD_CELL * (main ? 1.35 + r(63) * 0.9 : 0.6 + r(63) * 0.7) *
              (0.6 + cover * 0.55);
            const o = total * STRIDE;
            sprites[o] = x + (main ? 0 : (r(64) - 0.5) * CLOUD_CELL * 1.5);
            // Sprites have flat bottoms at 28% height; storm decks sit slightly lower.
            sprites[o + 1] = CLOUD_BASE - coverFactor * 260 + width * 0.22 + r(65) * 150;
            sprites[o + 2] = z + (main ? 0 : (r(66) - 0.5) * CLOUD_CELL * 1.5);
            sprites[o + 3] = width;
            sprites[o + 4] = main
              ? Math.floor(r(67) * 6)
              : 3 + Math.floor(r(67) * 5);
            sprites[o + 5] = r(68) > 0.5 ? 1 : 0;
            sprites[o + 6] = 0.86 + 0.14 * cover;
            sprites[o + 7] = r(69);
            total++;
          }
        }
      }
    };

    const unsub = registerFrameTask(FrameStage.WORLD, (state, dt) => {
      const drift = cloudDrift.value;
      drift.x += deckWind.x * dt;
      drift.y += deckWind.z * dt;
      const cam = state.camera.position;
      const cx = Math.floor((cam.x - drift.x) / CLOUD_CELL);
      const cz = Math.floor((cam.z - drift.y) / CLOUD_CELL);
      const coverTier = Math.round(weather.cloudCover * 6);
      if (cx !== lastCx || cz !== lastCz || coverTier !== lastCoverTier) {
        lastCx = cx;
        lastCz = cz;
        lastCoverTier = coverTier;
        populate(cx, cz, weather.cloudCover);
      }

      let n = 0;
      for (let i = 0; i < total; i++) {
        const o = i * STRIDE;
        const x = sprites[o] + drift.x;
        const y = sprites[o + 1] + cloudLift.value;
        const z = sprites[o + 2] + drift.y;
        cullingStats.tested++;
        if (!worldCuller.inFrustum(x, y, z, sprites[o + 3] * 0.7)) {
          cullingStats.frustumCulled++;
          continue;
        }
        cullingStats.visible++;
        depth[i] = (x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2;
        order[n++] = i;
      }
      // Insertion sort, far to near: cheap because order barely changes.
      for (let i = 1; i < n; i++) {
        const v = order[i];
        const d = depth[v];
        let j = i - 1;
        while (j >= 0 && depth[order[j]] < d) {
          order[j + 1] = order[j];
          j--;
        }
        order[j + 1] = v;
      }
      const out = data.array as Float32Array;
      for (let k = 0; k < n; k++) {
        const o = order[k] * STRIDE;
        const q = k * STRIDE;
        for (let m = 0; m < STRIDE; m++) out[q + m] = sprites[o + m];
        out[q] += drift.x;
        out[q + 1] += cloudLift.value;
        out[q + 2] += drift.y;
      }
      geometry.instanceCount = n;
      mesh.visible = n > 0;
      if (n > 0) data.needsUpdate = true;
    });

    return () => {
      unsub();
      root.remove(mesh);
      geometry.dispose();
      quad.dispose();
      material.dispose();
      a.dispose();
      b.dispose();
    };
  }, [maps]);

  return <group ref={holder} />;
}

export function Clouds() {
  return (
    <Suspense fallback={null}>
      <ErrorBoundary label="Clouds" fallback={null}>
        <CloudDeck />
      </ErrorBoundary>
    </Suspense>
  );
}
