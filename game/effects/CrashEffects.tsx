"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { createCrashSpriteMaterial, createScarMaterial, SPRITE_STRIDE } from "@/game/effects/crashMaterials";
import { addTrauma } from "@/game/effects/shake";
import { castInto, ShadowLayer } from "@/game/effects/sunShadows";
import { FrameStage, registerFrameTask } from "@/game/systems/frameLoop";
import { RIVER_WATER_Y, sampleTerrainHeight } from "@/game/systems/proceduralWorld";
import { groundHeightAt } from "@/game/systems/terrain";
import { surfaceWind } from "@/game/systems/wind";
import { onWreckEvent, wreck, type WreckEvent } from "@/game/systems/wreckage";
import { WRECK_PARTS } from "@/game/systems/wreckParts";
import { WARM_UP_FRAMES } from "@/game/entities/Wreckage";
import { audio } from "@/lib/audio";
import { clamp, randRange } from "@/lib/math";
import { useGameStore } from "@/stores/gameStore";
import { GRAVITY } from "@/lib/constants";

/**
 * What a crash throws into the air and leaves on the ground: dust, sparks,
 * spray, leaves, a fuel fireball with a smoke column, loose skin fragments and
 * a gouged, scorched trail. Everything is pooled; three draw calls in all.
 */
const MAX_SPRITES = 620;
const MAX_SHARDS = 110;
const MAX_SCARS = 260;

const enum Kind { DUST, SMOKE, FIRE, SPARK, SPRAY, LEAF }

interface Look {
  /** Seconds, smallest and largest. */
  life: readonly [number, number];
  /** Width at birth and growth per second (m). */
  size: readonly [number, number];
  opacity: number;
  glow: number;
  /** Upward pull as a share of gravity (negative falls). */
  lift: number;
  drag: number;
  wind: number;
}

const LOOKS: Record<Kind, Look> = {
  [Kind.DUST]: { life: [1.4, 3.4], size: [1.3, 2.4], opacity: 0.62, glow: 0, lift: -0.02, drag: 1.9, wind: 0.8 },
  [Kind.SMOKE]: { life: [5, 9], size: [1.5, 1.9], opacity: 0.8, glow: 0, lift: 0.17, drag: 0.55, wind: 1 },
  [Kind.FIRE]: { life: [0.4, 0.95], size: [1.1, 1.3], opacity: 0.9, glow: 1, lift: 0.75, drag: 1.3, wind: 0.5 },
  [Kind.SPARK]: { life: [0.35, 1.1], size: [0.05, 0], opacity: 1, glow: 1, lift: -1, drag: 0.5, wind: 0.1 },
  [Kind.SPRAY]: { life: [0.7, 1.7], size: [0.4, 1.5], opacity: 0.42, glow: 0, lift: -0.95, drag: 0.7, wind: 0.3 },
  [Kind.LEAF]: { life: [1.2, 2.8], size: [0.13, 0.03], opacity: 1, glow: 0, lift: -0.35, drag: 1.6, wind: 0.8 },
};

interface Sprite {
  kind: Kind;
  age: number;
  life: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  size: number;
  seed: number;
  spin: number;
  r: number; g: number; b: number;
  ground: number;
}

const DIRT = [0.19, 0.155, 0.112] as const;
const TARMAC = [0.3, 0.29, 0.27] as const;
const SPARE = [1, 1, 1] as const;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _t = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** Bent scrap of skin: two triangles folded along a crease. */
function shardGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(
    [-0.5, 0, -0.3, 0.45, 0.06, -0.42, 0.1, 0.22, 0.05, -0.5, 0, -0.3, 0.1, 0.22, 0.05, -0.28, -0.05, 0.5], 3));
  g.computeVertexNormals();
  return g;
}

export function CrashEffects() {
  const holder = useRef<THREE.Group>(null);

  useEffect(() => {
    const root = holder.current;
    if (!root) return;

    // --- Sprites ---------------------------------------------------------------
    const spriteMaterial = createCrashSpriteMaterial();
    const quad = new THREE.PlaneGeometry(1, 1);
    const spriteGeometry = new THREE.InstancedBufferGeometry();
    spriteGeometry.setIndex(quad.index);
    for (const n of ["position", "normal", "uv"]) spriteGeometry.setAttribute(n, quad.getAttribute(n));
    const data = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX_SPRITES * SPRITE_STRIDE), SPRITE_STRIDE, 1);
    data.setUsage(THREE.DynamicDrawUsage);
    ["aPlace", "aLook", "aTint", "aStretch"].forEach((n, i) =>
      spriteGeometry.setAttribute(n, new THREE.InterleavedBufferAttribute(data, 4, i * 4)));
    spriteGeometry.instanceCount = 0;
    const spriteMesh = new THREE.Mesh(spriteGeometry, spriteMaterial);
    spriteMesh.frustumCulled = false;
    spriteMesh.visible = false;
    spriteMesh.renderOrder = 6;
    root.add(spriteMesh);

    const sprites: Sprite[] = Array.from({ length: MAX_SPRITES }, () => ({
      kind: Kind.DUST, age: 1, life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      size: 0, seed: 0, spin: 0, r: 0, g: 0, b: 0, ground: 0,
    }));
    const order = new Int32Array(MAX_SPRITES);
    const depth = new Float32Array(MAX_SPRITES);
    let cursor = 0;

    const emit = (
      kind: Kind, x: number, y: number, z: number,
      vx: number, vy: number, vz: number, spread: number,
      colour: readonly [number, number, number], scale = 1,
    ) => {
      // The pool is a ring: the oldest sprite gives way.
      const s = sprites[cursor];
      cursor = (cursor + 1) % MAX_SPRITES;
      const look = LOOKS[kind];
      s.kind = kind;
      s.age = 0;
      s.life = randRange(look.life[0], look.life[1]);
      s.x = x + randRange(-0.5, 0.5) * scale;
      s.y = y + randRange(-0.3, 0.4) * scale;
      s.z = z + randRange(-0.5, 0.5) * scale;
      s.vx = vx + randRange(-spread, spread);
      s.vy = vy + randRange(-spread * 0.3, spread);
      s.vz = vz + randRange(-spread, spread);
      s.size = look.size[0] * scale * randRange(0.7, 1.3);
      s.seed = Math.random();
      s.spin = Math.random() * 6.28;
      const shade = randRange(0.8, 1.15);
      s.r = colour[0] * shade;
      s.g = colour[1] * shade;
      s.b = colour[2] * shade;
      s.ground = kind === Kind.SPARK || kind === Kind.LEAF
        ? -1e4
        : Math.max(sampleTerrainHeight(s.x, s.z), kind === Kind.SPRAY ? RIVER_WATER_Y : -1e4);
    };

    // --- Shards ------------------------------------------------------------------
    const shardGeo = shardGeometry();
    const shardMat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.35, side: THREE.DoubleSide });
    const shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, MAX_SHARDS);
    shardMesh.frustumCulled = false;
    shardMesh.receiveShadow = true;
    shardMesh.visible = false;
    castInto(shardMesh, ShadowLayer.NEAR);
    const palette = ["#d9dcde", "#c9cdd0", "#123a7c", "#2f3a1a", "#8d9194"].map((c) => new THREE.Color(c));
    for (let i = 0; i < MAX_SHARDS; i++) shardMesh.setColorAt(i, palette[i % palette.length]);
    root.add(shardMesh);
    const shards = Array.from({ length: MAX_SHARDS }, () => ({
      p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(),
      axis: new THREE.Vector3(1, 0, 0), rate: 0, size: 0, rest: true,
    }));
    let shardCursor = 0;

    const fling = (count: number, e: WreckEvent) => {
      for (let k = 0; k < count; k++) {
        const s = shards[shardCursor];
        shardCursor = (shardCursor + 1) % MAX_SHARDS;
        s.p.set(e.x + randRange(-0.6, 0.6), e.y + randRange(0, 0.5), e.z + randRange(-0.6, 0.6));
        const keep = randRange(0.35, 1.05);
        const spread = 3 + e.strength * 0.45;
        s.v.set(
          e.vx * keep + randRange(-spread, spread),
          Math.abs(e.vy) * 0.25 + randRange(0.5, spread),
          e.vz * keep + randRange(-spread, spread),
        );
        s.axis.set(randRange(-1, 1), randRange(-1, 1), randRange(-1, 1)).normalize();
        s.rate = randRange(6, 26);
        s.size = randRange(0.08, 0.42);
        s.rest = false;
      }
    };

    // --- Scars ---------------------------------------------------------------------
    const scarMaterial = createScarMaterial();
    const scarGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const scarLook = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SCARS * 4), 4);
    scarGeo.setAttribute("aScar", scarLook);
    const scarMesh = new THREE.InstancedMesh(scarGeo, scarMaterial, MAX_SCARS);
    scarMesh.frustumCulled = false;
    scarMesh.visible = false;
    scarMesh.renderOrder = 1;
    root.add(scarMesh);
    let scarCount = 0;
    const lastScar = WRECK_PARTS.map(() => new THREE.Vector3(1e6, 0, 0));

    /** Lay a patch on the ground, stretched along (dx, dz). */
    const scar = (
      x: number, z: number, dx: number, dz: number, width: number, length: number,
      r: number, g: number, b: number, a: number,
    ) => {
      const h = groundHeightAt(x, z);
      if (h < RIVER_WATER_Y) return;
      const e = Math.max(0.8, length * 0.35);
      _n.set(
        groundHeightAt(x - e, z) - groundHeightAt(x + e, z), 2 * e,
        groundHeightAt(x, z - e) - groundHeightAt(x, z + e),
      ).normalize();
      _q.setFromUnitVectors(UP, _n);
      const i = scarCount % MAX_SCARS;
      scarCount++;
      _t.set(dx, 0, dz);
      const yaw = _t.lengthSq() > 0 ? Math.atan2(dx, dz) : Math.random() * 6.28;
      _q.multiply(_turn.setFromAxisAngle(UP, yaw));
      _m.compose(_p.set(x, h, z).addScaledVector(_n, 0.04), _q, _s.set(width, 1, length));
      scarMesh.setMatrixAt(i, _m);
      scarLook.setXYZW(i, r, g, b, a);
      scarMesh.instanceMatrix.needsUpdate = true;
      scarLook.needsUpdate = true;
      scarMesh.count = Math.min(scarCount, MAX_SCARS);
      scarMesh.visible = true;
    };

    const onTarmac = (x: number, z: number) => groundHeightAt(x, z) > sampleTerrainHeight(x, z) + 0.03;

    // --- Events from the physics ---------------------------------------------------
    let fireball = false;
    const offEvents = onWreckEvent((e) => {
      const force = clamp(e.strength / 20, 0.08, 1);
      const big = WRECK_PARTS[e.part].mass > 50 ? 1 : 0.5;
      if (e.kind === "splash") {
        const n = Math.round(10 + 60 * force * big);
        for (let i = 0; i < n; i++) {
          emit(Kind.SPRAY, e.x, RIVER_WATER_Y + 0.3, e.z, e.vx * randRange(0.1, 0.5), randRange(2, 5 + 13 * force), e.vz * randRange(0.1, 0.5), 2 + 6 * force, [0.56, 0.64, 0.68], 0.6 + 0.9 * force);
        }
        audio().splash(force);
        addTrauma(0.3 * force);
        return;
      }
      if (e.kind === "foliage") {
        for (let i = 0; i < 12; i++) {
          emit(Kind.LEAF, e.x, e.y, e.z, e.vx * 0.3, 1, e.vz * 0.3, 5, [0.02, 0.034, 0.011], 1.3);
        }
        audio().metal(0.15, 420);
        return;
      }
      if (e.kind === "tear") {
        fling(Math.round(4 + 9 * force * big), e);
        audio().metal(0.35 + 0.5 * force, WRECK_PARTS[e.part].mass > 50 ? 620 : 1250);
        addTrauma(0.35 * big);
        return;
      }
      // Impact on the ground.
      const tarmac = onTarmac(e.x, e.z);
      const ground = groundHeightAt(e.x, e.z);
      const soil = tarmac ? TARMAC : DIRT;
      const n = Math.round(2 + 20 * force * big);
      for (let i = 0; i < n; i++) {
        emit(Kind.DUST, e.x, ground + 0.4, e.z, e.vx * 0.3, 1.5 + 7 * force, e.vz * 0.3, 1.5 + 7 * force, soil, 0.6 + 0.9 * force * big);
      }
      for (let i = 0; i < 26 * force; i++) {
        emit(Kind.SPARK, e.x, ground + 0.2, e.z, e.vx * 0.6, 3 + 5 * force, e.vz * 0.6, 6, SPARE);
      }
      if (force > 0.2) {
        fling(Math.round(5 * force), e);
        scar(e.x, e.z, e.vx, e.vz, 1.6 + 2.4 * force * big, 2.2 + 4 * force * big, 0.36, 0.27, 0.18, 0.9);
      }
      audio().metal(force, big === 1 ? 300 : 800);
      addTrauma(0.55 * force);
      if (!fireball && wreck.burning > 0.05) {
        fireball = true;
        explode(e);
      }
    });

    /** Fuel mist going up in one rolling ball. */
    const explode = (e: WreckEvent) => {
      const k = 0.5 + wreck.burning;
      for (let i = 0; i < 90 * k; i++) {
        emit(Kind.FIRE, e.x, e.y + 1, e.z, e.vx * 0.32, 5, e.vz * 0.32, 5.5 * k, SPARE, 1.9 * k);
      }
      for (let i = 0; i < 34 * k; i++) {
        emit(Kind.SMOKE, e.x, e.y + 2, e.z, e.vx * 0.26, 6, e.vz * 0.26, 4 * k, [0.045, 0.042, 0.04], 1.7 * k);
      }
      scar(e.x, e.z, 0, 0, 9 * k, 9 * k, 0.08, 0.075, 0.07, 0.95);
      audio().explosion(k);
      addTrauma(0.9);
    };

    const clear = () => {
      for (const s of sprites) s.life = 0;
      for (const s of shards) {
        s.size = 0;
        s.rest = true;
      }
      scarCount = 0;
      scarMesh.count = 0;
      scarMesh.visible = false;
      shardMesh.visible = false;
      spriteMesh.visible = false;
      fireball = false;
      for (const p of lastScar) p.set(1e6, 0, 0);
      audio().setWreckAudio(0, 0);
    };

    const fuelled = WRECK_PARTS.flatMap((w, i) => (w.fuel ? [i] : []));
    /** Mostly the cabin, which comes first. */
    const pick = () =>
      wreck.pieces[fuelled[Math.random() < 0.6 ? 0 : Math.floor(Math.random() * fuelled.length)]];

    let wasActive = false;
    // Draw one invisible instance of everything until the shaders have compiled.
    // One kind at a time, and after the wreck, so no single frame stalls for long.
    const warmMeshes = [spriteMesh, scarMesh, shardMesh];
    let warm = WARM_UP_FRAMES * (warmMeshes.length + 1);
    spriteGeometry.instanceCount = 1;
    scarMesh.count = 1;
    _m.makeScale(0, 0, 0);
    scarMesh.setMatrixAt(0, _m);
    for (let i = 0; i < MAX_SHARDS; i++) shardMesh.setMatrixAt(i, _m);
    let smokeDebt = 0;
    let fireDebt = 0;

    /** Dust and a furrow behind everything that slides; fire on what burns. */
    const emitFromPieces = (dt: number) => {
      let scrape = 0;
      const puffs = wreck.burning * 15 * dt;
      smokeDebt += puffs;
      fireDebt += wreck.burning * 46 * dt;
      for (let i = 0; i < wreck.pieces.length; i++) {
        const p = wreck.pieces[i];
        if (!p.present || p.airborne > 0.15 || p.wet) continue;
        const speed = Math.hypot(p.velocity.x, p.velocity.z);
        if (speed < 2.5) continue;
        const heavy = clamp(WRECK_PARTS[i].mass / 200, 0.25, 1);
        scrape = Math.max(scrape, clamp(speed / 40, 0, 1) * heavy);
        const c = p.centre;
        const tarmac = onTarmac(c.x, c.z);
        const g = groundHeightAt(c.x, c.z);
        if (Math.random() < dt * speed * 1.1 * heavy) {
          emit(Kind.DUST, c.x, g + 0.3, c.z, p.velocity.x * 0.35, 1.2 + speed * 0.06, p.velocity.z * 0.35, 1.5, tarmac ? TARMAC : DIRT, 0.7 + heavy);
        }
        if (Math.random() < dt * speed * (tarmac ? 4 : 0.5)) {
          emit(Kind.SPARK, c.x, g + 0.1, c.z, p.velocity.x * 0.8, 2, p.velocity.z * 0.8, 3, SPARE);
        }
        if (lastScar[i].distanceToSquared(c) > 1.7) {
          lastScar[i].copy(c);
          const w = Math.max(0.35, WRECK_PARTS[i].half[0] * 1.5) * Math.min(1.4, 0.6 + heavy);
          scar(c.x, c.z, p.velocity.x, p.velocity.z, Math.min(w, 1.8), 2.6,
            tarmac ? 0.3 : 0.4, tarmac ? 0.29 : 0.3, tarmac ? 0.28 : 0.2, tarmac ? 0.7 : 0.85);
        }
      }
      if (wreck.burning > 0.02 && wreck.time > 0.25) {
        for (; fireDebt >= 1; fireDebt--) {
          const p = pick();
          emit(Kind.FIRE, p.centre.x, p.centre.y, p.centre.z, p.velocity.x * 0.8, 1.2, p.velocity.z * 0.8, 1, SPARE, 1.3);
        }
        for (; smokeDebt >= 1; smokeDebt--) {
          const p = pick();
          emit(Kind.SMOKE, p.centre.x, p.centre.y + 1.4, p.centre.z, p.velocity.x * 0.5, 2.6, p.velocity.z * 0.5, 0.8, [0.05, 0.047, 0.045], 1.3);
        }
      } else {
        fireDebt = smokeDebt = 0;
      }
      audio().setWreckAudio(scrape, wreck.burning);
    };

    const unsub = registerFrameTask(FrameStage.EFFECTS, (state, dt) => {
      if (!wreck.active) {
        if (wasActive) clear();
        wasActive = false;
        if (warm > 0 && useGameStore.getState().phase !== "loading") {
          warm--;
          const turn = warmMeshes.length - Math.ceil(warm / WARM_UP_FRAMES);
          for (let i = 0; i < warmMeshes.length; i++) warmMeshes[i].visible = i === turn;
        }
        return;
      }
      if (!wasActive) clear();
      wasActive = true;
      emitFromPieces(dt);

      const cam = state.camera.position;
      let n = 0;
      for (let i = 0; i < MAX_SPRITES; i++) {
        const s = sprites[i];
        if (s.age >= s.life) continue;
        s.age += dt;
        const look = LOOKS[s.kind];
        const drag = Math.exp(-look.drag * dt);
        const wx = surfaceWind.x * look.wind;
        const wz = surfaceWind.z * look.wind;
        s.vx = wx + (s.vx - wx) * drag;
        s.vz = wz + (s.vz - wz) * drag;
        s.vy = s.vy * drag + look.lift * GRAVITY * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.z += s.vz * dt;
        s.size += look.size[1] * dt;
        if (s.kind === Kind.SPARK && s.vy < 0 && s.y < groundHeightAt(s.x, s.z)) s.vy *= -0.35;
        depth[i] = (s.x - cam.x) ** 2 + (s.y - cam.y) ** 2 + (s.z - cam.z) ** 2;
        order[n++] = i;
      }
      // Far to near. New sprites land in old slots, so a full sort is simplest.
      order.subarray(0, n).sort((a, b) => depth[b] - depth[a]);
      const out = data.array as Float32Array;
      for (let k = 0; k < n; k++) {
        const s = sprites[order[k]];
        const look = LOOKS[s.kind];
        const o = k * SPRITE_STRIDE;
        const age = clamp(s.age / s.life, 0, 1);
        out[o] = s.x;
        out[o + 1] = s.y;
        out[o + 2] = s.z;
        out[o + 3] = s.size;
        out[o + 4] = s.kind === Kind.SPARK ? 0 : age;
        out[o + 5] = s.seed;
        out[o + 6] = look.opacity * Math.min(1, s.age * 14) * (1 - age * age);
        out[o + 7] = look.glow;
        out[o + 8] = s.r;
        out[o + 9] = s.g;
        out[o + 10] = s.b;
        out[o + 11] = s.ground;
        const streak = s.kind === Kind.SPARK ? 0.022 : 0;
        out[o + 12] = s.vx * streak;
        out[o + 13] = s.vy * streak;
        out[o + 14] = s.vz * streak;
        out[o + 15] = s.kind === Kind.SPARK ? 0 : s.spin + age * (s.seed - 0.5) * 2.4;
      }
      spriteGeometry.instanceCount = n;
      spriteMesh.visible = n > 0;
      if (n > 0) data.needsUpdate = true;

      let moving = false;
      for (let i = 0; i < MAX_SHARDS; i++) {
        const s = shards[i];
        if (!s.rest) {
          moving = true;
          s.v.y -= GRAVITY * dt;
          s.v.multiplyScalar(Math.exp(-0.45 * dt));
          s.p.addScaledVector(s.v, dt);
          s.q.premultiply(_turn.setFromAxisAngle(s.axis, s.rate * dt));
          const g = groundHeightAt(s.p.x, s.p.z);
          if (s.p.y < g + 0.05) {
            s.p.y = g + 0.05;
            s.v.set(s.v.x * 0.55, Math.abs(s.v.y) * 0.3, s.v.z * 0.55);
            s.rate *= 0.5;
            if (s.v.lengthSq() < 0.6 || g < RIVER_WATER_Y) {
              s.rest = true;
              if (g < RIVER_WATER_Y) s.size = 0;
            }
          }
        }
        shardMesh.setMatrixAt(i, _m.compose(s.p, s.q, _s.setScalar(s.size)));
      }
      shardMesh.visible = true;
      if (moving) shardMesh.instanceMatrix.needsUpdate = true;
    });

    return () => {
      offEvents();
      unsub();
      clear();
      root.remove(spriteMesh, shardMesh, scarMesh);
      spriteGeometry.dispose();
      quad.dispose();
      spriteMaterial.dispose();
      shardGeo.dispose();
      shardMat.dispose();
      shardMesh.dispose();
      scarGeo.dispose();
      scarMaterial.dispose();
      scarMesh.dispose();
    };
  }, []);

  return <group ref={holder} />;
}
