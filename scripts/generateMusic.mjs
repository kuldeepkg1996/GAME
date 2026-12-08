#!/usr/bin/env node
/**
 * Procedural theme music: an original cinematic synthwave loop, rendered offline and encoded to MP3.
 *
 *   npm run gen:music   ->  src/assets/audio/theme_music.mp3   (44.1 kHz stereo, 192 kbps, ~65 s loop)
 *
 * A minor, 118 BPM, 32 bars:  intro (0-3) -> drop (4-11) -> lead A (12-19) -> lead B (20-27) -> turnaround (28-31)
 * Progression per 2 bars: Am9 - Fmaj7 - C/G - G.
 *
 * Instruments are synthesized note-by-note into float buses: polyBLEP supersaw pads, sidechained saw/sub bass,
 * plucked arpeggio with ping-pong delay, detuned saw lead with vibrato, synthesized kick/snare/hats/crash/riser.
 * Buses are mixed through a Freeverb-style reverb, soft-clipped and normalized. The reverb/delay tail past the
 * loop end is folded back onto the start so the loop is seamless. Deterministic (seeded RNG).
 * Encoder: @breezystack/lamejs (LGPL, build-time only; nothing from it ships in the app).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mp3Encoder } from '@breezystack/lamejs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src/assets/audio/theme_music.mp3');

const SR = 44100;
const BPM = 118;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
const BARS = 32;
const LEN = Math.round(BARS * BAR * SR);
const TAIL = 5 * SR;
const N = LEN + TAIL;

let seed = 424242;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const noise = () => rand() * 2 - 1;
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// ---- Buses -----------------------------------------------------------------------------------
const bus = () => ({ L: new Float32Array(N), R: new Float32Array(N) });
const drums = bus();
const sidechained = bus(); // pads, bass, arp: ducked by the kick
const lead = bus();
const reverbSend = bus();
const delaySend = bus();

function write(b, i, l, r) {
  if (i >= 0 && i < N) {
    b.L[i] += l;
    b.R[i] += r;
  }
}

// ---- DSP building blocks ---------------------------------------------------------------------
function polyblep(t, dt) {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}
class Saw {
  constructor(phase = rand()) {
    this.p = phase;
  }
  tick(freq) {
    const dt = freq / SR;
    this.p += dt;
    if (this.p >= 1) this.p -= 1;
    return 2 * this.p - 1 - polyblep(this.p, dt);
  }
}
class Square {
  constructor() {
    this.p = rand();
  }
  tick(freq) {
    const dt = freq / SR;
    this.p += dt;
    if (this.p >= 1) this.p -= 1;
    let v = this.p < 0.5 ? 1 : -1;
    v += polyblep(this.p, dt);
    v -= polyblep((this.p + 0.5) % 1, dt);
    return v;
  }
}
/** Zero-delay-feedback state variable filter. */
class SVF {
  constructor() {
    this.a = 0;
    this.b = 0;
    this.set(1000, 0.7);
  }
  set(fc, q) {
    const g = Math.tan((Math.PI * clamp(fc, 20, SR * 0.45)) / SR);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  run(x) {
    const v3 = x - this.b;
    const v1 = this.a1 * this.a + this.a2 * v3;
    const v2 = this.b + this.a2 * this.a + this.a3 * v3;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - this.k * v1 - v2;
    return v2;
  }
}
const adsr = (t, dur, a, d, s, r) => {
  if (t < a) return t / a;
  if (t < a + d) return 1 - (1 - s) * ((t - a) / d);
  if (t < dur) return s;
  const rt = t - dur;
  return rt < r ? s * (1 - rt / r) : 0;
};

// ---- Song data -------------------------------------------------------------------------------
const CHORDS = [
  { root: 45, pad: [57, 60, 64, 71] }, // Am9
  { root: 41, pad: [53, 57, 60, 64] }, // Fmaj7
  { root: 48, pad: [55, 60, 64, 67] }, // C/G
  { root: 43, pad: [55, 59, 62, 67] }, // G
];
const chordAtBar = bar => CHORDS[Math.floor(bar / 2) % 4];
const barStart = bar => bar * BAR;

// ---- Pads: 5-voice supersaw per chord tone, slow attack, intro filter sweep -------------------
for (let bar = 0; bar < BARS; bar += 2) {
  const ch = chordAtBar(bar);
  const t0 = barStart(bar);
  const dur = 2 * BAR;
  const startI = Math.round(t0 * SR);
  const endI = Math.round((t0 + dur + 1.2) * SR);
  for (const note of ch.pad) {
    // Independent, differently detuned voice stacks per channel -> decorrelated, wide stereo pad.
    const voicesL = [-0.24, -0.09, 0.05, 0.17].map(d => ({ osc: new Saw(), det: d }));
    const voicesR = [-0.17, -0.05, 0.09, 0.24].map(d => ({ osc: new Saw(), det: d }));
    const center = new Saw();
    const fL = new SVF();
    const fR = new SVF();
    for (let i = startI; i < endI; i++) {
      const t = (i - startI) / SR;
      const gt = i / SR;
      if ((i & 31) === 0) {
        // Intro sweep 300 Hz -> 2.6 kHz over bars 0-4, gentle LFO afterwards; darker in the turnaround.
        const intro = clamp(gt / (4 * BAR), 0, 1);
        let fc = 300 + 2300 * intro * intro + 500 * Math.sin(gt * 0.4);
        if (gt > 28 * BAR) fc *= 0.65;
        fL.set(fc, 0.9);
        fR.set(fc * 1.04, 0.9);
      }
      const env = adsr(t, dur, 0.35, 0.6, 0.85, 1.1);
      if (env <= 0 && t > dur) break;
      const c = center.tick(mtof(note)) * 0.7;
      let l = c;
      let r = c;
      for (const v of voicesL) l += v.osc.tick(mtof(note + v.det));
      for (const v of voicesR) r += v.osc.tick(mtof(note + v.det));
      const g = env * 0.022;
      const ol = fL.run(l) * g;
      const or = fR.run(r) * g;
      write(sidechained, i, ol, or);
      write(reverbSend, i, ol * 0.6, or * 0.6);
    }
  }
}

// ---- Bass: 8th-note saw + sub, filter envelope (bars 4-29) ------------------------------------
for (let bar = 4; bar < 30; bar++) {
  const ch = chordAtBar(bar);
  for (let e = 0; e < 8; e++) {
    const t0 = barStart(bar) + e * (BEAT / 2);
    const note = ch.root - 12 + (e === 6 && bar % 2 === 1 ? 12 : 0); // octave pop for groove
    const dur = BEAT / 2 - 0.02;
    const osc = new Saw();
    const sub = new Square();
    const f = new SVF();
    const s0 = Math.round(t0 * SR);
    const n = Math.round((dur + 0.06) * SR);
    for (let j = 0; j < n; j++) {
      const t = j / SR;
      if ((j & 15) === 0) f.set(180 + 1400 * Math.exp(-t * 18), 1.4);
      const env = adsr(t, dur, 0.004, 0.08, 0.7, 0.05);
      const v = f.run(osc.tick(mtof(note)) * 0.7 + sub.tick(mtof(note - 12)) * 0.45) * env * 0.16;
      write(sidechained, s0 + j, v, v);
    }
  }
}

// ---- Arpeggio: 16th plucks over 2 octaves, ping-pong delay (bars 2-31) ------------------------
const ARP_PATTERN = [0, 2, 1, 3, 2, 4, 3, 5, 4, 2, 3, 1, 2, 0, 1, 3];
for (let bar = 2; bar < BARS; bar++) {
  const ch = chordAtBar(bar);
  const tones = [...ch.pad, ch.pad[0] + 12, ch.pad[1] + 12];
  const fadeIn = bar < 4 ? (bar - 2 + 1) / 3 : 1;
  for (let s = 0; s < 16; s++) {
    const t0 = barStart(bar) + s * (BEAT / 4);
    const note = tones[ARP_PATTERN[s]] + 12;
    const osc = new Square();
    const f = new SVF();
    const s0 = Math.round(t0 * SR);
    const n = Math.round(0.22 * SR);
    const vel = (s % 4 === 0 ? 1 : 0.7) * fadeIn;
    const pan = Math.sin(s * 0.9) * 0.8;
    for (let j = 0; j < n; j++) {
      const t = j / SR;
      if ((j & 15) === 0) f.set(900 + 3800 * Math.exp(-t * 25), 1.2);
      const env = Math.exp(-t * 16) * Math.min(1, t * 800);
      const v = f.run(osc.tick(mtof(note))) * env * 0.045 * vel;
      write(sidechained, s0 + j, v * (1 - pan), v * (1 + pan));
      write(delaySend, s0 + j, v * 0.8, v * 0.8);
    }
  }
}

// ---- Lead melody (bars 12-27): detuned saws, vibrato, legato glide ----------------------------
const PHRASE = [
  [0, 1.5, 76], [1.5, 0.5, 74], [2, 1, 72], [3, 1, 74], [4, 2, 76], [6, 1, 79], [7, 1, 76],
  [8, 1.5, 77], [9.5, 0.5, 76], [10, 1, 72], [11, 1, 69], [12, 3, 72], [15, 1, 74],
  [16, 1.5, 76], [17.5, 0.5, 79], [18, 1, 84], [19, 1, 83], [20, 2, 79], [22, 1, 76], [23, 1, 79],
  [24, 1.5, 81], [25.5, 0.5, 79], [26, 1, 74], [27, 1, 71], [28, 4, 74],
];
const PHRASE_B_END = [[24, 1.5, 81], [25.5, 0.5, 83], [26, 1, 84], [27, 1, 83], [28, 2, 79], [30, 2, 81]];
function renderLead(startBar, phrase) {
  for (const [beat, len, note] of phrase) {
    const t0 = barStart(startBar) + beat * BEAT;
    const dur = len * BEAT - 0.03;
    const o1 = new Saw();
    const o2 = new Saw();
    const f = new SVF();
    const s0 = Math.round(t0 * SR);
    const n = Math.round((dur + 0.25) * SR);
    for (let j = 0; j < n; j++) {
      const t = j / SR;
      if ((j & 31) === 0) f.set(1200 + 2600 * Math.exp(-t * 3), 1.1);
      const vib = 1 + (t > 0.25 ? 0.004 * Math.sin(2 * Math.PI * 5.5 * t) : 0);
      const fr = mtof(note) * vib;
      const env = adsr(t, dur, 0.015, 0.2, 0.75, 0.2);
      const v = f.run(o1.tick(fr * 1.003) + o2.tick(fr * 0.997)) * env * 0.055;
      write(lead, s0 + j, v * 0.9, v * 1.1);
      write(reverbSend, s0 + j, v * 0.5, v * 0.5);
      write(delaySend, s0 + j, v * 0.45, v * 0.45);
    }
  }
}
renderLead(12, PHRASE);
renderLead(20, [...PHRASE.filter(([b]) => b < 24), ...PHRASE_B_END]);

// ---- Drums -----------------------------------------------------------------------------------
const kickTimes = [];
function kick(t0, vel = 1) {
  kickTimes.push(t0);
  const s0 = Math.round(t0 * SR);
  let ph = 0;
  for (let j = 0; j < 0.45 * SR; j++) {
    const t = j / SR;
    const fr = 45 + 110 * Math.exp(-t * 28);
    ph += (2 * Math.PI * fr) / SR;
    const v = (Math.sin(ph) * Math.exp(-t * 7) + noise() * Math.exp(-t * 300) * 0.25) * 0.55 * vel;
    write(drums, s0 + j, v, v);
  }
}
function snare(t0, vel = 1) {
  const s0 = Math.round(t0 * SR);
  const f = new SVF();
  f.set(2200, 0.8);
  let ph = 0;
  for (let j = 0; j < 0.35 * SR; j++) {
    const t = j / SR;
    ph += (2 * Math.PI * 190) / SR;
    f.run(noise());
    const v = (f.bp * Math.exp(-t * 14) * 0.9 + Math.sin(ph) * Math.exp(-t * 22) * 0.4) * 0.32 * vel;
    write(drums, s0 + j, v, v);
    write(reverbSend, s0 + j, v * 0.9, v * 0.9);
  }
}
function hat(t0, open, vel) {
  const s0 = Math.round(t0 * SR);
  const f = new SVF();
  f.set(8000, 0.7);
  const decay = open ? 9 : 55;
  const pan = open ? 0.25 : -0.2;
  for (let j = 0; j < (open ? 0.3 : 0.08) * SR; j++) {
    const t = j / SR;
    f.run(noise());
    const v = f.hp * Math.exp(-t * decay) * 0.07 * vel;
    write(drums, s0 + j, v * (1 - pan), v * (1 + pan));
  }
}
function crash(t0) {
  const s0 = Math.round(t0 * SR);
  const f = new SVF();
  f.set(6000, 0.6);
  for (let j = 0; j < 2.5 * SR; j++) {
    const t = j / SR;
    f.run(noise());
    const v = f.hp * Math.exp(-t * 1.8) * 0.12;
    write(drums, s0 + j, v * (0.8 + 0.2 * noise()), v * (0.8 + 0.2 * noise()));
    write(reverbSend, s0 + j, v * 0.4, v * 0.4);
  }
}
function riser(t0, dur) {
  const s0 = Math.round(t0 * SR);
  const f = new SVF();
  for (let j = 0; j < dur * SR; j++) {
    const t = j / SR;
    const k = t / dur;
    if ((j & 31) === 0) f.set(300 + 7000 * k * k, 3);
    f.run(noise());
    const v = f.bp * k * k * 0.25;
    write(drums, s0 + j, v, v);
    write(reverbSend, s0 + j, v * 0.5, v * 0.5);
  }
}

riser(barStart(3), BAR);
for (const b of [4, 12, 20]) crash(barStart(b));
for (let bar = 4; bar < 30; bar++) {
  const thin = bar >= 28;
  for (let beat = 0; beat < 4; beat++) {
    const t = barStart(bar) + beat * BEAT;
    if (!thin || beat % 2 === 0) kick(t, beat === 0 ? 1 : 0.92);
    if (bar >= 12 && bar < 28 && (beat === 1 || beat === 3)) snare(t);
    if (bar >= 12 && bar < 28) hat(t + BEAT / 2, true, 0.8);
  }
  for (let s = 0; s < 16; s++) hat(barStart(bar) + s * (BEAT / 4), false, s % 2 ? 1 : 0.55);
}
// Snare roll building into the lead (bar 11) and a fill into section B (bar 19)
for (let s = 0; s < 16; s++) snare(barStart(11) + s * (BEAT / 4), 0.25 + 0.75 * (s / 15));
for (let s = 8; s < 16; s++) snare(barStart(19) + s * (BEAT / 4), 0.5 + 0.5 * ((s - 8) / 7));
riser(barStart(27), BAR);

// ---- Sidechain ducking from the kick ---------------------------------------------------------
const duck = new Float32Array(N).fill(1);
for (const kt of kickTimes) {
  const s0 = Math.round(kt * SR);
  for (let j = 0; j < 0.3 * SR && s0 + j < N; j++) {
    const g = 1 - 0.62 * Math.exp(-(j / SR) / 0.09);
    if (g < duck[s0 + j]) duck[s0 + j] = g;
  }
}

// ---- Effects: ping-pong delay (3/16 note) and Freeverb-style reverb -----------------------------
/** Ping-pong delay: mono input enters the left line, each repeat bounces to the other side. */
function pingPong(src, timeSec, fb) {
  const d = Math.round(timeSec * SR);
  const lineL = new Float32Array(N);
  const lineR = new Float32Array(N);
  const out = bus();
  for (let i = 0; i < N; i++) {
    const tapL = i >= d ? lineL[i - d] : 0;
    const tapR = i >= d ? lineR[i - d] : 0;
    lineL[i] = (src.L[i] + src.R[i]) * 0.5 + tapR * fb;
    lineR[i] = tapL;
    out.L[i] = tapL;
    out.R[i] = tapR;
  }
  return out;
}
function freeverb(src, room = 0.86, damp = 0.35) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const aps = [556, 441, 341, 225];
  const out = bus();
  for (const [ch, spread] of [['L', 0], ['R', 23]]) {
    const input = src[ch];
    const acc = out[ch];
    for (const c of combs) {
      const len = c + spread;
      const buf = new Float32Array(len);
      let idx = 0;
      let filt = 0;
      for (let i = 0; i < N; i++) {
        const y = buf[idx];
        filt = y * (1 - damp) + filt * damp;
        buf[idx] = input[i] * 0.015 + filt * room;
        acc[i] += y;
        if (++idx >= len) idx = 0;
      }
    }
    for (const a of aps) {
      const len = a + spread;
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < N; i++) {
        const b = buf[idx];
        const x = acc[i];
        buf[idx] = x + b * 0.5;
        acc[i] = b - x;
        if (++idx >= len) idx = 0;
      }
    }
  }
  return out;
}
const delayOut = pingPong(delaySend, BEAT * 0.75, 0.45);
// Feed some delay into the reverb for depth.
for (let i = 0; i < N; i++) {
  reverbSend.L[i] += delayOut.L[i] * 0.3;
  reverbSend.R[i] += delayOut.R[i] * 0.3;
}
const verb = freeverb(reverbSend);

// ---- Mix, fold the tail onto the start (seamless loop), master ---------------------------------
const mixL = new Float32Array(N);
const mixR = new Float32Array(N);
for (let i = 0; i < N; i++) {
  mixL[i] = drums.L[i] + sidechained.L[i] * duck[i] + lead.L[i] + delayOut.L[i] * 0.55 + verb.L[i] * 0.9;
  mixR[i] = drums.R[i] + sidechained.R[i] * duck[i] + lead.R[i] + delayOut.R[i] * 0.55 + verb.R[i] * 0.9;
}
const outL = new Float32Array(LEN);
const outR = new Float32Array(LEN);
for (let i = 0; i < LEN; i++) {
  outL[i] = mixL[i];
  outR[i] = mixR[i];
}
for (let i = LEN; i < N; i++) {
  outL[i - LEN] += mixL[i];
  outR[i - LEN] += mixR[i];
}
let peak = 0;
for (let i = 0; i < LEN; i++) {
  outL[i] = Math.tanh(outL[i] * 1.4);
  outR[i] = Math.tanh(outR[i] * 1.4);
  peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
}
const gain = 0.89 / peak; // ~ -1 dBFS
const pcmL = new Int16Array(LEN);
const pcmR = new Int16Array(LEN);
for (let i = 0; i < LEN; i++) {
  pcmL[i] = Math.round(clamp(outL[i] * gain, -1, 1) * 32767);
  pcmR[i] = Math.round(clamp(outR[i] * gain, -1, 1) * 32767);
}

// ---- Encode ----------------------------------------------------------------------------------
const enc = new Mp3Encoder(2, SR, 192);
const chunks = [];
for (let i = 0; i < LEN; i += 1152) {
  const mp3 = enc.encodeBuffer(pcmL.subarray(i, i + 1152), pcmR.subarray(i, i + 1152));
  if (mp3.length) chunks.push(Buffer.from(mp3));
}
const end = enc.flush();
if (end.length) chunks.push(Buffer.from(end));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, Buffer.concat(chunks));
console.log(
  `  music  theme_music.mp3  ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB  ${(LEN / SR).toFixed(1)} s  ` +
    `${BPM} BPM  peak-normalized x${gain.toFixed(2)}`,
);
