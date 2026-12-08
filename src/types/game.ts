/**
 * Shared game types.
 *
 * Everything the simulation touches per-frame is a plain mutable object so it can live inside
 * the Filament worklet runtime and be mutated in place (no per-frame allocations).
 */

export type Vector3Tuple = [x: number, y: number, z: number];

/** Mutable vector used by the simulation. Never replaced, only written into. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type GameMode = 'race' | 'fort';
export type VehicleId =
  | 'interceptor'
  | 'valkyrie'
  | 'bmw_m4'
  | 'audi_r8'
  | 'porsche_911ts'
  | 'amg_gt_bs'
  | 'bmw_s1000rr'
  | 'ducati_v4s'
  | 'kawasaki_h2'
  | 'yamaha_r1';
export type MissionResult = 'none' | 'victory' | 'defeat';
export type FortPhase = 'breach' | 'capture' | 'complete';

export interface VehicleConfig {
  id: VehicleId;
  name: string;
  kind: 'car' | 'bike';
  /** m/s */
  maxSpeed: number;
  /** m/s^2 */
  acceleration: number;
  brakeDecel: number;
  /** Steering yaw rate (rad/s) at the reference speed. */
  steerRate: number;
  /** Lateral grip: how fast sideways velocity is killed (1/s). */
  grip: number;
  /** Lateral grip while drifting. */
  driftGrip: number;
  /** Nitro: acceleration multiplier and extra top speed. */
  nitroAccelMul: number;
  nitroTopSpeedBonus: number;
  /** Nitro meter drain (per second, meter is 0..1). */
  nitroDrain: number;
  /** Collision radius in meters. */
  radius: number;
  mass: number;
  maxHp: number;
  /** Bike only: maximum lean (roll) angle in radians. */
  maxLean: number;
  /** Bike only: wheelie pitch impulse on nitro launch. */
  wheelieImpulse: number;
  /** Chase camera offsets. */
  cameraDistance: number;
  cameraHeight: number;
  /** Muzzle offsets (local space, x = right, y = up, z = forward) for the twin autocannon. */
  muzzleLeft: Vector3Tuple;
  muzzleRight: Vector3Tuple;
  /** Tyre radius (m), drives wheel spin. */
  wheelRadius: number;
  /** Real-world top speed, for the HUD/audio (simulation runs scaled, see vehicleCatalog). */
  topSpeedKmh: number;
  /** Display stats 0..10 for the garage. */
  stats: { speed: number; handling: number; armor: number; firepower: number };
}

export type EnemyKind = 'turret' | 'drone';
export type EnemyState = 'PATROL' | 'ALERT' | 'ATTACK' | 'DESTROYED';

export interface EnemyEntity {
  /** Index in its render pool. */
  slot: number;
  kind: EnemyKind;
  active: boolean;
  state: EnemyState;
  hp: number;
  maxHp: number;
  pos: Vec3;
  vel: Vec3;
  /** Body yaw (drones) / base yaw (turrets). */
  yaw: number;
  /** Turret head yaw / drone gun yaw. */
  aimYaw: number;
  aimPitch: number;
  fireCooldown: number;
  /** Seconds the player has been out of sight (for ALERT -> PATROL fallback). */
  lostSightTimer: number;
  /** Patrol waypoint index (drones) or sweep phase (turrets). */
  waypoint: number;
  /** Flank side (+1/-1) for drones in pursuit. */
  flankSide: number;
  radius: number;
  /** Time since this enemy was destroyed (for death animation). */
  deathTimer: number;
  /** true for reinforcement-wave spawns (not counted in phase 1). */
  reinforcement: boolean;
  /** Visual hit flash timer. */
  hitFlash: number;
  /** Set by the AI when it wants the sim to spawn a shot this step (decouples AI from spawning). */
  wantsFire: boolean;
  /** Normalized world direction of the requested shot. */
  fireDir: Vec3;
  /** Elevation of the gun above `pos` (tower turrets sit on 13m towers). */
  muzzleHeight: number;
  /** Drone hover bob phase. */
  bobPhase: number;
}

export type ProjectileOwner = 'player' | 'enemy';
export type ProjectileKind = 'tracer' | 'plasma' | 'missile';

export interface Projectile {
  slot: number;
  active: boolean;
  kind: ProjectileKind;
  owner: ProjectileOwner;
  pos: Vec3;
  vel: Vec3;
  /** Tracers are purely visual: they travel to `end` and die. */
  end: Vec3;
  life: number;
  damage: number;
  /** Missile homing target (enemy index) or -1. */
  targetIndex: number;
  yaw: number;
  pitch: number;
}

export type FxKind = 'muzzle' | 'explosion' | 'smoke' | 'dust' | 'debris';

export interface FxParticle {
  slot: number;
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  life: number;
  maxLife: number;
  size: number;
  spin: number;
  yaw: number;
  pitch: number;
}

export interface Pickup {
  slot: number;
  active: boolean;
  type: 'health' | 'ammo';
  pos: Vec3;
  spin: number;
  /** Seconds until despawn. */
  life: number;
}

export interface Barrel {
  slot: number;
  alive: boolean;
  pos: Vec3;
  hp: number;
  /** Delay before chain-reaction detonation (seconds), -1 when not primed. */
  fuse: number;
}

export interface Barrier {
  slot: number;
  alive: boolean;
  /** Debris flight state after being smashed. */
  flying: boolean;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  spin: number;
  pitch: number;
  timer: number;
  restPos: Vec3;
  restYaw: number;
}

/** Static axis-aligned box collider (XZ footprint + height). */
export interface StaticBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  /** Destructible boxes (fort gate) carry an id; -1 for permanent geometry. */
  destructibleId: number;
  alive: boolean;
}

export interface PlayerState {
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  yawRate: number;
  /** Signed forward speed (m/s). */
  speed: number;
  /** Bike roll / car body roll (rad). */
  lean: number;
  /** Wheelie / body pitch (rad). */
  pitch: number;
  pitchVel: number;
  hp: number;
  maxHp: number;
  shield: number;
  nitro: number;
  nitroActive: boolean;
  drifting: boolean;
  ammo: number;
  missileCooldown: number;
  fireCooldown: number;
  barrelToggle: number;
  wheelSpin: number;
  /** Seconds remaining of boost-pad surge. */
  boostTimer: number;
  onDirt: boolean;
  hitFlash: number;
  alive: boolean;
}

/** Input written by the touch controls (JS thread) and read by the simulation (Filament thread). */
export interface ControlInput {
  /** -1 (left) .. 1 (right) */
  steer: number;
  /** -1 (reverse) .. 1 (forward), from joystick Y. */
  throttle: number;
  gas: boolean;
  brake: boolean;
  nitro: boolean;
  fire: boolean;
  /** Incremented each time the missile button is tapped. */
  missileSeq: number;
  /** Incremented to pause/unpause */
  paused: boolean;
}

export interface RaceState {
  lap: number;
  totalLaps: number;
  nextCheckpoint: number;
  lapTime: number;
  totalTime: number;
  bestLap: number;
  lastLap: number;
  finished: boolean;
}

export interface FortState {
  phase: FortPhase;
  capturePct: number;
  inZone: boolean;
  wave: number;
  waveTimer: number;
  enemiesTotal: number;
  enemiesAlive: number;
  gateAlive: boolean;
  gateHp: number;
}

/** Throttled snapshot pushed from the simulation to the Zustand HUD store (~10 Hz). */
export interface HudSnapshot {
  hp: number;
  maxHp: number;
  shield: number;
  nitro: number;
  ammo: number;
  missileCooldown: number;
  speedKmh: number;
  capturePct: number;
  inZone: boolean;
  phase: FortPhase;
  wave: number;
  enemiesAlive: number;
  enemiesTotal: number;
  lap: number;
  totalLaps: number;
  lapTime: number;
  lastLap: number;
  bestLap: number;
  missionResult: MissionResult;
  /** Radar blips relative to player: flat array [dx, dz, type, ...] with type 0 enemy, 1 pickup, 2 objective. */
  radar: number[];
  playerYaw: number;
  damageFlash: number;
}

/** One-shot events the sim reports to the JS thread (audio, persistence). */
export type GameEventType =
  | 'shoot'
  | 'missile'
  | 'explosion'
  | 'hit'
  | 'pickup'
  | 'captureTick'
  | 'siren'
  | 'screech'
  | 'lap'
  | 'checkpoint'
  | 'boost'
  | 'barrier';

export interface MissionState {
  mode: GameMode;
  vehicleId: VehicleId;
  result: MissionResult;
  elapsed: number;
}
