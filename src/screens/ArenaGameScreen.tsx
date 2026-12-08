/**
 * Fullscreen arena: HD 3D viewport + HUD + touch controls.
 *
 * Input path: gesture (UI thread) -> scheduleOnRN -> `controls` ref (JS) -> worklets-core shared
 * value -> read once per frame by the simulation on the Filament render thread.
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSharedValue } from 'react-native-worklets-core';
import { soundManager } from '../audio/soundManager';
import { CombatControls, type ControlButton } from '../components/CombatControls';
import { HDGameScene } from '../components/HDGameScene';
import { TacticalHUD } from '../components/TacticalHUD';
import { VirtualJoystick } from '../components/VirtualJoystick';
import { EV_LAP, EVENT_STRIDE } from '../engine/gameSim';
import { VEHICLES } from '../engine/vehicleDynamics';
import { useGameStore } from '../store/useGameStore';
import type { ControlInput, HudSnapshot } from '../types/game';

const DEAD_ZONE = 0.12;

/** Dead zone + slight expo curve for finer control near center. */
function shapeAxis(v: number): number {
  const a = Math.abs(v);
  if (a < DEAD_ZONE) return 0;
  const n = (a - DEAD_ZONE) / (1 - DEAD_ZONE);
  return Math.sign(v) * (0.35 * n + 0.65 * n * n);
}

export function ArenaGameScreen() {
  const insets = useSafeAreaInsets();
  const mode = useGameStore(s => s.mode);
  const vehicleId = useGameStore(s => s.vehicleId);
  const sessionId = useGameStore(s => s.sessionId);
  const bestLap = useGameStore(s => s.bestLap);
  const applyHud = useGameStore(s => s.applyHud);
  const recordLap = useGameStore(s => s.recordLap);
  const retry = useGameStore(s => s.retryMission);
  const exit = useGameStore(s => s.exitToGarage);
  const setPaused = useGameStore(s => s.setPaused);

  const controls = useRef<ControlInput>({
    steer: 0,
    throttle: 0,
    gas: false,
    brake: false,
    nitro: false,
    fire: false,
    missileSeq: 0,
    paused: false,
  });
  const input = useSharedValue<ControlInput>({ ...controls.current });
  const push = useCallback(() => {
    input.value = { ...controls.current };
  }, [input]);

  // Reset held inputs whenever a new session starts.
  useEffect(() => {
    controls.current = { ...controls.current, steer: 0, throttle: 0, gas: false, brake: false, nitro: false, fire: false, paused: false };
    push();
  }, [sessionId, push]);

  const onStick = useCallback(
    (x: number, y: number) => {
      controls.current.steer = shapeAxis(x);
      controls.current.throttle = shapeAxis(-y);
      push();
    },
    [push],
  );

  const onButton = useCallback(
    (id: ControlButton, down: boolean) => {
      const c = controls.current;
      if (id === 'missile') {
        if (down) c.missileSeq++;
      } else {
        c[id] = down;
      }
      push();
    },
    [push],
  );

  const topSpeedKmh = VEHICLES[vehicleId].topSpeedKmh;
  const onHud = useCallback(
    (hudJson: string) => {
      const hud = JSON.parse(hudJson) as HudSnapshot;
      applyHud(hud);
      soundManager.updateEngine(hud.speedKmh / topSpeedKmh, controls.current.nitro);
    },
    [applyHud, topSpeedKmh],
  );

  const onEvents = useCallback(
    (eventsJson: string) => {
      const events = JSON.parse(eventsJson) as number[];
      soundManager.handleEvents(events);
      for (let i = 0; i + EVENT_STRIDE - 1 < events.length; i += EVENT_STRIDE) {
        if (events[i] === EV_LAP) recordLap(events[i + 3]);
      }
    },
    [recordLap],
  );

  useEffect(() => {
    soundManager.load();
    soundManager.startEngine();
    return () => soundManager.stopEngine();
  }, []);

  const pause = useCallback(() => {
    setPaused(true);
    controls.current.paused = true;
    push();
  }, [setPaused, push]);
  const resume = useCallback(() => {
    setPaused(false);
    controls.current.paused = false;
    push();
  }, [setPaused, push]);

  return (
    <View style={styles.root}>
      <HDGameScene
        mode={mode}
        vehicleId={vehicleId}
        sessionId={sessionId}
        bestLap={bestLap}
        input={input}
        onHud={onHud}
        onEvents={onEvents}
      />
      <TacticalHUD onRetry={retry} onExit={exit} onPause={pause} onResume={resume} />
      <View style={[styles.left, { left: insets.left + 28 }]} pointerEvents="box-none">
        <VirtualJoystick onChange={onStick} />
      </View>
      <View style={[styles.right, { right: insets.right + 22 }]} pointerEvents="box-none">
        <CombatControls onChange={onButton} showWeapons />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  left: { position: 'absolute', bottom: 26 },
  right: { position: 'absolute', bottom: 18 },
});
