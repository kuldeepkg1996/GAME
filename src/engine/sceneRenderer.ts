/**
 * Maps simulation state onto Filament entities every rendered frame (worklet, render thread).
 *
 * Each visible entity costs exactly one JSI call (`setEntityTRS`, added by our filament patch),
 * fed from a single reused scratch array. Pooled entities that are inactive are parked far below
 * the map once and then skipped until they become active again.
 */
import type { Entity, TransformManager } from 'react-native-filament';
import type { FxParticle } from '../types/game';
import type { GameSim } from './gameSim';
import type { Pool } from './objectPool';

export interface RenderEntities {
  player: Entity;
  /** Wheel child entities with their rest offsets (local space) and whether they steer. */
  wheels: Entity[];
  wheelOffsets: number[][];
  wheelSteers: boolean[];
  /** Distance from origin to the rear axle (m), wheelie pivot. From the catalog, so it also works
   * for AI-reconstructed models whose wheels are part of the body mesh. */
  rearAxle: number;
  flame: Entity | null;
  flameOffset: number[];
  turretBases: Entity[];
  turretHeads: Entity[];
  drones: Entity[];
  tracers: Entity[];
  plasma: Entity[];
  missiles: Entity[];
  muzzles: Entity[];
  explosions: Entity[];
  smoke: Entity[];
  dust: Entity[];
  debris: Entity[];
  pickupHealth: Entity[];
  pickupAmmo: Entity[];
  barrels: Entity[];
  barriers: Entity[];
  checkpoints: Entity[];
  gate: Entity | null;
  captureZone: Entity | null;
}

/** Tracks which pooled entities are currently shown so hidden ones aren't re-sent every frame. */
export interface RenderCache {
  trs: number[];
  visible: Record<string, boolean[]>;
}

const HIDDEN_Y = -500;
const TINY = 0.0001;
const TRACER_LENGTH = 7;

/**
 * Copies the entity lists captured from the JS thread into plain arrays owned by the worklet
 * runtime, so per-frame access doesn't go through cross-runtime proxy objects. Called once per
 * session / model reload.
 */
export function copyEntitiesToRuntime(src: RenderEntities): RenderEntities {
  'worklet';
  const copy = (list: Entity[]): Entity[] => {
    const out: Entity[] = [];
    for (let i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  };
  const offsets: number[][] = [];
  for (let i = 0; i < src.wheelOffsets.length; i++) {
    const o = src.wheelOffsets[i];
    offsets.push([o[0], o[1], o[2]]);
  }
  const steers: boolean[] = [];
  for (let i = 0; i < src.wheelSteers.length; i++) steers.push(src.wheelSteers[i]);
  return {
    player: src.player,
    wheels: copy(src.wheels),
    wheelOffsets: offsets,
    wheelSteers: steers,
    rearAxle: src.rearAxle,
    flame: src.flame,
    flameOffset: [src.flameOffset[0], src.flameOffset[1], src.flameOffset[2]],
    turretBases: copy(src.turretBases),
    turretHeads: copy(src.turretHeads),
    drones: copy(src.drones),
    tracers: copy(src.tracers),
    plasma: copy(src.plasma),
    missiles: copy(src.missiles),
    muzzles: copy(src.muzzles),
    explosions: copy(src.explosions),
    smoke: copy(src.smoke),
    dust: copy(src.dust),
    debris: copy(src.debris),
    pickupHealth: copy(src.pickupHealth),
    pickupAmmo: copy(src.pickupAmmo),
    barrels: copy(src.barrels),
    barriers: copy(src.barriers),
    checkpoints: copy(src.checkpoints),
    gate: src.gate,
    captureZone: src.captureZone,
  };
}

export function createRenderCache(ents: RenderEntities): RenderCache {
  'worklet';
  const visible: Record<string, boolean[]> = {};
  const keys = [
    'turretBases',
    'turretHeads',
    'drones',
    'tracers',
    'plasma',
    'missiles',
    'muzzles',
    'explosions',
    'smoke',
    'dust',
    'debris',
    'pickupHealth',
    'pickupAmmo',
    'barrels',
    'barriers',
    'checkpoints',
  ];
  for (const k of keys) {
    const list = (ents as unknown as Record<string, Entity[]>)[k];
    // Start "visible" so the first frame parks every unused instance.
    visible[k] = list.map(() => true);
  }
  return { trs: [0, 0, 0, 0, 0, 0, 1, 1, 1], visible };
}

function put(
  tm: TransformManager,
  cache: RenderCache,
  e: Entity,
  px: number,
  py: number,
  pz: number,
  yaw: number,
  pitch: number,
  roll: number,
  sx: number,
  sy: number,
  sz: number,
): void {
  'worklet';
  const t = cache.trs;
  t[0] = px;
  t[1] = py;
  t[2] = pz;
  t[3] = yaw;
  t[4] = pitch;
  t[5] = roll;
  t[6] = sx;
  t[7] = sy;
  t[8] = sz;
  tm.setEntityTRS(e, t);
}

function hide(tm: TransformManager, cache: RenderCache, key: string, list: Entity[], i: number): void {
  'worklet';
  const vis = cache.visible[key];
  if (!vis[i]) return;
  vis[i] = false;
  put(tm, cache, list[i], 0, HIDDEN_Y, 0, 0, 0, 0, TINY, TINY, TINY);
}

function show(cache: RenderCache, key: string, i: number): void {
  'worklet';
  cache.visible[key][i] = true;
}

function renderFxPool(
  tm: TransformManager,
  cache: RenderCache,
  key: string,
  list: Entity[],
  pool: Pool<FxParticle>,
  mode: number,
): void {
  'worklet';
  const items = pool.items;
  const n = Math.min(items.length, list.length);
  for (let i = 0; i < n; i++) {
    const f = items[i];
    if (!f.active) {
      hide(tm, cache, key, list, i);
      continue;
    }
    show(cache, key, i);
    const t = 1 - f.life / f.maxLife; // 0 -> 1 over lifetime
    let s = f.size;
    if (mode === 0) {
      // fireball: fast expand, then collapse
      const grow = 0.35 + 1.65 * (1 - (1 - t) * (1 - t));
      const fade = f.life < 0.18 ? f.life / 0.18 : 1;
      s = f.size * grow * fade;
    } else if (mode === 1) {
      // smoke / dust: slow billow, thin out at end
      const fade = t > 0.75 ? (1 - t) / 0.25 : 1;
      s = f.size * (0.5 + 1.4 * t) * (0.4 + 0.6 * fade);
    } else if (mode === 2) {
      // muzzle flash: flicker
      s = f.size * (0.8 + Math.random() * 0.5);
    }
    put(tm, cache, list[i], f.pos.x, f.pos.y, f.pos.z, f.yaw, mode === 2 ? 0 : f.pitch, mode === 2 ? Math.random() * 6.28 : 0, s, s, s);
  }
}

export function renderSim(sim: GameSim, ents: RenderEntities, cache: RenderCache, tm: TransformManager): void {
  'worklet';
  const p = sim.player;
  const cfg = sim.cfg;
  const isBike = cfg.kind === 'bike';

  // ---- Player vehicle -------------------------------------------------------------------
  // Bike wheelie pivots on the rear contact patch: lift the origin so the rear wheel stays down.
  // Pivot on the rear contact patch: lift by sin(pitch) * (distance to rear axle).
  const lift = isBike ? Math.sin(p.pitch) * ents.rearAxle : 0;
  const wreckRoll = p.alive ? 0 : 0.5;
  put(tm, cache, ents.player, p.pos.x, p.pos.y + lift, p.pos.z, p.yaw, -p.pitch, p.lean + wreckRoll, 1, 1, 1);
  const steerVisual = -sim.input.steer * (isBike ? 0.25 : 0.42);
  for (let i = 0; i < ents.wheels.length; i++) {
    const o = ents.wheelOffsets[i];
    put(tm, cache, ents.wheels[i], o[0], o[1], o[2], ents.wheelSteers[i] ? steerVisual : 0, p.wheelSpin, 0, 1, 1, 1);
  }
  if (ents.flame) {
    const o = ents.flameOffset;
    const on = p.alive && (p.nitroActive || p.boostTimer > 0);
    const fl = on ? 0.8 + Math.random() * 0.55 : TINY;
    put(tm, cache, ents.flame, o[0], o[1], o[2], 0, 0, 0, on ? 1 : TINY, on ? 1 : TINY, fl);
  }

  // ---- Enemies -------------------------------------------------------------------------
  const tc = sim.turretCount;
  for (let i = 0; i < ents.turretBases.length; i++) {
    const e = i < tc ? sim.enemies[i] : null;
    if (!e || !e.active) {
      hide(tm, cache, 'turretBases', ents.turretBases, i);
      hide(tm, cache, 'turretHeads', ents.turretHeads, i);
      continue;
    }
    show(cache, 'turretBases', i);
    show(cache, 'turretHeads', i);
    put(tm, cache, ents.turretBases[i], e.pos.x, e.pos.y, e.pos.z, e.yaw, 0, 0, 1, 1, 1);
    if (e.state === 'DESTROYED') {
      // Slumped, burnt-out head
      put(tm, cache, ents.turretHeads[i], e.pos.x, e.pos.y + 0.95, e.pos.z, e.aimYaw, 0.45, 0.35, 0.95, 0.8, 0.95);
    } else {
      const flash = e.hitFlash > 0 ? 1.08 : 1;
      put(tm, cache, ents.turretHeads[i], e.pos.x, e.pos.y + 1.4, e.pos.z, e.aimYaw, -e.aimPitch * 0.6, 0, flash, flash, flash);
    }
  }
  for (let i = 0; i < ents.drones.length; i++) {
    const e = tc + i < sim.enemies.length ? sim.enemies[tc + i] : null;
    if (!e || !e.active) {
      hide(tm, cache, 'drones', ents.drones, i);
      continue;
    }
    show(cache, 'drones', i);
    const fwd = e.vel.x * Math.sin(e.yaw) + e.vel.z * Math.cos(e.yaw);
    const side = e.vel.x * -Math.cos(e.yaw) + e.vel.z * Math.sin(e.yaw);
    const dead = e.state === 'DESTROYED';
    const flash = e.hitFlash > 0 ? 1.1 : 1;
    put(
      tm,
      cache,
      ents.drones[i],
      e.pos.x,
      e.pos.y,
      e.pos.z,
      e.yaw,
      dead ? 0.6 : fwd * 0.012,
      dead ? e.deathTimer * 4 : side * 0.02,
      flash,
      flash,
      flash,
    );
  }

  // ---- Projectiles ---------------------------------------------------------------------
  const tr = sim.tracers.items;
  for (let i = 0; i < ents.tracers.length; i++) {
    const t = tr[i];
    if (!t || !t.active) {
      hide(tm, cache, 'tracers', ents.tracers, i);
      continue;
    }
    show(cache, 'tracers', i);
    // The streak mesh is centered; push it half a length forward so it starts at the muzzle
    // instead of poking back through the vehicle.
    const vl = Math.sqrt(t.vel.x * t.vel.x + t.vel.y * t.vel.y + t.vel.z * t.vel.z) || 1;
    const h = TRACER_LENGTH / 2;
    put(
      tm,
      cache,
      ents.tracers[i],
      t.pos.x + (t.vel.x / vl) * h,
      t.pos.y + (t.vel.y / vl) * h,
      t.pos.z + (t.vel.z / vl) * h,
      t.yaw,
      t.pitch,
      0,
      1.2,
      1.2,
      TRACER_LENGTH,
    );
  }
  const pl = sim.plasma.items;
  for (let i = 0; i < ents.plasma.length; i++) {
    const s = pl[i];
    if (!s || !s.active) {
      hide(tm, cache, 'plasma', ents.plasma, i);
      continue;
    }
    show(cache, 'plasma', i);
    put(tm, cache, ents.plasma[i], s.pos.x, s.pos.y, s.pos.z, s.yaw, s.pitch, 0, 1, 1, 1.4);
  }
  const ms = sim.missiles.items;
  for (let i = 0; i < ents.missiles.length; i++) {
    const m = ms[i];
    if (!m || !m.active) {
      hide(tm, cache, 'missiles', ents.missiles, i);
      continue;
    }
    show(cache, 'missiles', i);
    put(tm, cache, ents.missiles[i], m.pos.x, m.pos.y, m.pos.z, m.yaw, m.pitch, sim.time * 8, 1, 1, 1);
  }

  // ---- FX ------------------------------------------------------------------------------
  renderFxPool(tm, cache, 'muzzles', ents.muzzles, sim.muzzles, 2);
  renderFxPool(tm, cache, 'explosions', ents.explosions, sim.explosions, 0);
  renderFxPool(tm, cache, 'smoke', ents.smoke, sim.smoke, 1);
  renderFxPool(tm, cache, 'dust', ents.dust, sim.dust, 1);
  renderFxPool(tm, cache, 'debris', ents.debris, sim.debris, 3);

  // ---- Pickups (two meshes share one pool slot; show the matching type) -----------------
  const pk = sim.pickups.items;
  for (let i = 0; i < ents.pickupHealth.length; i++) {
    const k = pk[i];
    const active = !!k && k.active;
    const bob = active ? Math.sin(k.spin * 2) * 0.25 : 0;
    if (active && k.type === 'health') {
      show(cache, 'pickupHealth', i);
      put(tm, cache, ents.pickupHealth[i], k.pos.x, k.pos.y + bob, k.pos.z, k.spin, 0, 0, 1, 1, 1);
    } else hide(tm, cache, 'pickupHealth', ents.pickupHealth, i);
    if (active && k.type === 'ammo') {
      show(cache, 'pickupAmmo', i);
      put(tm, cache, ents.pickupAmmo[i], k.pos.x, k.pos.y + bob, k.pos.z, k.spin, 0, 0, 1, 1, 1);
    } else hide(tm, cache, 'pickupAmmo', ents.pickupAmmo, i);
  }

  // ---- Destructibles -------------------------------------------------------------------
  for (let i = 0; i < ents.barrels.length; i++) {
    const b = i < sim.barrels.length ? sim.barrels[i] : null;
    if (!b || !b.alive) {
      hide(tm, cache, 'barrels', ents.barrels, i);
      continue;
    }
    show(cache, 'barrels', i);
    // Primed barrels shake before they blow.
    const j = b.fuse >= 0 ? (Math.random() - 0.5) * 0.12 : 0;
    put(tm, cache, ents.barrels[i], b.pos.x + j, 0, b.pos.z + j, i * 0.7, 0, 0, 1, 1, 1);
  }
  for (let i = 0; i < ents.barriers.length; i++) {
    const b = i < sim.barriers.length ? sim.barriers[i] : null;
    if (!b || !b.alive) {
      hide(tm, cache, 'barriers', ents.barriers, i);
      continue;
    }
    show(cache, 'barriers', i);
    put(tm, cache, ents.barriers[i], b.pos.x, b.pos.y, b.pos.z, b.yaw + Math.PI / 2, b.pitch, b.flying ? b.pitch * 0.5 : 0, 1, 1, 1);
  }
  if (ents.gate && sim.fortLevel && sim.fort) {
    const g = sim.fortLevel.gate;
    if (sim.fort.gateAlive) put(tm, cache, ents.gate, g.x, 0, g.z, 0, 0, 0, 1, 1, 1);
    else put(tm, cache, ents.gate, 0, HIDDEN_Y, 0, 0, 0, 0, TINY, TINY, TINY);
  }

  // ---- Objectives ----------------------------------------------------------------------
  if (sim.raceLevel && sim.race) {
    const cps = sim.raceLevel.checkpoints;
    const next = sim.race.nextCheckpoint;
    for (let i = 0; i < ents.checkpoints.length; i++) {
      if (i >= cps.length || sim.race.finished) {
        hide(tm, cache, 'checkpoints', ents.checkpoints, i);
        continue;
      }
      show(cache, 'checkpoints', i);
      const cp = cps[i];
      const isNext = i === next;
      const s = isNext ? 1 + Math.sin(sim.time * 6) * 0.04 : 0.55;
      put(tm, cache, ents.checkpoints[i], cp.x, 0, cp.z, cp.yaw, 0, 0, s, isNext ? 1 : 0.55, 1);
    }
  } else {
    for (let i = 0; i < ents.checkpoints.length; i++) hide(tm, cache, 'checkpoints', ents.checkpoints, i);
  }
  if (ents.captureZone && sim.fortLevel && sim.fort) {
    const z = sim.fortLevel.captureZone;
    const active = sim.fort.phase === 'capture';
    const pulse = active ? 1 + Math.sin(sim.time * (sim.fort.inZone ? 9 : 3)) * 0.025 : 0.98;
    put(tm, cache, ents.captureZone, z.x, 0, z.z, sim.time * (active ? 0.4 : 0.1), 0, 0, pulse, active ? 1 : 0.35, pulse);
  }
}
