/**
 * Level layout — the single source of truth for both the procedural asset generator
 * (`scripts/generateAssets.mjs`, run by Node with native TS type stripping) and the runtime
 * physics/AI. Keep this file free of runtime imports and non-erasable TS syntax.
 */
import type { Vector3Tuple } from '../types/game.ts';

export interface BoxDef {
  /** center x, z */
  x: number;
  z: number;
  /** full size */
  w: number;
  d: number;
  h: number;
}

export interface TrackSample {
  x: number;
  z: number;
  /** unit tangent */
  tx: number;
  tz: number;
  /** signed curvature (+ = turning left) */
  curve: number;
  dirt: boolean;
}

export interface RaceLevel {
  samples: TrackSample[];
  width: number;
  checkpoints: { x: number; z: number; yaw: number; sample: number }[];
  boostPads: { x: number; z: number; yaw: number }[];
  barriers: { x: number; z: number; yaw: number }[];
  spawn: { x: number; z: number; yaw: number };
  bounds: number;
}

export interface FortLevel {
  walls: BoxDef[];
  gate: BoxDef;
  towers: BoxDef[];
  bunkers: BoxDef[];
  turrets: Vector3Tuple[];
  drones: Vector3Tuple[];
  droneWaypoints: Vector3Tuple[];
  reinforcementSpawns: Vector3Tuple[];
  barrels: Vector3Tuple[];
  captureZone: { x: number; z: number; radius: number };
  spawn: { x: number; z: number; yaw: number };
  bounds: number;
}

// ---------------------------------------------------------------------------------------------
// Race circuit: closed Catmull-Rom spline through hand-placed control points.
// ---------------------------------------------------------------------------------------------

const TRACK_CONTROL_POINTS: [number, number][] = [
  [0, -80],
  [60, -82],
  [98, -55],
  [104, 0],
  [82, 46],
  [40, 58],
  [18, 92],
  [-32, 100],
  [-78, 72],
  [-98, 20],
  [-84, -36],
  [-50, -72],
];
/** Control-point segments [from, to) that are off-road dirt. */
const DIRT_SEGMENTS = [6, 7, 8];
const SAMPLES_PER_SEGMENT = 24;
export const TRACK_WIDTH = 16;

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

export function buildRaceLevel(): RaceLevel {
  const cps = TRACK_CONTROL_POINTS;
  const n = cps.length;
  const raw: { x: number; z: number; dirt: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = cps[(i - 1 + n) % n];
    const p1 = cps[i];
    const p2 = cps[(i + 1) % n];
    const p3 = cps[(i + 2) % n];
    for (let s = 0; s < SAMPLES_PER_SEGMENT; s++) {
      const t = s / SAMPLES_PER_SEGMENT;
      raw.push({
        x: catmullRom(p0[0], p1[0], p2[0], p3[0], t),
        z: catmullRom(p0[1], p1[1], p2[1], p3[1], t),
        dirt: DIRT_SEGMENTS.indexOf(i) >= 0,
      });
    }
  }
  const m = raw.length;
  const samples: TrackSample[] = raw.map((p, i) => {
    const a = raw[(i - 1 + m) % m];
    const b = raw[(i + 1) % m];
    let tx = b.x - a.x;
    let tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    return { x: p.x, z: p.z, tx, tz, curve: 0, dirt: p.dirt };
  });
  for (let i = 0; i < m; i++) {
    const a = samples[(i - 2 + m) % m];
    const b = samples[(i + 2) % m];
    // cross(a.t, b.t).y sign -> left/right turn
    samples[i].curve = a.tz * b.tx - a.tx * b.tz;
  }

  const yawOf = (s: TrackSample) => Math.atan2(s.tx, s.tz);

  const checkpointCount = 6;
  const checkpoints = [];
  for (let c = 0; c < checkpointCount; c++) {
    const idx = Math.floor((c * m) / checkpointCount);
    const s = samples[idx];
    checkpoints.push({ x: s.x, z: s.z, yaw: yawOf(s), sample: idx });
  }

  const boostPads = [Math.floor(m * 0.08), Math.floor(m * 0.42), Math.floor(m * 0.83)].map(idx => {
    const s = samples[idx];
    return { x: s.x, z: s.z, yaw: yawOf(s) };
  });

  // Destructible barriers on the outside of every curve.
  const barriers: { x: number; z: number; yaw: number }[] = [];
  for (let i = 6; i < m; i += 11) {
    const s = samples[i];
    if (Math.abs(s.curve) < 0.04) continue;
    // left normal = (-tz, tx) in XZ; outside of a left turn is the right side.
    const side = s.curve > 0 ? -1 : 1;
    const off = TRACK_WIDTH / 2 + 2.2;
    barriers.push({ x: s.x + -s.tz * off * side, z: s.z + s.tx * off * side, yaw: yawOf(s) });
  }

  const start = samples[0];
  return {
    samples,
    width: TRACK_WIDTH,
    checkpoints,
    boostPads,
    barriers,
    spawn: { x: start.x - start.tx * 8, z: start.z - start.tz * 8, yaw: yawOf(start) },
    bounds: 150,
  };
}

// ---------------------------------------------------------------------------------------------
// Fortress: 80m square perimeter with a destructible south gate, 4 watchtowers, inner bunkers.
// ---------------------------------------------------------------------------------------------

export const FORT_HALF = 40;
export const WALL_THICKNESS = 2.4;
export const WALL_HEIGHT = 7;
export const GATE_HALF_WIDTH = 7;

export function buildFortLevel(): FortLevel {
  const H = FORT_HALF;
  const T = WALL_THICKNESS;
  const WH = WALL_HEIGHT;
  const g = GATE_HALF_WIDTH;
  const sideLen = (H - g) as number;
  const walls: BoxDef[] = [
    // north
    { x: 0, z: H, w: 2 * H + T, d: T, h: WH },
    // east / west
    { x: H, z: 0, w: T, d: 2 * H + T, h: WH },
    { x: -H, z: 0, w: T, d: 2 * H + T, h: WH },
    // south, split around the gate
    { x: -(g + sideLen / 2), z: -H, w: sideLen, d: T, h: WH },
    { x: g + sideLen / 2, z: -H, w: sideLen, d: T, h: WH },
  ];
  const gate: BoxDef = { x: 0, z: -H, w: 2 * g, d: T * 0.8, h: WH - 0.5 };
  const towerSize = 7;
  const towerH = 13;
  const towers: BoxDef[] = [
    [H, H],
    [-H, H],
    [H, -H],
    [-H, -H],
  ].map(([x, z]) => ({ x, z, w: towerSize, d: towerSize, h: towerH }));
  const bunkers: BoxDef[] = [
    { x: -20, z: 16, w: 9, d: 6, h: 3.5 },
    { x: 21, z: 14, w: 7, d: 9, h: 3.5 },
    { x: -14, z: -18, w: 6, d: 4, h: 2.4 },
    { x: 15, z: -20, w: 6, d: 4, h: 2.4 },
  ];
  const turrets: Vector3Tuple[] = [
    // tower tops
    [H, towerH, H],
    [-H, towerH, H],
    [H, towerH, -H],
    [-H, towerH, -H],
    // gate flank (outside) and courtyard
    [-13, 0, -47],
    [13, 0, -47],
    [0, 0, 30],
    [-28, 0, 0],
    [28, 0, 0],
  ];
  const drones: Vector3Tuple[] = [
    [-55, 2.6, -55],
    [55, 2.6, -55],
    [55, 2.6, 55],
    [-55, 2.6, 55],
    [0, 2.6, -60],
    [0, 2.6, 8],
  ];
  const droneWaypoints: Vector3Tuple[] = [
    [-58, 2.6, -58],
    [0, 2.6, -64],
    [58, 2.6, -58],
    [64, 2.6, 0],
    [58, 2.6, 58],
    [0, 2.6, 64],
    [-58, 2.6, 58],
    [-64, 2.6, 0],
  ];
  const reinforcementSpawns: Vector3Tuple[] = [
    [0, 2.6, 75],
    [75, 2.6, 0],
    [-75, 2.6, 0],
    [60, 2.6, -70],
    [-60, 2.6, -70],
  ];
  const barrels: Vector3Tuple[] = [
    [-10, 0, -50],
    [-11.5, 0, -51.2],
    [10.5, 0, -50.5],
    [-4, 0, -30],
    [-2.8, 0, -31.1],
    [-24, 0, 10],
    [-25, 0, 11.4],
    [24, 0, 6],
    [6, 0, 22],
    [7.3, 0, 23],
    [-33, 0, -30],
    [33, 0, -30],
  ];
  return {
    walls,
    gate,
    towers,
    bunkers,
    turrets,
    drones,
    droneWaypoints,
    reinforcementSpawns,
    barrels,
    captureZone: { x: 0, z: 4, radius: 12 },
    spawn: { x: 0, z: -105, yaw: 0 },
    bounds: 140,
  };
}
