/**
 * Game simulation orchestrator. Runs entirely on the Filament render thread (worklets-core runtime),
 * stepped from the FilamentView render callback at a fixed 1/60 s timestep.
 *
 * The whole GameSim object graph is created once per mission inside the worklet runtime and then
 * only mutated in place: no per-frame allocations in the hot path, so no GC stalls mid-combat.
 *
 * Worklet ordering rule: worklets-core captures each worklet's closure at definition time, so a
 * function may only call functions declared ABOVE it. That rules out mutual recursion
 * (explode -> damageEnemy -> explode), so damage handlers *queue* explosions into a fixed-size
 * buffer that `flushExplosions` drains at the end of every step (chain reactions still resolve
 * within the same step).
 *
 * Communication with the JS thread:
 *   JS -> sim : ControlInput read from a worklets-core shared value each frame.
 *   sim -> JS : HudSnapshot (~10 Hz) and audio/persistence events (flat number arrays).
 */
import type {
  Barrel,
  Barrier,
  ControlInput,
  EnemyEntity,
  FortState,
  FxParticle,
  GameMode,
  HudSnapshot,
  MissionResult,
  Pickup,
  PlayerState,
  Projectile,
  RaceState,
  StaticBox,
  Vec3,
  VehicleConfig,
} from '../types/game';
import type { FortLevel, RaceLevel } from './levelData';
import { createEnemy, resetEnemy, updateDrone, updateTurret, PLASMA_SPEED } from './enemyAI';
import { createPool, poolAcquire, poolRelease, type Pool } from './objectPool';
import {
  applyExplosionImpulse,
  clampToBounds,
  consumeFixedSteps,
  createPhysicsWorld,
  explosionFalloff,
  FIXED_DT,
  inSensorXZ,
  integrateBallistic,
  makeBox,
  raycastStatic,
  raySphere,
  resolveCircleVsBoxes,
  type PhysicsWorld,
} from './physicsWorld';
import { createPlayerState, stepBike, stepCar } from './vehicleDynamics';
import { SPEED_SCALE } from './vehicleCatalog';

// ---- Event codes (index into GAME_EVENT_NAMES on the JS side) --------------------------------
export const EV_SHOOT = 0;
export const EV_MISSILE = 1;
export const EV_EXPLOSION = 2;
export const EV_HIT = 3;
export const EV_PICKUP = 4;
export const EV_CAPTURE_TICK = 5;
export const EV_SIREN = 6;
export const EV_SCREECH = 7;
export const EV_LAP = 8;
export const EV_CHECKPOINT = 9;
export const EV_BOOST = 10;
export const EV_BARRIER = 11;
export const EV_VICTORY = 12;
export const EV_DEFEAT = 13;
/** Stride of the flat event array: [code, pan, volume, value] */
export const EVENT_STRIDE = 4;

// ---- Pool capacities (must match instanceCount of the pooled models) --------------------------
export const POOL_SIZES = {
  tracers: 40,
  plasma: 36,
  missiles: 6,
  muzzles: 6,
  explosions: 16,
  smoke: 32,
  dust: 28,
  debris: 36,
  pickups: 8,
  drones: 16,
};

// ---- Tuning ------------------------------------------------------------------------------------
const CANNON_RATE = 12;
const CANNON_DAMAGE = 9;
const CANNON_RANGE = 120;
const AUTO_AIM_CONE = 0.24; // rad
const TRACER_SPEED = 340;
const MISSILE_COOLDOWN = 6;
const MISSILE_SPEED = 52;
const MISSILE_TURN = 3.6;
const MISSILE_DAMAGE = 130;
const MISSILE_RADIUS = 8.5;
const PLASMA_DAMAGE_TURRET = 9;
const PLASMA_DAMAGE_DRONE = 6;
const BARREL_RADIUS = 7.5;
const BARREL_DAMAGE = 95;
const CAPTURE_SECONDS = 20;
const CAPTURE_DECAY = 2.5; // % per second outside the zone
const GATE_HP = 320;
/** Height of the turret head's center above its base position (aim point and hit sphere). */
const TURRET_HEAD_Y = 1.5;
const SHIELD_MAX = 60;
const BLAST_STRIDE = 7; // x, y, z, radius, damage, fxScale, playerDamage(0|1)
const BLAST_CAPACITY = 48;

export interface CameraRig {
  pos: Vec3;
  vel: Vec3;
  look: Vec3;
  fov: number;
  fovVel: number;
  trauma: number;
  initialized: boolean;
  /** Output arrays passed straight to camera.lookAt (mutated, never reallocated). */
  eye: [number, number, number];
  center: [number, number, number];
  up: [number, number, number];
}

export interface GameSim {
  sessionId: string;
  mode: GameMode;
  cfg: VehicleConfig;
  world: PhysicsWorld;
  player: PlayerState;
  input: ControlInput;
  prevNitroHeld: boolean;
  prevMissileSeq: number;
  lastDamageTime: number;
  enemies: EnemyEntity[];
  turretCount: number;
  tracers: Pool<Projectile>;
  plasma: Pool<Projectile>;
  missiles: Pool<Projectile>;
  muzzles: Pool<FxParticle>;
  explosions: Pool<FxParticle>;
  smoke: Pool<FxParticle>;
  dust: Pool<FxParticle>;
  debris: Pool<FxParticle>;
  pickups: Pool<Pickup>;
  /** Pools updated by the generic FX integrator (built once; iterating it allocates nothing). */
  fxPools: Pool<FxParticle>[];
  pickupToggle: number;
  /** Fixed-size queue of pending explosions (see BLAST_STRIDE). */
  blastQueue: number[];
  blastCount: number;
  barrels: Barrel[];
  barriers: Barrier[];
  race: RaceState | null;
  fort: FortState | null;
  raceLevel: RaceLevel | null;
  fortLevel: FortLevel | null;
  droneWaypoints: number[][];
  gateBoxIndex: number;
  trackIndex: number;
  boostCooldowns: number[];
  time: number;
  result: MissionResult;
  resultTimer: number;
  resultSent: boolean;
  events: number[];
  hudTimer: number;
  hud: HudSnapshot;
  cam: CameraRig;
  scratch: Vec3;
  scratch2: Vec3;
  dustTimer: number;
  trailTimer: number;
  screechCooldown: number;
  lastCaptureTick: number;
  wasDrifting: boolean;
}

export interface SimSetup {
  sessionId: string;
  mode: GameMode;
  cfg: VehicleConfig;
  race: RaceLevel | null;
  fort: FortLevel | null;
  bestLap: number;
}

// =============================================================================================
// Creation
// =============================================================================================

function makeProjectile(slot: number): Projectile {
  'worklet';
  return {
    slot,
    active: false,
    kind: 'tracer',
    owner: 'player',
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    end: { x: 0, y: 0, z: 0 },
    life: 0,
    damage: 0,
    targetIndex: -1,
    yaw: 0,
    pitch: 0,
  };
}

function makeFx(slot: number): FxParticle {
  'worklet';
  return {
    slot,
    active: false,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    life: 0,
    maxLife: 1,
    size: 1,
    spin: 0,
    yaw: 0,
    pitch: 0,
  };
}

function makePickup(slot: number): Pickup {
  'worklet';
  return { slot, active: false, type: 'health', pos: { x: 0, y: 0, z: 0 }, spin: 0, life: 0 };
}

export function createGameSim(setup: SimSetup): GameSim {
  'worklet';
  const { cfg, mode } = setup;
  const boxes: StaticBox[] = [];
  let gateBoxIndex = -1;
  let spawnX = 0;
  let spawnZ = 0;
  let spawnYaw = 0;
  let bounds = 150;
  const enemies: EnemyEntity[] = [];
  let turretCount = 0;
  const barrels: Barrel[] = [];
  const barriers: Barrier[] = [];
  let droneWaypoints: number[][] = [];
  let race: RaceState | null = null;
  let fort: FortState | null = null;
  let boostCooldowns: number[] = [];

  if (mode === 'fort' && setup.fort) {
    const L = setup.fort;
    for (const w of L.walls) boxes.push(makeBox(w.x, w.z, w.w, w.d, w.h, -1));
    for (const t of L.towers) boxes.push(makeBox(t.x, t.z, t.w, t.d, t.h, -1));
    for (const b of L.bunkers) boxes.push(makeBox(b.x, b.z, b.w, b.d, b.h, -1));
    gateBoxIndex = boxes.length;
    boxes.push(makeBox(L.gate.x, L.gate.z, L.gate.w, L.gate.d, L.gate.h, 0));
    spawnX = L.spawn.x;
    spawnZ = L.spawn.z;
    spawnYaw = L.spawn.yaw;
    bounds = L.bounds;
    for (let i = 0; i < L.turrets.length; i++) {
      const t = L.turrets[i];
      enemies.push(createEnemy(i, 'turret', t[0], t[1], t[2], false));
      // Ground turrets are solid obstacles; tower turrets sit on the tower box already.
      if (t[1] < 1) boxes.push(makeBox(t[0], t[2], 2.2, 2.2, 1.4, -1));
    }
    turretCount = L.turrets.length;
    for (let i = 0; i < POOL_SIZES.drones; i++) {
      const d = i < L.drones.length ? L.drones[i] : L.drones[0];
      const e = createEnemy(turretCount + i, 'drone', d[0], d[1], d[2], false);
      e.active = i < L.drones.length;
      enemies.push(e);
    }
    for (let i = 0; i < L.barrels.length; i++) {
      const b = L.barrels[i];
      barrels.push({ slot: i, alive: true, pos: { x: b[0], y: 0, z: b[2] }, hp: 20, fuse: -1 });
    }
    droneWaypoints = L.droneWaypoints;
    fort = {
      phase: 'breach',
      capturePct: 0,
      inZone: false,
      wave: 0,
      waveTimer: 0,
      enemiesTotal: L.turrets.length + L.drones.length,
      enemiesAlive: L.turrets.length + L.drones.length,
      gateAlive: true,
      gateHp: GATE_HP,
    };
  } else if (setup.race) {
    const L = setup.race;
    spawnX = L.spawn.x;
    spawnZ = L.spawn.z;
    spawnYaw = L.spawn.yaw;
    bounds = L.bounds;
    for (let i = 0; i < L.barriers.length; i++) {
      const b = L.barriers[i];
      barriers.push({
        slot: i,
        alive: true,
        flying: false,
        pos: { x: b.x, y: 0, z: b.z },
        vel: { x: 0, y: 0, z: 0 },
        yaw: b.yaw,
        spin: 0,
        pitch: 0,
        timer: 0,
        restPos: { x: b.x, y: 0, z: b.z },
        restYaw: b.yaw,
      });
    }
    boostCooldowns = L.boostPads.map(() => 0);
    race = {
      lap: 1,
      totalLaps: 3,
      nextCheckpoint: 1,
      lapTime: 0,
      totalTime: 0,
      bestLap: setup.bestLap,
      lastLap: 0,
      finished: false,
    };
  }

  const player = createPlayerState(cfg, spawnX, spawnZ, spawnYaw);
  const muzzles = createPool(POOL_SIZES.muzzles, makeFx);
  const explosions = createPool(POOL_SIZES.explosions, makeFx);
  const smoke = createPool(POOL_SIZES.smoke, makeFx);
  const dust = createPool(POOL_SIZES.dust, makeFx);
  const debris = createPool(POOL_SIZES.debris, makeFx);
  return {
    sessionId: setup.sessionId,
    mode,
    cfg,
    world: createPhysicsWorld(boxes, bounds),
    player,
    input: { steer: 0, throttle: 0, gas: false, brake: false, nitro: false, fire: false, missileSeq: 0, paused: false },
    prevNitroHeld: false,
    prevMissileSeq: 0,
    lastDamageTime: -10,
    enemies,
    turretCount,
    tracers: createPool(POOL_SIZES.tracers, makeProjectile),
    plasma: createPool(POOL_SIZES.plasma, makeProjectile),
    missiles: createPool(POOL_SIZES.missiles, makeProjectile),
    muzzles,
    explosions,
    smoke,
    dust,
    debris,
    pickups: createPool(POOL_SIZES.pickups, makePickup),
    fxPools: [muzzles, explosions, smoke, dust, debris],
    pickupToggle: 0,
    blastQueue: new Array(BLAST_STRIDE * BLAST_CAPACITY).fill(0),
    blastCount: 0,
    barrels,
    barriers,
    race,
    fort,
    raceLevel: setup.race,
    fortLevel: setup.fort,
    droneWaypoints,
    gateBoxIndex,
    trackIndex: 0,
    boostCooldowns,
    time: 0,
    result: 'none',
    resultTimer: 0,
    resultSent: false,
    events: [],
    hudTimer: 0,
    hud: {
      hp: player.hp,
      maxHp: player.maxHp,
      shield: player.shield,
      nitro: player.nitro,
      ammo: player.ammo,
      missileCooldown: 0,
      speedKmh: 0,
      capturePct: 0,
      inZone: false,
      phase: 'breach',
      wave: 0,
      enemiesAlive: fort ? fort.enemiesAlive : 0,
      enemiesTotal: fort ? fort.enemiesTotal : 0,
      lap: 1,
      totalLaps: 3,
      lapTime: 0,
      lastLap: 0,
      bestLap: setup.bestLap,
      missionResult: 'none',
      radar: [],
      playerYaw: spawnYaw,
      damageFlash: 0,
    },
    cam: {
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      look: { x: 0, y: 0, z: 0 },
      fov: 60,
      fovVel: 0,
      trauma: 0,
      initialized: false,
      eye: [0, 5, -10],
      center: [0, 0, 0],
      up: [0, 1, 0],
    },
    scratch: { x: 0, y: 0, z: 0 },
    scratch2: { x: 0, y: 0, z: 0 },
    dustTimer: 0,
    trailTimer: 0,
    screechCooldown: 0,
    lastCaptureTick: 0,
    wasDrifting: false,
  };
}

// =============================================================================================
// Helpers
// =============================================================================================

function clamp(v: number, lo: number, hi: number): number {
  'worklet';
  return v < lo ? lo : v > hi ? hi : v;
}

/** Queues a positional audio event: pan/volume computed relative to the player's heading. */
function pushEvent(sim: GameSim, code: number, x: number, z: number, volume: number, value: number): void {
  'worklet';
  const p = sim.player;
  const dx = x - p.pos.x;
  const dz = z - p.pos.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  // right = (-cos yaw, sin yaw)
  const rx = -Math.cos(p.yaw);
  const rz = Math.sin(p.yaw);
  const pan = dist > 0.5 ? clamp((dx * rx + dz * rz) / (dist + 4), -1, 1) : 0;
  const vol = clamp(volume / (1 + dist / 45), 0, 1);
  if (vol < 0.02) return;
  sim.events.push(code, pan, vol, value);
}

function spawnFx(
  pool: Pool<FxParticle>,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  life: number,
  size: number,
): FxParticle {
  'worklet';
  const f = poolAcquire(pool);
  f.pos.x = x;
  f.pos.y = y;
  f.pos.z = z;
  f.vel.x = vx;
  f.vel.y = vy;
  f.vel.z = vz;
  f.life = life;
  f.maxLife = life;
  f.size = size;
  f.spin = (Math.random() - 0.5) * 12;
  f.yaw = Math.random() * Math.PI * 2;
  f.pitch = Math.random() * Math.PI;
  return f;
}

function addTrauma(sim: GameSim, amount: number): void {
  'worklet';
  sim.cam.trauma = Math.min(1, sim.cam.trauma + amount);
}

/** Defers an explosion to the end of the step (see ordering rule in the header). */
function queueExplosion(
  sim: GameSim,
  x: number,
  y: number,
  z: number,
  radius: number,
  damage: number,
  fxScale: number,
  playerDamage: boolean,
): void {
  'worklet';
  if (sim.blastCount >= BLAST_CAPACITY) return;
  const q = sim.blastQueue;
  const o = sim.blastCount * BLAST_STRIDE;
  q[o] = x;
  q[o + 1] = y;
  q[o + 2] = z;
  q[o + 3] = radius;
  q[o + 4] = damage;
  q[o + 5] = fxScale;
  q[o + 6] = playerDamage ? 1 : 0;
  sim.blastCount++;
}

function damagePlayer(sim: GameSim, amount: number): void {
  'worklet';
  const p = sim.player;
  if (!p.alive || sim.result !== 'none' || amount <= 0) return;
  const absorbed = Math.min(p.shield, amount * 0.7);
  p.shield -= absorbed;
  p.hp -= amount - absorbed;
  p.hitFlash = 0.3;
  sim.lastDamageTime = sim.time;
  addTrauma(sim, Math.min(0.45, amount / 45));
  if (p.hp <= 0) {
    p.hp = 0;
    p.alive = false;
    queueExplosion(sim, p.pos.x, 1, p.pos.z, 0.1, 0, 3.2, false);
    sim.result = 'defeat';
    sim.resultTimer = 0;
  }
}

function spawnPickup(sim: GameSim, x: number, z: number): void {
  'worklet';
  const k = poolAcquire(sim.pickups);
  k.type = sim.pickupToggle++ % 2 === 0 ? 'ammo' : 'health';
  k.pos.x = x;
  k.pos.y = 1.1;
  k.pos.z = z;
  k.life = 30;
  k.spin = 0;
}

function damageEnemy(sim: GameSim, e: EnemyEntity, amount: number): void {
  'worklet';
  if (!e.active || e.state === 'DESTROYED') return;
  e.hp -= amount;
  e.hitFlash = 0.1;
  if (e.state === 'PATROL') {
    // Being shot reveals the attacker.
    e.state = 'ALERT';
    e.lostSightTimer = 0.3;
  }
  if (e.hp <= 0) {
    e.hp = 0;
    e.state = 'DESTROYED';
    e.deathTimer = 0;
    e.wantsFire = false;
    if (e.kind === 'drone') {
      e.vel.y = 5;
      spawnPickup(sim, e.pos.x, e.pos.z);
    }
    queueExplosion(sim, e.pos.x, e.pos.y + 1, e.pos.z, 4, 20, e.kind === 'turret' ? 2.6 : 2.0, true);
  }
}

function detonateBarrel(sim: GameSim, b: Barrel): void {
  'worklet';
  if (!b.alive) return;
  b.alive = false;
  b.fuse = -1;
  queueExplosion(sim, b.pos.x, 0.8, b.pos.z, BARREL_RADIUS, BARREL_DAMAGE, 2.4, true);
}

function damageGate(sim: GameSim, amount: number): void {
  'worklet';
  const f = sim.fort;
  if (!f || !f.gateAlive) return;
  f.gateHp -= amount;
  if (f.gateHp <= 0) {
    f.gateHp = 0;
    f.gateAlive = false;
    sim.world.boxes[sim.gateBoxIndex].alive = false;
    const g = sim.fortLevel!.gate;
    queueExplosion(sim, g.x - 4, 2, g.z, 3, 0, 2.6, false);
    queueExplosion(sim, g.x + 4, 3, g.z, 3, 0, 2.6, false);
    for (let i = 0; i < 10; i++) {
      spawnFx(
        sim.debris,
        g.x + (Math.random() - 0.5) * g.w,
        1 + Math.random() * 4,
        g.z,
        (Math.random() - 0.5) * 14,
        6 + Math.random() * 10,
        6 + Math.random() * 10,
        3,
        1.6,
      );
    }
  }
}

function smashBarrier(sim: GameSim, b: Barrier, vx: number, vz: number): void {
  'worklet';
  if (!b.alive || b.flying) return;
  b.flying = true;
  b.timer = 0;
  b.vel.x = vx * 0.9 + (Math.random() - 0.5) * 4;
  b.vel.z = vz * 0.9 + (Math.random() - 0.5) * 4;
  b.vel.y = 6 + Math.random() * 4;
  b.spin = (Math.random() - 0.5) * 10;
  pushEvent(sim, EV_BARRIER, b.pos.x, b.pos.z, 0.9, 0);
}

/**
 * Explosion: fireball/smoke/debris FX + radial damage & impulse to everything in range
 * (enemies, player, barrels -> chain reaction, the fort gate, race barriers) + camera shake.
 */
function explode(
  sim: GameSim,
  x: number,
  y: number,
  z: number,
  radius: number,
  damage: number,
  fxScale: number,
  playerDamage: boolean,
): void {
  'worklet';
  spawnFx(sim.explosions, x, y, z, 0, 0.5, 0, 0.75, fxScale);
  const smokeCount = 2 + Math.floor(fxScale);
  for (let i = 0; i < smokeCount; i++) {
    spawnFx(
      sim.smoke,
      x + (Math.random() - 0.5) * fxScale,
      y + Math.random(),
      z + (Math.random() - 0.5) * fxScale,
      (Math.random() - 0.5) * 2,
      2 + Math.random() * 2.5,
      (Math.random() - 0.5) * 2,
      2.2 + Math.random(),
      fxScale * 0.75,
    );
  }
  const debrisCount = 3 + Math.floor(fxScale * 2);
  for (let i = 0; i < debrisCount; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 5 + Math.random() * 9;
    spawnFx(sim.debris, x, y + 0.5, z, Math.cos(a) * s, 6 + Math.random() * 9, Math.sin(a) * s, 2.6, 0.6 + Math.random() * 0.8);
  }
  pushEvent(sim, EV_EXPLOSION, x, z, Math.min(1, 0.5 + fxScale * 0.2), 0);

  const p = sim.player;
  const pdx = p.pos.x - x;
  const pdz = p.pos.z - z;
  const pdist = Math.sqrt(pdx * pdx + pdz * pdz);
  addTrauma(sim, clamp(1 - pdist / 70, 0, 1) * 0.35 * fxScale * 0.5);

  if (damage <= 0 || radius <= 0) return;

  if (playerDamage && p.alive) {
    const f = applyExplosionImpulse(p.pos, p.vel, sim.cfg.mass / 1000, x, y, z, radius + 1, 9);
    p.vel.y = 0;
    if (f > 0) damagePlayer(sim, damage * f * 0.5);
  }
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active || e.state === 'DESTROYED') continue;
    const dx = e.pos.x - x;
    const dy = e.pos.y - y;
    const dz = e.pos.z - z;
    const f = explosionFalloff(Math.sqrt(dx * dx + dy * dy + dz * dz), radius + e.radius);
    if (f > 0) damageEnemy(sim, e, damage * (0.35 + 0.65 * f));
  }
  for (let i = 0; i < sim.barrels.length; i++) {
    const b = sim.barrels[i];
    if (!b.alive || b.fuse >= 0) continue;
    const dx = b.pos.x - x;
    const dz = b.pos.z - z;
    if (dx * dx + dz * dz < radius * radius) b.fuse = 0.12 + Math.random() * 0.22; // chain reaction
  }
  const f = sim.fort;
  if (f && f.gateAlive && sim.fortLevel) {
    const g = sim.fortLevel.gate;
    const dx = Math.max(Math.abs(x - g.x) - g.w / 2, 0);
    const dz = Math.max(Math.abs(z - g.z) - g.d / 2, 0);
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < radius) damageGate(sim, damage * (1 - d / radius));
  }
  for (let i = 0; i < sim.barriers.length; i++) {
    const b = sim.barriers[i];
    if (!b.alive || b.flying) continue;
    const dx = b.pos.x - x;
    const dz = b.pos.z - z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < radius) smashBarrier(sim, b, (dx / (d + 0.01)) * 12, (dz / (d + 0.01)) * 12);
  }
}

/** Drains the explosion queue; explosions may enqueue more (chain reactions) and are drained too. */
function flushExplosions(sim: GameSim): void {
  'worklet';
  let guard = 0;
  while (sim.blastCount > 0 && guard++ < BLAST_CAPACITY * 2) {
    sim.blastCount--;
    const q = sim.blastQueue;
    const o = sim.blastCount * BLAST_STRIDE;
    explode(sim, q[o], q[o + 1], q[o + 2], q[o + 3], q[o + 4], q[o + 5], q[o + 6] === 1);
  }
}

// =============================================================================================
// Weapons
// =============================================================================================

/** Picks the best auto-aim target in a forward cone; returns enemy index, -2 for the gate, -1 none. */
function pickTarget(sim: GameSim, ox: number, oy: number, oz: number, fx: number, fz: number, cone: number, range: number): number {
  'worklet';
  let best = -1;
  let bestScore = 1e9;
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active || e.state === 'DESTROYED') continue;
    const tx = e.pos.x - ox;
    const tz = e.pos.z - oz;
    const d = Math.sqrt(tx * tx + tz * tz);
    if (d > range || d < 1) continue;
    const ang = Math.acos(clamp((tx * fx + tz * fz) / d, -1, 1));
    if (ang > cone) continue;
    const ty = e.pos.y + (e.kind === 'turret' ? TURRET_HEAD_Y : 0) - oy;
    const d3 = Math.sqrt(d * d + ty * ty);
    if (raycastStatic(sim.world, ox, oy, oz, tx / d3, ty / d3, tz / d3, d3 - 1) >= 0 && sim.world.hit.kind === 1) {
      continue; // blocked by walls/towers
    }
    const score = ang * 40 + d * 0.15;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

function fireAutocannon(sim: GameSim): void {
  'worklet';
  const p = sim.player;
  const cfg = sim.cfg;
  p.fireCooldown = 1 / CANNON_RATE;
  p.ammo--;
  p.barrelToggle = 1 - p.barrelToggle;
  const m = p.barrelToggle === 0 ? cfg.muzzleLeft : cfg.muzzleRight;
  const cy = Math.cos(p.yaw);
  const sy = Math.sin(p.yaw);
  const ox = p.pos.x + m[0] * cy + m[2] * sy;
  const oy = p.pos.y + m[1];
  const oz = p.pos.z - m[0] * sy + m[2] * cy;
  const fx = sy;
  const fz = cy;

  // Aim assist toward the best enemy in the cone, else straight ahead.
  let dx = fx;
  let dy = -0.01;
  let dz = fz;
  const ti = pickTarget(sim, ox, oy, oz, fx, fz, AUTO_AIM_CONE, CANNON_RANGE);
  if (ti >= 0) {
    const e = sim.enemies[ti];
    dx = e.pos.x - ox;
    dy = e.pos.y + (e.kind === 'turret' ? TURRET_HEAD_Y : 0) - oy;
    dz = e.pos.z - oz;
  }
  dx += (Math.random() - 0.5) * 0.02;
  dy += (Math.random() - 0.5) * 0.012;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  dx /= len;
  dy /= len;
  dz /= len;

  // Hitscan: nearest of static geometry / enemies / barrels / barriers.
  let t = raycastStatic(sim.world, ox, oy, oz, dx, dy, dz, CANNON_RANGE);
  let hitBox = t >= 0 && sim.world.hit.kind === 1 ? sim.world.hit.index : -1;
  if (t < 0) t = CANNON_RANGE;
  let hitEnemy = -1;
  let hitBarrel = -1;
  let hitBarrier = -1;
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active || e.state === 'DESTROYED') continue;
    const cyE = e.pos.y + (e.kind === 'turret' ? TURRET_HEAD_Y : 0);
    const ts = raySphere(ox, oy, oz, dx, dy, dz, e.pos.x, cyE, e.pos.z, e.radius + 0.3);
    if (ts >= 0 && ts < t) {
      t = ts;
      hitEnemy = i;
      hitBox = -1;
    }
  }
  for (let i = 0; i < sim.barrels.length; i++) {
    const b = sim.barrels[i];
    if (!b.alive) continue;
    const ts = raySphere(ox, oy, oz, dx, dy, dz, b.pos.x, 0.6, b.pos.z, 0.75);
    if (ts >= 0 && ts < t) {
      t = ts;
      hitBarrel = i;
      hitEnemy = -1;
      hitBox = -1;
    }
  }
  for (let i = 0; i < sim.barriers.length; i++) {
    const b = sim.barriers[i];
    if (!b.alive || b.flying) continue;
    const ts = raySphere(ox, oy, oz, dx, dy, dz, b.pos.x, 0.6, b.pos.z, 1.4);
    if (ts >= 0 && ts < t) {
      t = ts;
      hitBarrier = i;
      hitBarrel = -1;
      hitEnemy = -1;
      hitBox = -1;
    }
  }

  const hx = ox + dx * t;
  const hy = oy + dy * t;
  const hz = oz + dz * t;
  if (hitEnemy >= 0) damageEnemy(sim, sim.enemies[hitEnemy], CANNON_DAMAGE);
  else if (hitBarrel >= 0) {
    const b = sim.barrels[hitBarrel];
    b.hp -= CANNON_DAMAGE;
    if (b.hp <= 0) detonateBarrel(sim, b);
  } else if (hitBarrier >= 0) smashBarrier(sim, sim.barriers[hitBarrier], dx * 10, dz * 10);
  else if (hitBox >= 0 && hitBox === sim.gateBoxIndex) damageGate(sim, CANNON_DAMAGE);

  // Visual tracer travelling muzzle -> impact.
  const tr = poolAcquire(sim.tracers);
  tr.kind = 'tracer';
  tr.owner = 'player';
  tr.pos.x = ox;
  tr.pos.y = oy;
  tr.pos.z = oz;
  tr.vel.x = dx * TRACER_SPEED;
  tr.vel.y = dy * TRACER_SPEED;
  tr.vel.z = dz * TRACER_SPEED;
  tr.end.x = hx;
  tr.end.y = hy;
  tr.end.z = hz;
  tr.life = t / TRACER_SPEED;
  tr.yaw = Math.atan2(dx, dz);
  tr.pitch = -Math.asin(clamp(dy, -1, 1));

  const mf = spawnFx(sim.muzzles, ox, oy, oz, p.vel.x, 0, p.vel.z, 0.05, 0.8 + Math.random() * 0.5);
  mf.yaw = p.yaw;
  mf.pitch = 0;
  if (t < CANNON_RANGE) {
    spawnFx(sim.explosions, hx, hy, hz, 0, 0, 0, 0.14, 0.3);
    if (hy < 0.3) spawnFx(sim.dust, hx, 0.2, hz, 0, 1.5, 0, 0.6, 0.5);
  }
  pushEvent(sim, EV_SHOOT, ox, oz, 0.55, 0);
}

function launchMissile(sim: GameSim): void {
  'worklet';
  const p = sim.player;
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const ox = p.pos.x + fx * 1.2;
  const oy = p.pos.y + 1.6;
  const oz = p.pos.z + fz * 1.2;
  const target = pickTarget(sim, ox, oy, oz, fx, fz, 0.7, 150);
  const m = poolAcquire(sim.missiles);
  m.kind = 'missile';
  m.owner = 'player';
  m.pos.x = ox;
  m.pos.y = oy;
  m.pos.z = oz;
  const sp = Math.max(28, p.speed + 18);
  m.vel.x = fx * sp;
  m.vel.y = 3;
  m.vel.z = fz * sp;
  m.life = 4.5;
  m.damage = MISSILE_DAMAGE;
  m.targetIndex = target;
  m.yaw = p.yaw;
  m.pitch = 0;
  p.missileCooldown = MISSILE_COOLDOWN;
  pushEvent(sim, EV_MISSILE, ox, oz, 0.9, 0);
}

function spawnPlasma(sim: GameSim, e: EnemyEntity): void {
  'worklet';
  const pr = poolAcquire(sim.plasma);
  pr.kind = 'plasma';
  pr.owner = 'enemy';
  const ox = e.pos.x + e.fireDir.x * 1.6;
  const oy = e.pos.y + e.muzzleHeight + e.fireDir.y * 1.6;
  const oz = e.pos.z + e.fireDir.z * 1.6;
  pr.pos.x = ox;
  pr.pos.y = oy;
  pr.pos.z = oz;
  pr.vel.x = e.fireDir.x * PLASMA_SPEED;
  pr.vel.y = e.fireDir.y * PLASMA_SPEED;
  pr.vel.z = e.fireDir.z * PLASMA_SPEED;
  pr.life = 2.2;
  pr.damage = e.kind === 'turret' ? PLASMA_DAMAGE_TURRET : PLASMA_DAMAGE_DRONE;
  pr.yaw = Math.atan2(e.fireDir.x, e.fireDir.z);
  pr.pitch = -Math.asin(clamp(e.fireDir.y, -1, 1));
  const mf = spawnFx(sim.muzzles, ox, oy, oz, 0, 0, 0, 0.06, 1.0);
  mf.yaw = pr.yaw;
  pushEvent(sim, EV_SHOOT, ox, oz, 0.35, 1);
}

// =============================================================================================
// Per-step updates
// =============================================================================================

function updateProjectiles(sim: GameSim, dt: number): void {
  'worklet';
  // Player tracers: purely visual.
  const tr = sim.tracers.items;
  for (let i = 0; i < tr.length; i++) {
    const t = tr[i];
    if (!t.active) continue;
    t.life -= dt;
    if (t.life <= 0) {
      poolRelease(sim.tracers, t);
      continue;
    }
    t.pos.x += t.vel.x * dt;
    t.pos.y += t.vel.y * dt;
    t.pos.z += t.vel.z * dt;
  }

  // Enemy plasma: physical projectiles that can hit the player or walls.
  const p = sim.player;
  const pl = sim.plasma.items;
  const hitR = sim.cfg.radius + 0.35;
  for (let i = 0; i < pl.length; i++) {
    const s = pl[i];
    if (!s.active) continue;
    s.life -= dt;
    const step = PLASMA_SPEED * dt;
    const dirx = s.vel.x / PLASMA_SPEED;
    const diry = s.vel.y / PLASMA_SPEED;
    const dirz = s.vel.z / PLASMA_SPEED;
    if (p.alive) {
      const tp = raySphere(s.pos.x, s.pos.y, s.pos.z, dirx, diry, dirz, p.pos.x, p.pos.y + 0.8, p.pos.z, hitR);
      if (tp >= 0 && tp <= step) {
        damagePlayer(sim, s.damage);
        spawnFx(sim.explosions, s.pos.x + dirx * tp, s.pos.y + diry * tp, s.pos.z + dirz * tp, 0, 0, 0, 0.2, 0.6);
        pushEvent(sim, EV_HIT, p.pos.x, p.pos.z, 0.8, 0);
        poolRelease(sim.plasma, s);
        continue;
      }
    }
    const ts = raycastStatic(sim.world, s.pos.x, s.pos.y, s.pos.z, dirx, diry, dirz, step);
    if (ts >= 0 || s.life <= 0) {
      if (ts >= 0) spawnFx(sim.explosions, s.pos.x + dirx * ts, s.pos.y + diry * ts, s.pos.z + dirz * ts, 0, 0, 0, 0.16, 0.45);
      poolRelease(sim.plasma, s);
      continue;
    }
    s.pos.x += s.vel.x * dt;
    s.pos.y += s.vel.y * dt;
    s.pos.z += s.vel.z * dt;
  }

  // Homing missiles.
  const ms = sim.missiles.items;
  sim.trailTimer -= dt;
  const emitTrail = sim.trailTimer <= 0;
  if (emitTrail) sim.trailTimer = 0.035;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (!m.active) continue;
    m.life -= dt;
    let speed = Math.sqrt(m.vel.x * m.vel.x + m.vel.y * m.vel.y + m.vel.z * m.vel.z);
    speed = Math.min(MISSILE_SPEED, speed + 40 * dt);
    let dx = m.vel.x / speed;
    let dy = m.vel.y / speed;
    let dz = m.vel.z / speed;
    if (m.targetIndex >= 0) {
      const e = sim.enemies[m.targetIndex];
      if (e.active && e.state !== 'DESTROYED') {
        let tx = e.pos.x - m.pos.x;
        let ty = e.pos.y + (e.kind === 'turret' ? TURRET_HEAD_Y : 0) - m.pos.y;
        let tz = e.pos.z - m.pos.z;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        const k = Math.min(1, MISSILE_TURN * dt);
        dx += (tx - dx) * k;
        dy += (ty - dy) * k;
        dz += (tz - dz) * k;
        const nl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        dx /= nl;
        dy /= nl;
        dz /= nl;
      } else {
        m.targetIndex = -1;
      }
    } else {
      dy -= 0.15 * dt; // unguided: gentle drop
    }
    m.vel.x = dx * speed;
    m.vel.y = dy * speed;
    m.vel.z = dz * speed;
    const step = speed * dt;
    let detonate = m.life <= 0;
    let hx = m.pos.x + m.vel.x * dt;
    let hy = m.pos.y + m.vel.y * dt;
    let hz = m.pos.z + m.vel.z * dt;
    const ts = raycastStatic(sim.world, m.pos.x, m.pos.y, m.pos.z, dx, dy, dz, step);
    if (ts >= 0) {
      detonate = true;
      hx = m.pos.x + dx * ts;
      hy = m.pos.y + dy * ts;
      hz = m.pos.z + dz * ts;
    }
    if (!detonate) {
      for (let j = 0; j < sim.enemies.length; j++) {
        const e = sim.enemies[j];
        if (!e.active || e.state === 'DESTROYED') continue;
        const ex = e.pos.x - hx;
        const ey = e.pos.y + (e.kind === 'turret' ? TURRET_HEAD_Y : 0) - hy;
        const ez = e.pos.z - hz;
        if (ex * ex + ey * ey + ez * ez < (e.radius + 0.6) * (e.radius + 0.6)) {
          detonate = true;
          break;
        }
      }
    }
    if (!detonate) {
      for (let j = 0; j < sim.barrels.length; j++) {
        const b = sim.barrels[j];
        if (!b.alive) continue;
        const bx = b.pos.x - hx;
        const bz = b.pos.z - hz;
        if (bx * bx + bz * bz < 1.2 && hy < 1.5) {
          detonate = true;
          break;
        }
      }
    }
    if (detonate) {
      explode(sim, hx, Math.max(0.5, hy), hz, MISSILE_RADIUS, m.damage, 2.6, true);
      poolRelease(sim.missiles, m);
      continue;
    }
    m.pos.x = hx;
    m.pos.y = hy;
    m.pos.z = hz;
    m.yaw = Math.atan2(dx, dz);
    m.pitch = -Math.asin(clamp(dy, -1, 1));
    if (emitTrail) spawnFx(sim.smoke, m.pos.x - dx, m.pos.y - dy, m.pos.z - dz, 0, 0.6, 0, 0.7, 0.32);
  }
}

function updateFx(sim: GameSim, dt: number): void {
  'worklet';
  const pools = sim.fxPools;
  for (let k = 0; k < pools.length; k++) {
    const pool = pools[k];
    const items = pool.items;
    for (let i = 0; i < items.length; i++) {
      const f = items[i];
      if (!f.active) continue;
      f.life -= dt;
      if (f.life <= 0) {
        poolRelease(pool, f);
        continue;
      }
      if (pool === sim.debris) {
        integrateBallistic(f.pos, f.vel, dt, 0.1, 0.35);
        f.yaw += f.spin * dt;
        f.pitch += f.spin * 0.7 * dt;
      } else {
        f.pos.x += f.vel.x * dt;
        f.pos.y += f.vel.y * dt;
        f.pos.z += f.vel.z * dt;
        const drag = Math.exp(-1.5 * dt);
        f.vel.x *= drag;
        f.vel.z *= drag;
        f.yaw += f.spin * 0.1 * dt;
      }
    }
  }
}

function updatePickups(sim: GameSim, dt: number): void {
  'worklet';
  const p = sim.player;
  const items = sim.pickups.items;
  for (let i = 0; i < items.length; i++) {
    const k = items[i];
    if (!k.active) continue;
    k.life -= dt;
    k.spin += dt * 2.2;
    if (k.life <= 0) {
      poolRelease(sim.pickups, k);
      continue;
    }
    if (p.alive && inSensorXZ(p.pos.x, p.pos.z, k.pos.x, k.pos.z, 2.8)) {
      if (k.type === 'health') p.hp = Math.min(p.maxHp, p.hp + 45);
      else p.ammo = Math.min(999, p.ammo + 150);
      pushEvent(sim, EV_PICKUP, k.pos.x, k.pos.z, 1, k.type === 'health' ? 0 : 1);
      poolRelease(sim.pickups, k);
    }
  }
}

function updateBarrels(sim: GameSim, dt: number): void {
  'worklet';
  const p = sim.player;
  for (let i = 0; i < sim.barrels.length; i++) {
    const b = sim.barrels[i];
    if (!b.alive) continue;
    if (b.fuse >= 0) {
      b.fuse -= dt;
      if (b.fuse < 0) {
        detonateBarrel(sim, b);
        continue;
      }
    }
    // Ramming a barrel at speed sets it off; otherwise it's a small solid obstacle.
    const dx = p.pos.x - b.pos.x;
    const dz = p.pos.z - b.pos.z;
    const r = sim.cfg.radius + 0.55;
    const d2 = dx * dx + dz * dz;
    if (p.alive && d2 < r * r) {
      if (Math.abs(p.speed) > 14) {
        detonateBarrel(sim, b);
      } else {
        const d = Math.sqrt(d2) || 1;
        p.pos.x = b.pos.x + (dx / d) * r;
        p.pos.z = b.pos.z + (dz / d) * r;
        p.vel.x *= 0.5;
        p.vel.z *= 0.5;
      }
    }
  }
}

function updateRace(sim: GameSim, dt: number): void {
  'worklet';
  const race = sim.race;
  const L = sim.raceLevel;
  if (!race || !L) return;
  const p = sim.player;

  // Nearest centerline sample: local search around the cached index (track is continuous).
  const S = L.samples;
  const n = S.length;
  let best = sim.trackIndex;
  let bestD2 = 1e12;
  for (let k = -14; k <= 14; k++) {
    const idx = (sim.trackIndex + k + n) % n;
    const dx = S[idx].x - p.pos.x;
    const dz = S[idx].z - p.pos.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = idx;
    }
  }
  if (bestD2 > 40 * 40) {
    for (let idx = 0; idx < n; idx++) {
      const dx = S[idx].x - p.pos.x;
      const dz = S[idx].z - p.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = idx;
      }
    }
  }
  sim.trackIndex = best;
  p.onDirt = S[best].dirt || Math.sqrt(bestD2) > L.width / 2 + 1.2;

  if (!race.finished) {
    race.lapTime += dt;
    race.totalTime += dt;
    const cp = L.checkpoints[race.nextCheckpoint];
    if (inSensorXZ(p.pos.x, p.pos.z, cp.x, cp.z, 11)) {
      if (race.nextCheckpoint === 0) {
        race.lastLap = race.lapTime;
        if (race.bestLap <= 0 || race.lapTime < race.bestLap) race.bestLap = race.lapTime;
        pushEvent(sim, EV_LAP, p.pos.x, p.pos.z, 1, race.lapTime);
        race.lapTime = 0;
        race.lap++;
        // Barriers are rebuilt every lap.
        for (let i = 0; i < sim.barriers.length; i++) {
          const b = sim.barriers[i];
          b.alive = true;
          b.flying = false;
          b.pos.x = b.restPos.x;
          b.pos.y = 0;
          b.pos.z = b.restPos.z;
          b.yaw = b.restYaw;
          b.pitch = 0;
        }
        if (race.lap > race.totalLaps) {
          race.lap = race.totalLaps;
          race.finished = true;
          sim.result = 'victory';
          sim.resultTimer = 0;
        }
      } else {
        pushEvent(sim, EV_CHECKPOINT, p.pos.x, p.pos.z, 0.8, race.nextCheckpoint);
      }
      race.nextCheckpoint = (race.nextCheckpoint + 1) % L.checkpoints.length;
    }
  }

  for (let i = 0; i < L.boostPads.length; i++) {
    if (sim.boostCooldowns[i] > 0) sim.boostCooldowns[i] -= dt;
    const bp = L.boostPads[i];
    if (sim.boostCooldowns[i] <= 0 && inSensorXZ(p.pos.x, p.pos.z, bp.x, bp.z, 4.5)) {
      p.boostTimer = 1.4;
      p.nitro = Math.min(1, p.nitro + 0.15);
      sim.boostCooldowns[i] = 1.5;
      addTrauma(sim, 0.15);
      pushEvent(sim, EV_BOOST, p.pos.x, p.pos.z, 1, 0);
    }
  }

  for (let i = 0; i < sim.barriers.length; i++) {
    const b = sim.barriers[i];
    if (!b.alive) continue;
    if (b.flying) {
      integrateBallistic(b.pos, b.vel, dt, 0, 0.3);
      b.yaw += b.spin * dt;
      b.pitch += b.spin * 0.6 * dt;
      b.timer += dt;
      if (b.timer > 3.5) b.alive = false;
      continue;
    }
    const dx = p.pos.x - b.pos.x;
    const dz = p.pos.z - b.pos.z;
    const r = sim.cfg.radius + 1.3;
    const d2 = dx * dx + dz * dz;
    if (d2 < r * r) {
      if (Math.abs(p.speed) > 7) {
        smashBarrier(sim, b, p.vel.x, p.vel.z);
        p.vel.x *= 0.86;
        p.vel.z *= 0.86;
        addTrauma(sim, 0.2);
      } else {
        const d = Math.sqrt(d2) || 1;
        p.pos.x = b.pos.x + (dx / d) * r;
        p.pos.z = b.pos.z + (dz / d) * r;
      }
    }
  }
}

function spawnWave(sim: GameSim): void {
  'worklet';
  const fort = sim.fort!;
  const L = sim.fortLevel!;
  const count = Math.min(2 + fort.wave, 6);
  let spawned = 0;
  for (let i = sim.turretCount; i < sim.enemies.length && spawned < count; i++) {
    const e = sim.enemies[i];
    if (e.active) continue;
    const sp = L.reinforcementSpawns[(fort.wave + spawned) % L.reinforcementSpawns.length];
    resetEnemy(e, 'drone', sp[0] + (Math.random() - 0.5) * 8, sp[1], sp[2] + (Math.random() - 0.5) * 8, true);
    spawned++;
  }
  fort.wave++;
  pushEvent(sim, EV_SIREN, sim.player.pos.x, sim.player.pos.z, 0.8, fort.wave);
}

function updateFort(sim: GameSim, dt: number): void {
  'worklet';
  const fort = sim.fort;
  const L = sim.fortLevel;
  if (!fort || !L) return;
  const p = sim.player;

  let alivePrimary = 0;
  let aliveReinforcements = 0;
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active || e.state === 'DESTROYED') continue;
    if (e.reinforcement) aliveReinforcements++;
    else alivePrimary++;
  }

  if (fort.phase === 'breach') {
    fort.enemiesAlive = alivePrimary;
    if (alivePrimary === 0) {
      fort.phase = 'capture';
      fort.waveTimer = 5;
      pushEvent(sim, EV_SIREN, p.pos.x, p.pos.z, 1, 0);
    }
  } else if (fort.phase === 'capture') {
    fort.enemiesAlive = aliveReinforcements;
    const z = L.captureZone;
    fort.inZone = p.alive && inSensorXZ(p.pos.x, p.pos.z, z.x, z.z, z.radius);
    if (fort.inZone) fort.capturePct = Math.min(100, fort.capturePct + (100 / CAPTURE_SECONDS) * dt);
    else fort.capturePct = Math.max(0, fort.capturePct - CAPTURE_DECAY * dt);
    const tick = Math.floor(fort.capturePct / 5);
    if (fort.inZone && tick > sim.lastCaptureTick) pushEvent(sim, EV_CAPTURE_TICK, p.pos.x, p.pos.z, 0.8, tick * 5);
    sim.lastCaptureTick = tick;

    fort.waveTimer -= dt;
    if (fort.waveTimer <= 0) {
      spawnWave(sim);
      fort.waveTimer = 13;
    }
    if (fort.capturePct >= 100) {
      fort.phase = 'complete';
      sim.result = 'victory';
      sim.resultTimer = 0;
    }
  }
}

function updatePlayer(sim: GameSim, dt: number): void {
  'worklet';
  const p = sim.player;
  const cfg = sim.cfg;
  const input = sim.input;
  const controllable = p.alive && sim.result === 'none';

  if (!controllable) {
    // Coast to a stop (victory lap / wreck).
    p.vel.x *= Math.exp(-1.2 * dt);
    p.vel.z *= Math.exp(-1.2 * dt);
    p.pos.x += p.vel.x * dt;
    p.pos.z += p.vel.z * dt;
    p.nitroActive = false;
    p.drifting = false;
    p.speed = p.vel.x * Math.sin(p.yaw) + p.vel.z * Math.cos(p.yaw);
    return;
  }

  const nitroJustPressed = input.nitro && !sim.prevNitroHeld;
  sim.prevNitroHeld = input.nitro;
  const slip = cfg.kind === 'car' ? stepCar(p, cfg, input, dt) : stepBike(p, cfg, input, dt, nitroJustPressed);

  const impact = Math.max(
    resolveCircleVsBoxes(sim.world, p.pos, p.vel, cfg.radius, 0.25),
    clampToBounds(sim.world, p.pos, p.vel),
  );
  if (impact > 8) {
    damagePlayer(sim, (impact - 8) * 1.6);
    addTrauma(sim, Math.min(0.6, impact / 40));
    pushEvent(sim, EV_HIT, p.pos.x, p.pos.z, Math.min(1, impact / 25), 0);
  }
  p.speed = p.vel.x * Math.sin(p.yaw) + p.vel.z * Math.cos(p.yaw);

  // Tyre smoke / off-road dust.
  sim.dustTimer -= dt;
  const kicking = (p.drifting && slip > 2) || (p.onDirt && Math.abs(p.speed) > 8);
  if (kicking && sim.dustTimer <= 0) {
    sim.dustTimer = 0.05;
    const bx = p.pos.x - Math.sin(p.yaw) * 1.4;
    const bz = p.pos.z - Math.cos(p.yaw) * 1.4;
    spawnFx(sim.dust, bx + (Math.random() - 0.5), 0.3, bz + (Math.random() - 0.5), -p.vel.x * 0.1, 0.8 + Math.random(), -p.vel.z * 0.1, 0.9, p.onDirt ? 1.1 : 0.8);
  }
  if (sim.screechCooldown > 0) sim.screechCooldown -= dt;
  if (p.drifting && !sim.wasDrifting && sim.screechCooldown <= 0) {
    pushEvent(sim, EV_SCREECH, p.pos.x, p.pos.z, 0.8, 0);
    sim.screechCooldown = 0.7;
  }
  sim.wasDrifting = p.drifting;

  // Weapons
  if (p.fireCooldown > 0) p.fireCooldown -= dt;
  if (input.fire && p.fireCooldown <= 0 && p.ammo > 0) fireAutocannon(sim);
  if (p.missileCooldown > 0) p.missileCooldown = Math.max(0, p.missileCooldown - dt);
  if (input.missileSeq !== sim.prevMissileSeq) {
    sim.prevMissileSeq = input.missileSeq;
    if (p.missileCooldown <= 0) launchMissile(sim);
  }

  // Shield regenerates after 4 s without damage.
  if (sim.time - sim.lastDamageTime > 4) p.shield = Math.min(SHIELD_MAX, p.shield + 10 * dt);
  if (p.hitFlash > 0) p.hitFlash -= dt;
}

function updateEnemies(sim: GameSim, dt: number): void {
  'worklet';
  const p = sim.player;
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active) continue;
    if (e.kind === 'turret') updateTurret(e, p, sim.world, dt, sim.time, sim.scratch);
    else {
      updateDrone(e, p, sim.world, sim.droneWaypoints, dt, sim.time, sim.scratch);
      if (e.state === 'DESTROYED' && e.deathTimer > 2.2) {
        explode(sim, e.pos.x, 0.6, e.pos.z, 0, 0, 1.2, false);
        e.active = false;
      }
    }
    if (e.wantsFire && sim.result === 'none') spawnPlasma(sim, e);
  }
}

function simStep(sim: GameSim, dt: number): void {
  'worklet';
  sim.time += dt;
  updatePlayer(sim, dt);
  if (sim.mode === 'fort') {
    updateEnemies(sim, dt);
    updateBarrels(sim, dt);
    updatePickups(sim, dt);
    updateFort(sim, dt);
  } else {
    updateRace(sim, dt);
  }
  updateProjectiles(sim, dt);
  flushExplosions(sim);
  updateFx(sim, dt);
  if (sim.result !== 'none') sim.resultTimer += dt;
}

// =============================================================================================
// Camera rig (per rendered frame)
// =============================================================================================

function updateCamera(sim: GameSim, frameDt: number): void {
  'worklet';
  const dt = Math.min(frameDt, 1 / 20);
  const c = sim.cam;
  const p = sim.player;
  const cfg = sim.cfg;
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const speedK = clamp(Math.abs(p.speed) / cfg.maxSpeed, 0, 1.3);
  const dist = cfg.cameraDistance + speedK * 1.8;
  const height = cfg.cameraHeight + speedK * 0.35;
  const tx = p.pos.x - fx * dist;
  const ty = p.pos.y + height;
  const tz = p.pos.z - fz * dist;
  const lx = p.pos.x + fx * 5;
  const ly = p.pos.y + 1.1;
  const lz = p.pos.z + fz * 5;

  if (!c.initialized) {
    c.pos.x = tx;
    c.pos.y = ty;
    c.pos.z = tz;
    c.look.x = lx;
    c.look.y = ly;
    c.look.z = lz;
    c.initialized = true;
  }
  // Spring-damper chase (slightly under-damped for a weighty, cinematic follow).
  const k = 38;
  const damp = 2 * Math.sqrt(k) * 0.88;
  c.vel.x += (k * (tx - c.pos.x) - damp * c.vel.x) * dt;
  c.vel.y += (k * (ty - c.pos.y) - damp * c.vel.y) * dt;
  c.vel.z += (k * (tz - c.pos.z) - damp * c.vel.z) * dt;
  c.pos.x += c.vel.x * dt;
  c.pos.y += c.vel.y * dt;
  c.pos.z += c.vel.z * dt;
  const lk = 1 - Math.exp(-14 * dt);
  c.look.x += (lx - c.look.x) * lk;
  c.look.y += (ly - c.look.y) * lk;
  c.look.z += (lz - c.look.z) * lk;

  // Speed-based FOV: 60 deg idle -> up to 78 deg on nitro / boost.
  const boosting = p.nitroActive || p.boostTimer > 0;
  const fovTarget = Math.min(78, 60 + speedK * 8 + (boosting ? 10 : 0));
  c.fovVel += (30 * (fovTarget - c.fov) - 2 * Math.sqrt(30) * c.fovVel) * dt;
  c.fov += c.fovVel * dt;

  // Keep the camera out of walls: pull it in along the look->eye ray.
  let ex = c.pos.x;
  let ey = Math.max(0.6, c.pos.y);
  let ez = c.pos.z;
  const ax = p.pos.x;
  const ay = p.pos.y + 1.5;
  const az = p.pos.z;
  const vx = ex - ax;
  const vy = ey - ay;
  const vz = ez - az;
  const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (vl > 0.1) {
    const th = raycastStatic(sim.world, ax, ay, az, vx / vl, vy / vl, vz / vl, vl);
    if (th >= 0 && sim.world.hit.kind === 1) {
      const t2 = Math.max(0.8, th - 0.6);
      ex = ax + (vx / vl) * t2;
      ey = ay + (vy / vl) * t2;
      ez = az + (vz / vl) * t2;
    }
  }

  // Trauma-based shake (explosions, impacts, nitro rumble).
  c.trauma = Math.max(0, c.trauma - 1.4 * dt);
  const rumble = boosting ? 0.06 : 0;
  const shake = c.trauma * c.trauma + rumble;
  const t = sim.time;
  const sx = shake * 0.7 * Math.sin(t * 37.3);
  const sy = shake * 0.5 * Math.sin(t * 29.1 + 1.3);
  const sz = shake * 0.7 * Math.sin(t * 41.9 + 2.1);

  c.eye[0] = ex + sx;
  c.eye[1] = ey + sy;
  c.eye[2] = ez + sz;
  c.center[0] = c.look.x + sx * 0.5;
  c.center[1] = c.look.y + sy * 0.5;
  c.center[2] = c.look.z + sz * 0.5;
}

// =============================================================================================
// HUD snapshot
// =============================================================================================

function buildHud(sim: GameSim): void {
  'worklet';
  const h = sim.hud;
  const p = sim.player;
  h.hp = p.hp;
  h.maxHp = p.maxHp;
  h.shield = p.shield;
  h.nitro = p.nitro;
  h.ammo = p.ammo;
  h.missileCooldown = p.missileCooldown;
  // The arena runs at SPEED_SCALE of real speed; show the real-world equivalent.
  h.speedKmh = (Math.abs(p.speed) * 3.6) / SPEED_SCALE;
  h.playerYaw = p.yaw;
  h.damageFlash = p.hitFlash > 0 ? p.hitFlash : 0;
  h.missionResult = sim.result !== 'none' && sim.resultTimer > 1.6 ? sim.result : 'none';
  if (sim.fort) {
    h.capturePct = sim.fort.capturePct;
    h.inZone = sim.fort.inZone;
    h.phase = sim.fort.phase;
    h.wave = sim.fort.wave;
    h.enemiesAlive = sim.fort.enemiesAlive;
    h.enemiesTotal = sim.fort.enemiesTotal;
  }
  if (sim.race) {
    h.lap = sim.race.lap;
    h.totalLaps = sim.race.totalLaps;
    h.lapTime = sim.race.lapTime;
    h.lastLap = sim.race.lastLap;
    h.bestLap = sim.race.bestLap;
  }
  // Radar blips within 110 m: [dx, dz, type] (0 enemy, 1 pickup, 2 objective).
  const r: number[] = [];
  const R2 = 110 * 110;
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.active || e.state === 'DESTROYED') continue;
    const dx = e.pos.x - p.pos.x;
    const dz = e.pos.z - p.pos.z;
    if (dx * dx + dz * dz < R2) r.push(dx, dz, 0);
  }
  const pk = sim.pickups.items;
  for (let i = 0; i < pk.length; i++) {
    if (!pk[i].active) continue;
    const dx = pk[i].pos.x - p.pos.x;
    const dz = pk[i].pos.z - p.pos.z;
    if (dx * dx + dz * dz < R2) r.push(dx, dz, 1);
  }
  if (sim.fortLevel) {
    const z = sim.fortLevel.captureZone;
    r.push(z.x - p.pos.x, z.z - p.pos.z, 2);
  } else if (sim.raceLevel && sim.race) {
    const cp = sim.raceLevel.checkpoints[sim.race.nextCheckpoint];
    r.push(cp.x - p.pos.x, cp.z - p.pos.z, 2);
  }
  h.radar = r;
}

// =============================================================================================
// Frame entry point
// =============================================================================================

/**
 * Advances the simulation by one rendered frame. Returns true when a HUD snapshot is due.
 */
export function stepGame(sim: GameSim, frameDt: number): boolean {
  'worklet';
  if (!sim.input.paused) {
    const steps = consumeFixedSteps(sim.world, frameDt);
    for (let i = 0; i < steps; i++) simStep(sim, FIXED_DT);
  }
  updateCamera(sim, sim.input.paused ? 0 : frameDt);
  sim.hudTimer -= frameDt;
  if (sim.hudTimer <= 0) {
    sim.hudTimer = 0.1;
    buildHud(sim);
    return true;
  }
  return false;
}

export function copyInput(dst: ControlInput, src: ControlInput): void {
  'worklet';
  dst.steer = src.steer;
  dst.throttle = src.throttle;
  dst.gas = src.gas;
  dst.brake = src.brake;
  dst.nitro = src.nitro;
  dst.fire = src.fire;
  dst.missileSeq = src.missileSeq;
  dst.paused = src.paused;
}
