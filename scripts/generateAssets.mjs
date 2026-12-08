#!/usr/bin/env node
/**
 * Procedural asset pipeline (100% open-source, no external art).
 *
 *  - .glb   glTF 2.0 PBR (metallic/roughness) + KHR_materials_emissive_strength (HDR glow > 1.0)
 *           + KHR_draco_mesh_compression (decoded natively by Filament gltfio / libdracodec)
 *  - .ktx   KTX1 RGBA16F HDR cubemap skybox (desert sunset gradient + sun disc)
 *  - .wav   16-bit PCM synthesized SFX (engine loop, autocannon, missile, explosion, capture tick...)
 *
 * Level geometry (walls, track, gate...) is read from src/engine/levelData.ts so visuals and
 * collision always match. Requires Node >= 22.18 / 23.6 (native TypeScript type stripping).
 *
 *   npm run gen:assets
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsEmissiveStrength, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import {
  buildFortLevel,
  buildRaceLevel,
  FORT_HALF,
  TRACK_WIDTH,
} from '../src/engine/levelData.ts';
import { CATALOG, CATALOG_BY_ID, flameOffset, wheelLayout } from '../src/engine/vehicleCatalog.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = path.join(ROOT, 'src/assets/models');
const ENV = path.join(ROOT, 'src/assets/env');
const AUDIO = path.join(ROOT, 'src/assets/audio');
for (const d of [MODELS, ENV, AUDIO]) fs.mkdirSync(d, { recursive: true });

// Deterministic RNG so regenerated assets are identical.
let seed = 1337;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

// =============================================================================================
// Geometry builder
// =============================================================================================

/** Material presets: [baseColor rgba, metallic, roughness, emissive rgb, emissiveStrength] */
const MAT = {
  carPaint: { c: [0.72, 0.04, 0.03, 1], m: 0.9, r: 0.22 },
  bikePaint: { c: [0.03, 0.22, 0.75, 1], m: 0.85, r: 0.2 },
  carbon: { c: [0.04, 0.04, 0.045, 1], m: 0.6, r: 0.35 },
  glass: { c: [0.02, 0.03, 0.05, 1], m: 0.1, r: 0.04 },
  chrome: { c: [0.95, 0.95, 0.97, 1], m: 1.0, r: 0.08 },
  rubber: { c: [0.03, 0.03, 0.03, 1], m: 0.0, r: 0.92 },
  gunmetal: { c: [0.18, 0.19, 0.21, 1], m: 0.9, r: 0.38 },
  darkMetal: { c: [0.09, 0.09, 0.1, 1], m: 0.85, r: 0.5 },
  olive: { c: [0.24, 0.27, 0.16, 1], m: 0.55, r: 0.55 },
  rider: { c: [0.08, 0.08, 0.09, 1], m: 0.1, r: 0.7 },
  visor: { c: [0.9, 0.5, 0.1, 1], m: 1.0, r: 0.05 },
  sandstone: { c: [0.78, 0.62, 0.42, 1], m: 0.0, r: 0.88 },
  stoneDark: { c: [0.55, 0.43, 0.3, 1], m: 0.0, r: 0.9 },
  concrete: { c: [0.62, 0.6, 0.56, 1], m: 0.0, r: 0.85 },
  courtyard: { c: [0.6, 0.53, 0.44, 1], m: 0.0, r: 0.8 },
  ground: { c: [1, 1, 1, 1], m: 0.0, r: 0.95 }, // vertex coloured
  asphalt: { c: [1, 1, 1, 1], m: 0.0, r: 0.62 }, // vertex coloured
  paintWhite: { c: [0.92, 0.92, 0.9, 1], m: 0.0, r: 0.5 },
  barrelRed: { c: [0.62, 0.06, 0.04, 1], m: 0.55, r: 0.4 },
  barrierRed: { c: [0.8, 0.1, 0.08, 1], m: 0.0, r: 0.55 },
  wood: { c: [0.35, 0.22, 0.12, 1], m: 0.0, r: 0.8 },
  smoke: { c: [0.12, 0.12, 0.12, 1], m: 0.0, r: 1.0 },
  dust: { c: [0.72, 0.6, 0.45, 1], m: 0.0, r: 1.0 },
  // ---- HDR emissive (strength > 1 feeds the bloom pass) ----
  headlight: { c: [1, 1, 1, 1], m: 0, r: 0.2, e: [1, 0.97, 0.88], es: 9 },
  taillight: { c: [0.5, 0, 0, 1], m: 0, r: 0.3, e: [1, 0.05, 0.02], es: 5 },
  turbo: { c: [0.2, 0.05, 0, 1], m: 0.5, r: 0.4, e: [1, 0.42, 0.08], es: 7 },
  nitroFlame: { c: [0.3, 0.5, 1, 1], m: 0, r: 1, e: [0.35, 0.65, 1], es: 22 },
  tracer: { c: [1, 0.8, 0.3, 1], m: 0, r: 1, e: [1, 0.72, 0.22], es: 30 },
  plasma: { c: [1, 0.2, 0.8, 1], m: 0, r: 1, e: [1, 0.12, 0.7], es: 26 },
  muzzle: { c: [1, 0.85, 0.5, 1], m: 0, r: 1, e: [1, 0.78, 0.35], es: 40 },
  fireball: { c: [1, 0.45, 0.1, 1], m: 0, r: 1, e: [1, 0.42, 0.08], es: 16 },
  fireCore: { c: [1, 0.9, 0.6, 1], m: 0, r: 1, e: [1, 0.9, 0.55], es: 30 },
  enemyEye: { c: [0.5, 0, 0, 1], m: 0, r: 0.3, e: [1, 0.06, 0.03], es: 14 },
  checkpoint: { c: [0.1, 0.8, 1, 1], m: 0, r: 0.5, e: [0.1, 0.85, 1], es: 8 },
  boost: { c: [0.1, 0.9, 1, 1], m: 0, r: 0.4, e: [0.15, 0.9, 1], es: 6 },
  capture: { c: [0.1, 1, 0.6, 1], m: 0, r: 0.4, e: [0.15, 1, 0.55], es: 6 },
  captureFloor: { c: [0.05, 0.3, 0.2, 1], m: 0, r: 0.6, e: [0.05, 0.5, 0.3], es: 1.2 },
  health: { c: [0.1, 1, 0.3, 1], m: 0, r: 0.4, e: [0.15, 1, 0.3], es: 7 },
  ammo: { c: [1, 0.8, 0.1, 1], m: 0, r: 0.4, e: [1, 0.75, 0.1], es: 6 },
  hazard: { c: [1, 0.7, 0, 1], m: 0, r: 0.5, e: [1, 0.55, 0], es: 2.5 },
  missileTail: { c: [1, 0.6, 0.2, 1], m: 0, r: 1, e: [1, 0.55, 0.15], es: 24 },
};

class Builder {
  constructor() {
    /** @type {Map<string, {p:number[], n:number[], c:number[]|null, i:number[]}>} */
    this.groups = new Map();
    /** child nodes: name -> Builder */
    this.children = [];
  }
  group(mat, withColor = false) {
    let g = this.groups.get(mat);
    if (!g) {
      g = { p: [], n: [], c: withColor ? [] : null, i: [] };
      this.groups.set(mat, g);
    }
    return g;
  }
  child(name, translation = [0, 0, 0]) {
    const b = new Builder();
    this.children.push({ name, translation, builder: b });
    return b;
  }
  /** Adds a quad/triangle list with explicit transform function. */
  _push(mat, verts, normals, indices, colors) {
    const g = this.group(mat, !!colors);
    const base = g.p.length / 3;
    g.p.push(...verts);
    g.n.push(...normals);
    if (colors && g.c) g.c.push(...colors);
    // Auto-fix winding: make every triangle's geometric normal agree with its vertex normals (CCW front faces).
    for (let t = 0; t < indices.length; t += 3) {
      let [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
      const P = k => [verts[k * 3], verts[k * 3 + 1], verts[k * 3 + 2]];
      const N = k => [normals[k * 3], normals[k * 3 + 1], normals[k * 3 + 2]];
      const pa = P(a), pb = P(b), pc = P(c);
      const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
      const e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const gn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const na = N(a), nb = N(b), nc = N(c);
      const dot = gn[0] * (na[0] + nb[0] + nc[0]) + gn[1] * (na[1] + nb[1] + nc[1]) + gn[2] * (na[2] + nb[2] + nc[2]);
      if (dot < 0) [b, c] = [c, b];
      g.i.push(base + a, base + b, base + c);
    }
  }
  box(mat, [cx, cy, cz], [w, h, d], rot = [0, 0, 0]) {
    const hx = w / 2, hy = h / 2, hz = d / 2;
    const faces = [
      [[1, 0, 0], [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]],
      [[-1, 0, 0], [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]]],
      [[0, 1, 0], [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]]],
      [[0, -1, 0], [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]]],
      [[0, 0, 1], [[hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [-hx, -hy, hz]]],
      [[0, 0, -1], [[-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [hx, -hy, -hz]]],
    ];
    const R = rotMat(rot);
    const v = [], n = [], idx = [];
    faces.forEach(([nn, quad], f) => {
      const rn = mul(R, nn);
      for (const q of quad) {
        const rq = mul(R, q);
        v.push(rq[0] + cx, rq[1] + cy, rq[2] + cz);
        n.push(...rn);
      }
      const b = f * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    this._push(mat, v, n, idx);
  }
  /** Cylinder along an axis ('x' | 'y' | 'z'). r1 = radius at -len/2, r2 at +len/2 (cone support). */
  cylinder(mat, [cx, cy, cz], r1, len, axis = 'y', seg = 20, r2 = r1, rot = [0, 0, 0]) {
    const v = [], n = [], idx = [];
    const R = rotMat(rot);
    // Geometry is authored along +Y, then rotated so +Y maps onto the requested axis.
    const orient = p => {
      let q = p;
      if (axis === 'x') q = [p[1], -p[0], p[2]]; // Rz(-90deg)
      else if (axis === 'z') q = [p[0], -p[2], p[1]]; // Rx(+90deg)
      return mul(R, q);
    };
    const hl = len / 2;
    const slope = (r1 - r2) / len;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nrm = normalize([ca, slope, sa]);
      for (const [y, r] of [[-hl, r1], [hl, r2]]) {
        const p = orient([ca * r, y, sa * r]);
        v.push(p[0] + cx, p[1] + cy, p[2] + cz);
        n.push(...orient(nrm));
      }
    }
    for (let i = 0; i < seg; i++) {
      const b = i * 2;
      idx.push(b, b + 1, b + 3, b, b + 3, b + 2);
    }
    // caps
    for (const [y, r, s] of [[-hl, r1, -1], [hl, r2, 1]]) {
      if (r <= 0.0001) continue;
      const start = v.length / 3;
      const c = orient([0, y, 0]);
      v.push(c[0] + cx, c[1] + cy, c[2] + cz);
      n.push(...orient([0, s, 0]));
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const p = orient([Math.cos(a) * r, y, Math.sin(a) * r]);
        v.push(p[0] + cx, p[1] + cy, p[2] + cz);
        n.push(...orient([0, s, 0]));
      }
      for (let i = 0; i < seg; i++) {
        if (s > 0) idx.push(start, start + i + 2, start + i + 1);
        else idx.push(start, start + i + 1, start + i + 2);
      }
    }
    this._push(mat, v, n, idx);
  }
  sphere(mat, [cx, cy, cz], r, rings = 10, segs = 16, squash = [1, 1, 1], jitter = 0) {
    const v = [], n = [], idx = [];
    for (let y = 0; y <= rings; y++) {
      const th = (y / rings) * Math.PI;
      for (let x = 0; x <= segs; x++) {
        const ph = (x / segs) * Math.PI * 2;
        const nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = Math.sin(th) * Math.sin(ph);
        const j = jitter && x !== segs && y !== 0 && y !== rings ? 1 + (rand() - 0.5) * jitter : 1;
        v.push(cx + nx * r * squash[0] * j, cy + ny * r * squash[1] * j, cz + nz * r * squash[2] * j);
        n.push(nx, ny, nz);
      }
    }
    for (let y = 0; y < rings; y++)
      for (let x = 0; x < segs; x++) {
        const a = y * (segs + 1) + x, b = a + segs + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    this._push(mat, v, n, idx);
  }
  /** Torus in the XY plane (normal +Z) unless flat=true (XZ plane, normal +Y). */
  torus(mat, R, r, seg = 48, tube = 10, flat = false, cy = 0, [ox, oz] = [0, 0]) {
    const v = [], n = [], idx = [];
    for (let i = 0; i <= seg; i++) {
      const u = (i / seg) * Math.PI * 2;
      for (let j = 0; j <= tube; j++) {
        const w = (j / tube) * Math.PI * 2;
        const px = (R + r * Math.cos(w)) * Math.cos(u);
        const py = (R + r * Math.cos(w)) * Math.sin(u);
        const pz = r * Math.sin(w);
        const nx = Math.cos(w) * Math.cos(u), ny = Math.cos(w) * Math.sin(u), nz = Math.sin(w);
        if (flat) {
          v.push(px + ox, pz + cy, py + oz);
          n.push(nx, nz, ny);
        } else {
          v.push(px + ox, py + cy, pz + oz);
          n.push(nx, ny, nz);
        }
      }
    }
    for (let i = 0; i < seg; i++)
      for (let j = 0; j < tube; j++) {
        const a = i * (tube + 1) + j, b = a + tube + 1;
        if (flat) idx.push(a, a + 1, b, b, a + 1, b + 1);
        else idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    this._push(mat, v, n, idx);
  }
  /** Raw triangles with per-vertex colors (used for terrain/track). */
  mesh(mat, verts, normals, indices, colors) {
    this._push(mat, verts, normals, indices, colors);
  }
}

function rotMat([rx, ry, rz]) {
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Ry * Rx * Rz
  const Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  return mm(Ry, mm(Rx, Rz));
}
const mm = (A, B) => A.map((row, i) => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const mul = (M, v) => [0, 1, 2].map(i => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]);
const normalize = v => {
  const l = Math.hypot(...v) || 1;
  return v.map(x => x / l);
};

// =============================================================================================
// glTF writer
// =============================================================================================

let io;
async function getIO() {
  if (!io) {
    io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
    });
  }
  return io;
}

async function writeGlb(name, builder, { compress = true } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const emissiveExt = doc.createExtension(KHRMaterialsEmissiveStrength);
  const scene = doc.createScene(name);
  const materials = new Map();

  const getMaterial = key => {
    if (materials.has(key)) return materials.get(key);
    const def = MAT[key];
    if (!def) throw new Error(`Unknown material ${key}`);
    const m = doc
      .createMaterial(key)
      .setBaseColorFactor(def.c)
      .setMetallicFactor(def.m)
      .setRoughnessFactor(def.r);
    if (def.e) {
      m.setEmissiveFactor(def.e);
      if (def.es && def.es > 1) m.setExtension('KHR_materials_emissive_strength', emissiveExt.createEmissiveStrength().setEmissiveStrength(def.es));
    }
    materials.set(key, m);
    return m;
  };

  const buildMesh = (b, meshName) => {
    if (b.groups.size === 0) return null;
    const mesh = doc.createMesh(meshName);
    for (const [key, g] of b.groups) {
      const prim = doc
        .createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.p)).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.n)).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(g.i)).setBuffer(buffer))
        .setMaterial(getMaterial(key));
      if (g.c) prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(new Float32Array(g.c)).setBuffer(buffer));
      mesh.addPrimitive(prim);
    }
    return mesh;
  };

  const root = doc.createNode(name);
  const rootMesh = buildMesh(builder, name);
  if (rootMesh) root.setMesh(rootMesh);
  for (const ch of builder.children) {
    const node = doc.createNode(ch.name).setTranslation(ch.translation);
    const m = buildMesh(ch.builder, ch.name);
    if (m) node.setMesh(m);
    root.addChild(node);
  }
  scene.addChild(root);
  doc.getRoot().setDefaultScene(scene);

  if (compress) {
    doc.createExtension(KHRDracoMeshCompression).setRequired(true).setEncoderOptions({
      method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER,
      encodeSpeed: 5,
      decodeSpeed: 5,
      quantizationBits: { POSITION: 14, NORMAL: 10, COLOR: 8 },
    });
  }
  const out = path.join(MODELS, `${name}.glb`);
  await (await getIO()).write(out, doc);
  const kb = (fs.statSync(out).size / 1024).toFixed(1);
  let tris = 0;
  const count = b => [...b.groups.values()].reduce((s, g) => s + g.i.length / 3, 0);
  tris += count(builder);
  builder.children.forEach(c => (tris += count(c.builder)));
  console.log(`  model  ${name}.glb  ${kb} KB  ${tris} tris`);
}

// =============================================================================================
// Models
// =============================================================================================

function carModel() {
  const b = new Builder();
  // Chassis: low wide body with wedge nose and rear haunches.
  b.box('carPaint', [0, 0.58, -0.1], [1.92, 0.42, 3.6]);
  b.box('carPaint', [0, 0.5, 1.92], [1.86, 0.3, 0.9], [-0.18, 0, 0]); // nose wedge
  b.box('carPaint', [0.82, 0.78, -0.95], [0.32, 0.22, 1.5]); // rear haunch R
  b.box('carPaint', [-0.82, 0.78, -0.95], [0.32, 0.22, 1.5]);
  b.box('carbon', [0, 0.32, 0.0], [2.0, 0.14, 4.3]); // splitter/skirts
  b.box('carbon', [0, 0.86, 1.05], [1.6, 0.06, 1.2], [-0.12, 0, 0]); // hood vent
  // Cabin + glass
  b.box('glass', [0, 1.0, -0.35], [1.46, 0.42, 1.85]);
  b.box('glass', [0, 0.96, 0.72], [1.4, 0.36, 0.5], [-0.75, 0, 0]); // windscreen
  b.box('carPaint', [0, 1.23, -0.45], [1.36, 0.06, 1.4]); // roof
  // Rear wing
  b.box('carbon', [0, 1.28, -2.0], [1.9, 0.06, 0.42], [0.1, 0, 0]);
  b.box('carbon', [0.6, 1.05, -1.95], [0.06, 0.42, 0.24]);
  b.box('carbon', [-0.6, 1.05, -1.95], [0.06, 0.42, 0.24]);
  // Lights
  b.box('headlight', [0.62, 0.62, 2.22], [0.42, 0.1, 0.12], [0, 0, 0]);
  b.box('headlight', [-0.62, 0.62, 2.22], [0.42, 0.1, 0.12]);
  b.box('taillight', [0, 0.72, -1.93], [1.7, 0.08, 0.08]);
  // Twin-turbo exhausts with glowing cores
  for (const x of [0.32, -0.32]) {
    b.cylinder('chrome', [x, 0.42, -2.0], 0.09, 0.3, 'z', 14);
    b.cylinder('turbo', [x, 0.42, -2.12], 0.065, 0.08, 'z', 14);
  }
  // Roof-mounted twin autocannon
  b.box('gunmetal', [0, 1.34, -0.4], [0.5, 0.16, 0.6]);
  b.cylinder('gunmetal', [0.16, 1.36, 0.25], 0.045, 1.0, 'z', 10);
  b.cylinder('gunmetal', [-0.16, 1.36, 0.25], 0.045, 1.0, 'z', 10);
  // Wheels as named children so the renderer can spin/steer them.
  for (const { name, offset: pos } of wheelLayout(CATALOG_BY_ID.interceptor)) {
    const w = b.child(name, pos);
    w.cylinder('rubber', [0, 0, 0], 0.37, 0.3, 'x', 24);
    w.cylinder('chrome', [Math.sign(pos[0]) * 0.13, 0, 0], 0.24, 0.06, 'x', 12);
    w.box('darkMetal', [Math.sign(pos[0]) * 0.165, 0, 0], [0.02, 0.4, 0.06]);
  }
  // Nitro flame (scaled by renderer)
  const flame = b.child('nitro_flame', flameOffset(CATALOG_BY_ID.interceptor));
  flame.cylinder('nitroFlame', [0.32, 0, -0.35], 0.07, 0.7, 'z', 10, 0.0);
  flame.cylinder('nitroFlame', [-0.32, 0, -0.35], 0.07, 0.7, 'z', 10, 0.0);
  return b;
}

function bikeModel() {
  const b = new Builder();
  b.box('bikePaint', [0, 0.78, 0.35], [0.44, 0.38, 1.05], [0.12, 0, 0]); // tank/fairing
  b.box('bikePaint', [0, 0.95, 0.92], [0.5, 0.42, 0.36], [-0.5, 0, 0]); // nose fairing
  b.box('glass', [0, 1.2, 0.84], [0.36, 0.05, 0.3], [-0.9, 0, 0]); // screen
  b.box('carbon', [0, 0.58, -0.05], [0.34, 0.26, 0.9]); // engine block
  b.box('bikePaint', [0, 0.9, -0.55], [0.32, 0.14, 0.75], [-0.18, 0, 0]); // tail
  b.box('rider', [0, 0.98, -0.25], [0.3, 0.08, 0.55]); // seat
  b.box('darkMetal', [0, 0.62, 0.62], [0.08, 0.62, 0.08], [0.45, 0, 0]); // fork
  b.box('darkMetal', [0, 0.45, -0.5], [0.1, 0.1, 0.7], [-0.2, 0, 0]); // swingarm
  b.cylinder('chrome', [0.2, 0.55, -0.7], 0.07, 0.75, 'z', 12, 0.09, [0.25, 0, 0]); // exhaust
  b.cylinder('turbo', [0.2, 0.64, -1.08], 0.055, 0.05, 'z', 12, 0.055, [0.25, 0, 0]);
  b.box('headlight', [0, 0.98, 1.1], [0.22, 0.1, 0.06], [-0.5, 0, 0]);
  b.box('taillight', [0, 0.98, -0.93], [0.18, 0.06, 0.05]);
  // Rider
  b.box('rider', [0, 1.32, -0.05], [0.42, 0.55, 0.3], [0.7, 0, 0]);
  b.sphere('rider', [0, 1.6, 0.3], 0.17, 8, 12);
  b.box('visor', [0, 1.6, 0.45], [0.22, 0.08, 0.04]);
  b.box('rider', [0.22, 1.18, 0.35], [0.1, 0.1, 0.5], [0.5, 0, 0]); // arms
  b.box('rider', [-0.22, 1.18, 0.35], [0.1, 0.1, 0.5], [0.5, 0, 0]);
  // Fairing-mounted autocannons
  b.cylinder('gunmetal', [0.3, 0.7, 0.55], 0.04, 0.8, 'z', 10);
  b.cylinder('gunmetal', [-0.3, 0.7, 0.55], 0.04, 0.8, 'z', 10);
  for (const { name, offset } of wheelLayout(CATALOG_BY_ID.valkyrie)) {
    const w = b.child(name, offset);
    w.cylinder('rubber', [0, 0, 0], 0.34, 0.18, 'x', 24);
    w.cylinder('chrome', [0, 0, 0], 0.2, 0.2, 'x', 12);
    w.box('darkMetal', [0, 0, 0], [0.21, 0.36, 0.05]);
  }
  const flame = b.child('nitro_flame', flameOffset(CATALOG_BY_ID.valkyrie));
  flame.cylinder('nitroFlame', [0, 0, -0.32], 0.06, 0.65, 'z', 10, 0.0);
  return b;
}

// ---- AI-reconstructed real vehicles (TripoSR meshes from the real photos) ----------------------

MAT.aiBody = { c: [1, 1, 1, 1], m: 0.12, r: 0.42 }; // albedo comes from the photo-derived vertex colours

/** Body = normalized TripoSR mesh (assets-src/ai-meshes/<id>.glb) + FortStrike game kit + nitro node. */
async function aiVehicleModel(e) {
  const src = path.join(ROOT, 'assets-src/ai-meshes', `${e.id}.glb`);
  const doc = await new NodeIO().read(src);
  const b = new Builder();
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const pos = Array.from(prim.getAttribute('POSITION').getArray());
      const nrm = Array.from(prim.getAttribute('NORMAL').getArray());
      const idx = Array.from(prim.getIndices().getArray());
      const colAttr = prim.getAttribute('COLOR_0');
      const raw = colAttr.getArray();
      const scale = raw instanceof Uint8Array ? 255 : raw instanceof Uint16Array ? 65535 : 1;
      const comps = colAttr.getElementSize();
      const col = [];
      for (let i = 0; i < raw.length; i += comps) col.push(raw[i] / scale, raw[i + 1] / scale, raw[i + 2] / scale, 1);
      b.mesh('aiBody', pos, nrm, idx, col);
    }
  const v = e.visual;
  if (e.kind === 'car') {
    // Sit the roof gun on the actual roofline: highest body point near the centreline within the
    // middle third of the car (excludes rear wings / spoilers).
    let roofY = 0;
    let roofZ = 0;
    for (const g of b.groups.values())
      for (let i = 0; i < g.p.length; i += 3) {
        const x = g.p[i], y = g.p[i + 1], z = g.p[i + 2];
        if (Math.abs(x) < 0.3 && Math.abs(z) < v.length / 6 && y > roofY) {
          roofY = y;
          roofZ = z;
        }
      }
    b.box('gunmetal', [0, roofY + 0.04, roofZ - 0.2], [0.46, 0.12, 0.55]);
    for (const sx of [-1, 1]) b.cylinder('gunmetal', [sx * 0.16, roofY + 0.08, roofZ + 0.4], 0.042, 0.95, 'z', 10);
  } else {
    for (const sx of [-1, 1]) b.cylinder('gunmetal', [sx * 0.3, 0.7, v.wheelbase / 2 - 0.3], 0.04, 0.8, 'z', 10);
  }
  const flame = b.child('nitro_flame', flameOffset(e));
  if (e.kind === 'car') for (const sx of [-1, 1]) flame.cylinder('nitroFlame', [sx * 0.45, 0, -0.35], 0.07, 0.7, 'z', 10, 0.0);
  else flame.cylinder('nitroFlame', [0, 0, -0.32], 0.06, 0.65, 'z', 10, 0.0);
  return b;
}

// ---- Real-vehicle builders (dimensions + styling from src/engine/vehicleCatalog.ts) -----------

/** Registers per-vehicle paint/accent PBR materials and returns their keys. */
function vehicleMaterials(e) {
  const paint = `paint_${e.id}`;
  const accent = `accent_${e.id}`;
  const chromeDark = e.visual.style === 'kawasaki';
  MAT[paint] = { c: [...e.visual.paint, 1], m: chromeDark ? 1.0 : 0.85, r: chromeDark ? 0.06 : 0.2 };
  MAT[accent] = { c: [...e.visual.accent, 1], m: 0.6, r: 0.32 };
  MAT[`caliper_${e.id}`] = { c: e.visual.style === 'porsche' || e.visual.style === 'amg' ? [0.9, 0.75, 0.05, 1] : [0.75, 0.05, 0.04, 1], m: 0.3, r: 0.35 };
  return { paint, accent, caliper: `caliper_${e.id}` };
}

function brandCarModel(e) {
  const b = new Builder();
  const v = e.visual;
  const st = v.style;
  const { paint, accent, caliper } = vehicleMaterials(e);
  const L = v.length;
  const W = v.width;
  const H = v.height;
  const fz = L / 2; // front
  const rz = -L / 2; // rear
  const wheels = wheelLayout(e);
  const frontZ = wheels[0].offset[2];
  const rearZ = wheels[2].offset[2];

  // Cabin placement: front-engined cars have long hoods (cabin rearward); mid/rear-engined forward.
  const cabin = { bmw: { z: -0.35, len: 2.05 }, audi: { z: 0.05, len: 1.65 }, porsche: { z: -0.15, len: 1.85 }, amg: { z: -0.55, len: 1.6 } }[st];
  const beltY = 0.86;

  // Main body
  b.box(paint, [0, 0.56, 0], [W - 0.1, 0.5, L - 0.7]);
  b.box(paint, [0, 0.5, fz - 0.42], [W - 0.14, 0.4, 0.8], [-0.2, 0, 0]); // nose
  b.box(paint, [0, 0.58, rz + 0.32], [W - 0.12, 0.5, 0.6], [0.08, 0, 0]); // tail
  // Wheel arches / haunches (wider at the rear for the mid/rear-engined cars)
  for (const z of [frontZ, rearZ]) {
    const bulge = z === rearZ && (st === 'porsche' || st === 'audi' || st === 'amg') ? 0.05 : 0;
    for (const sx of [-1, 1]) b.box(paint, [sx * (W / 2 - 0.13 + bulge / 2), 0.66, z], [0.28 + bulge, 0.36, v.wheelRadius * 2 + 0.28]);
  }
  // Carbon aero
  b.box('carbon', [0, 0.2, fz - 0.15], [W - 0.04, 0.05, 0.42]); // splitter
  for (const sx of [-1, 1]) b.box('carbon', [sx * (W / 2 - 0.04), 0.27, 0], [0.08, 0.12, L - 1.6]); // skirts
  b.box('carbon', [0, 0.28, rz + 0.12], [W - 0.3, 0.16, 0.25]); // diffuser
  for (let i = -2; i <= 2; i++) b.box('carbon', [i * 0.28, 0.3, rz + 0.06], [0.03, 0.2, 0.3]);

  // Glasshouse
  const cabinH = H - beltY - 0.04;
  b.box('glass', [0, beltY + cabinH / 2, cabin.z], [W - 0.42, cabinH, cabin.len]);
  b.box('glass', [0, beltY + cabinH * 0.45, cabin.z + cabin.len / 2 + 0.22], [W - 0.48, cabinH * 0.9, 0.62], [-0.85, 0, 0]); // windscreen
  b.box(paint, [0, H - 0.02, cabin.z - 0.05], [W - 0.5, 0.05, cabin.len * 0.72]); // roof
  if (st === 'porsche') {
    // Fastback: roofline flows down to the tail
    b.box(paint, [0, beltY + cabinH * 0.45, cabin.z - cabin.len / 2 - 0.45], [W - 0.46, 0.06, 1.15], [0.36, 0, 0]);
    b.box('glass', [0, beltY + cabinH * 0.4, cabin.z - cabin.len / 2 - 0.35], [W - 0.6, 0.04, 0.8], [0.36, 0, 0]);
  } else {
    b.box('glass', [0, beltY + cabinH * 0.45, cabin.z - cabin.len / 2 - 0.16], [W - 0.5, cabinH * 0.9, 0.42], [0.7, 0, 0]);
  }
  for (const sx of [-1, 1]) b.box(accent === 'accent_bmw_m4' ? 'carbon' : paint, [sx * (W / 2 - 0.25), beltY + 0.06, cabin.z + cabin.len / 2 - 0.05], [0.14, 0.06, 0.12]); // mirrors

  // ---- Signature details
  if (st === 'bmw') {
    // Tall kidney grille + long hood power dome
    for (const sx of [-1, 1]) {
      b.box('chrome', [sx * 0.19, 0.6, fz - 0.06], [0.34, 0.52, 0.06]);
      b.box('darkMetal', [sx * 0.19, 0.6, fz - 0.035], [0.28, 0.46, 0.04]);
      for (let k = -2; k <= 2; k++) b.box('chrome', [sx * 0.19 + k * 0.055, 0.6, fz - 0.015], [0.012, 0.44, 0.02]);
    }
    b.box(paint, [0, 0.83, fz - 1.0], [0.7, 0.06, 1.1]); // power dome
    for (const sx of [-1, 1]) b.box('headlight', [sx * (W / 2 - 0.32), 0.68, fz - 0.12], [0.42, 0.07, 0.1], [0, sx * -0.15, 0]);
    b.box('carbon', [0, 0.86, rz + 0.12], [W - 0.4, 0.04, 0.16], [0.25, 0, 0]); // trunk-lip spoiler
    for (const x of [-0.62, -0.46, 0.46, 0.62]) b.cylinder('chrome', [x, 0.36, rz - 0.02], 0.055, 0.22, 'z', 14);
  } else if (st === 'audi') {
    // Single-frame hexagonal grille, LED strips, carbon side blades, glass engine cover
    b.box('darkMetal', [0, 0.5, fz - 0.05], [0.95, 0.34, 0.06]);
    b.box('chrome', [0, 0.68, fz - 0.07], [0.95, 0.03, 0.05]);
    for (const sx of [-1, 1]) {
      b.box('headlight', [sx * (W / 2 - 0.3), 0.66, fz - 0.16], [0.46, 0.05, 0.1], [0, sx * -0.2, 0]);
      b.box(accent, [sx * (W / 2 - 0.02), 0.62, cabin.z - cabin.len / 2 - 0.25], [0.05, 0.42, 0.55]); // side blade
    }
    b.box('glass', [0, 0.9, cabin.z - cabin.len / 2 - 0.7], [W - 0.7, 0.05, 1.0], [0.08, 0, 0]); // engine cover
    b.box('darkMetal', [0, 0.84, cabin.z - cabin.len / 2 - 0.7], [0.6, 0.1, 0.7]); // V10 under glass
    b.box('carbon', [0, 0.92, rz + 0.2], [W - 0.3, 0.04, 0.22], [0.15, 0, 0]);
    for (const sx of [-1, 1]) b.box('chrome', [sx * 0.55, 0.36, rz - 0.01], [0.3, 0.12, 0.12]); // oval tailpipes
  } else if (st === 'porsche') {
    // Round headlights on raised wings, full-width light bar, active rear wing
    for (const sx of [-1, 1]) {
      b.box(paint, [sx * (W / 2 - 0.3), 0.72, fz - 0.55], [0.42, 0.14, 0.75]);
      b.cylinder('headlight', [sx * (W / 2 - 0.32), 0.74, fz - 0.2], 0.12, 0.08, 'z', 18, 0.12, [-0.25, 0, 0]);
    }
    b.box('darkMetal', [0, 0.42, fz - 0.04], [W - 0.5, 0.18, 0.06]);
    b.box(accent, [0, 1.02, rz + 0.3], [W - 0.25, 0.05, 0.42], [0.06, 0, 0]); // wing
    for (const sx of [-1, 1]) b.box(accent, [sx * 0.42, 0.95, rz + 0.32], [0.05, 0.14, 0.2]);
    for (const sx of [-1, 1]) b.box('chrome', [sx * 0.45, 0.35, rz - 0.01], [0.24, 0.1, 0.12]);
  } else if (st === 'amg') {
    // Panamericana grille, huge splitter, two-tier wing, bonnet vents
    b.box('darkMetal', [0, 0.52, fz - 0.06], [0.82, 0.4, 0.06]);
    for (let k = -7; k <= 7; k++) b.box('chrome', [k * 0.05, 0.52, fz - 0.03], [0.014, 0.38, 0.03]);
    b.box('carbon', [0, 0.17, fz + 0.02], [W, 0.04, 0.55]); // big splitter
    for (const sx of [-1, 1]) {
      b.box('headlight', [sx * (W / 2 - 0.34), 0.7, fz - 0.2], [0.4, 0.06, 0.1], [0, sx * -0.25, 0]);
      b.box('carbon', [sx * 0.28, 0.85, fz - 0.85], [0.3, 0.03, 0.5]); // bonnet vents
    }
    b.box('carbon', [0, 1.22, rz + 0.25], [W - 0.1, 0.05, 0.38], [0.12, 0, 0]); // upper wing
    b.box('carbon', [0, 1.1, rz + 0.3], [W - 0.2, 0.04, 0.3], [0.2, 0, 0]); // lower wing
    for (const sx of [-1, 1]) b.box('carbon', [sx * 0.5, 0.95, rz + 0.3], [0.05, 0.4, 0.3]);
    for (const sx of [-1, 1]) b.cylinder('chrome', [sx * 0.14, 0.36, rz - 0.03], 0.075, 0.24, 'z', 16);
  }
  // Taillights: full-width bar for Porsche/Audi, split units otherwise
  if (st === 'porsche' || st === 'audi') b.box('taillight', [0, 0.78, rz + 0.03], [W - 0.3, 0.05, 0.05]);
  else for (const sx of [-1, 1]) b.box('taillight', [sx * (W / 2 - 0.3), 0.76, rz + 0.05], [0.38, 0.08, 0.06], [0, sx * 0.2, 0]);
  // Twin exhaust glow (turbo heat)
  for (const sx of [-1, 1]) b.cylinder('turbo', [sx * 0.45, 0.36, rz - 0.06], 0.045, 0.03, 'z', 10);

  // Game kit: roof-mounted twin autocannon
  b.box('gunmetal', [0, H + 0.02, cabin.z], [0.46, 0.12, 0.55]);
  for (const sx of [-1, 1]) b.cylinder('gunmetal', [sx * 0.16, H + 0.06, cabin.z + 0.6], 0.042, 0.95, 'z', 10);

  // Wheels (named; renderer spins/steers them)
  for (const { name, offset } of wheels) {
    const w = b.child(name, offset);
    const out = Math.sign(offset[0]);
    const r = v.wheelRadius;
    w.cylinder('rubber', [0, 0, 0], r, 0.3, 'x', 26);
    w.cylinder(st === 'amg' || st === 'bmw' ? 'darkMetal' : 'chrome', [out * 0.13, 0, 0], r * 0.72, 0.05, 'x', 18);
    for (let k = 0; k < 5; k++) w.box('chrome', [out * 0.16, 0, 0], [0.02, r * 1.3, 0.05], [(k / 5) * Math.PI, 0, 0]);
    w.box(caliper, [out * 0.09, r * 0.35, 0.12], [0.07, 0.18, 0.2]);
  }
  const flame = b.child('nitro_flame', flameOffset(e));
  for (const sx of [-1, 1]) flame.cylinder('nitroFlame', [sx * 0.45, 0, -0.35], 0.07, 0.7, 'z', 10, 0.0);
  return b;
}

function brandBikeModel(e) {
  const b = new Builder();
  const v = e.visual;
  const st = v.style;
  const { paint, accent } = vehicleMaterials(e);
  const hb = v.wheelbase / 2;
  const r = v.wheelRadius;
  const ny = 0.92; // fairing nose height

  b.box(paint, [0, ny, hb - 0.12], [0.48, 0.42, 0.42], [-0.5, 0, 0]); // nose fairing
  b.box(paint, [0, 0.82, hb - 0.55], [0.56, 0.42, 0.55], [0.1, 0, 0]); // side fairing
  b.box(paint, [0, 0.98, 0.12], [0.42, 0.24, 0.6], [0.12, 0, 0]); // tank
  b.box(paint, [0, 0.98, -hb + 0.12], [0.26, 0.12, 0.62], [-0.22, 0, 0]); // tail
  b.box(accent, [0, 0.5, 0.15], [0.4, 0.18, 0.75]); // belly pan
  b.box('carbon', [0, 0.62, 0.05], [0.32, 0.3, 0.6]); // engine
  b.box('glass', [0, 1.16, hb - 0.05], [0.34, 0.04, 0.28], [-0.95, 0, 0]); // screen
  b.box('rider', [0, 1.0, -0.28], [0.28, 0.07, 0.45]); // seat
  b.box('darkMetal', [0, 0.62, hb - 0.12], [0.07, 0.62, 0.07], [0.42, 0, 0]); // fork
  b.box('darkMetal', [0, 0.42, -hb / 2], [0.1, 0.09, hb], [-0.18, 0, 0]); // swingarm
  // Headlights / taillight
  if (st === 'yamaha') for (const sx of [-1, 1]) b.box('headlight', [sx * 0.1, ny + 0.02, hb + 0.06], [0.1, 0.035, 0.05], [-0.5, 0, 0]);
  else if (st === 'bmw') for (const sx of [-1, 1]) b.box('headlight', [sx * 0.09, ny, hb + 0.06], [0.08, 0.08, 0.05], [-0.5, 0, 0]);
  else b.box('headlight', [0, ny + 0.02, hb + 0.06], [0.26, 0.05, 0.05], [-0.5, 0, 0]);
  b.box('taillight', [0, 1.02, -hb - 0.18], [0.16, 0.05, 0.05]);
  // Livery & signature details
  if (st === 'bmw') {
    for (const sx of [-1, 1]) {
      b.box(accent, [sx * 0.285, 0.85, hb - 0.55], [0.02, 0.08, 0.5], [0.1, 0, 0]); // blue stripe
      b.box('barrierRed', [sx * 0.285, 0.75, hb - 0.55], [0.02, 0.05, 0.5], [0.1, 0, 0]); // red stripe
      b.box('carbon', [sx * 0.3, 0.88, hb - 0.32], [0.08, 0.04, 0.16]); // winglet
    }
    b.cylinder('chrome', [0.2, 0.56, -hb + 0.25], 0.07, 0.55, 'z', 12, 0.08, [0.3, 0, 0]);
  } else if (st === 'ducati') {
    for (const sx of [-1, 1]) b.box(accent, [sx * 0.31, 0.9, hb - 0.38], [0.1, 0.05, 0.22]); // winglets
    b.box('darkMetal', [0, 0.36, -0.05], [0.24, 0.1, 0.6]); // underbody exhaust
    b.cylinder('chrome', [0.16, 0.42, -0.25], 0.05, 0.3, 'z', 10);
  } else if (st === 'kawasaki') {
    // Lime trellis frame tubes
    for (const sx of [-1, 1])
      for (let k = 0; k < 4; k++) b.box(accent, [sx * 0.22, 0.75, 0.35 - k * 0.22], [0.03, 0.03, 0.4], [k % 2 ? 0.6 : -0.6, 0, 0]);
    for (const sx of [-1, 1]) b.box('chrome', [sx * 0.3, 0.88, hb - 0.3], [0.12, 0.03, 0.2]); // winglets
    b.cylinder('chrome', [0, 0.85, hb - 0.42], 0.09, 0.3, 'z', 14); // supercharger intake
    b.cylinder('chrome', [0.22, 0.55, -hb + 0.25], 0.085, 0.6, 'z', 14, 0.1, [0.3, 0, 0]);
  } else if (st === 'yamaha') {
    for (const sx of [-1, 1]) b.box(accent, [sx * 0.28, 0.6, hb - 0.5], [0.02, 0.3, 0.6]); // black lower fairing
    b.cylinder('chrome', [0.17, 0.5, -0.1], 0.065, 0.35, 'z', 12, 0.07, [0.1, 0, 0]);
  }
  b.cylinder('turbo', [0.18, 0.6, -hb - 0.1], 0.05, 0.04, 'z', 10);
  // Rider
  b.box('rider', [0, 1.33, -0.1], [0.4, 0.55, 0.3], [0.75, 0, 0]);
  b.sphere(paint, [0, 1.58, 0.22], 0.17, 8, 12); // helmet in team colour
  b.box('visor', [0, 1.58, 0.37], [0.22, 0.08, 0.04]);
  for (const sx of [-1, 1]) b.box('rider', [sx * 0.22, 1.16, 0.3], [0.1, 0.1, 0.5], [0.5, 0, 0]);
  // Game kit: fairing autocannons
  for (const sx of [-1, 1]) b.cylinder('gunmetal', [sx * 0.3, 0.7, hb - 0.3], 0.04, 0.8, 'z', 10);
  for (const { name, offset } of wheelLayout(e)) {
    const w = b.child(name, offset);
    w.cylinder('rubber', [0, 0, 0], r, 0.19, 'x', 26);
    w.cylinder(st === 'ducati' || st === 'bmw' ? 'chrome' : 'darkMetal', [0, 0, 0], r * 0.62, 0.2, 'x', 14);
    for (let k = 0; k < 3; k++) w.box(accent, [0, 0, 0], [0.205, r * 1.15, 0.04], [(k / 3) * Math.PI, 0, 0]);
    w.cylinder('chrome', [0.07, 0, 0], r * 0.55, 0.02, 'x', 20); // brake disc
  }
  const flame = b.child('nitro_flame', flameOffset(e));
  flame.cylinder('nitroFlame', [0, 0, -0.32], 0.06, 0.65, 'z', 10, 0.0);
  return b;
}

function turretBaseModel() {
  const b = new Builder();
  b.cylinder('concrete', [0, 0.6, 0], 1.3, 1.2, 'y', 20, 1.0);
  b.cylinder('darkMetal', [0, 1.3, 0], 0.9, 0.2, 'y', 20);
  b.box('hazard', [0, 0.85, 1.2], [0.8, 0.12, 0.05]);
  return b;
}

function turretHeadModel() {
  const b = new Builder();
  b.box('olive', [0, 0.45, 0], [1.5, 0.75, 1.6]);
  b.box('olive', [0, 0.85, -0.2], [1.1, 0.25, 1.0]);
  b.box('enemyEye', [0, 0.6, 0.81], [0.35, 0.16, 0.04]);
  for (const x of [0.32, -0.32]) {
    b.cylinder('gunmetal', [x, 0.45, 1.3], 0.09, 1.4, 'z', 12);
    b.cylinder('darkMetal', [x, 0.45, 1.95], 0.12, 0.18, 'z', 12);
  }
  return b;
}

function droneModel() {
  const b = new Builder();
  b.box('gunmetal', [0, 0, 0], [1.4, 0.45, 2.0]);
  b.box('olive', [0, 0.28, -0.1], [0.9, 0.2, 1.2]);
  b.sphere('enemyEye', [0, 0.02, 1.02], 0.18, 8, 12);
  for (const [x, z] of [[1.05, 0.85], [-1.05, 0.85], [1.05, -0.85], [-1.05, -0.85]]) {
    b.box('darkMetal', [x * 0.7, 0.08, z * 0.7], [0.7, 0.08, 0.1], [0, Math.atan2(z, x), 0]);
    b.cylinder('darkMetal', [x, 0.12, z], 0.5, 0.06, 'y', 18);
    b.torus('enemyEye', 0.5, 0.03, 18, 4, true, 0.12, [x, z]);
  }
  b.cylinder('gunmetal', [0.45, -0.25, 0.7], 0.05, 0.9, 'z', 8);
  b.cylinder('gunmetal', [-0.45, -0.25, 0.7], 0.05, 0.9, 'z', 8);
  return b;
}

function tracerModel() {
  const b = new Builder();
  b.box('tracer', [0, 0, 0], [0.07, 0.07, 1]);
  return b;
}
function plasmaModel() {
  const b = new Builder();
  b.sphere('plasma', [0, 0, 0], 0.28, 6, 10, [1, 1, 2.6]);
  return b;
}
function missileModel() {
  const b = new Builder();
  b.cylinder('gunmetal', [0, 0, 0], 0.12, 1.1, 'z', 12);
  b.cylinder('barrelRed', [0, 0, 0.7], 0.12, 0.3, 'z', 12, 0.0);
  for (const r of [0, Math.PI / 2]) b.box('darkMetal', [0, 0, -0.4], [0.5, 0.03, 0.25], [0, 0, r]);
  b.cylinder('missileTail', [0, 0, -0.75], 0.1, 0.4, 'z', 10, 0.02);
  return b;
}
function muzzleModel() {
  const b = new Builder();
  b.cylinder('muzzle', [0, 0, 0.25], 0.22, 0.5, 'z', 8, 0.0);
  for (const r of [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4]) b.box('muzzle', [0, 0, 0.05], [0.7, 0.04, 0.04], [0, 0, r]);
  return b;
}
function explosionModel() {
  const b = new Builder();
  b.sphere('fireball', [0, 0, 0], 1, 10, 16, [1, 1, 1], 0.35);
  b.sphere('fireCore', [0, 0, 0], 0.62, 8, 12, [1, 1, 1], 0.2);
  return b;
}
function smokeModel() {
  const b = new Builder();
  b.sphere('smoke', [0, 0, 0], 1, 8, 12, [1, 0.85, 1], 0.3);
  return b;
}
function dustModel() {
  const b = new Builder();
  b.sphere('dust', [0, 0, 0], 1, 6, 10, [1, 0.7, 1], 0.3);
  return b;
}
function debrisModel() {
  const b = new Builder();
  b.box('darkMetal', [0, 0, 0], [0.5, 0.18, 0.35], [0.3, 0.2, 0.1]);
  b.box('olive', [0.1, 0.1, 0], [0.25, 0.1, 0.3]);
  return b;
}
function pickupHealthModel() {
  const b = new Builder();
  b.box('health', [0, 0, 0], [0.9, 0.3, 0.3]);
  b.box('health', [0, 0, 0], [0.3, 0.9, 0.3]);
  b.torus('chrome', 0.75, 0.04, 32, 6, false, 0);
  return b;
}
function pickupAmmoModel() {
  const b = new Builder();
  b.box('olive', [0, 0, 0], [0.9, 0.55, 0.55]);
  b.box('ammo', [0, 0.3, 0], [0.92, 0.06, 0.57]);
  for (const x of [-0.25, 0, 0.25]) b.cylinder('ammo', [x, 0.45, 0], 0.07, 0.3, 'y', 8, 0.02);
  return b;
}
function barrelModel() {
  const b = new Builder();
  b.cylinder('barrelRed', [0, 0.6, 0], 0.48, 1.2, 'y', 18);
  b.cylinder('darkMetal', [0, 0.3, 0], 0.5, 0.06, 'y', 18);
  b.cylinder('darkMetal', [0, 0.9, 0], 0.5, 0.06, 'y', 18);
  b.box('hazard', [0, 0.6, 0.48], [0.45, 0.2, 0.03]);
  return b;
}
function barrierModel() {
  const b = new Builder();
  b.box('concrete', [0, 0.25, 0], [3.0, 0.5, 0.9]);
  b.box('barrierRed', [0, 0.75, 0], [3.0, 0.5, 0.45]);
  b.box('paintWhite', [-0.75, 0.76, 0], [0.6, 0.48, 0.47]);
  b.box('paintWhite', [0.75, 0.76, 0], [0.6, 0.48, 0.47]);
  return b;
}
function checkpointModel() {
  const b = new Builder();
  b.torus('checkpoint', 8.6, 0.28, 64, 10, false, 2.0);
  b.cylinder('darkMetal', [8.6, 1.0, 0], 0.35, 2.0, 'y', 12);
  b.cylinder('darkMetal', [-8.6, 1.0, 0], 0.35, 2.0, 'y', 12);
  return b;
}
function captureZoneModel(radius) {
  const b = new Builder();
  b.torus('capture', radius, 0.22, 96, 8, true, 0.12);
  b.torus('capture', radius * 0.55, 0.12, 64, 6, true, 0.1);
  b.cylinder('captureFloor', [0, 0.04, 0], radius - 0.2, 0.04, 'y', 64);
  // Vertical beacon beams
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    b.cylinder('capture', [Math.cos(a) * radius, 3, Math.sin(a) * radius], 0.12, 6, 'y', 8);
  }
  return b;
}
function garagePlatformModel() {
  const b = new Builder();
  b.cylinder('darkMetal', [0, -0.08, 0], 3.4, 0.16, 'y', 64);
  b.cylinder('carbon', [0, 0.005, 0], 3.1, 0.02, 'y', 64);
  b.torus('checkpoint', 3.25, 0.035, 96, 6, true, 0.02);
  b.torus('checkpoint', 2.2, 0.02, 96, 6, true, 0.02);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    b.box('boost', [Math.cos(a) * 2.75, 0.02, Math.sin(a) * 2.75], [0.5, 0.02, 0.08], [0, -a, 0]);
  }
  // Floor
  b.cylinder('concrete', [0, -0.2, 0], 40, 0.1, 'y', 48);
  return b;
}

function gateModel(gate) {
  const b = new Builder();
  b.box('darkMetal', [0, gate.h / 2, 0], [gate.w, gate.h, gate.d]);
  for (let x = -gate.w / 2 + 0.8; x < gate.w / 2; x += 1.4) b.box('gunmetal', [x, gate.h / 2, -gate.d / 2 - 0.08], [0.25, gate.h - 0.4, 0.18]);
  b.box('hazard', [0, gate.h - 0.6, -gate.d / 2 - 0.1], [gate.w - 0.6, 0.25, 0.05]);
  return b;
}

// ---- Terrain helpers ---------------------------------------------------------------------------
function noise2(x, z) {
  // cheap value-noise style hash blend
  const s = Math.sin(x * 0.071 + z * 0.043) * 0.5 + Math.sin(x * 0.19 - z * 0.13) * 0.3 + Math.sin(x * 0.53 + z * 0.61) * 0.2;
  return s;
}
function terrain(b, size, cells, flatRadius, baseColor, colorVar) {
  const v = [], n = [], c = [], idx = [];
  const half = size / 2;
  const h = (x, z) => {
    const r = Math.max(Math.abs(x), Math.abs(z));
    if (r < flatRadius) return 0;
    const t = Math.min(1, (r - flatRadius) / (half - flatRadius));
    return t * t * (18 + 10 * noise2(x * 0.6, z * 0.6)) + t * 6 * Math.max(0, noise2(x * 1.7, z * 1.3));
  };
  for (let j = 0; j <= cells; j++)
    for (let i = 0; i <= cells; i++) {
      const x = -half + (i / cells) * size, z = -half + (j / cells) * size;
      const y = h(x, z);
      const e = 0.5;
      const nx = h(x - e, z) - h(x + e, z), nz = h(x, z - e) - h(x, z + e);
      const nn = normalize([nx, 2 * e, nz]);
      v.push(x, y, z);
      n.push(...nn);
      const k = 1 + colorVar * noise2(x * 2.3, z * 2.9) + (rand() - 0.5) * colorVar * 0.6;
      c.push(baseColor[0] * k, baseColor[1] * k, baseColor[2] * k, 1);
    }
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      const a = j * (cells + 1) + i, bb = a + cells + 1;
      idx.push(a, bb, a + 1, a + 1, bb, bb + 1);
    }
  b.mesh('ground', v, n, idx, c);
}

function raceTrackModel(level) {
  const b = new Builder();
  terrain(b, 700, 140, 160, [0.74, 0.6, 0.42], 0.08);
  const S = level.samples;
  const m = S.length;
  const half = TRACK_WIDTH / 2;
  const curb = 1.1;
  // Asphalt ribbon with painted curbs (vertex colours), dirt sections brown.
  const v = [], n = [], c = [], idx = [];
  const lanes = [-half - curb, -half, -half + 0.35, half - 0.35, half, half + curb];
  for (let i = 0; i <= m; i++) {
    const s = S[i % m];
    const nx = -s.tz, nz = s.tx; // left normal
    const stripe = Math.floor(i / 3) % 2 === 0;
    lanes.forEach((off, li) => {
      v.push(s.x + nx * off, 0.03, s.z + nz * off);
      n.push(0, 1, 0);
      let col;
      if (li === 0 || li === 5) col = s.dirt ? [0.45, 0.33, 0.2] : stripe ? [0.85, 0.08, 0.06] : [0.92, 0.92, 0.9];
      else if (li === 1 || li === 4) col = s.dirt ? [0.45, 0.33, 0.2] : stripe ? [0.85, 0.08, 0.06] : [0.92, 0.92, 0.9];
      else if (s.dirt) col = [0.5, 0.36, 0.22].map(x => x * (0.9 + rand() * 0.2));
      else col = [0.09, 0.09, 0.1].map(x => x * (0.9 + rand() * 0.2));
      // white edge line just inside the curb
      if (!s.dirt && (li === 2 || li === 3)) col = [0.1, 0.1, 0.11];
      c.push(...col, 1);
    });
  }
  const L = lanes.length;
  for (let i = 0; i < m; i++)
    for (let l = 0; l < L - 1; l++) {
      const a = i * L + l, bb = (i + 1) * L + l;
      idx.push(a, a + 1, bb, bb, a + 1, bb + 1);
    }
  b.mesh('asphalt', v, n, idx, c);
  // Center dashes + start/finish line
  for (let i = 0; i < m; i += 6) {
    const s = S[i];
    if (s.dirt) continue;
    b.box('paintWhite', [s.x, 0.045, s.z], [0.25, 0.02, 2.6], [0, Math.atan2(s.tx, s.tz), 0]);
  }
  const s0 = S[0];
  for (let k = -7; k <= 7; k++) {
    const nx = -s0.tz, nz = s0.tx;
    b.box(k % 2 === 0 ? 'paintWhite' : 'carbon', [s0.x + nx * k * 1.05, 0.05, s0.z + nz * k * 1.05], [1.05, 0.02, 1.6], [0, Math.atan2(s0.tx, s0.tz), 0]);
  }
  // Boost pads (static, glowing chevrons)
  for (const p of level.boostPads) {
    for (let k = 0; k < 3; k++) {
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      const cx = p.x + fx * (k - 1) * 1.6, cz = p.z + fz * (k - 1) * 1.6;
      b.box('boost', [cx + Math.cos(p.yaw) * 0.9, 0.06, cz - Math.sin(p.yaw) * 0.9], [0.35, 0.04, 2.0], [0, p.yaw + 0.6, 0]);
      b.box('boost', [cx - Math.cos(p.yaw) * 0.9, 0.06, cz + Math.sin(p.yaw) * 0.9], [0.35, 0.04, 2.0], [0, p.yaw - 0.6, 0]);
    }
  }
  // Grandstand + scenery rocks for depth cues
  b.box('concrete', [-30, 2, -102], [50, 4, 8], [0.0, 0, 0]);
  b.box('carbon', [-30, 4.6, -104], [50, 1.2, 4]);
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2, r = 135 + rand() * 60;
    b.sphere('stoneDark', [Math.cos(a) * r, 0, Math.sin(a) * r], 2 + rand() * 5, 6, 8, [1, 0.6, 1], 0.5);
  }
  return b;
}

function fortArenaModel(level) {
  const b = new Builder();
  terrain(b, 700, 140, 150, [0.78, 0.63, 0.43], 0.09);
  // Courtyard slab
  b.box('courtyard', [0, 0.02, 0], [FORT_HALF * 2 - 2, 0.04, FORT_HALF * 2 - 2]);
  const wallWithCrenels = (w, matBody, matTop) => {
    b.box(matBody, [w.x, w.h / 2, w.z], [w.w, w.h, w.d]);
    const along = w.w > w.d ? 'x' : 'z';
    const len = Math.max(w.w, w.d);
    const count = Math.floor(len / 2.4);
    for (let i = 0; i < count; i++) {
      if (i % 2) continue;
      const o = -len / 2 + (i + 0.5) * (len / count);
      const pos = along === 'x' ? [w.x + o, w.h + 0.5, w.z] : [w.x, w.h + 0.5, w.z + o];
      b.box(matTop, pos, along === 'x' ? [len / count, 1.0, w.d] : [w.d, 1.0, len / count]);
    }
  };
  level.walls.forEach(w => wallWithCrenels(w, 'sandstone', 'stoneDark'));
  level.towers.forEach(t => {
    b.box('stoneDark', [t.x, t.h / 2, t.z], [t.w, t.h, t.d]);
    b.box('sandstone', [t.x, t.h + 0.3, t.z], [t.w + 0.8, 0.6, t.d + 0.8]);
    b.box('enemyEye', [t.x, t.h - 2.2, t.z + Math.sign(-t.z) * (t.d / 2 + 0.02)], [1.2, 0.3, 0.05]);
  });
  level.bunkers.forEach(k => {
    b.box('concrete', [k.x, k.h / 2, k.z], [k.w, k.h, k.d]);
    b.box('darkMetal', [k.x, k.h * 0.65, k.z - k.d / 2 - 0.02], [k.w * 0.6, 0.25, 0.05]);
  });
  // Gate posts
  for (const sx of [-1, 1]) b.box('stoneDark', [sx * (level.gate.w / 2 + 0.8), (level.gate.h + 2) / 2, level.gate.z], [1.6, level.gate.h + 2, 3.4]);
  // Approach road
  b.box('courtyard', [0, 0.025, -75], [12, 0.03, 70]);
  // Sandbags & scenery
  for (let i = 0; i < 24; i++) {
    const a = rand() * Math.PI * 2, r = 60 + rand() * 60;
    if (Math.abs(Math.cos(a) * r) < 12 && Math.sin(a) * r < -40) continue;
    b.box('wood', [Math.cos(a) * r, 0.5, Math.sin(a) * r], [2 + rand() * 2, 1, 1 + rand()], [0, rand() * 3, 0]);
  }
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2, r = 125 + rand() * 70;
    b.sphere('stoneDark', [Math.cos(a) * r, 0, Math.sin(a) * r], 2 + rand() * 6, 6, 8, [1, 0.6, 1], 0.5);
  }
  return b;
}

// =============================================================================================
// HDR skybox (KTX1, RGBA16F cubemap)
// =============================================================================================

function toHalf(val) {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const x = u32[0];
  const sign = (x >> 16) & 0x8000;
  let exp = ((x >> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >> 13);
}

function skyColor(dx, dy, dz) {
  // Must match the directional light in HDGameScene (light direction = -sun).
  const sun = normalize([0.5, 0.45, 0.74]);
  const up = Math.max(-1, Math.min(1, dy));
  const zenith = [0.12, 0.26, 0.58];
  const horizon = [1.05, 0.62, 0.36];
  const ground = [0.42, 0.32, 0.22];
  let col;
  if (up >= 0) {
    const t = Math.pow(up, 0.45);
    col = horizon.map((h, i) => h * (1 - t) + zenith[i] * t);
  } else {
    const t = Math.min(1, -up * 4);
    col = horizon.map((h, i) => h * (1 - t) + ground[i] * t);
  }
  const d = dx * sun[0] + dy * sun[1] + dz * sun[2];
  const glow = Math.pow(Math.max(0, d), 24) * 1.6 + Math.pow(Math.max(0, d), 4) * 0.35;
  const disc = d > 0.9993 ? 40 : 0;
  return col.map((x, i) => x + glow * [1.0, 0.7, 0.4][i] + disc);
}

function writeSkyboxKtx(file, size) {
  const GL_HALF_FLOAT = 0x140b, GL_RGBA = 0x1908, GL_RGBA16F = 0x881a;
  const header = Buffer.alloc(64);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  const vals = [0x04030201, GL_HALF_FLOAT, 2, GL_RGBA, GL_RGBA16F, GL_RGBA, size, size, 0, 0, 6, 1, 0];
  vals.forEach((v, i) => header.writeUInt32LE(v, 12 + i * 4));
  const faceBytes = size * size * 8;
  const body = Buffer.alloc(4 + faceBytes * 6);
  body.writeUInt32LE(faceBytes, 0);
  // GL cubemap face order +X, -X, +Y, -Y, +Z, -Z
  const dirFor = (face, u, v) => {
    switch (face) {
      case 0: return [1, -v, -u];
      case 1: return [-1, -v, u];
      case 2: return [u, 1, v];
      case 3: return [u, -1, -v];
      case 4: return [u, -v, 1];
      default: return [-u, -v, -1];
    }
  };
  let o = 4;
  for (let f = 0; f < 6; f++)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = ((x + 0.5) / size) * 2 - 1, v = ((y + 0.5) / size) * 2 - 1;
        const d = normalize(dirFor(f, u, v));
        const c = skyColor(d[0], d[1], d[2]);
        body.writeUInt16LE(toHalf(c[0]), o);
        body.writeUInt16LE(toHalf(c[1]), o + 2);
        body.writeUInt16LE(toHalf(c[2]), o + 4);
        body.writeUInt16LE(toHalf(1), o + 6);
        o += 8;
      }
  fs.writeFileSync(file, Buffer.concat([header, body]));
  console.log(`  env    ${path.basename(file)}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
}

// =============================================================================================
// Synthesized audio (16-bit PCM WAV, 22.05 kHz mono)
// =============================================================================================

const SR = 22050;
function writeWav(name, seconds, fn) {
  const n = Math.floor(SR * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, fn(i / SR, i, n)));
    data.writeInt16LE(Math.round(s * 32000), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path.join(AUDIO, name), Buffer.concat([h, data]));
  console.log(`  audio  ${name}`);
}
const noise = () => rand() * 2 - 1;
function lowpass(alpha) {
  let y = 0;
  return x => (y += alpha * (x - y));
}

function generateAudio() {
  // Engine: seamless 1s loop, integer-cycle harmonics so it loops cleanly; pitch is shifted at runtime.
  const lp = lowpass(0.25);
  writeWav('engine.wav', 1.0, t => {
    const f = 55;
    let s = 0;
    for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * f * h * t + h) / h;
    s += 0.35 * Math.sign(Math.sin(2 * Math.PI * f * 0.5 * t));
    return lp(s * 0.38 + noise() * 0.05);
  });
  const lp2 = lowpass(0.5);
  writeWav('shoot.wav', 0.14, (t, i, n) => {
    const env = Math.exp(-t * 38);
    return lp2(noise() * env * 0.9 + Math.sin(2 * Math.PI * 140 * t) * env * 0.6);
  });
  const lp3 = lowpass(0.08);
  writeWav('explosion.wav', 1.6, t => {
    const env = Math.exp(-t * 2.6) * Math.min(1, t * 200);
    return lp3(noise() * 2.2) * env * 2.4 + Math.sin(2 * Math.PI * (48 - t * 20) * t) * env * 0.5;
  });
  const lp4 = lowpass(0.3);
  writeWav('missile.wav', 0.9, t => {
    const env = Math.min(1, t * 30) * Math.exp(-t * 2.2);
    return lp4(noise()) * env * 1.2 + Math.sin(2 * Math.PI * (700 - t * 500) * t) * env * 0.15;
  });
  writeWav('capture_tick.wav', 0.12, t => Math.sin(2 * Math.PI * 1320 * t) * Math.exp(-t * 40) * 0.6);
  writeWav('siren.wav', 1.6, t => {
    const f = 600 + 300 * Math.sin(2 * Math.PI * 1.25 * t);
    return Math.sin(2 * Math.PI * f * t) * 0.35 * Math.min(1, (1.6 - t) * 6);
  });
  const lp5 = lowpass(0.6);
  writeWav('screech.wav', 0.8, t => {
    const env = Math.min(1, t * 20) * Math.min(1, (0.8 - t) * 8);
    return (lp5(noise()) * 0.5 + Math.sin(2 * Math.PI * 2300 * t + Math.sin(t * 90) * 3) * 0.2) * env;
  });
  writeWav('pickup.wav', 0.35, t => Math.sin(2 * Math.PI * (660 + t * 1800) * t) * Math.exp(-t * 7) * 0.5);
  writeWav('hit.wav', 0.18, t => (noise() * 0.5 + Math.sin(2 * Math.PI * 220 * t)) * Math.exp(-t * 25) * 0.6);
  writeWav('boost.wav', 0.7, t => {
    const env = Math.min(1, t * 15) * Math.exp(-t * 3);
    return (Math.sin(2 * Math.PI * (200 + t * 900) * t) * 0.3 + noise() * 0.25) * env;
  });
}

// =============================================================================================

async function main() {
  console.log('Generating FortStrike assets...');
  const race = buildRaceLevel();
  const fort = buildFortLevel();
  const models = [
    ['car', carModel()],
    ['bike', bikeModel()],
    ...(await Promise.all(
      CATALOG.filter(e => !e.original).map(async e => [
        e.visual.model,
        e.visual.mesh === 'ai' && fs.existsSync(path.join(ROOT, 'assets-src/ai-meshes', `${e.id}.glb`))
          ? await aiVehicleModel(e)
          : e.kind === 'car'
            ? brandCarModel(e)
            : brandBikeModel(e),
      ]),
    )),
    ['turret_base', turretBaseModel()],
    ['turret_head', turretHeadModel()],
    ['drone', droneModel()],
    ['tracer', tracerModel()],
    ['plasma', plasmaModel()],
    ['missile', missileModel()],
    ['muzzle', muzzleModel()],
    ['explosion', explosionModel()],
    ['smoke', smokeModel()],
    ['dust', dustModel()],
    ['debris', debrisModel()],
    ['pickup_health', pickupHealthModel()],
    ['pickup_ammo', pickupAmmoModel()],
    ['barrel', barrelModel()],
    ['barrier', barrierModel()],
    ['checkpoint', checkpointModel()],
    ['capture_zone', captureZoneModel(fort.captureZone.radius)],
    ['gate', gateModel(fort.gate)],
    ['garage_platform', garagePlatformModel()],
    ['race_track', raceTrackModel(race)],
    ['fort_arena', fortArenaModel(fort)],
  ];
  for (const [name, b] of models) await writeGlb(name, b);

  writeSkyboxKtx(path.join(ENV, 'desert_skybox.ktx'), 128);
  // IBL: Filament's prefiltered default environment (KTX with SH coefficients) shipped by react-native-filament.
  const ibl = path.join(ROOT, 'node_modules/react-native-filament/assets/RNF_default_env_ibl.ktx');
  fs.copyFileSync(ibl, path.join(ENV, 'desert_ibl.ktx'));
  console.log('  env    desert_ibl.ktx (Filament default prefiltered IBL)');

  generateAudio();
  console.log('Done.');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
