/**
 * Global game/HUD state (Zustand).
 *
 * The simulation runs on the Filament render thread and pushes a HudSnapshot here at ~10 Hz, so
 * React re-renders the HUD at most 10x per second regardless of the 60 fps render loop. Components
 * should subscribe with narrow selectors (e.g. `useGameStore(s => s.hp)`).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { CATALOG } from '../engine/vehicleCatalog';
import type { FortPhase, GameMode, HudSnapshot, MissionResult, VehicleId } from '../types/game';

const BEST_LAP_KEY = (vehicleId: VehicleId) => `fortstrike.bestLap.${vehicleId}`;
const MUSIC_KEY = 'fortstrike.musicOn';
const VEHICLE_IDS = CATALOG.map(e => e.id);
const emptyBestLaps = () => Object.fromEntries(VEHICLE_IDS.map(id => [id, 0])) as Record<VehicleId, number>;

export type Screen = 'splash' | 'garage' | 'arena';

export interface GameStore {
  screen: Screen;
  mode: GameMode;
  vehicleId: VehicleId;
  /** Changes every launch/retry; the render thread rebuilds the simulation when it changes. */
  sessionId: string;
  paused: boolean;

  // HUD (throttled from the sim)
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
  radar: number[];
  playerYaw: number;
  damageFlash: number;

  /** Persisted best lap per vehicle (seconds, 0 = none). */
  bestLaps: Record<VehicleId, number>;
  /** Persisted theme-music preference. */
  musicOn: boolean;

  enterGarage: () => void;
  toggleMusic: () => void;
  loadSettings: () => Promise<void>;
  selectVehicle: (id: VehicleId) => void;
  setMode: (mode: GameMode) => void;
  launchMission: () => void;
  retryMission: () => void;
  exitToGarage: () => void;
  setPaused: (paused: boolean) => void;
  applyHud: (hud: HudSnapshot) => void;
  loadBestLaps: () => Promise<void>;
  recordLap: (seconds: number) => Promise<void>;
}

const HUD_DEFAULTS = {
  hp: 1,
  maxHp: 1,
  shield: 0,
  nitro: 0,
  ammo: 0,
  missileCooldown: 0,
  speedKmh: 0,
  capturePct: 0,
  inZone: false,
  phase: 'breach' as FortPhase,
  wave: 0,
  enemiesAlive: 0,
  enemiesTotal: 0,
  lap: 1,
  totalLaps: 3,
  lapTime: 0,
  lastLap: 0,
  bestLap: 0,
  missionResult: 'none' as MissionResult,
  radar: [] as number[],
  playerYaw: 0,
  damageFlash: 0,
};

const newSessionId = () => `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

export const useGameStore = create<GameStore>((set, get) => ({
  screen: 'splash',
  mode: 'fort',
  vehicleId: 'interceptor',
  sessionId: newSessionId(),
  paused: false,
  ...HUD_DEFAULTS,
  bestLaps: emptyBestLaps(),
  musicOn: true,

  enterGarage: () => set({ screen: 'garage' }),
  toggleMusic: () => {
    const musicOn = !get().musicOn;
    set({ musicOn });
    AsyncStorage.setItem(MUSIC_KEY, musicOn ? '1' : '0').catch(() => undefined);
  },
  loadSettings: async () => {
    try {
      const v = await AsyncStorage.getItem(MUSIC_KEY);
      if (v != null) set({ musicOn: v === '1' });
    } catch {
      // defaults apply
    }
  },

  selectVehicle: id => set({ vehicleId: id }),
  setMode: mode => set({ mode }),
  launchMission: () =>
    set({
      screen: 'arena',
      sessionId: newSessionId(),
      paused: false,
      ...HUD_DEFAULTS,
      bestLap: get().bestLaps[get().vehicleId],
    }),
  retryMission: () =>
    set({ sessionId: newSessionId(), paused: false, ...HUD_DEFAULTS, bestLap: get().bestLaps[get().vehicleId] }),
  exitToGarage: () => set({ screen: 'garage', paused: false, ...HUD_DEFAULTS }),
  setPaused: paused => set({ paused }),
  applyHud: hud => set(hud),

  loadBestLaps: async () => {
    try {
      const values = await Promise.all(VEHICLE_IDS.map(id => AsyncStorage.getItem(BEST_LAP_KEY(id))));
      const bestLaps = emptyBestLaps();
      VEHICLE_IDS.forEach((id, i) => {
        bestLaps[id] = Number(values[i]) || 0;
      });
      set({ bestLaps });
    } catch {
      // Storage unavailable: best laps simply won't persist this session.
    }
  },

  recordLap: async seconds => {
    const { vehicleId, bestLaps } = get();
    const prev = bestLaps[vehicleId];
    if (seconds <= 0 || (prev > 0 && seconds >= prev)) return;
    set({ bestLaps: { ...bestLaps, [vehicleId]: seconds } });
    try {
      await AsyncStorage.setItem(BEST_LAP_KEY(vehicleId), String(seconds));
    } catch {
      // ignore persistence failures
    }
  },
}));

export function formatLapTime(seconds: number): string {
  if (!(seconds > 0)) return '--:--.---';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds * 1000) % 1000);
  return `${m}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}
