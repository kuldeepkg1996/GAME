/**
 * Headless tests for the simulation layer (physics, vehicle dynamics, AI, pools and full mission
 * flows). The engine is plain TypeScript worklets, so it runs under Jest without any native module.
 */
import { createGameSim, stepGame, EV_LAP, EVENT_STRIDE, type GameSim, type SimSetup } from '../src/engine/gameSim';
import { buildFortLevel, buildRaceLevel } from '../src/engine/levelData';
import { createPool, poolAcquire, poolRelease } from '../src/engine/objectPool';
import { createPhysicsWorld, hasLineOfSight, makeBox, raycastStatic, resolveCircleVsBoxes } from '../src/engine/physicsWorld';
import { createEnemy, leadTarget } from '../src/engine/enemyAI';
import { createPlayerState, stepBike, stepCar, VEHICLES } from '../src/engine/vehicleDynamics';
import type { ControlInput, GameMode, VehicleId } from '../src/types/game';

const FRAME = 1 / 60;

function idleInput(): ControlInput {
  return { steer: 0, throttle: 0, gas: false, brake: false, nitro: false, fire: false, missileSeq: 0, paused: false };
}

function makeSim(mode: GameMode, vehicleId: VehicleId = 'interceptor'): GameSim {
  const setup: SimSetup = {
    sessionId: 'test',
    mode,
    cfg: VEHICLES[vehicleId],
    race: mode === 'race' ? buildRaceLevel() : null,
    fort: mode === 'fort' ? buildFortLevel() : null,
    bestLap: 0,
  };
  // Same JSON round-trip the app uses to cross into the worklet runtime.
  return createGameSim(JSON.parse(JSON.stringify(setup)));
}

function run(sim: GameSim, seconds: number, each?: (sim: GameSim) => void) {
  const frames = Math.round(seconds / FRAME);
  for (let i = 0; i < frames; i++) {
    each?.(sim);
    stepGame(sim, FRAME);
  }
}

function aimPlayerAt(sim: GameSim, x: number, z: number) {
  const p = sim.player;
  p.yaw = Math.atan2(x - p.pos.x, z - p.pos.z);
  p.vel.x = 0;
  p.vel.z = 0;
}

function godMode(sim: GameSim) {
  sim.player.hp = sim.player.maxHp;
}

describe('objectPool', () => {
  it('acquires, releases and recycles without growing', () => {
    const pool = createPool(3, slot => ({ slot, active: false }));
    const a = poolAcquire(pool);
    const b = poolAcquire(pool);
    const c = poolAcquire(pool);
    expect(new Set([a.slot, b.slot, c.slot]).size).toBe(3);
    expect(pool.activeCount).toBe(3);
    const d = poolAcquire(pool); // exhausted -> recycles
    expect(pool.items).toHaveLength(3);
    expect(d.active).toBe(true);
    poolRelease(pool, a);
    expect(pool.freeCount).toBe(1);
    expect(poolAcquire(pool).slot).toBe(a.slot);
  });
});

describe('physicsWorld', () => {
  const world = createPhysicsWorld([makeBox(0, 10, 4, 2, 5, -1)], 100);

  it('raycasts static boxes and the ground', () => {
    const t = raycastStatic(world, 0, 1, 0, 0, 0, 1, 50);
    expect(t).toBeCloseTo(9, 3);
    expect(world.hit.kind).toBe(1);
    expect(world.hit.nz).toBe(-1);
    const tg = raycastStatic(world, 0, 2, 0, 0, -1, 0, 50);
    expect(tg).toBeCloseTo(2, 3);
    expect(world.hit.kind).toBe(2);
  });

  it('computes line of sight over and through walls', () => {
    expect(hasLineOfSight(world, 0, 1, 0, 0, 1, 20)).toBe(false);
    expect(hasLineOfSight(world, 0, 8, 0, 0, 8, 20)).toBe(true);
  });

  it('pushes a circle out of a box and reports impact speed', () => {
    const pos = { x: 0, y: 0, z: 8.5 };
    const vel = { x: 0, y: 0, z: 20 };
    const impact = resolveCircleVsBoxes(world, pos, vel, 1.5, 0);
    expect(impact).toBeCloseTo(20, 3);
    expect(pos.z).toBeCloseTo(7.5, 3);
    expect(vel.z).toBeLessThanOrEqual(0);
  });
});

describe('enemyAI lead targeting', () => {
  it('aims where a moving target will be when the shot arrives', () => {
    const target = { x: 30, y: 0, z: 0 };
    const vel = { x: 0, y: 0, z: 15 };
    const out = { x: 0, y: 0, z: 0 };
    const speed = 62;
    leadTarget(0, 0.8, 0, target, vel, speed, out);
    const t = (out.z - target.z) / vel.z;
    const dist = Math.hypot(out.x, out.y - 0.8, out.z);
    expect(t).toBeGreaterThan(0);
    expect(dist / speed).toBeCloseTo(t, 3);
  });
});

describe('vehicleDynamics', () => {
  it('car accelerates under gas and respects top speed (no nitro)', () => {
    const cfg = VEHICLES.interceptor;
    const p = createPlayerState(cfg, 0, 0, 0);
    const input = { ...idleInput(), gas: true };
    for (let i = 0; i < 60 * 20; i++) stepCar(p, cfg, input, FRAME);
    expect(p.speed).toBeGreaterThan(cfg.maxSpeed * 0.85);
    expect(p.speed).toBeLessThanOrEqual(cfg.maxSpeed + 0.5);
    expect(p.pos.z).toBeGreaterThan(100);
  });

  it('handbrake drift lowers grip, slides sideways and builds nitro', () => {
    const cfg = VEHICLES.interceptor;
    const p = createPlayerState(cfg, 0, 0, 0);
    p.nitro = 0.2;
    p.vel.z = 35;
    const drift = { ...idleInput(), gas: true, brake: true, steer: 1 };
    let maxSlip = 0;
    for (let i = 0; i < 60; i++) maxSlip = Math.max(maxSlip, stepCar(p, cfg, drift, FRAME));
    expect(p.drifting).toBe(true);
    expect(p.nitro).toBeGreaterThan(0.2);
    expect(maxSlip).toBeGreaterThan(2);
    // steering right decreases yaw
    expect(p.yaw).toBeLessThan(0);
  });

  it('bike leans into the turn proportional to speed and pops a wheelie on nitro', () => {
    const cfg = VEHICLES.valkyrie;
    const p = createPlayerState(cfg, 0, 0, 0);
    p.vel.z = 30;
    const right = { ...idleInput(), gas: true, steer: 1 };
    for (let i = 0; i < 40; i++) stepBike(p, cfg, right, FRAME, false);
    expect(p.lean).toBeGreaterThan(0.2);
    expect(p.lean).toBeLessThanOrEqual(cfg.maxLean);

    const slow = createPlayerState(cfg, 0, 0, 0);
    slow.vel.z = 10;
    stepBike(slow, cfg, { ...idleInput(), gas: true, nitro: true }, FRAME, true);
    for (let i = 0; i < 10; i++) stepBike(slow, cfg, { ...idleInput(), gas: true, nitro: true }, FRAME, false);
    expect(slow.pitch).toBeGreaterThan(0.1);
  });
});

describe('fort assault mission', () => {
  it('turret AI detects, aims and damages the player', () => {
    const sim = makeSim('fort');
    // Park in front of the left gate-flank turret.
    const t = sim.enemies[4];
    sim.player.pos.x = t.pos.x;
    sim.player.pos.z = t.pos.z - 30;
    const hp0 = sim.player.hp + sim.player.shield;
    let sawAttack = false;
    run(sim, 6, s => {
      if (s.enemies[4].state === 'ATTACK') sawAttack = true;
    });
    expect(sawAttack).toBe(true);
    expect(sim.player.hp + sim.player.shield).toBeLessThan(hp0);
  });

  it('autocannon breaches the main gate', () => {
    const sim = makeSim('fort');
    const gate = sim.fortLevel!.gate;
    // Remove the gate-flank turrets so the test isn't a firefight.
    sim.enemies.forEach(e => (e.active = false));
    sim.player.pos.x = gate.x;
    sim.player.pos.z = gate.z - 25;
    aimPlayerAt(sim, gate.x, gate.z);
    sim.input.fire = true;
    run(sim, 6, godMode);
    expect(sim.fort!.gateAlive).toBe(false);
    expect(sim.world.boxes[sim.gateBoxIndex].alive).toBe(false);
  });

  it('explosive barrels chain-react', () => {
    const sim = makeSim('fort');
    sim.enemies.forEach(e => (e.active = false));
    const [b0, b1] = sim.barrels; // (-10,-50) and (-11.5,-51.2)
    sim.player.pos.x = b0.pos.x;
    sim.player.pos.z = b0.pos.z - 30;
    aimPlayerAt(sim, b0.pos.x, b0.pos.z);
    sim.input.fire = true;
    run(sim, 1.5, godMode);
    sim.input.fire = false;
    run(sim, 1, godMode);
    expect(b0.alive).toBe(false);
    expect(b1.alive).toBe(false);
  });

  it('homing missile destroys a drone, which drops a pickup', () => {
    const sim = makeSim('fort');
    sim.enemies.forEach((e, i) => (e.active = i === sim.turretCount)); // keep first drone only
    const drone = sim.enemies[sim.turretCount];
    sim.player.pos.x = drone.pos.x;
    sim.player.pos.z = drone.pos.z - 35;
    aimPlayerAt(sim, drone.pos.x, drone.pos.z);
    sim.input.missileSeq = 1;
    run(sim, 3, godMode);
    expect(drone.state).toBe('DESTROYED');
    expect(sim.pickups.activeCount).toBeGreaterThan(0);
  });

  it('phase 1 -> phase 2, capture fills to 100% in ~20 s inside the zone, then victory', () => {
    const sim = makeSim('fort');
    sim.enemies.forEach(e => {
      if (e.active) {
        e.state = 'DESTROYED';
        e.hp = 0;
      }
    });
    run(sim, 0.2);
    expect(sim.fort!.phase).toBe('capture');

    // Outside the zone: no progress.
    run(sim, 2, godMode);
    expect(sim.fort!.capturePct).toBe(0);

    const zone = sim.fortLevel!.captureZone;
    sim.player.pos.x = zone.x;
    sim.player.pos.z = zone.z;
    run(sim, 10, s => {
      godMode(s);
      s.player.pos.x = zone.x;
      s.player.pos.z = zone.z;
    });
    expect(sim.fort!.capturePct).toBeGreaterThan(45);
    expect(sim.fort!.capturePct).toBeLessThan(55);

    // Leaving decays progress.
    const before = sim.fort!.capturePct;
    sim.player.pos.z = zone.z + 40;
    run(sim, 2, godMode);
    expect(sim.fort!.capturePct).toBeLessThan(before);

    run(sim, 14, s => {
      godMode(s);
      s.player.pos.x = zone.x;
      s.player.pos.z = zone.z;
    });
    expect(sim.fort!.wave).toBeGreaterThan(0); // reinforcement waves spawned
    expect(sim.fort!.capturePct).toBe(100);
    expect(sim.result).toBe('victory');
  });

  it('player destruction ends the mission in defeat', () => {
    const sim = makeSim('fort');
    sim.player.shield = 0;
    sim.player.hp = 1;
    const t = sim.enemies[4];
    sim.player.pos.x = t.pos.x;
    sim.player.pos.z = t.pos.z - 25;
    run(sim, 8);
    expect(sim.player.alive).toBe(false);
    expect(sim.result).toBe('defeat');
  });
});

describe('circuit race mission', () => {
  it('counts checkpoints in order, completes 3 laps and records lap times', () => {
    const sim = makeSim('race');
    const L = sim.raceLevel!;
    const lapEvents: number[] = [];
    const visit = (cp: { x: number; z: number }) => {
      sim.player.pos.x = cp.x;
      sim.player.pos.z = cp.z;
      run(sim, 2);
      for (let i = 0; i < sim.events.length; i += EVENT_STRIDE) if (sim.events[i] === EV_LAP) lapEvents.push(sim.events[i + 3]);
      sim.events.length = 0;
    };
    // Visiting the finish line out of order must not count a lap.
    visit(L.checkpoints[0]);
    expect(sim.race!.lap).toBe(1);
    for (let lap = 0; lap < 3; lap++) {
      for (let c = 1; c < L.checkpoints.length; c++) visit(L.checkpoints[c]);
      visit(L.checkpoints[0]);
    }
    expect(sim.race!.finished).toBe(true);
    expect(sim.result).toBe('victory');
    expect(lapEvents).toHaveLength(3);
    expect(sim.race!.bestLap).toBeGreaterThan(0);
  });

  it('boost pads trigger a speed surge and barriers smash at speed', () => {
    const sim = makeSim('race');
    const pad = sim.raceLevel!.boostPads[0];
    sim.player.pos.x = pad.x;
    sim.player.pos.z = pad.z;
    run(sim, 0.1);
    expect(sim.player.boostTimer).toBeGreaterThan(0);

    const b = sim.barriers[0];
    sim.player.pos.x = b.pos.x - Math.sin(b.yaw) * 6;
    sim.player.pos.z = b.pos.z - Math.cos(b.yaw) * 6;
    sim.player.yaw = b.yaw;
    sim.player.vel.x = Math.sin(b.yaw) * 30;
    sim.player.vel.z = Math.cos(b.yaw) * 30;
    run(sim, 0.5, s => (s.input.gas = true));
    expect(b.flying).toBe(true);
  });
});

describe('stability', () => {
  it.each(['fort', 'race'] as const)('survives 90 s of random play in %s mode without NaNs', mode => {
    const sim = makeSim(mode, mode === 'fort' ? 'valkyrie' : 'interceptor');
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    run(sim, 90, s => {
      godMode(s);
      if (Math.floor(s.time * 2) % 3 === 0) {
        s.input.steer = rnd() * 2 - 1;
        s.input.gas = rnd() > 0.2;
        s.input.brake = rnd() > 0.85;
        s.input.nitro = rnd() > 0.8;
        s.input.fire = rnd() > 0.4;
        if (rnd() > 0.98) s.input.missileSeq++;
      }
      s.events.length = 0;
    });
    const p = sim.player;
    for (const v of [p.pos.x, p.pos.z, p.yaw, p.speed, sim.cam.eye[0], sim.cam.eye[1], sim.cam.eye[2], sim.cam.fov]) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(Math.abs(p.pos.x)).toBeLessThanOrEqual(sim.world.bounds + 0.01);
    expect(sim.cam.fov).toBeGreaterThanOrEqual(55);
    expect(sim.cam.fov).toBeLessThanOrEqual(80);
  });
});

describe('enemy factory', () => {
  it('tower turrets carry their elevation', () => {
    const e = createEnemy(0, 'turret', 40, 13, 40, false);
    expect(e.pos.y).toBe(13);
    expect(e.state).toBe('PATROL');
    const r = createEnemy(1, 'drone', 0, 0, 0, true);
    expect(r.state).toBe('ALERT');
    expect(r.pos.y).toBeCloseTo(2.6);
  });
});

describe('vehicle catalog (real specs)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { CATALOG, SPEED_SCALE, wheelLayout } = require('../src/engine/vehicleCatalog');
  const fs = require('fs');
  const path = require('path');

  const ids: string[] = CATALOG.map((e: { id: string }) => e.id);
  it.each(ids)('%s derives a sane config and reaches its real top speed on the HUD', (id: string) => {
    const cfg = VEHICLES[id as VehicleId];
    const entry = CATALOG.find((e: { id: string }) => e.id === id);
    expect(cfg.maxSpeed).toBeCloseTo((entry.spec.topSpeedKmh / 3.6) * SPEED_SCALE, 5);
    expect(cfg.acceleration).toBeGreaterThan(10);
    expect(cfg.acceleration).toBeLessThan(35);
    expect(cfg.maxHp).toBeGreaterThan(100);
    for (const k of ['speed', 'handling', 'armor', 'firepower'] as const) {
      expect(cfg.stats[k]).toBeGreaterThanOrEqual(1);
      expect(cfg.stats[k]).toBeLessThanOrEqual(10);
    }
    // Drive flat out down a long straight (no walls in race mode) and read the HUD.
    const sim = makeSim('race', id as VehicleId);
    sim.player.pos.x = 0;
    sim.player.pos.z = -140;
    sim.player.yaw = 0;
    sim.world.bounds = 10000;
    let topHud = 0;
    run(sim, 25, s => {
      s.input.gas = true;
      s.player.yaw = 0;
      s.player.onDirt = false;
      s.player.boostTimer = 0;
      if (s.hud.speedKmh > topHud) topHud = s.hud.speedKmh;
    });
    expect(topHud).toBeGreaterThan(entry.spec.topSpeedKmh * 0.9);
    expect(topHud).toBeLessThan(entry.spec.topSpeedKmh * 1.02);
  });

  it('quicker 0-100 cars accelerate harder (Porsche > R8 > AMG > M4)', () => {
    const a = (id: VehicleId) => VEHICLES[id].acceleration;
    expect(a('porsche_911ts')).toBeGreaterThan(a('audi_r8'));
    expect(a('audi_r8')).toBeGreaterThan(a('amg_gt_bs'));
    expect(a('amg_gt_bs')).toBeGreaterThan(a('bmw_m4'));
  });

  it('every vehicle has a generated model with matching wheel/flame nodes', () => {
    for (const e of CATALOG) {
      const file = path.join(__dirname, '../src/assets/models', `${e.visual.model}.glb`);
      expect(fs.existsSync(file)).toBe(true);
      const json = (() => {
        const buf: Buffer = fs.readFileSync(file);
        const len = buf.readUInt32LE(12);
        return JSON.parse(buf.toString('utf8', 20, 20 + len));
      })();
      const names = json.nodes.map((n: { name?: string }) => n.name);
      // Procedural models expose spinning wheel nodes; AI-reconstructed ones carry wheels in the body.
      if (e.visual.mesh !== 'ai') for (const w of wheelLayout(e)) expect(names).toContain(w.name);
      expect(names).toContain('nitro_flame');
      // AI bodies: bounding box along +Z must match the real length within 5% (catches a wrong
      // orientation or scale), and the body must be longer than it is wide.
      if (e.visual.mesh === 'ai') {
        const rootMesh = json.meshes[json.nodes[json.scenes[json.scene ?? 0].nodes[0]].mesh];
        const acc = json.accessors[rootMesh.primitives[0].attributes.POSITION];
        const len = acc.max[2] - acc.min[2];
        const wid = acc.max[0] - acc.min[0];
        expect(Math.abs(len - e.visual.length) / e.visual.length).toBeLessThan(0.05);
        expect(len).toBeGreaterThan(wid);
      }
    }
  });
});

describe('vehicle photos (Wikimedia Commons)', () => {
  const fs = require('fs');
  const path = require('path');
  // credits.ts is plain data + require()s of .jpg files; read it as text to avoid bundling images in Jest.
  const src: string = fs.readFileSync(path.join(__dirname, '../src/assets/photos/credits.ts'), 'utf8');
  const { CATALOG } = require('../src/engine/vehicleCatalog');

  it('every real (non-original) vehicle has a photo with full attribution and a free licence', () => {
    for (const e of CATALOG.filter((x: { original: boolean }) => !x.original)) {
      expect(fs.existsSync(path.join(__dirname, `../src/assets/photos/${e.id}.jpg`))).toBe(true);
      const line = src.split('\n').find(l => l.trim().startsWith(`${e.id}:`));
      expect(line).toBeDefined();
      const credit = JSON.parse(line!.slice(line!.indexOf('credit: ') + 8, line!.lastIndexOf('}') + 0).replace(/\s*}\s*$/, '}'));
      expect(credit.author.length).toBeGreaterThan(1);
      expect(credit.license).toMatch(/^(CC BY|CC0|Public domain)/i);
      expect(credit.license).not.toMatch(/NC|ND/);
      expect(credit.source).toMatch(/^https:\/\/commons\.wikimedia\.org\//);
    }
  });
});
