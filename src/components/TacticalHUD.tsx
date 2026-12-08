/**
 * Glassmorphism tactical HUD.
 *
 * Fed by the Zustand store (updated ~10 Hz from the simulation). Each widget subscribes to only
 * the fields it draws, so e.g. the radar re-rendering doesn't re-render the speedometer.
 */
import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatLapTime, useGameStore } from '../store/useGameStore';

const GLASS = {
  backgroundColor: 'rgba(14, 20, 32, 0.46)',
  borderColor: 'rgba(255, 255, 255, 0.16)',
  borderWidth: 1,
  borderRadius: 14,
} as const;

// ---------------------------------------------------------------------------------------------

const VitalsPanel = memo(function VitalsPanel() {
  const hp = useGameStore(s => s.hp);
  const maxHp = useGameStore(s => s.maxHp);
  const shield = useGameStore(s => s.shield);
  const hpPct = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
  const hpColor = hpPct > 0.5 ? '#46f0a0' : hpPct > 0.25 ? '#ffc94a' : '#ff4d5e';
  return (
    <View style={[GLASS, styles.vitals]}>
      <View style={styles.barRow}>
        <Text style={styles.barLabel}>HULL</Text>
        <View style={styles.barTrack}>
          <View style={[styles.barFill, { width: `${hpPct * 100}%`, backgroundColor: hpColor }]} />
        </View>
        <Text style={styles.barValue}>{Math.ceil(hp)}</Text>
      </View>
      <View style={styles.barRow}>
        <Text style={styles.barLabel}>ARMR</Text>
        <View style={styles.barTrack}>
          <View style={[styles.barFill, { width: `${(shield / 60) * 100}%`, backgroundColor: '#5fd8ff' }]} />
        </View>
        <Text style={styles.barValue}>{Math.floor(shield)}</Text>
      </View>
    </View>
  );
});

const SEGMENTS = 22;
const Speedometer = memo(function Speedometer() {
  const speed = useGameStore(s => s.speedKmh);
  const nitro = useGameStore(s => s.nitro);
  const lit = Math.round(Math.min(1, speed / 330) * SEGMENTS);
  return (
    <View style={[GLASS, styles.speedo]}>
      <View style={styles.segmentRow}>
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <View
            key={i}
            style={[
              styles.segment,
              { height: 6 + i * 0.9 },
              i < lit && { backgroundColor: i > SEGMENTS * 0.8 ? '#ff5a6a' : i > SEGMENTS * 0.55 ? '#ffc94a' : '#5fd8ff' },
            ]}
          />
        ))}
      </View>
      <View style={styles.speedRow}>
        <Text style={styles.speedValue}>{Math.round(speed)}</Text>
        <Text style={styles.speedUnit}>KM/H</Text>
      </View>
      <View style={styles.nitroTrack}>
        <View style={[styles.nitroFill, { width: `${nitro * 100}%` }]} />
        <Text style={styles.nitroLabel}>N₂O</Text>
      </View>
    </View>
  );
});

const RADAR_SIZE = 116;
const RADAR_RANGE = 110;
const Radar = memo(function Radar() {
  const radar = useGameStore(s => s.radar);
  const yaw = useGameStore(s => s.playerYaw);
  const half = RADAR_SIZE / 2;
  const scale = half / RADAR_RANGE;
  // Rotate world offsets into the player's frame: forward = up on the radar.
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = -fz;
  const rz = fx;
  const blips: React.ReactNode[] = [];
  for (let i = 0; i + 2 < radar.length; i += 3) {
    const dx = radar[i];
    const dz = radar[i + 1];
    const type = radar[i + 2];
    let x = (dx * rx + dz * rz) * scale;
    let y = (dx * fx + dz * fz) * scale;
    const len = Math.sqrt(x * x + y * y);
    const edge = half - 5;
    if (len > edge) {
      // Objectives pin to the rim so the player always knows where to go.
      if (type !== 2) continue;
      x = (x / len) * edge;
      y = (y / len) * edge;
    }
    const size = type === 2 ? 10 : 6;
    blips.push(
      <View
        key={i}
        style={[
          styles.blip,
          {
            left: half + x - size / 2,
            top: half - y - size / 2,
            width: size,
            height: size,
            borderRadius: type === 2 ? 2 : size / 2,
            backgroundColor: type === 0 ? '#ff4d5e' : type === 1 ? '#46f0a0' : '#5fd8ff',
          },
          // Only objectives are rotated; never pass `transform: undefined` (RN's diff chokes on it).
          type === 2 && styles.blipDiamond,
        ]}
      />,
    );
  }
  return (
    <View style={[GLASS, styles.radar, { width: RADAR_SIZE, height: RADAR_SIZE, borderRadius: half }]}>
      <View style={[styles.radarRing, { width: RADAR_SIZE * 0.5, height: RADAR_SIZE * 0.5, borderRadius: RADAR_SIZE * 0.25 }]} />
      <View style={styles.radarAxisH} />
      <View style={styles.radarAxisV} />
      {blips}
      <View style={styles.radarPlayer} />
    </View>
  );
});

const RING_DOTS = 40;
const CaptureRing = memo(function CaptureRing() {
  const pct = useGameStore(s => s.capturePct);
  const inZone = useGameStore(s => s.inZone);
  const R = 46;
  const lit = Math.floor((pct / 100) * RING_DOTS);
  return (
    <View style={styles.captureWrap}>
      <View style={{ width: R * 2 + 12, height: R * 2 + 12 }}>
        {Array.from({ length: RING_DOTS }, (_, i) => {
          const a = (i / RING_DOTS) * Math.PI * 2 - Math.PI / 2;
          return (
            <View
              key={i}
              style={[
                styles.ringDot,
                {
                  left: R + 6 + Math.cos(a) * R - 3,
                  top: R + 6 + Math.sin(a) * R - 3,
                  backgroundColor: i < lit ? (inZone ? '#46f0a0' : '#ffc94a') : 'rgba(255,255,255,0.15)',
                },
              ]}
            />
          );
        })}
        <View style={styles.ringCenter}>
          <Text style={styles.ringPct}>{Math.floor(pct)}%</Text>
          <Text style={styles.ringLabel}>CAPTURE</Text>
        </View>
      </View>
      <Text style={[styles.zoneHint, { color: inZone ? '#46f0a0' : '#ffc94a' }]}>
        {inZone ? 'HOLD POSITION' : 'RETURN TO CAPTURE ZONE'}
      </Text>
    </View>
  );
});

const FortObjective = memo(function FortObjective() {
  const phase = useGameStore(s => s.phase);
  const alive = useGameStore(s => s.enemiesAlive);
  const total = useGameStore(s => s.enemiesTotal);
  const wave = useGameStore(s => s.wave);
  return (
    <View style={[GLASS, styles.objective]}>
      <Text style={styles.objectiveTitle}>
        {phase === 'breach' ? 'PHASE 1 · BREACH & DESTROY' : phase === 'capture' ? 'PHASE 2 · CAPTURE THE FORT' : 'FORT SECURED'}
      </Text>
      <Text style={styles.objectiveBody}>
        {phase === 'breach'
          ? `Enemies Remaining: ${alive}/${total}`
          : phase === 'capture'
            ? `Reinforcement wave ${wave} · Hostiles: ${alive}`
            : 'Mission complete'}
      </Text>
    </View>
  );
});

const RaceObjective = memo(function RaceObjective() {
  const lap = useGameStore(s => s.lap);
  const total = useGameStore(s => s.totalLaps);
  const lapTime = useGameStore(s => s.lapTime);
  const best = useGameStore(s => s.bestLap);
  const last = useGameStore(s => s.lastLap);
  return (
    <View style={[GLASS, styles.objective]}>
      <Text style={styles.objectiveTitle}>
        LAP {lap}/{total}
      </Text>
      <Text style={styles.lapTime}>{formatLapTime(lapTime)}</Text>
      <Text style={styles.objectiveBody}>
        LAST {formatLapTime(last)} · BEST {formatLapTime(best)}
      </Text>
    </View>
  );
});

const DamageVignette = memo(function DamageVignette() {
  const flash = useGameStore(s => s.damageFlash);
  if (flash <= 0) return null;
  return <View pointerEvents="none" style={[styles.vignette, { opacity: Math.min(0.7, flash * 2.2) }]} />;
});

const ResultOverlay = memo(function ResultOverlay({ onRetry, onExit }: { onRetry: () => void; onExit: () => void }) {
  const result = useGameStore(s => s.missionResult);
  const mode = useGameStore(s => s.mode);
  const best = useGameStore(s => s.bestLap);
  if (result === 'none') return null;
  const win = result === 'victory';
  return (
    <View style={styles.resultScrim}>
      <View style={[GLASS, styles.resultCard, { borderColor: win ? '#46f0a0' : '#ff4d5e' }]}>
        <Text style={[styles.resultTitle, { color: win ? '#46f0a0' : '#ff4d5e' }]}>{win ? 'VICTORY' : 'DEFEAT'}</Text>
        <Text style={styles.resultBody}>
          {mode === 'fort'
            ? win
              ? 'Enemy fortress captured.'
              : 'Your vehicle was destroyed.'
            : win
              ? `Race complete · Best lap ${formatLapTime(best)}`
              : 'Race over.'}
        </Text>
        <View style={styles.resultButtons}>
          <Pressable style={[styles.resultBtn, styles.resultPrimary]} onPress={onRetry}>
            <Text style={styles.resultBtnText}>RETRY</Text>
          </Pressable>
          <Pressable style={styles.resultBtn} onPress={onExit}>
            <Text style={styles.resultBtnText}>GARAGE</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

const PauseOverlay = memo(function PauseOverlay({ onResume, onExit }: { onResume: () => void; onExit: () => void }) {
  const paused = useGameStore(s => s.paused);
  if (!paused) return null;
  return (
    <View style={styles.resultScrim}>
      <View style={[GLASS, styles.resultCard]}>
        <Text style={styles.resultTitle}>PAUSED</Text>
        <View style={styles.resultButtons}>
          <Pressable style={[styles.resultBtn, styles.resultPrimary]} onPress={onResume}>
            <Text style={styles.resultBtnText}>RESUME</Text>
          </Pressable>
          <Pressable style={styles.resultBtn} onPress={onExit}>
            <Text style={styles.resultBtnText}>GARAGE</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

// ---------------------------------------------------------------------------------------------

export interface TacticalHUDProps {
  onRetry: () => void;
  onExit: () => void;
  onPause: () => void;
  onResume: () => void;
}

export function TacticalHUD({ onRetry, onExit, onPause, onResume }: TacticalHUDProps) {
  const mode = useGameStore(s => s.mode);
  const phase = useGameStore(s => s.phase);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <DamageVignette />
      <View style={styles.topRow} pointerEvents="box-none">
        <VitalsPanel />
        <View style={styles.topCenter} pointerEvents="none">
          {mode === 'fort' ? <FortObjective /> : <RaceObjective />}
          {mode === 'fort' && phase === 'capture' ? <CaptureRing /> : null}
        </View>
        <View style={styles.topRight} pointerEvents="box-none">
          <Pressable onPress={onPause} style={[GLASS, styles.pauseBtn]} hitSlop={10}>
            <View style={styles.pauseBar} />
            <View style={styles.pauseBar} />
          </Pressable>
          <Radar />
        </View>
      </View>
      <View style={styles.bottomCenter} pointerEvents="none">
        <Speedometer />
      </View>
      <PauseOverlay onResume={onResume} onExit={onExit} />
      <ResultOverlay onRetry={onRetry} onExit={onExit} />
    </View>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingHorizontal: 18, paddingTop: 12 },
  topCenter: { position: 'absolute', left: 0, right: 0, top: 12, alignItems: 'center' },
  topRight: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  vitals: { width: 230, paddingHorizontal: 12, paddingVertical: 9, gap: 6 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barLabel: { width: 44, color: 'rgba(220,235,255,0.8)', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 4 },
  barValue: { width: 32, textAlign: 'right', color: '#fff', fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] },
  speedo: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, alignItems: 'center', minWidth: 240 },
  segmentRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 28 },
  segment: { width: 6, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.12)' },
  speedRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 2 },
  speedValue: { color: '#fff', fontSize: 34, fontWeight: '900', fontVariant: ['tabular-nums'] },
  speedUnit: { color: 'rgba(220,235,255,0.7)', fontSize: 11, fontWeight: '800', letterSpacing: 1.5 },
  nitroTrack: { width: 200, height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden', justifyContent: 'center' },
  nitroFill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: '#4fa8ff' },
  nitroLabel: { alignSelf: 'center', color: '#fff', fontSize: 8, fontWeight: '900', letterSpacing: 1 },
  bottomCenter: { position: 'absolute', bottom: 14, left: 0, right: 0, alignItems: 'center' },
  radar: { overflow: 'hidden' },
  radarRing: { position: 'absolute', left: RADAR_SIZE * 0.25, top: RADAR_SIZE * 0.25, borderWidth: 1, borderColor: 'rgba(95,216,255,0.25)' },
  radarAxisH: { position: 'absolute', left: 0, right: 0, top: RADAR_SIZE / 2, height: 1, backgroundColor: 'rgba(95,216,255,0.18)' },
  radarAxisV: { position: 'absolute', top: 0, bottom: 0, left: RADAR_SIZE / 2, width: 1, backgroundColor: 'rgba(95,216,255,0.18)' },
  radarPlayer: {
    position: 'absolute',
    left: RADAR_SIZE / 2 - 5,
    top: RADAR_SIZE / 2 - 7,
    width: 0,
    height: 0,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderBottomWidth: 12,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#ffffff',
  },
  blip: { position: 'absolute' },
  blipDiamond: { transform: [{ rotate: '45deg' }] },
  objective: { paddingHorizontal: 16, paddingVertical: 7, alignItems: 'center' },
  objectiveTitle: { color: '#ffd24a', fontSize: 12, fontWeight: '900', letterSpacing: 1.5 },
  objectiveBody: { color: 'rgba(235,242,255,0.9)', fontSize: 12, fontWeight: '700', marginTop: 2 },
  lapTime: { color: '#fff', fontSize: 22, fontWeight: '900', fontVariant: ['tabular-nums'] },
  captureWrap: { alignItems: 'center', marginTop: 8 },
  ringDot: { position: 'absolute', width: 6, height: 6, borderRadius: 3 },
  ringCenter: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  ringPct: { color: '#fff', fontSize: 22, fontWeight: '900' },
  ringLabel: { color: 'rgba(220,235,255,0.75)', fontSize: 8, fontWeight: '800', letterSpacing: 1.5 },
  zoneHint: { fontSize: 11, fontWeight: '900', letterSpacing: 1.2, marginTop: 4 },
  vignette: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderWidth: 26, borderColor: 'rgba(255, 30, 50, 0.9)' },
  pauseBtn: { width: 40, height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  pauseBar: { width: 4, height: 14, borderRadius: 2, backgroundColor: '#fff' },
  resultScrim: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  resultCard: { paddingHorizontal: 36, paddingVertical: 24, alignItems: 'center', minWidth: 320, backgroundColor: 'rgba(14,20,32,0.82)' },
  resultTitle: { color: '#fff', fontSize: 40, fontWeight: '900', letterSpacing: 4 },
  resultBody: { color: 'rgba(235,242,255,0.9)', fontSize: 14, fontWeight: '600', marginTop: 6 },
  resultButtons: { flexDirection: 'row', gap: 14, marginTop: 20 },
  resultBtn: { paddingHorizontal: 26, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)' },
  resultPrimary: { backgroundColor: 'rgba(70,240,160,0.25)', borderColor: '#46f0a0' },
  resultBtnText: { color: '#fff', fontSize: 14, fontWeight: '900', letterSpacing: 2 },
});
