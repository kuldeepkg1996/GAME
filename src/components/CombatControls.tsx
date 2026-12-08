/**
 * Right-thumb cluster: Gas, Brake/Drift, Nitro, Autocannon (hold) and Missile (tap, with cooldown).
 *
 * Every button is its own GestureDetector, so RNGH tracks each finger independently: you can hold
 * Gas + Fire + steer at the same time (RN's Pressable responder system only allows one touch).
 * Press visuals animate on the UI thread; state changes hop to JS via scheduleOnRN.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useGameStore } from '../store/useGameStore';

export type ControlButton = 'gas' | 'brake' | 'nitro' | 'fire' | 'missile';

interface HoldButtonProps {
  id: ControlButton;
  label: string;
  sub?: string;
  size: number;
  color: string;
  style?: ViewStyle;
  onChange: (id: ControlButton, down: boolean) => void;
  children?: React.ReactNode;
}

function HoldButton({ id, label, sub, size, color, style, onChange, children }: HoldButtonProps) {
  const pressed = useSharedValue(0);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .onBegin(() => {
          pressed.value = withTiming(1, { duration: 60 });
          scheduleOnRN(onChange, id, true);
        })
        .onFinalize(() => {
          pressed.value = withTiming(0, { duration: 120 });
          scheduleOnRN(onChange, id, false);
        }),
    [id, onChange, pressed],
  );
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - pressed.value * 0.08 }],
    backgroundColor: pressed.value > 0.5 ? `${color}88` : 'rgba(12, 18, 28, 0.42)',
  }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[
          styles.button,
          { width: size, height: size, borderRadius: size / 2, borderColor: color, shadowColor: color },
          style,
          animated,
        ]}>
        <Text style={[styles.label, { color }]}>{label}</Text>
        {sub ? <Text style={styles.sub}>{sub}</Text> : null}
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

function MissileCooldown() {
  const cd = useGameStore(s => s.missileCooldown);
  if (cd <= 0) return <Text style={styles.ready}>READY</Text>;
  return <Text style={styles.cooldown}>{cd.toFixed(1)}s</Text>;
}

function AmmoCount() {
  const ammo = useGameStore(s => s.ammo);
  return <Text style={[styles.sub, ammo < 60 && styles.low]}>{ammo}</Text>;
}

export interface CombatControlsProps {
  onChange: (id: ControlButton, down: boolean) => void;
  showWeapons: boolean;
}

export function CombatControls({ onChange, showWeapons }: CombatControlsProps) {
  return (
    <View style={styles.cluster} pointerEvents="box-none">
      <View style={styles.row} pointerEvents="box-none">
        {showWeapons ? (
          <HoldButton id="missile" label="MSL" size={64} color="#ff9a3c" onChange={onChange} style={styles.gap}>
            <MissileCooldown />
          </HoldButton>
        ) : null}
        <HoldButton id="nitro" label="N₂O" sub="BOOST" size={64} color="#5fb8ff" onChange={onChange} />
      </View>
      <View style={styles.row} pointerEvents="box-none">
        {showWeapons ? (
          <HoldButton id="fire" label="FIRE" size={82} color="#ffd24a" onChange={onChange} style={styles.gap}>
            <AmmoCount />
          </HoldButton>
        ) : null}
        <HoldButton id="brake" label="BRK" sub="DRIFT" size={66} color="#ff5a6a" onChange={onChange} style={styles.gap} />
        <HoldButton id="gas" label="GAS" size={88} color="#46f0a0" onChange={onChange} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cluster: { alignItems: 'flex-end', gap: 10 },
  row: { flexDirection: 'row', alignItems: 'flex-end' },
  gap: { marginRight: 12 },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    shadowOpacity: 0.6,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
  },
  label: { fontSize: 15, fontWeight: '900', letterSpacing: 1 },
  sub: { color: 'rgba(230,240,255,0.75)', fontSize: 9, fontWeight: '700', letterSpacing: 1, marginTop: 1 },
  low: { color: '#ff6b6b' },
  ready: { color: '#ffd9a8', fontSize: 8, fontWeight: '800', marginTop: 1 },
  cooldown: { color: '#ffffff', fontSize: 11, fontWeight: '800', marginTop: 1 },
});
