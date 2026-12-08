/**
 * Vehicle catalog: real-world specifications + visual parameters, shared by the procedural model
 * generator (scripts/generateAssets.mjs, via Node type stripping) and the game. Keep this file free
 * of runtime imports and non-erasable TS syntax.
 *
 * Specs were checked against manufacturer data sheets / press material (Nov 2026), see `source`.
 * Where a manufacturer doesn't publish a figure (bike top speeds / 0-100), the value is marked
 * `estimated: true` and shown as "est." in the garage. Figures vary by market and model year.
 *
 * Trademark note: brand and model names are used descriptively for a personal project. Publishing a
 * game with real makes/models requires licences from the manufacturers (specs themselves are facts).
 * All brand naming lives in this one file so it's easy to rename.
 *
 * Gameplay mapping (deriveConfig):
 *  - The arenas are compact, so simulation speed = real speed x SPEED_SCALE; the HUD converts back and
 *    shows real km/h (a 331 km/h R8 reads 331 km/h at full speed).
 *  - Cars: acceleration from the official 0-100 km/h time (time-compressed x ARCADE_ACCEL).
 *    Bikes: from power-to-weight with a 75 kg rider (no official 0-100 figures).
 *  - Grip / drift from drivetrain (AWD grips, RWD slides), steering response and armour from mass.
 */
import type { VehicleConfig, VehicleId } from '../types/game.ts';

export const SPEED_SCALE = 0.68;
const ARCADE_ACCEL = 2.0;
const RIDER_KG = 75;

export type Drivetrain = 'AWD' | 'RWD' | 'chain';

export interface VehicleSpec {
  brand: string;
  model: string;
  year: string;
  engine: string;
  /** Metric horsepower (PS / CV). */
  powerPs: number;
  powerRpm?: number;
  torqueNm: number;
  torqueRpm?: number;
  /** DIN kerb weight (cars) / wet weight (bikes), kg. */
  weightKg: number;
  weightNote: string;
  topSpeedKmh: number;
  topSpeedNote?: string;
  /** 0-100 km/h in seconds, if published. */
  zeroTo100?: number;
  drivetrain: Drivetrain;
  gearbox: string;
  estimated?: { topSpeed?: boolean; zeroTo100?: boolean };
  source: string;
}

export type CarStyle = 'interceptor' | 'bmw' | 'audi' | 'porsche' | 'amg';
export type BikeStyle = 'valkyrie' | 'bmw' | 'ducati' | 'kawasaki' | 'yamaha';

export interface VehicleVisual {
  /** glb file name (without extension) in src/assets/models. */
  model: string;
  style: CarStyle | BikeStyle;
  /** Overall length / width / height in metres (real dimensions, rounded). */
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  track: number;
  wheelRadius: number;
  paint: [number, number, number];
  accent: [number, number, number];
  /**
   * 'ai': body mesh reconstructed from the vehicle's real photo with TripoSR (assets-src/ai-meshes,
   * see scripts/ai3d/README.md); wheels are part of the body (no spinning wheel nodes).
   * Default 'procedural': built from primitives in scripts/generateAssets.mjs.
   */
  mesh?: 'procedural' | 'ai';
}

export interface CatalogEntry {
  id: VehicleId;
  kind: 'car' | 'bike';
  /** Original FortStrike designs vs licensed-style real vehicles. */
  original: boolean;
  spec: VehicleSpec;
  visual: VehicleVisual;
}

export const CATALOG: CatalogEntry[] = [
  // ---------------------------------------------------------------- originals (fictional specs)
  {
    id: 'interceptor',
    kind: 'car',
    original: true,
    spec: {
      brand: 'FortStrike',
      model: 'Interceptor GT',
      year: 'Original',
      engine: '4.4 L twin-turbo V8 (fictional)',
      powerPs: 640,
      torqueNm: 760,
      weightKg: 1650,
      weightNote: 'armoured',
      topSpeedKmh: 318,
      zeroTo100: 3.3,
      drivetrain: 'AWD',
      gearbox: '8-speed DCT',
      source: 'Original FortStrike design',
    },
    visual: {
      model: 'car',
      style: 'interceptor',
      length: 4.3,
      width: 1.92,
      height: 1.3,
      wheelbase: 2.65,
      track: 1.88,
      wheelRadius: 0.37,
      paint: [0.72, 0.04, 0.03],
      accent: [1, 0.42, 0.08],
    },
  },
  {
    id: 'valkyrie',
    kind: 'bike',
    original: true,
    spec: {
      brand: 'FortStrike',
      model: 'Valkyrie 1000RR',
      year: 'Original',
      engine: '999 cc inline-4 (fictional)',
      powerPs: 215,
      torqueNm: 115,
      weightKg: 195,
      weightNote: 'wet',
      topSpeedKmh: 305,
      drivetrain: 'chain',
      gearbox: '6-speed',
      source: 'Original FortStrike design',
    },
    visual: {
      model: 'bike',
      style: 'valkyrie',
      length: 2.1,
      width: 0.75,
      height: 1.15,
      wheelbase: 1.54,
      track: 0,
      wheelRadius: 0.34,
      paint: [0.03, 0.22, 0.75],
      accent: [0.35, 0.65, 1],
    },
  },
  // ---------------------------------------------------------------- cars
  {
    id: 'bmw_m4',
    kind: 'car',
    original: false,
    spec: {
      brand: 'BMW',
      model: 'M4 Competition Coupé',
      year: 'G82',
      engine: '3.0 L twin-turbo inline-6 (S58)',
      powerPs: 510,
      powerRpm: 6250,
      torqueNm: 650,
      torqueRpm: 2750,
      weightKg: 1725,
      weightNote: 'DIN kerb',
      topSpeedKmh: 250,
      topSpeedNote: 'electronically limited (290 with M Driver’s Package)',
      zeroTo100: 3.9,
      drivetrain: 'RWD',
      gearbox: '8-speed M Steptronic',
      source: 'BMW Group press data / bmw.co.za technical data',
    },
    visual: {
      model: 'bmw_m4',
      mesh: 'ai',
      style: 'bmw',
      length: 4.79,
      width: 1.89,
      height: 1.39,
      wheelbase: 2.86,
      track: 1.62,
      wheelRadius: 0.35,
      paint: [0.04, 0.26, 0.12], // Isle of Man Green
      accent: [0.85, 0.85, 0.88],
    },
  },
  {
    id: 'audi_r8',
    kind: 'car',
    original: false,
    spec: {
      brand: 'Audi',
      model: 'R8 Coupé V10 performance quattro',
      year: '2019–2024',
      engine: '5.2 L naturally aspirated V10',
      powerPs: 620,
      powerRpm: 8000,
      torqueNm: 580,
      torqueRpm: 6600,
      weightKg: 1595,
      weightNote: 'kerb',
      topSpeedKmh: 331,
      zeroTo100: 3.1,
      drivetrain: 'AWD',
      gearbox: '7-speed S tronic',
      source: 'Audi MediaCenter technical data (456 kW)',
    },
    visual: {
      model: 'audi_r8',
      mesh: 'ai',
      style: 'audi',
      length: 4.43,
      width: 1.94,
      height: 1.24,
      wheelbase: 2.65,
      track: 1.64,
      wheelRadius: 0.34,
      paint: [0.04, 0.13, 0.55], // Ara Blue
      accent: [0.05, 0.05, 0.06], // carbon side blades
    },
  },
  {
    id: 'porsche_911ts',
    kind: 'car',
    original: false,
    spec: {
      brand: 'Porsche',
      model: '911 Turbo S',
      year: '992.1 (2020–2024)',
      engine: '3.8 L twin-turbo flat-6',
      powerPs: 650,
      torqueNm: 800,
      weightKg: 1640,
      weightNote: 'DIN unladen',
      topSpeedKmh: 330,
      zeroTo100: 2.7,
      drivetrain: 'AWD',
      gearbox: '8-speed PDK',
      source: 'Porsche newsroom / porsche.com technical data',
    },
    visual: {
      model: 'porsche_911ts',
      mesh: 'ai',
      style: 'porsche',
      length: 4.54,
      width: 1.9,
      height: 1.3,
      wheelbase: 2.45,
      track: 1.6,
      wheelRadius: 0.35,
      paint: [0.6, 0.61, 0.63], // GT Silver
      accent: [0.1, 0.1, 0.11],
    },
  },
  {
    id: 'amg_gt_bs',
    kind: 'car',
    original: false,
    spec: {
      brand: 'Mercedes-AMG',
      model: 'GT Black Series',
      year: 'C190 (2020–2021)',
      engine: '4.0 L twin-turbo V8 (flat-plane crank)',
      powerPs: 730,
      powerRpm: 6700,
      torqueNm: 800,
      torqueRpm: 2000,
      weightKg: 1540,
      weightNote: 'DIN kerb',
      topSpeedKmh: 325,
      zeroTo100: 3.2,
      drivetrain: 'RWD',
      gearbox: '7-speed AMG SPEEDSHIFT DCT',
      source: 'Mercedes-AMG press release',
    },
    visual: {
      model: 'amg_gt_bs',
      mesh: 'ai',
      style: 'amg',
      length: 4.55,
      width: 2.0,
      height: 1.29,
      wheelbase: 2.63,
      track: 1.68,
      wheelRadius: 0.35,
      paint: [0.95, 0.38, 0.04], // Magmabeam orange
      accent: [0.04, 0.04, 0.05],
    },
  },
  // ---------------------------------------------------------------- bikes
  {
    id: 'bmw_s1000rr',
    kind: 'bike',
    original: false,
    spec: {
      brand: 'BMW Motorrad',
      model: 'S 1000 RR',
      year: '2023+ (EU spec)',
      engine: '999 cc inline-4, ShiftCam',
      powerPs: 210,
      powerRpm: 13750,
      torqueNm: 113,
      torqueRpm: 11000,
      weightKg: 197,
      weightNote: 'wet',
      topSpeedKmh: 303,
      drivetrain: 'chain',
      gearbox: '6-speed, quickshifter',
      estimated: { zeroTo100: true },
      source: 'BMW Motorrad / mcnews.com.au, ultimatemotorcycling.com',
    },
    visual: {
      model: 'bmw_s1000rr',
      mesh: 'ai',
      style: 'bmw',
      length: 2.07,
      width: 0.85,
      height: 1.15,
      wheelbase: 1.457,
      track: 0,
      wheelRadius: 0.31,
      paint: [0.9, 0.9, 0.92], // M Motorsport white
      accent: [0.05, 0.2, 0.75],
    },
  },
  {
    id: 'ducati_v4s',
    kind: 'bike',
    original: false,
    spec: {
      brand: 'Ducati',
      model: 'Panigale V4 S',
      year: '2025',
      engine: '1,103 cc Desmosedici Stradale V4',
      powerPs: 219, // 216 bhp
      powerRpm: 13500,
      torqueNm: 120.9,
      torqueRpm: 11250,
      weightKg: 187,
      weightNote: 'wet',
      topSpeedKmh: 299,
      drivetrain: 'chain',
      gearbox: '6-speed, quickshifter',
      estimated: { topSpeed: true, zeroTo100: true },
      source: 'Ducati UK / Cycle News 2025 V4 S specs',
    },
    visual: {
      model: 'ducati_v4s',
      mesh: 'ai',
      style: 'ducati',
      length: 2.11,
      width: 0.81,
      height: 1.13,
      wheelbase: 1.485,
      track: 0,
      wheelRadius: 0.31,
      paint: [0.78, 0.03, 0.02], // Ducati red
      accent: [0.08, 0.08, 0.09],
    },
  },
  {
    id: 'kawasaki_h2',
    kind: 'bike',
    original: false,
    spec: {
      brand: 'Kawasaki',
      model: 'Ninja H2',
      year: '2025',
      engine: '998 cc supercharged inline-4',
      powerPs: 231,
      powerRpm: 11500,
      torqueNm: 141.7,
      torqueRpm: 11000,
      weightKg: 238,
      weightNote: 'curb',
      topSpeedKmh: 300,
      topSpeedNote: '243 PS with ram air',
      drivetrain: 'chain',
      gearbox: '6-speed, dog-ring',
      estimated: { topSpeed: true, zeroTo100: true },
      source: 'Kawasaki Australia 2025 Ninja H2 spec sheet',
    },
    visual: {
      model: 'kawasaki_h2',
      mesh: 'ai',
      style: 'kawasaki',
      length: 2.09,
      width: 0.77,
      height: 1.13,
      wheelbase: 1.455,
      track: 0,
      wheelRadius: 0.31,
      paint: [0.12, 0.12, 0.13], // mirror-coated spark black
      accent: [0.35, 0.85, 0.08], // lime trellis frame
    },
  },
  {
    id: 'yamaha_r1',
    kind: 'bike',
    original: false,
    spec: {
      brand: 'Yamaha',
      model: 'YZF-R1',
      year: '2024 (EU spec)',
      engine: '998 cc crossplane inline-4',
      powerPs: 200,
      powerRpm: 13500,
      torqueNm: 113.3,
      torqueRpm: 11500,
      weightKg: 201,
      weightNote: 'wet',
      topSpeedKmh: 299,
      drivetrain: 'chain',
      gearbox: '6-speed, quickshifter',
      estimated: { topSpeed: true, zeroTo100: true },
      source: 'Yamaha Motor Europe 2024 YZF-R1 factsheet',
    },
    visual: {
      model: 'yamaha_r1',
      mesh: 'ai',
      style: 'yamaha',
      length: 2.06,
      width: 0.69,
      height: 1.17,
      wheelbase: 1.405,
      track: 0,
      wheelRadius: 0.31,
      paint: [0.04, 0.12, 0.62], // Icon Blue
      accent: [0.06, 0.06, 0.07],
    },
  },
];

export const CATALOG_BY_ID = Object.fromEntries(CATALOG.map(e => [e.id, e])) as Record<VehicleId, CatalogEntry>;

// ---- Geometry shared with the model generator -----------------------------------------------

/** Wheel node names + rest offsets, matching the nodes the generator writes into each .glb. */
export function wheelLayout(e: CatalogEntry): { name: string; offset: [number, number, number]; steers: boolean }[] {
  const v = e.visual;
  const r = v.wheelRadius;
  const hb = v.wheelbase / 2;
  if (e.kind === 'bike') {
    return [
      { name: 'wheel_f', offset: [0, r, hb], steers: true },
      { name: 'wheel_r', offset: [0, r, -hb], steers: false },
    ];
  }
  const ht = v.track / 2;
  // Front axle slightly ahead of center for front-engined cars, behind for rear/mid-engined.
  const bias = v.style === 'porsche' ? -0.12 : v.style === 'audi' ? -0.05 : 0.05;
  return [
    { name: 'wheel_fl', offset: [-ht, r, hb + bias], steers: true },
    { name: 'wheel_fr', offset: [ht, r, hb + bias], steers: true },
    { name: 'wheel_rl', offset: [-ht, r, -hb + bias], steers: false },
    { name: 'wheel_rr', offset: [ht, r, -hb + bias], steers: false },
  ];
}

/** Where the nitro flame node sits (local space). */
export function flameOffset(e: CatalogEntry): [number, number, number] {
  const v = e.visual;
  if (e.kind === 'bike') return [v.style === 'valkyrie' ? 0.2 : 0.18, 0.62, -v.length / 2 - 0.08];
  return [0, 0.42, -v.length / 2 - 0.05];
}

/** Twin autocannon muzzle positions (local space): roof mount on cars, fairing mount on bikes. */
function muzzles(e: CatalogEntry): { left: [number, number, number]; right: [number, number, number] } {
  const v = e.visual;
  if (e.kind === 'bike') {
    return { left: [0.3, 0.7, v.length / 2 - 0.1], right: [-0.3, 0.7, v.length / 2 - 0.1] };
  }
  const y = v.height + 0.1;
  return { left: [0.16, y, 0.8], right: [-0.16, y, 0.8] };
}

// ---- Specs -> gameplay -----------------------------------------------------------------------

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function deriveConfig(e: CatalogEntry): VehicleConfig {
  const s = e.spec;
  const v = e.visual;
  const isBike = e.kind === 'bike';
  const maxSpeed = (s.topSpeedKmh / 3.6) * SPEED_SCALE;

  let acceleration: number;
  if (!isBike && s.zeroTo100) {
    acceleration = (100 / 3.6 / s.zeroTo100) * ARCADE_ACCEL;
  } else {
    const psPerKg = s.powerPs / (s.weightKg + RIDER_KG);
    acceleration = 26 * Math.sqrt(psPerKg / 0.75);
  }

  const awd = s.drivetrain === 'AWD';
  const grip = isBike ? 7.5 : awd ? 10 : 8.4;
  const driftGrip = isBike ? 4.2 : awd ? 3.0 : 2.3;
  const steerRate = isBike
    ? clamp(2.6 + ((200 - s.weightKg) / 100) * 0.3, 2.3, 2.9)
    : clamp(2.35 - ((s.weightKg - 1500) / 1000) * 0.5, 1.9, 2.5);
  const maxHp = Math.round(isBike ? 100 + s.weightKg * 0.25 : 140 + s.weightKg * 0.06);
  const m = muzzles(e);

  return {
    id: e.id,
    name: `${s.brand === 'FortStrike' ? '' : s.brand + ' '}${s.model}`,
    kind: e.kind,
    maxSpeed,
    acceleration,
    brakeDecel: isBike ? 28 : 32,
    steerRate,
    grip,
    driftGrip,
    nitroAccelMul: isBike ? 1.7 : 1.55,
    nitroTopSpeedBonus: isBike ? 14 : 16,
    nitroDrain: isBike ? 0.34 : 0.28,
    radius: isBike ? 0.95 : clamp(v.width * 0.78, 1.3, 1.6),
    mass: s.weightKg,
    maxHp,
    maxLean: isBike ? 0.78 : 0.06,
    wheelieImpulse: isBike ? clamp(3.4 + (s.torqueNm - 110) * 0.03, 3, 5) : 0,
    cameraDistance: isBike ? 6.4 : 7.6 + (v.length - 4.3) * 0.8,
    cameraHeight: isBike ? 2.6 : 3.0 + (v.height - 1.3) * 0.5,
    muzzleLeft: m.left,
    muzzleRight: m.right,
    wheelRadius: v.wheelRadius,
    topSpeedKmh: s.topSpeedKmh,
    stats: {
      speed: Math.round(clamp((s.topSpeedKmh - 200) / 14, 1, 10)),
      handling: Math.round(clamp(isBike ? 5 + (240 - s.weightKg) / 12 : 4 + (2000 - s.weightKg) / 110 + (awd ? 1.5 : 0), 1, 10)),
      armor: Math.round(clamp((maxHp - 100) / 16, 1, 10)),
      firepower: isBike ? 6 : 7,
    },
  };
}

export const VEHICLE_CONFIGS = Object.fromEntries(CATALOG.map(e => [e.id, deriveConfig(e)])) as Record<VehicleId, VehicleConfig>;
