/**
 * Garage & Mission Hub: 3D turntable, vehicle selector (cars + bikes), real-world spec sheet,
 * game ratings, mission selection and launch.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VEHICLE_PHOTOS } from '../assets/photos/credits';
import { GaragePreview3D } from '../components/GaragePreview3D';
import { CATALOG, CATALOG_BY_ID, type CatalogEntry } from '../engine/vehicleCatalog';
import { VEHICLES } from '../engine/vehicleDynamics';
import { formatLapTime, useGameStore } from '../store/useGameStore';
import type { GameMode } from '../types/game';

const STAT_KEYS = [
  ['speed', 'SPEED'],
  ['handling', 'HANDLING'],
  ['armor', 'ARMOR'],
  ['firepower', 'FIREPOWER'],
] as const;

const MODES: { id: GameMode; title: string; tag: string; body: string }[] = [
  { id: 'race', title: 'CIRCUIT RACE', tag: 'MODE A', body: '3 laps · checkpoints · boost pads · dirt sector' },
  { id: 'fort', title: 'FORT ASSAULT', tag: 'MODE B', body: 'Breach, destroy defenses, hold the courtyard 20 s' },
];

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

function specRows(e: CatalogEntry): { label: string; value: string; note?: string }[] {
  const s = e.spec;
  return [
    { label: 'POWER', value: `${fmt(s.powerPs)} PS`, note: s.powerRpm ? `@ ${fmt(s.powerRpm)} rpm` : undefined },
    { label: 'TORQUE', value: `${fmt(s.torqueNm)} Nm`, note: s.torqueRpm ? `@ ${fmt(s.torqueRpm)} rpm` : undefined },
    {
      label: '0–100 KM/H',
      value: s.zeroTo100 ? `${s.zeroTo100.toFixed(1)} s` : '—',
      note: s.zeroTo100 ? undefined : 'not published',
    },
    {
      label: 'TOP SPEED',
      value: `${s.estimated?.topSpeed ? '≈' : ''}${fmt(s.topSpeedKmh)} km/h`,
      note: s.estimated?.topSpeed ? 'estimate' : s.topSpeedNote,
    },
    { label: 'WEIGHT', value: `${fmt(s.weightKg)} kg`, note: s.weightNote },
    { label: 'DRIVE', value: s.drivetrain === 'chain' ? 'Chain' : s.drivetrain, note: s.gearbox },
  ];
}

export function GarageHubScreen() {
  const insets = useSafeAreaInsets();
  const vehicleId = useGameStore(s => s.vehicleId);
  const mode = useGameStore(s => s.mode);
  const bestLaps = useGameStore(s => s.bestLaps);
  const selectVehicle = useGameStore(s => s.selectVehicle);
  const setMode = useGameStore(s => s.setMode);
  const launch = useGameStore(s => s.launchMission);
  const loadBestLaps = useGameStore(s => s.loadBestLaps);
  const musicOn = useGameStore(s => s.musicOn);
  const toggleMusic = useGameStore(s => s.toggleMusic);

  useEffect(() => {
    loadBestLaps();
  }, [loadBestLaps]);

  const entry = CATALOG_BY_ID[vehicleId];
  const photo = VEHICLE_PHOTOS[vehicleId];
  const [view, setView] = useState<'photo' | '3d'>('photo');
  const showPhoto = photo != null && view === 'photo';
  const cfg = VEHICLES[vehicleId];
  const rows = useMemo(() => specRows(entry), [entry]);
  const cars = CATALOG.filter(e => e.kind === 'car');
  const bikes = CATALOG.filter(e => e.kind === 'bike');

  const chip = (e: CatalogEntry) => {
    const active = e.id === vehicleId;
    return (
      <Pressable key={e.id} onPress={() => selectVehicle(e.id)} style={[styles.chip, active && styles.chipActive]}>
        <Text style={[styles.chipBrand, active && styles.chipBrandActive]} numberOfLines={1}>
          {e.original ? 'FORTSTRIKE' : e.spec.brand.toUpperCase()}
        </Text>
        <Text style={[styles.chipModel, active && styles.chipModelActive]} numberOfLines={1}>
          {e.spec.model}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <View style={styles.preview}>
        {showPhoto && photo ? (
          <>
            <Image source={photo.image} style={styles.photo} resizeMode="cover" />
            {/* Legibility scrims for the overlaid text (top title, bottom selector). */}
            <View style={[styles.scrim, styles.scrimTop]} pointerEvents="none" />
            <View style={[styles.scrim, styles.scrimBottom]} pointerEvents="none" />
          </>
        ) : (
          <GaragePreview3D vehicleId={vehicleId} />
        )}
        <View style={[styles.previewOverlay, { paddingLeft: insets.left + 20 }]} pointerEvents="box-none">
          <View pointerEvents="none">
            <Text style={styles.brand}>{entry.original ? 'FORTSTRIKE ORIGINAL' : entry.spec.brand.toUpperCase()}</Text>
            <Text style={styles.vehicleName} numberOfLines={1}>
              {entry.spec.model}
            </Text>
            <Text style={styles.vehicleSub} numberOfLines={1}>
              {entry.spec.year} · {entry.spec.engine}
            </Text>
          </View>
          <View style={styles.topRight}>
            {photo ? (
              <View style={styles.segment}>
                {(['photo', '3d'] as const).map(v => (
                  <Pressable key={v} onPress={() => setView(v)} style={[styles.segBtn, view === v && styles.segBtnActive]} hitSlop={6}>
                    <Text style={[styles.segText, view === v && styles.segTextActive]}>{v === 'photo' ? 'PHOTO' : '3D'}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Pressable onPress={toggleMusic} style={styles.musicBtn} hitSlop={10}>
              <Text style={[styles.musicText, !musicOn && styles.musicOff]}>{musicOn ? '♪ MUSIC ON' : '♪ MUSIC OFF'}</Text>
            </Pressable>
          </View>
          {showPhoto && photo ? (
            <Pressable style={styles.credit} onPress={() => Linking.openURL(photo.credit.source)} hitSlop={6}>
              <Text style={styles.creditText} numberOfLines={1}>
                📷 {photo.credit.caption} — {photo.credit.author} · {photo.credit.license} · Wikimedia Commons
              </Text>
            </Pressable>
          ) : null}
          <View style={styles.selector}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.selectorRow}>
              <Text style={styles.groupLabel}>CARS</Text>
              {cars.map(chip)}
              <Text style={[styles.groupLabel, styles.groupGap]}>BIKES</Text>
              {bikes.map(chip)}
            </ScrollView>
          </View>
        </View>
      </View>

      <View style={[styles.panel, { paddingRight: insets.right + 16 }]}>
        <ScrollView style={styles.panelScroll} showsVerticalScrollIndicator={false}>
          <Text style={styles.sectionTitle}>SPECIFICATIONS</Text>
          <View style={styles.specGrid}>
            {rows.map(r => (
              <View key={r.label} style={styles.specCell}>
                <Text style={styles.specLabel}>{r.label}</Text>
                <Text style={styles.specValue}>{r.value}</Text>
                {r.note ? (
                  <Text style={styles.specNote} numberOfLines={1}>
                    {r.note}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
          <Text style={styles.source} numberOfLines={2}>
            {entry.original ? 'Fictional FortStrike vehicle' : `Source: ${entry.spec.source}`}
          </Text>

          <Text style={[styles.sectionTitle, styles.mt]}>IN-GAME RATING</Text>
          {STAT_KEYS.map(([key, label]) => (
            <View key={key} style={styles.statRow}>
              <Text style={styles.statLabel}>{label}</Text>
              <View style={styles.statTrack}>
                <View style={[styles.statFill, { width: `${cfg.stats[key] * 10}%` }]} />
              </View>
            </View>
          ))}

          <Text style={[styles.sectionTitle, styles.mt]}>MISSION</Text>
          <View style={styles.modes}>
            {MODES.map(m => (
              <Pressable key={m.id} onPress={() => setMode(m.id)} style={[styles.modeCard, m.id === mode && styles.modeActive]}>
                <Text style={styles.modeTag}>{m.tag}</Text>
                <Text style={styles.modeTitle}>{m.title}</Text>
                <Text style={styles.modeBody}>{m.body}</Text>
                {m.id === 'race' ? <Text style={styles.best}>BEST {formatLapTime(bestLaps[vehicleId])}</Text> : null}
              </Pressable>
            ))}
          </View>
        </ScrollView>
        <Pressable style={styles.launch} onPress={launch}>
          <Text style={styles.launchText}>LAUNCH MISSION</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: '#070b12' },
  preview: { flex: 1.25 },
  previewOverlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, paddingTop: 16 },
  brand: { color: '#46f0a0', fontSize: 11, fontWeight: '900', letterSpacing: 4 },
  vehicleName: { color: '#fff', fontSize: 26, fontWeight: '900', marginTop: 2, marginRight: 120 },
  vehicleSub: { color: 'rgba(220,235,255,0.65)', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginRight: 20 },
  photo: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, width: '100%', height: '100%' },
  scrim: { position: 'absolute', left: 0, right: 0 },
  scrimTop: { top: 0, height: 96, backgroundColor: 'rgba(5,8,14,0.55)' },
  scrimBottom: { bottom: 0, height: 96, backgroundColor: 'rgba(5,8,14,0.6)' },
  topRight: { position: 'absolute', top: 14, right: 14, alignItems: 'flex-end', gap: 8 },
  segment: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    backgroundColor: 'rgba(14,20,32,0.6)',
    overflow: 'hidden',
  },
  segBtn: { paddingHorizontal: 12, paddingVertical: 6 },
  segBtnActive: { backgroundColor: 'rgba(70,240,160,0.25)' },
  segText: { color: 'rgba(220,235,255,0.6)', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  segTextActive: { color: '#fff' },
  credit: { position: 'absolute', left: 16, right: 16, bottom: 74 },
  creditText: { color: 'rgba(235,242,255,0.75)', fontSize: 9, fontWeight: '600', textAlign: 'right' },
  musicBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(127,243,255,0.5)',
    backgroundColor: 'rgba(14,20,32,0.6)',
  },
  musicText: { color: '#7ff3ff', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  musicOff: { color: 'rgba(220,235,255,0.45)' },
  selector: { position: 'absolute', left: 0, right: 0, bottom: 10 },
  selectorRow: { paddingHorizontal: 16, alignItems: 'center', gap: 6 },
  groupLabel: { color: 'rgba(220,235,255,0.45)', fontSize: 9, fontWeight: '900', letterSpacing: 2, marginRight: 2 },
  groupGap: { marginLeft: 10 },
  chip: {
    width: 124,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    backgroundColor: 'rgba(14,20,32,0.62)',
  },
  chipActive: { borderColor: '#46f0a0', backgroundColor: 'rgba(70,240,160,0.18)' },
  chipBrand: { color: 'rgba(220,235,255,0.5)', fontSize: 8, fontWeight: '900', letterSpacing: 1.2 },
  chipBrandActive: { color: '#46f0a0' },
  chipModel: { color: 'rgba(235,242,255,0.85)', fontSize: 11, fontWeight: '800', marginTop: 1 },
  chipModelActive: { color: '#fff' },
  panel: {
    flex: 1,
    paddingLeft: 16,
    paddingTop: 12,
    paddingBottom: 12,
    backgroundColor: 'rgba(14,20,32,0.94)',
    borderLeftWidth: 1,
    borderLeftColor: 'rgba(255,255,255,0.08)',
  },
  panelScroll: { flex: 1, marginBottom: 8 },
  sectionTitle: { color: 'rgba(220,235,255,0.55)', fontSize: 10, fontWeight: '900', letterSpacing: 2, marginBottom: 6 },
  mt: { marginTop: 10 },
  specGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6 },
  specCell: { width: '50%', paddingRight: 8 },
  specLabel: { color: 'rgba(220,235,255,0.5)', fontSize: 8.5, fontWeight: '900', letterSpacing: 1.2 },
  specValue: { color: '#fff', fontSize: 15, fontWeight: '900', fontVariant: ['tabular-nums'] },
  specNote: { color: 'rgba(127,243,255,0.75)', fontSize: 9, fontWeight: '600' },
  source: { color: 'rgba(220,235,255,0.35)', fontSize: 8.5, marginTop: 6 },
  statRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  statLabel: { width: 72, color: '#fff', fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  statTrack: { flex: 1, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.08)', overflow: 'hidden' },
  statFill: { height: '100%', borderRadius: 3, backgroundColor: '#46f0a0' },
  modes: { flexDirection: 'row', gap: 8 },
  modeCard: {
    flex: 1,
    padding: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  modeActive: { borderColor: '#ffd24a', backgroundColor: 'rgba(255,210,74,0.1)' },
  modeTag: { color: '#ffd24a', fontSize: 8, fontWeight: '900', letterSpacing: 2 },
  modeTitle: { color: '#fff', fontSize: 12, fontWeight: '900', marginTop: 1 },
  modeBody: { color: 'rgba(220,235,255,0.7)', fontSize: 9, marginTop: 3, lineHeight: 12 },
  best: { color: '#5fd8ff', fontSize: 8.5, fontWeight: '800', marginTop: 4, letterSpacing: 1 },
  launch: {
    height: 44,
    borderRadius: 12,
    backgroundColor: '#46f0a0',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#46f0a0',
    shadowOpacity: 0.6,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
  },
  launchText: { color: '#06281a', fontSize: 15, fontWeight: '900', letterSpacing: 3 },
});
