/**
 * Left-thumb analog stick (steering X / throttle Y).
 *
 * Gesture tracking and knob animation run entirely on the UI thread (RNGH Pan gesture +
 * Reanimated shared values), so the stick stays at 60/120 fps even if JS is busy. Only the
 * normalized value is forwarded to JS (scheduleOnRN), which writes it into the sim's input.
 *
 * Note: gesture callbacks are auto-workletized by the react-native-worklets Babel plugin;
 * do not add 'worklet' directives here (see babel.config.js).
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

export interface VirtualJoystickProps {
  /** Radius of the base in px. */
  radius?: number;
  /** x: -1 (left) .. 1 (right); y: -1 (up/forward) .. 1 (down/back). */
  onChange: (x: number, y: number) => void;
}

const SPRING = { damping: 16, stiffness: 260, mass: 0.6 };

export function VirtualJoystick({ radius = 72, onChange }: VirtualJoystickProps) {
  const knobX = useSharedValue(0);
  const knobY = useSharedValue(0);
  const pressed = useSharedValue(0);
  const knobRadius = radius * 0.42;

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .onBegin(e => {
          pressed.value = 1;
          let dx = e.x - radius;
          let dy = e.y - radius;
          const len = Math.sqrt(dx * dx + dy * dy);
          if (len > radius) {
            dx = (dx / len) * radius;
            dy = (dy / len) * radius;
          }
          knobX.value = dx;
          knobY.value = dy;
          scheduleOnRN(onChange, dx / radius, dy / radius);
        })
        .onUpdate(e => {
          let dx = e.x - radius;
          let dy = e.y - radius;
          const len = Math.sqrt(dx * dx + dy * dy);
          if (len > radius) {
            dx = (dx / len) * radius;
            dy = (dy / len) * radius;
          }
          knobX.value = dx;
          knobY.value = dy;
          scheduleOnRN(onChange, dx / radius, dy / radius);
        })
        .onFinalize(() => {
          pressed.value = 0;
          knobX.value = withSpring(0, SPRING);
          knobY.value = withSpring(0, SPRING);
          scheduleOnRN(onChange, 0, 0);
        }),
    [radius, onChange, pressed, knobX, knobY],
  );

  const knobStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: knobX.value }, { translateY: knobY.value }, { scale: pressed.value ? 1.08 : 1 }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: pressed.value ? 1 : 0.65,
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.base, { width: radius * 2, height: radius * 2, borderRadius: radius }, ringStyle]}>
        <View style={[styles.cross, { width: radius * 1.4 }]} />
        <View style={[styles.cross, { width: radius * 1.4, transform: [{ rotate: '90deg' }] }]} />
        <Animated.View
          style={[
            styles.knob,
            { width: knobRadius * 2, height: knobRadius * 2, borderRadius: knobRadius },
            knobStyle,
          ]}
        />
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(12, 18, 28, 0.38)',
    borderWidth: 1.5,
    borderColor: 'rgba(120, 220, 255, 0.35)',
  },
  cross: {
    position: 'absolute',
    height: 1,
    backgroundColor: 'rgba(120, 220, 255, 0.18)',
  },
  knob: {
    backgroundColor: 'rgba(120, 220, 255, 0.55)',
    borderWidth: 2,
    borderColor: 'rgba(220, 248, 255, 0.9)',
    shadowColor: '#5fd8ff',
    shadowOpacity: 0.8,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
  },
});
