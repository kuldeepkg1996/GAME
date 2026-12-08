/**
 * Lightweight deterministic 3D arcade physics, run at a fixed 1/60 s timestep on the Filament
 * render thread.
 *
 * Why not Rapier / Bullet here?
 *  - `@dimforge/rapier3d-compat` needs WebAssembly, which Hermes and the worklet runtimes do not
 *    provide on device.
 *  - react-native-filament's Bullet bindings expose rigid bodies but no raycast vehicle, ray queries
 *    or sensors, and every query would cross JSI.
 * An arcade racer/shooter needs exactly: circle-vs-box world collision, ray queries (hitscan,
 * line of sight), sphere sensors (checkpoints, capture zone, pickups) and radial explosion impulses —
 * all implemented below as allocation-free worklets operating on plain objects.
 */
import type { StaticBox, Vec3 } from '../types/game';

export const FIXED_DT = 1 / 60;
export const GRAVITY = 24; // slightly heavier than real for snappier arcade feel
const MAX_STEPS_PER_FRAME = 5;

export interface RayHit {
  t: number;
  /** 0 = none, 1 = static box, 2 = ground, 3 = sphere target (caller defined) */
  kind: number;
  index: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface PhysicsWorld {
  boxes: StaticBox[];
  bounds: number;
  accumulator: number;
  /** Scratch hit, reused by all ray queries. */
  hit: RayHit;
}

export function createPhysicsWorld(boxes: StaticBox[], bounds: number): PhysicsWorld {
  'worklet';
  return {
    boxes,
    bounds,
    accumulator: 0,
    hit: { t: 0, kind: 0, index: -1, nx: 0, ny: 1, nz: 0 },
  };
}

export function makeBox(
  x: number,
  z: number,
  w: number,
  d: number,
  h: number,
  destructibleId: number,
): StaticBox {
  'worklet';
  return { minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, height: h, destructibleId, alive: true };
}

/**
 * Accumulates frame time and returns how many fixed steps to run this frame.
 * Frame time is clamped so a hitch (e.g. app resume) can't explode into a spiral of death.
 */
export function consumeFixedSteps(world: PhysicsWorld, frameDt: number): number {
  'worklet';
  const dt = frameDt > 0.1 ? 0.1 : frameDt < 0 ? 0 : frameDt;
  world.accumulator += dt;
  let steps = 0;
  while (world.accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
    world.accumulator -= FIXED_DT;
    steps++;
  }
  if (steps === MAX_STEPS_PER_FRAME) world.accumulator = 0;
  return steps;
}

/** Interpolation alpha for rendering between fixed steps. */
export function stepAlpha(world: PhysicsWorld): number {
  'worklet';
  return world.accumulator / FIXED_DT;
}

/**
 * Pushes a vertical cylinder (circle in XZ, from `pos.y` up to `pos.y + height`) out of every
 * live static box it overlaps, removing the velocity component into the surface (with restitution).
 * Returns the largest impact speed along a contact normal (used for crash damage / screech).
 */
export function resolveCircleVsBoxes(
  world: PhysicsWorld,
  pos: Vec3,
  vel: Vec3,
  radius: number,
  restitution: number,
): number {
  'worklet';
  let maxImpact = 0;
  const boxes = world.boxes;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!b.alive || pos.y > b.height) continue;
    const cx = pos.x < b.minX ? b.minX : pos.x > b.maxX ? b.maxX : pos.x;
    const cz = pos.z < b.minZ ? b.minZ : pos.z > b.maxZ ? b.maxZ : pos.z;
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= radius * radius) continue;
    let nx: number;
    let nz: number;
    let pen: number;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      nx = dx / d;
      nz = dz / d;
      pen = radius - d;
    } else {
      // Center is inside the box: exit along the axis of least penetration.
      const l = pos.x - b.minX;
      const r = b.maxX - pos.x;
      const n = b.maxZ - pos.z;
      const s = pos.z - b.minZ;
      const m = Math.min(l, r, n, s);
      nx = m === l ? -1 : m === r ? 1 : 0;
      nz = m === s ? -1 : m === n ? 1 : 0;
      if (nx !== 0) nz = 0;
      pen = m + radius;
    }
    pos.x += nx * pen;
    pos.z += nz * pen;
    const vn = vel.x * nx + vel.z * nz;
    if (vn < 0) {
      vel.x -= (1 + restitution) * vn * nx;
      vel.z -= (1 + restitution) * vn * nz;
      if (-vn > maxImpact) maxImpact = -vn;
    }
  }
  return maxImpact;
}

/** Keeps a body inside the square arena. Returns impact speed. */
export function clampToBounds(world: PhysicsWorld, pos: Vec3, vel: Vec3): number {
  'worklet';
  const B = world.bounds;
  let impact = 0;
  if (pos.x > B) {
    pos.x = B;
    if (vel.x > 0) {
      impact = vel.x;
      vel.x = -vel.x * 0.3;
    }
  } else if (pos.x < -B) {
    pos.x = -B;
    if (vel.x < 0) {
      impact = -vel.x;
      vel.x = -vel.x * 0.3;
    }
  }
  if (pos.z > B) {
    pos.z = B;
    if (vel.z > 0) {
      impact = Math.max(impact, vel.z);
      vel.z = -vel.z * 0.3;
    }
  } else if (pos.z < -B) {
    pos.z = -B;
    if (vel.z < 0) {
      impact = Math.max(impact, -vel.z);
      vel.z = -vel.z * 0.3;
    }
  }
  return impact;
}

/**
 * Ray vs all live static boxes (3D slab test, boxes span y = 0..height) and the ground plane.
 * Direction must be normalized. Writes into `world.hit`; returns hit distance or -1.
 */
export function raycastStatic(
  world: PhysicsWorld,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): number {
  'worklet';
  const hit = world.hit;
  hit.t = maxDist;
  hit.kind = 0;
  hit.index = -1;
  // Ground plane y = 0
  if (dy < -1e-6) {
    const tg = -oy / dy;
    if (tg >= 0 && tg < hit.t) {
      hit.t = tg;
      hit.kind = 2;
      hit.nx = 0;
      hit.ny = 1;
      hit.nz = 0;
    }
  }
  const boxes = world.boxes;
  const invX = dx !== 0 ? 1 / dx : 1e12;
  const invY = dy !== 0 ? 1 / dy : 1e12;
  const invZ = dz !== 0 ? 1 / dz : 1e12;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!b.alive) continue;
    let t1 = (b.minX - ox) * invX;
    let t2 = (b.maxX - ox) * invX;
    let tmin = Math.min(t1, t2);
    let tmax = Math.max(t1, t2);
    let axis = 0;
    t1 = (0 - oy) * invY;
    t2 = (b.height - oy) * invY;
    const ymin = Math.min(t1, t2);
    if (ymin > tmin) {
      tmin = ymin;
      axis = 1;
    }
    tmax = Math.min(tmax, Math.max(t1, t2));
    t1 = (b.minZ - oz) * invZ;
    t2 = (b.maxZ - oz) * invZ;
    const zmin = Math.min(t1, t2);
    if (zmin > tmin) {
      tmin = zmin;
      axis = 2;
    }
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmax >= Math.max(tmin, 0) && tmin < hit.t && tmin >= 0) {
      hit.t = tmin;
      hit.kind = 1;
      hit.index = i;
      hit.nx = axis === 0 ? -Math.sign(dx) : 0;
      hit.ny = axis === 1 ? -Math.sign(dy) : 0;
      hit.nz = axis === 2 ? -Math.sign(dz) : 0;
    }
  }
  return hit.kind === 0 ? -1 : hit.t;
}

/** Ray vs sphere. Direction normalized. Returns distance or -1. */
export function raySphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): number {
  'worklet';
  const lx = cx - ox;
  const ly = cy - oy;
  const lz = cz - oz;
  const tca = lx * dx + ly * dy + lz * dz;
  const d2 = lx * lx + ly * ly + lz * lz - tca * tca;
  const r2 = r * r;
  if (d2 > r2) return -1;
  const thc = Math.sqrt(r2 - d2);
  const t0 = tca - thc;
  if (t0 >= 0) return t0;
  const t1 = tca + thc;
  return t1 >= 0 ? 0 : -1;
}

/** True if nothing static blocks the segment a -> b. */
export function hasLineOfSight(
  world: PhysicsWorld,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): boolean {
  'worklet';
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < 1e-4) return true;
  const t = raycastStatic(world, ax, ay, az, dx / len, dy / len, dz / len, len);
  return t < 0 || t >= len - 0.5;
}

/** Sphere sensor trigger test in XZ (vertical extent ignored). */
export function inSensorXZ(px: number, pz: number, cx: number, cz: number, radius: number): boolean {
  'worklet';
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz <= radius * radius;
}

/** Explosion falloff: 1 at center, 0 at radius (quadratic). */
export function explosionFalloff(distance: number, radius: number): number {
  'worklet';
  if (distance >= radius) return 0;
  const k = 1 - distance / radius;
  return k * k;
}

/**
 * Applies a radial explosion impulse to a body's velocity (horizontal push + upward kick).
 * Returns the falloff factor applied (0 when out of range).
 */
export function applyExplosionImpulse(
  bodyPos: Vec3,
  bodyVel: Vec3,
  mass: number,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  impulse: number,
): number {
  'worklet';
  const dx = bodyPos.x - cx;
  const dy = bodyPos.y - cy;
  const dz = bodyPos.z - cz;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const f = explosionFalloff(dist, radius);
  if (f <= 0) return 0;
  const inv = dist > 1e-3 ? 1 / dist : 0;
  const j = (impulse * f) / mass;
  bodyVel.x += dx * inv * j;
  bodyVel.z += dz * inv * j;
  bodyVel.y += j * 0.6;
  return f;
}

/** Ballistic integration with ground bounce (debris, smashed barriers, wreckage). */
export function integrateBallistic(pos: Vec3, vel: Vec3, dt: number, groundY: number, bounce: number): boolean {
  'worklet';
  vel.y -= GRAVITY * dt;
  pos.x += vel.x * dt;
  pos.y += vel.y * dt;
  pos.z += vel.z * dt;
  if (pos.y < groundY) {
    pos.y = groundY;
    if (vel.y < 0) vel.y = -vel.y * bounce;
    vel.x *= 0.7;
    vel.z *= 0.7;
    return true;
  }
  return false;
}
