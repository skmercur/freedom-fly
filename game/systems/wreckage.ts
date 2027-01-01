import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { physicsReady } from "@/game/systems/physics";
import { forEachTree, hitsTree } from "@/game/systems/obstacles";
import { RIVER_WATER_Y } from "@/game/systems/proceduralWorld";
import { groundHeightAt } from "@/game/systems/terrain";
import { CABIN, partIndex, SUBTREES, WRECK_PARTS } from "@/game/systems/wreckParts";
import { clamp } from "@/lib/math";
import type { CrashReason } from "@/types/game";
import {
  AIR_DENSITY,
  GRAVITY,
  WRECK_BURN_ENERGY,
  WRECK_CRUMPLE_SPEED,
  WRECK_FIXED_DT,
  WRECK_FRICTION,
  WRECK_MAX_SUBSTEPS,
  WRECK_PATCH_CELL,
  WRECK_PATCH_SIZE,
  WRECK_RESTITUTION,
} from "@/lib/constants";

/**
 * Crash physics.
 *
 * At the moment of the crash the aircraft becomes one Rapier body carrying a box
 * per part. Every step, the contact forces on each part are followed up the
 * airframe: a joint carries whatever its branch needs to keep up with the rest.
 * Past its strength it tears, and the branch goes on as a body of its own with
 * the momentum it had. Wings shear off on trees, the tail whips away when the
 * nose digs in, and a soft belly landing leaves the aircraft whole.
 *
 * The bodies live in their own Rapier world, created per crash and freed on
 * respawn, so the flight body stays untouched. All body poses are in the
 * aircraft's frame: a part is drawn at its body's pose with no further offset.
 */
export type WreckEventKind = "impact" | "tear" | "splash" | "foliage";

export interface WreckEvent {
  kind: WreckEventKind;
  part: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Speed lost in the event (m/s). */
  strength: number;
}

interface Piece {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** World position of the part's own centre. */
  centre: THREE.Vector3;
  velocity: THREE.Vector3;
  /** 0 intact … 1 fully crushed. */
  crumple: number;
  /** Seconds since it last touched something solid. */
  airborne: number;
  /** Still bolted to its parent. */
  attached: boolean;
  /** False for gear that was retracted. */
  present: boolean;
  wet: boolean;
  /** Load the joint can still take (N). */
  strength: number;
}

interface Body {
  rb: RAPIER.RigidBody;
  parts: number[];
  mass: number;
  com: THREE.Vector3;
  /** Velocities before the current step. */
  v0: THREE.Vector3;
  w0: THREE.Vector3;
}

const N = WRECK_PARTS.length;

export const wreck = {
  active: false,
  /** The torn model has loaded and may replace the intact one. */
  modelReady: false,
  time: 0,
  /** Fire on the fuel-carrying parts, 0..1. */
  burning: 0,
  pieces: WRECK_PARTS.map(
    (): Piece => ({
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      centre: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      crumple: 0,
      airborne: 0,
      attached: true,
      present: true,
      wet: false,
      strength: 0,
    }),
  ),
};

export function setWreckModelReady(ready: boolean): void {
  wreck.modelReady = ready;
}

type Listener = (e: WreckEvent) => void;
const listeners = new Set<Listener>();

/** The event object is reused: read it, do not keep it. */
export function onWreckEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const event: WreckEvent = {
  kind: "impact", part: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, strength: 0,
};

function emit(kind: WreckEventKind, part: number, strength: number, v: THREE.Vector3): void {
  const c = wreck.pieces[part].centre;
  event.kind = kind;
  event.part = part;
  event.x = c.x;
  event.y = c.y;
  event.z = c.z;
  event.vx = v.x;
  event.vy = v.y;
  event.vz = v.z;
  event.strength = strength;
  listeners.forEach((fn) => fn(event));
}

let world: RAPIER.World | null = null;
let queue: RAPIER.EventQueue | null = null;
let ground: RAPIER.Collider | null = null;
let patchX = 0;
let patchZ = 0;
let trees: RAPIER.Collider[] = [];
let bodies: Body[] = [];
let partOfCollider = new Map<number, number>();
let accumulator = 0;

/** Contact force per part this step, world space. */
const load = WRECK_PARTS.map(() => new THREE.Vector3());

const _q = new THREE.Quaternion();
const _inverse = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _sub = new THREE.Vector3();
const _total = new THREE.Vector3();
const _through = new THREE.Vector3();
const _centre = new THREE.Vector3();
const _local = new THREE.Vector3();
const _point = new THREE.Vector3();
const _size = new THREE.Vector3();

// Parts only collide with the world: they start out overlapping one another.
const WORLD_GROUP = (0x0001 << 16) | 0x0002;
const PART_GROUP = (0x0002 << 16) | 0x0001;
/** Contact forces below this are ordinary resting weight (N). */
const QUIET_FORCE = 9000;
const FORCE_TO_SPEED = WRECK_FIXED_DT;
const TREE_REACH = 130;
const MAX_TREES = 260;

/** Seeded per crash: joints never all fail together, yet a crash repeats. */
let seed = 1;
function random(): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}

// --- Ground ------------------------------------------------------------------

/** Height patch and tree trunks around a point; rebuilt as the wreck travels. */
function buildGround(x: number, z: number): void {
  if (!world) return;
  if (ground) world.removeCollider(ground, false);
  for (const t of trees) world.removeCollider(t, false);
  trees = [];
  const n = Math.round(WRECK_PATCH_SIZE / WRECK_PATCH_CELL);
  patchX = Math.round(x / WRECK_PATCH_CELL) * WRECK_PATCH_CELL;
  patchZ = Math.round(z / WRECK_PATCH_CELL) * WRECK_PATCH_CELL;
  const heights = new Float32Array((n + 1) * (n + 1));
  for (let col = 0; col <= n; col++) {
    for (let row = 0; row <= n; row++) {
      heights[col * (n + 1) + row] = groundHeightAt(
        patchX + (col - n / 2) * WRECK_PATCH_CELL,
        patchZ + (row - n / 2) * WRECK_PATCH_CELL,
      );
    }
  }
  ground = world.createCollider(
    RAPIER.ColliderDesc.heightfield(n, n, heights, {
      x: WRECK_PATCH_SIZE, y: 1, z: WRECK_PATCH_SIZE,
    })
      .setTranslation(patchX, 0, patchZ)
      .setFriction(WRECK_FRICTION)
      .setRestitution(WRECK_RESTITUTION)
      .setCollisionGroups(WORLD_GROUP),
  );
  forEachTree(patchX, patchZ, TREE_REACH, (tx, ty, tz, height) => {
    if (!world || trees.length >= MAX_TREES) return;
    const half = height * 0.38;
    trees.push(
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(half, height * 0.022 + 0.1)
          .setTranslation(tx, ty + half, tz)
          .setFriction(0.5)
          .setCollisionGroups(WORLD_GROUP),
      ),
    );
  });
}

// --- Bodies --------------------------------------------------------------------

/** Mass, centre of mass and colliders for a set of parts at a pose. */
function makeBody(
  parts: number[],
  position: { x: number; y: number; z: number },
  rotation: { x: number; y: number; z: number; w: number },
): Body {
  const com = new THREE.Vector3();
  let mass = 0;
  for (const i of parts) {
    const p = WRECK_PARTS[i];
    mass += p.mass;
    com.x += p.centre[0] * p.mass;
    com.y += p.centre[1] * p.mass;
    com.z += p.centre[2] * p.mass;
  }
  com.divideScalar(mass);
  const rb = world!.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation(rotation)
      .setAngularDamping(0.35)
      .setLinearDamping(0.02)
      .setCcdEnabled(true),
  );
  for (const i of parts) {
    const p = WRECK_PARTS[i];
    const c = world!.createCollider(
      RAPIER.ColliderDesc.cuboid(p.half[0], p.half[1], p.half[2])
        .setTranslation(p.centre[0], p.centre[1], p.centre[2])
        .setMass(p.mass)
        .setFriction(p.gear && wreck.pieces[i].attached ? 0.12 : WRECK_FRICTION)
        .setRestitution(WRECK_RESTITUTION)
        .setCollisionGroups(PART_GROUP)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(1),
      rb,
    );
    partOfCollider.set(c.handle, i);
  }
  return { rb, parts, mass, com, v0: new THREE.Vector3(), w0: new THREE.Vector3() };
}

function bodyOf(part: number): Body | undefined {
  return bodies.find((b) => b.parts.includes(part));
}

/** Velocity that a body with linear `v` at `com` has at another local point. */
function velocityAt(
  out: THREE.Vector3, v: THREE.Vector3, w: THREE.Vector3,
  com: THREE.Vector3, point: THREE.Vector3, q: THREE.Quaternion,
): THREE.Vector3 {
  _local.copy(point).sub(com).applyQuaternion(q);
  return out.crossVectors(w, _local).add(v);
}

/** Tear the joint above `part`, splitting its body in two. */
function tear(part: number): void {
  const body = bodyOf(part);
  if (!body || !wreck.pieces[part].attached || part === CABIN) return;
  const branch = body.parts.filter((i) => SUBTREES[part].includes(i));
  const rest = body.parts.filter((i) => !SUBTREES[part].includes(i));
  wreck.pieces[part].attached = false;
  if (rest.length === 0) return;

  _sub.set(0, 0, 0);
  _total.set(0, 0, 0);
  for (const i of body.parts) _total.add(load[i]);
  for (const i of branch) _sub.add(load[i]);
  const branchHit = _sub.lengthSq() > _total.sub(_sub).lengthSq();

  const t = body.rb.translation();
  const r = body.rb.rotation();
  _q.set(r.x, r.y, r.z, r.w);
  const lv = body.rb.linvel();
  const av = body.rb.angvel();
  const v1 = new THREE.Vector3(lv.x, lv.y, lv.z);
  const w1 = new THREE.Vector3(av.x, av.y, av.z);
  const strength = wreck.pieces[part].strength;

  for (const c of colliders(body.rb)) partOfCollider.delete(c.handle);
  world!.removeRigidBody(body.rb);
  bodies.splice(bodies.indexOf(body), 1);

  for (const [parts, hit] of [[branch, branchHit], [rest, !branchHit]] as const) {
    const b = makeBody(parts, t, r);
    if (hit) {
      // This side took the blow: it keeps what the contact left it.
      velocityAt(_v, v1, w1, body.com, b.com, _q);
      _w.copy(w1);
    } else {
      // The solver stopped both sides as one. This one was only held by the
      // joint, so it carries on, less what the joint passed before it gave.
      velocityAt(_v, body.v0, body.w0, body.com, b.com, _q);
      const pull = Math.min(strength, _sub.length()) * WRECK_FIXED_DT / b.mass;
      _a.copy(body.v0).negate();
      if (_a.lengthSq() > 1e-4) _v.addScaledVector(_a.normalize(), Math.min(pull, _v.length() * 0.6));
      _w.copy(body.w0).lerp(w1, 0.35);
    }
    _w.x += (random() - 0.5) * 1.6;
    _w.y += (random() - 0.5) * 1.6;
    _w.z += (random() - 0.5) * 1.6;
    b.rb.setLinvel(_v, true);
    b.rb.setAngvel(_w, true);
    b.v0.copy(_v);
    b.w0.copy(_w);
    bodies.push(b);
  }
  crush(part, 0.35);
  crush(WRECK_PARTS[part].parent, 0.2);
  emit("tear", part, Math.max(4, body.v0.length() * 0.3), body.v0);
}

function* colliders(rb: RAPIER.RigidBody): Generator<RAPIER.Collider> {
  for (let i = 0; i < rb.numColliders(); i++) yield rb.collider(i);
}

function crush(part: number, amount: number): void {
  const p = wreck.pieces[part];
  p.crumple = Math.min(1, p.crumple + amount);
}

// --- Loads --------------------------------------------------------------------------

/** Air and water act on each part's box faces; off-centre parts tumble. */
function applyFluids(b: Body): void {
  const r = b.rb.rotation();
  const t = b.rb.translation();
  const lv = b.rb.linvel();
  const av = b.rb.angvel();
  _q.set(r.x, r.y, r.z, r.w);
  _v.set(lv.x, lv.y, lv.z);
  _w.set(av.x, av.y, av.z);
  b.v0.copy(_v);
  b.w0.copy(_w);
  b.rb.resetForces(false);
  b.rb.resetTorques(false);
  if (b.rb.isSleeping()) return;
  const v = b.v0;
  const w = b.w0;
  for (const i of b.parts) {
    const p = WRECK_PARTS[i];
    const piece = wreck.pieces[i];
    _centre.set(p.centre[0], p.centre[1], p.centre[2]);
    _point.copy(_centre).applyQuaternion(_q);
    _point.x += t.x;
    _point.y += t.y;
    _point.z += t.z;
    velocityAt(_sub, v, w, b.com, _centre, _q);
    const speed = _sub.length();
    const under = clamp((RIVER_WATER_Y + 0.35 - _point.y) / 0.9, 0, 1);
    const submerged = under > 0 && piece.wet;
    const density = submerged ? 1000 * under : AIR_DENSITY;
    _size.set(p.half[1] * p.half[2], p.half[0] * p.half[2], p.half[0] * p.half[1]).multiplyScalar(4);
    // Drag along each local axis, as on a flat plate facing it.
    _a.copy(_sub).applyQuaternion(_inverse.copy(_q).invert());
    const k = -0.55 * density * speed;
    _a.set(_a.x * _size.x * k, _a.y * _size.y * k, _a.z * _size.z * k);
    // Never more than a fraction of the momentum per step: stays stable.
    const most = (p.mass * speed * 0.16) / WRECK_FIXED_DT;
    if (_a.length() > most) _a.setLength(most);
    // Leave resting pieces alone, or they would never fall asleep.
    if (!submerged && speed < 1.5) continue;
    _a.applyQuaternion(_q);
    if (submerged) {
      if (speed > 3) load[i].add(_a);
      // Trapped air holds the pieces up for a while, then they settle.
      const buoyancy = 1.35 - Math.min(0.55, wreck.time * 0.05);
      _a.y += p.mass * GRAVITY * buoyancy * under;
    }
    b.rb.addForceAtPoint(_a, _point, true);
  }
}

/** Follow this step's contact forces through the airframe and tear what fails. */
function resolveLoads(): void {
  for (let i = 0; i < N; i++) {
    const f = load[i].length();
    if (f < QUIET_FORCE) continue;
    const body = bodyOf(i);
    if (!body) continue;
    const dv = (f / body.mass) * FORCE_TO_SPEED;
    const piece = wreck.pieces[i];
    if (piece.airborne > 0.12 || dv > 2.5) emit(piece.wet ? "splash" : "impact", i, dv, body.v0);
    piece.airborne = 0;
    crush(i, Math.max(0, dv - 1.5) / WRECK_CRUMPLE_SPEED);
  }

  for (let b = bodies.length - 1; b >= 0; b--) {
    const body = bodies[b];
    if (body.parts.length < 2) continue;
    _total.set(0, 0, 0);
    for (const i of body.parts) _total.add(load[i]);
    if (_total.length() < QUIET_FORCE) continue;
    // One tear per body and step: the strongest overload goes first.
    let worst = -1;
    let ratio = 1;
    for (const i of body.parts) {
      const piece = wreck.pieces[i];
      if (!piece.attached || !body.parts.includes(WRECK_PARTS[i].parent)) continue;
      _through.set(0, 0, 0);
      let mass = 0;
      for (const j of SUBTREES[i]) {
        if (!body.parts.includes(j)) continue;
        _through.add(load[j]);
        mass += WRECK_PARTS[j].mass;
      }
      const f = _through.addScaledVector(_total, -mass / body.mass).length();
      const k = f / piece.strength;
      if (k > ratio) {
        ratio = k;
        worst = i;
      }
      // What did not break is weakened, so a tumbling wreck keeps shedding.
      if (k > 0.5) piece.strength *= 1 - 0.1 * Math.min(1, k);
    }
    if (worst >= 0) tear(worst);
  }
}

// --- Step ------------------------------------------------------------------------------

function fixedStep(): void {
  if (!world || !queue) return;
  for (const l of load) l.set(0, 0, 0);
  for (const b of bodies) applyFluids(b);
  world.step(queue);
  queue.drainContactForceEvents((e) => {
    const a = partOfCollider.get(e.collider1());
    const b = partOfCollider.get(e.collider2());
    const part = a ?? b;
    if (part === undefined) return;
    const f = e.totalForce();
    // Reported on the second collider; only its size and axis matter to a joint.
    const sign = a === undefined ? 1 : -1;
    load[part].x += f.x * sign;
    load[part].y += f.y * sign;
    load[part].z += f.z * sign;
  });
  resolveLoads();
  keepAboveGround();
}

/** Catches anything that slipped through the patch or left its area. */
function keepAboveGround(): void {
  for (const b of bodies) {
    if (b.rb.isSleeping()) continue;
    const c = b.rb.worldCom();
    const floor = groundHeightAt(c.x, c.z);
    const deficit = floor - c.y;
    if (deficit <= 0.05) continue;
    const t = b.rb.translation();
    b.rb.setTranslation({ x: t.x, y: t.y + deficit + 0.1, z: t.z }, true);
    const v = b.rb.linvel();
    b.rb.setLinvel({ x: v.x * 0.7, y: Math.max(0, v.y), z: v.z * 0.7 }, true);
    const w = b.rb.angvel();
    b.rb.setAngvel({ x: w.x * 0.8, y: w.y * 0.8, z: w.z * 0.8 }, true);
  }
}

/** Copy poses out for drawing, and handle what only needs checking per frame. */
function publish(dt: number): void {
  for (const b of bodies) {
    const t = b.rb.translation();
    const r = b.rb.rotation();
    const lv = b.rb.linvel();
    const av = b.rb.angvel();
    _v.set(lv.x, lv.y, lv.z);
    _w.set(av.x, av.y, av.z);
    _q.set(r.x, r.y, r.z, r.w);
    let leaves = false;
    for (const i of b.parts) {
      const p = wreck.pieces[i];
      const c = WRECK_PARTS[i].centre;
      p.position.set(t.x, t.y, t.z);
      p.quaternion.copy(_q);
      _point.set(c[0], c[1], c[2]);
      velocityAt(p.velocity, _v, _w, b.com, _point, _q);
      p.centre.copy(_point).applyQuaternion(_q).add(p.position);
      p.airborne += dt;
      if (!p.wet && p.centre.y < RIVER_WATER_Y + 0.35 &&
          groundHeightAt(p.centre.x, p.centre.z) < RIVER_WATER_Y - 0.3) {
        p.wet = true;
        emit("splash", i, p.velocity.length(), p.velocity);
      }
      if (_v.lengthSq() > 64 && hitsTree(p.centre.x, p.centre.y, p.centre.z, 0.4)) {
        leaves = true;
        if (random() < dt * 22) emit("foliage", i, _v.length(), p.velocity);
      }
    }
    // Branches slow the pieces even where no trunk is in the way.
    if (leaves) b.rb.setLinvel(_v.multiplyScalar(Math.exp(-1.4 * dt)), true);
  }
  const cabin = wreck.pieces[CABIN];
  if (wreck.pieces.some((p, i) => WRECK_PARTS[i].fuel && p.wet)) wreck.burning *= Math.exp(-2 * dt);
  const away = Math.max(Math.abs(cabin.centre.x - patchX), Math.abs(cabin.centre.z - patchZ));
  const low = cabin.centre.y - groundHeightAt(cabin.centre.x, cabin.centre.z) < 160;
  if (low && (!ground || away > WRECK_PATCH_SIZE * 0.3)) {
    buildGround(
      cabin.centre.x + cabin.velocity.x * 1.2,
      cabin.centre.z + cabin.velocity.z * 1.2,
    );
  }
}

/** Hand the aircraft over to the wreck. False if physics has not loaded. */
export function startWreck(
  from: {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    velocity: THREE.Vector3;
    /** Body-local rates (rad/s). */
    angularVelocity: THREE.Vector3;
    gear: number;
  },
  reason: CrashReason,
): boolean {
  endWreck();
  if (!physicsReady()) return false;
  seed = (Math.round(from.position.x * 31) ^ Math.round(from.position.z * 17) ^ 0x5bd1) >>> 0;
  world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = WRECK_FIXED_DT;
  queue = new RAPIER.EventQueue(true);
  partOfCollider = new Map();
  accumulator = 0;
  wreck.active = true;
  wreck.time = 0;
    const wheels = from.gear > 0.5;
  WRECK_PARTS.forEach((p, i) => {
    const piece = wreck.pieces[i];
    piece.crumple = 0;
    piece.airborne = 1;
    piece.attached = true;
    piece.present = wheels || !p.gear;
    piece.wet = false;
    piece.strength = p.strength * (0.8 + random() * 0.4);
  });

  // The flight model probes a few points, so the nose or a wing may already be
  // inside a slope. Back up along the path until the airframe is clear.
  _point.copy(from.position);
  _a.copy(from.velocity);
  if (_a.lengthSq() > 1) {
    _a.normalize().multiplyScalar(-0.5);
    for (let i = 0; i < 24 && buried(_point, from.quaternion); i++) _point.add(_a);
  }
  const all = WRECK_PARTS.map((_, i) => i).filter((i) => wreck.pieces[i].present);
  const hull = makeBody(all, _point, from.quaternion);
  _w.copy(from.angularVelocity).applyQuaternion(from.quaternion);
  hull.rb.setLinvel(from.velocity, true);
  hull.rb.setAngvel(_w, true);
  hull.v0.copy(from.velocity);
  hull.w0.copy(_w);
  bodies = [hull];
  publish(0);

  const energy = from.velocity.length() / WRECK_BURN_ENERGY;
  wreck.burning = reason === "water" || reason === "gear" ? 0 : clamp(energy * energy - 0.2, 0, 1);

  if (reason === "overstress") {
    // The loaded wing folds at the root; the other loses its outer half.
    const side = from.angularVelocity.z > 0 ? "R" : "L";
    tear(partIndex(`WingIn${side}`));
    tear(partIndex(`WingOut${side === "R" ? "L" : "R"}`));
    wreck.burning = 0;
  } else if (reason === "gear") {
    // The turning propeller strikes the ground first.
    crush(partIndex("Prop"), 0.7);
  } else if (reason === "trees") {
    for (const name of ["WingOutL", "WingOutR"]) {
      const i = partIndex(name);
      const c = wreck.pieces[i].centre;
      if (hitsTree(c.x, c.y, c.z, 1.6)) tear(i);
    }
  }
  return true;
}

function buried(at: THREE.Vector3, q: THREE.Quaternion): boolean {
  for (let i = 0; i < N; i++) {
    const p = WRECK_PARTS[i];
    if (p.gear || !wreck.pieces[i].present) continue;
    _local.set(p.centre[0], p.centre[1], p.centre[2]).applyQuaternion(q).add(at);
    if (_local.y < groundHeightAt(_local.x, _local.z) + 0.1) return true;
  }
  return false;
}

export function stepWreck(dt: number): void {
  if (!wreck.active) return;
  wreck.time += dt;
  accumulator = Math.min(accumulator + dt, WRECK_FIXED_DT * WRECK_MAX_SUBSTEPS);
  while (accumulator >= WRECK_FIXED_DT) {
    fixedStep();
    accumulator -= WRECK_FIXED_DT;
  }
  publish(dt);
}

/** Free everything; the next flight starts with a whole aircraft. */
export function endWreck(): void {
  wreck.active = false;
  wreck.burning = 0;
  world?.free();
  queue?.free();
  world = null;
  queue = null;
  ground = null;
  trees = [];
  bodies = [];
  partOfCollider.clear();
}

/** Number of separate pieces right now. */
export function wreckPieceCount(): number {
  return bodies.length;
}

/** True once nothing moves any more. */
export function wreckSettled(): boolean {
  return wreck.active && bodies.every((b) => b.rb.isSleeping());
}
