/**
 * Enemy AI — finite state machines for defense turrets and patrol drones (worklets).
 *
 *   PATROL --(player within detection radius AND line of sight)--> ALERT
 *   ALERT  --(spin-up / acquire delay)-----------------------------> ATTACK
 *   ATTACK --(lost sight for N seconds or out of range)------------> PATROL
 *   any    --(hp <= 0)---------------------------------------------> DESTROYED
 *
 * NOTE (worklets-core): a worklet captures its closure when it is defined, so every function must be
 * declared *after* the functions it calls. Keep helpers above their callers in this file.
 *
 * The AI never spawns projectiles itself: it sets `wantsFire` + `fireDir` and the simulation
 * spawns the shot from its pool. Aiming uses first-order lead prediction against the player's
 * velocity so moving targets are intercepted, not trailed.
 */
import type { EnemyEntity, EnemyKind, PlayerState, Vec3 } from '../types/game';
import { hasLineOfSight, resolveCircleVsBoxes, type PhysicsWorld } from './physicsWorld';

// Tuned on device: at 60/75 m the gate-flank turrets engaged the spawn point (~58 m away).
export const TURRET_DETECTION = 50;
export const TURRET_RANGE = 55;
export const DRONE_DETECTION = 45;
export const DRONE_LOSE_RANGE = 80;
export const PLASMA_SPEED = 62;

const TURRET_TURN_RATE = 2.0;
const DRONE_SPEED = 15;
const DRONE_PURSUIT_SPEED = 19;
const DRONE_STANDOFF = 16;

/** Re-initializes an enemy slot in place (used for reinforcement waves; no allocation). */
export function resetEnemy(e: EnemyEntity, kind: EnemyKind, x: number, y: number, z: number, reinforcement: boolean): void {
  'worklet';
  const turret = kind === 'turret';
  e.kind = kind;
  e.active = true;
  // Reinforcements arrive already alerted to the player's position.
  e.state = reinforcement ? 'ALERT' : 'PATROL';
  e.hp = turret ? 120 : 60;
  e.maxHp = e.hp;
  e.pos.x = x;
  e.pos.y = turret ? y : 2.6;
  e.pos.z = z;
  e.vel.x = 0;
  e.vel.y = 0;
  e.vel.z = 0;
  e.yaw = Math.atan2(-x, -z);
  e.aimYaw = e.yaw;
  e.aimPitch = 0;
  e.fireCooldown = 1 + (e.slot % 7) * 0.17;
  e.lostSightTimer = reinforcement ? 0.8 : 0;
  e.waypoint = e.slot % 8;
  e.flankSide = e.slot % 2 === 0 ? 1 : -1;
  e.radius = turret ? 1.5 : 1.3;
  e.deathTimer = 0;
  e.reinforcement = reinforcement;
  e.hitFlash = 0;
  e.wantsFire = false;
  // Turret head sits on a 1.4m base; barrels are 0.45m up the head.
  e.muzzleHeight = turret ? 1.85 : 0;
  e.bobPhase = e.slot * 1.3;
}

export function createEnemy(slot: number, kind: EnemyKind, x: number, y: number, z: number, reinforcement: boolean): EnemyEntity {
  'worklet';
  const e: EnemyEntity = {
    slot,
    kind,
    active: false,
    state: 'PATROL',
    hp: 0,
    maxHp: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    aimYaw: 0,
    aimPitch: 0,
    fireCooldown: 0,
    lostSightTimer: 0,
    waypoint: 0,
    flankSide: 1,
    radius: 1,
    deathTimer: 0,
    reinforcement: false,
    hitFlash: 0,
    wantsFire: false,
    fireDir: { x: 0, y: 0, z: 1 },
    muzzleHeight: 0,
    bobPhase: 0,
  };
  resetEnemy(e, kind, x, y, z, reinforcement);
  return e;
}

/**
 * Solves |D + V t| = s t for the earliest positive intercept time and writes the aim point.
 * Falls back to the target's current position if no intercept exists.
 */
export function leadTarget(
  sx: number,
  sy: number,
  sz: number,
  target: Vec3,
  targetVel: Vec3,
  projSpeed: number,
  out: Vec3,
): void {
  'worklet';
  const dx = target.x - sx;
  const dy = target.y + 0.8 - sy;
  const dz = target.z - sz;
  const a = targetVel.x * targetVel.x + targetVel.z * targetVel.z - projSpeed * projSpeed;
  const b = 2 * (dx * targetVel.x + dz * targetVel.z);
  const c = dx * dx + dy * dy + dz * dz;
  let t = 0;
  if (Math.abs(a) < 1e-6) {
    t = b !== 0 ? -c / b : 0;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      t = t1 > 0 && t2 > 0 ? Math.min(t1, t2) : Math.max(t1, t2);
    }
  }
  if (!(t > 0) || t > 3) t = 0;
  out.x = target.x + targetVel.x * t;
  out.y = target.y + 0.8;
  out.z = target.z + targetVel.z * t;
}

function wrapAngle(a: number): number {
  'worklet';
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function turnToward(current: number, target: number, maxStep: number): number {
  'worklet';
  const d = wrapAngle(target - current);
  if (d > maxStep) return current + maxStep;
  if (d < -maxStep) return current - maxStep;
  return target;
}

/** Writes aim yaw/pitch + normalized fire direction from muzzle toward aim point; returns yaw error. */
function aimAt(e: EnemyEntity, mx: number, my: number, mz: number, aim: Vec3, turnStep: number): number {
  'worklet';
  const dx = aim.x - mx;
  const dy = aim.y - my;
  const dz = aim.z - mz;
  const horiz = Math.sqrt(dx * dx + dz * dz);
  const targetYaw = Math.atan2(dx, dz);
  e.aimYaw = turnToward(e.aimYaw, targetYaw, turnStep);
  e.aimPitch = Math.atan2(dy, horiz);
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  e.fireDir.x = dx / len;
  e.fireDir.y = dy / len;
  e.fireDir.z = dz / len;
  return Math.abs(wrapAngle(targetYaw - e.aimYaw));
}

export function updateTurret(
  e: EnemyEntity,
  player: PlayerState,
  world: PhysicsWorld,
  dt: number,
  time: number,
  scratch: Vec3,
): void {
  'worklet';
  e.wantsFire = false;
  if (e.hitFlash > 0) e.hitFlash -= dt;
  if (e.state === 'DESTROYED') {
    e.deathTimer += dt;
    return;
  }
  if (e.fireCooldown > 0) e.fireCooldown -= dt;
  const mx = e.pos.x;
  const my = e.pos.y + e.muzzleHeight;
  const mz = e.pos.z;
  const dx = player.pos.x - mx;
  const dz = player.pos.z - mz;
  const dist = Math.sqrt(dx * dx + dz * dz);
  const canSee =
    player.alive && dist < TURRET_RANGE && hasLineOfSight(world, mx, my, mz, player.pos.x, player.pos.y + 1, player.pos.z);

  switch (e.state) {
    case 'PATROL':
      // Slow scanning sweep.
      e.aimYaw = e.yaw + Math.sin(time * 0.6 + e.slot) * 1.2;
      e.aimPitch = 0;
      if (canSee && dist < TURRET_DETECTION) {
        e.state = 'ALERT';
        e.lostSightTimer = 0.6; // reused as acquire timer
      }
      break;
    case 'ALERT':
      leadTarget(mx, my, mz, player.pos, player.vel, PLASMA_SPEED, scratch);
      aimAt(e, mx, my, mz, scratch, TURRET_TURN_RATE * dt);
      e.lostSightTimer -= dt;
      if (e.lostSightTimer <= 0) {
        e.state = 'ATTACK';
        e.lostSightTimer = 0;
      }
      break;
    case 'ATTACK': {
      leadTarget(mx, my, mz, player.pos, player.vel, PLASMA_SPEED, scratch);
      const err = aimAt(e, mx, my, mz, scratch, TURRET_TURN_RATE * dt);
      if (canSee) {
        e.lostSightTimer = 0;
        if (err < 0.1 && e.fireCooldown <= 0) {
          e.wantsFire = true;
          e.fireCooldown = 0.75 + Math.random() * 0.35;
        }
      } else {
        e.lostSightTimer += dt;
        if (e.lostSightTimer > 2.5) {
          e.state = 'PATROL';
          e.lostSightTimer = 0;
        }
      }
      break;
    }
  }
}

export function updateDrone(
  e: EnemyEntity,
  player: PlayerState,
  world: PhysicsWorld,
  waypoints: number[][],
  dt: number,
  time: number,
  scratch: Vec3,
): void {
  'worklet';
  e.wantsFire = false;
  if (e.hitFlash > 0) e.hitFlash -= dt;
  if (e.state === 'DESTROYED') {
    // Wreck falls and tumbles; the sim deactivates it after the death animation.
    e.deathTimer += dt;
    e.vel.y -= 24 * dt;
    e.pos.x += e.vel.x * dt;
    e.pos.y += e.vel.y * dt;
    e.pos.z += e.vel.z * dt;
    if (e.pos.y < 0.4) {
      e.pos.y = 0.4;
      e.vel.x *= 0.5;
      e.vel.z *= 0.5;
      e.vel.y = 0;
    }
    e.yaw += dt * 6;
    return;
  }
  if (e.fireCooldown > 0) e.fireCooldown -= dt;

  const dx = player.pos.x - e.pos.x;
  const dz = player.pos.z - e.pos.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  const canSee =
    player.alive && hasLineOfSight(world, e.pos.x, e.pos.y, e.pos.z, player.pos.x, player.pos.y + 1, player.pos.z);

  let tx: number;
  let tz: number;
  let speed: number;

  if (e.state === 'PATROL') {
    const wp = waypoints[e.waypoint % waypoints.length];
    tx = wp[0];
    tz = wp[2];
    speed = DRONE_SPEED;
    const wx = tx - e.pos.x;
    const wz = tz - e.pos.z;
    if (wx * wx + wz * wz < 25) e.waypoint = (e.waypoint + 1) % waypoints.length;
    if (dist < DRONE_DETECTION && canSee) {
      e.state = 'ALERT';
      e.lostSightTimer = 0.4;
    }
  } else {
    // Pursuit with flanking: orbit the player at a standoff distance on this drone's side.
    const inv = dist > 1e-3 ? 1 / dist : 0;
    const ux = -dx * inv;
    const uz = -dz * inv;
    const ang = e.flankSide * 0.85;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const ox = ux * ca - uz * sa;
    const oz = ux * sa + uz * ca;
    tx = player.pos.x + ox * DRONE_STANDOFF + player.vel.x * 0.5;
    tz = player.pos.z + oz * DRONE_STANDOFF + player.vel.z * 0.5;
    speed = DRONE_PURSUIT_SPEED;

    leadTarget(e.pos.x, e.pos.y, e.pos.z, player.pos, player.vel, PLASMA_SPEED, scratch);
    const err = aimAt(e, e.pos.x, e.pos.y, e.pos.z, scratch, 4 * dt);

    if (e.state === 'ALERT') {
      e.lostSightTimer -= dt;
      if (e.lostSightTimer <= 0) {
        e.state = 'ATTACK';
        e.lostSightTimer = 0;
      }
    } else {
      if (canSee && dist < DRONE_LOSE_RANGE) {
        e.lostSightTimer = 0;
        if (err < 0.18 && e.fireCooldown <= 0 && dist < 60) {
          e.wantsFire = true;
          e.fireCooldown = 1.0 + Math.random() * 0.5;
        }
      } else {
        e.lostSightTimer += dt;
        if (e.lostSightTimer > 3 && !e.reinforcement) {
          e.state = 'PATROL';
          e.lostSightTimer = 0;
        }
      }
    }
  }

  // Steering: blend velocity toward desired, face direction of travel (or target while attacking).
  const sx = tx - e.pos.x;
  const sz = tz - e.pos.z;
  const sl = Math.sqrt(sx * sx + sz * sz);
  const desiredSpeed = sl < 4 ? (speed * sl) / 4 : speed;
  const dvx = sl > 1e-3 ? (sx / sl) * desiredSpeed : 0;
  const dvz = sl > 1e-3 ? (sz / sl) * desiredSpeed : 0;
  const k = Math.min(1, 2.4 * dt);
  e.vel.x += (dvx - e.vel.x) * k;
  e.vel.z += (dvz - e.vel.z) * k;
  e.pos.x += e.vel.x * dt;
  e.pos.z += e.vel.z * dt;
  e.bobPhase += dt * 3;
  e.pos.y = 2.6 + Math.sin(e.bobPhase) * 0.25;
  resolveCircleVsBoxes(world, e.pos, e.vel, e.radius, 0.2);
  const travelYaw = Math.atan2(e.vel.x, e.vel.z);
  e.yaw = turnToward(e.yaw, e.state === 'PATROL' ? travelYaw : e.aimYaw, 3 * dt);
}
