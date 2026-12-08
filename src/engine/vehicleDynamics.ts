/**
 * Vehicle dynamics solvers (worklets, fixed timestep).
 *
 * Model: a single rigid body on the XZ plane whose velocity is decomposed into a forward and a
 * lateral component every step. Engine/brake forces act on the forward component; tyre grip
 * exponentially kills the lateral component. Lowering lateral grip produces a controllable drift.
 *
 * Conventions: yaw = 0 faces +Z; forward = (sin yaw, cos yaw); right = (-cos yaw, sin yaw).
 * Steering right (+steer) therefore *decreases* yaw.
 */
import type { ControlInput, PlayerState, VehicleConfig, VehicleId } from '../types/game';
import { VEHICLE_CONFIGS } from './vehicleCatalog';

/** All playable vehicles, derived from real specs in vehicleCatalog.ts. */
export const VEHICLES: Record<VehicleId, VehicleConfig> = VEHICLE_CONFIGS;

export function createPlayerState(cfg: VehicleConfig, x: number, z: number, yaw: number): PlayerState {
  'worklet';
  return {
    pos: { x, y: 0, z },
    vel: { x: 0, y: 0, z: 0 },
    yaw,
    yawRate: 0,
    speed: 0,
    lean: 0,
    pitch: 0,
    pitchVel: 0,
    hp: cfg.maxHp,
    maxHp: cfg.maxHp,
    shield: 60,
    nitro: 0.6,
    nitroActive: false,
    drifting: false,
    ammo: 420,
    missileCooldown: 0,
    fireCooldown: 0,
    barrelToggle: 0,
    wheelSpin: 0,
    boostTimer: 0,
    onDirt: false,
    hitFlash: 0,
    alive: true,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  'worklet';
  return v < lo ? lo : v > hi ? hi : v;
}

/** Shared longitudinal + lateral solver. Returns lateral slip speed (m/s) for FX. */
function solvePlanar(p: PlayerState, cfg: VehicleConfig, input: ControlInput, dt: number, wantDrift: boolean): number {
  'worklet';
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const rx = -fz;
  const rz = fx;
  let vF = p.vel.x * fx + p.vel.z * fz;
  let vR = p.vel.x * rx + p.vel.z * rz;

  const throttle = input.gas ? 1 : clamp(input.throttle, 0, 1);
  const reverse = !input.gas && input.throttle < -0.35;
  const dirtMul = p.onDirt ? 0.72 : 1;

  // Drift: handbrake + steering at speed. Bikes slide less (higher driftGrip).
  p.drifting = wantDrift && input.brake && Math.abs(input.steer) > 0.25 && vF > 11;

  const nitroNow = input.nitro && p.nitro > 0.02 && vF > -1;
  const boost = p.boostTimer > 0;
  let accel = cfg.acceleration * (nitroNow ? cfg.nitroAccelMul : 1) * (boost ? 1.6 : 1) * dirtMul;
  const top = (cfg.maxSpeed + (nitroNow ? cfg.nitroTopSpeedBonus : 0) + (boost ? 12 : 0)) * (p.onDirt ? 0.78 : 1);

  if (throttle > 0 && vF < top) {
    const ratio = clamp(vF / top, 0, 1);
    accel *= 1 - ratio * ratio * 0.85;
    vF += accel * throttle * dt;
  } else if (reverse) {
    if (vF > 0.5) vF -= cfg.brakeDecel * dt;
    else if (vF > -14) vF -= cfg.acceleration * 0.55 * dt;
  } else if (vF > 0) {
    vF = Math.max(0, vF - 3.5 * dt);
  } else if (vF < 0) {
    vF = Math.min(0, vF + 3.5 * dt);
  }
  if (input.brake && !p.drifting) {
    if (vF > 0) vF = Math.max(0, vF - cfg.brakeDecel * dt);
    else if (vF < 0) vF = Math.min(0, vF + cfg.brakeDecel * dt);
  }
  if (p.drifting) vF -= vF * 0.18 * dt; // drifting scrubs a little speed
  if (vF > top) vF -= (vF - top) * 1.5 * dt; // bleed off nitro/boost overspeed
  vF -= vF * 0.04 * dt; // aero/rolling drag

  // Lateral grip
  const grip = (p.drifting ? cfg.driftGrip : cfg.grip) * (p.onDirt ? 0.55 : 1);
  vR *= Math.exp(-grip * dt);

  // Steering: yaw authority grows with speed, then tapers at very high speed for stability.
  const speedAbs = Math.abs(vF);
  const authority = clamp(speedAbs / 10, 0, 1) * (1 - 0.42 * clamp(speedAbs / cfg.maxSpeed, 0, 1));
  const dir = vF >= 0 ? 1 : -1;
  const targetYawRate = -input.steer * cfg.steerRate * authority * dir * (p.drifting ? 1.15 : 1);
  p.yawRate += (targetYawRate - p.yawRate) * clamp(9 * dt, 0, 1);
  p.yaw += p.yawRate * dt;

  p.vel.x = fx * vF + rx * vR;
  p.vel.z = fz * vF + rz * vR;
  p.pos.x += p.vel.x * dt;
  p.pos.z += p.vel.z * dt;
  p.speed = vF;

  // Nitro meter: drifting builds it, nitro drains it, slow passive regen otherwise.
  if (nitroNow) p.nitro = Math.max(0, p.nitro - cfg.nitroDrain * dt);
  else if (p.drifting) p.nitro = Math.min(1, p.nitro + (Math.abs(vR) > 3 ? 0.24 : 0.12) * dt);
  else p.nitro = Math.min(1, p.nitro + 0.018 * dt);
  p.nitroActive = nitroNow;
  if (p.boostTimer > 0) p.boostTimer -= dt;
  return Math.abs(vR);
}

/** Interceptor GT: 4-wheel traction, handbrake drift, body roll/squat. */
export function stepCar(p: PlayerState, cfg: VehicleConfig, input: ControlInput, dt: number): number {
  'worklet';
  const prevSpeed = p.speed;
  const slip = solvePlanar(p, cfg, input, dt, true);
  const longAccel = (p.speed - prevSpeed) / dt;
  // Cosmetic body roll toward the outside of the turn (a bike leans in; a car rolls out) + squat/dive.
  // Right turn => yawRate < 0 => negative roll => body tilts left/outward.
  const targetLean = clamp(p.yawRate * p.speed * 0.0035, -cfg.maxLean, cfg.maxLean);
  p.lean += (targetLean - p.lean) * clamp(8 * dt, 0, 1);
  const targetPitch = clamp(longAccel * 0.0025, -0.04, 0.04);
  p.pitch += (targetPitch - p.pitch) * clamp(6 * dt, 0, 1);
  p.wheelSpin += (p.speed / cfg.wheelRadius) * dt;
  return slip;
}

/**
 * Valkyrie 1000RR: lean angle proportional to steering yaw-rate x speed (centripetal balance:
 * tan(lean) = v * omega / g), fast acceleration, and a wheelie impulse when nitro kicks in.
 */
export function stepBike(
  p: PlayerState,
  cfg: VehicleConfig,
  input: ControlInput,
  dt: number,
  nitroJustPressed: boolean,
): number {
  'worklet';
  const slip = solvePlanar(p, cfg, input, dt, true);
  const centripetal = Math.atan((Math.abs(p.speed) * -p.yawRate) / 9.81);
  const targetLean = clamp(centripetal * 1.1, -cfg.maxLean, cfg.maxLean);
  p.lean += (targetLean - p.lean) * clamp(7 * dt, 0, 1);

  // Wheelie: launch impulse, then a damped spring back to the ground.
  if (nitroJustPressed && p.speed < 45 && p.nitro > 0.05) p.pitchVel += cfg.wheelieImpulse;
  p.pitchVel += (-p.pitch * 26 - p.pitchVel * 4.5) * dt;
  p.pitch += p.pitchVel * dt;
  if (p.pitch < 0) {
    p.pitch = 0;
    if (p.pitchVel < 0) p.pitchVel = 0;
  }
  if (p.pitch > 0.62) {
    p.pitch = 0.62;
    p.pitchVel = Math.min(p.pitchVel, 0);
  }
  p.wheelSpin += (p.speed / cfg.wheelRadius) * dt;
  return slip;
}
