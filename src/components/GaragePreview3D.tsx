/**
 * Interactive 360° showroom turntable for the selected vehicle.
 *
 * Drag horizontally to spin the vehicle; when released it keeps its momentum and eases back into a
 * slow auto-rotation. This file owns the gesture (UI thread, Reanimated Babel plugin); the Filament
 * scene lives in GarageShowroomScene.tsx (render thread, worklets-core Babel plugin).
 */
import React, { useCallback, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-worklets-core';
import { scheduleOnRN } from 'react-native-worklets';
import type { VehicleId } from '../types/game';
import { GarageShowroomScene, type TurntableInput } from './GarageShowroomScene';

export interface GaragePreview3DProps {
  vehicleId: VehicleId;
}

export function GaragePreview3D({ vehicleId }: GaragePreview3DProps) {
  const turntable = useSharedValue<TurntableInput>({ dragYaw: 0, dragging: false });

  // Gesture runs on the UI thread; deltas hop to JS and into the worklets-core shared value that
  // the Filament render thread reads.
  const onDrag = useCallback(
    (dx: number, phase: number) => {
      const t = turntable.value;
      if (phase === 0) turntable.value = { dragYaw: t.dragYaw, dragging: true };
      else if (phase === 1) turntable.value = { dragYaw: t.dragYaw + dx * 0.012, dragging: true };
      else turntable.value = { dragYaw: t.dragYaw, dragging: false };
    },
    [turntable],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(2)
        .onBegin(() => {
          scheduleOnRN(onDrag, 0, 0);
        })
        .onChange(e => {
          scheduleOnRN(onDrag, e.changeX, 1);
        })
        .onFinalize(() => {
          scheduleOnRN(onDrag, 0, 2);
        }),
    [onDrag],
  );

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.fill}>
        <GarageShowroomScene vehicleId={vehicleId} turntable={turntable} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
