/**
 * Filament side of the garage turntable (render-thread worklets; compiled by the worklets-core
 * Babel plugin, see babel.config.js). Same HD pipeline as the arena: PBR + IBL + 2048px shadows +
 * MSAA/ACES + bloom.
 */
import React, { useCallback, useEffect, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import {
  FilamentScene,
  FilamentView,
  ModelRenderer,
  useEntityInScene,
  useFilamentContext,
  useLightEntity,
  useModel,
  useWorkletEffect,
  type FrameInfo,
} from 'react-native-filament';
import type { ISharedValue } from 'react-native-worklets-core';
import type { VehicleId } from '../types/game';
import { VEHICLE_MODELS } from '../assets/vehicleModels';
import { CATALOG_BY_ID } from '../engine/vehicleCatalog';
import { useSceneEnvironment } from './filament/useSceneEnvironment';

const SHOWROOM_ENVIRONMENT = {
  ibl: require('../assets/env/desert_ibl.ktx'),
  iblIntensity: 32_000,
  skybox: { color: '#0a0f18' },
};

/** Written by JS (gesture), read by the render thread. */
export interface TurntableInput {
  /** Accumulated drag rotation in radians. */
  dragYaw: number;
  dragging: boolean;
}

/** Render-thread-only spin state, kept on the worklet runtime's global. */
interface TurntableSpin {
  yaw: number;
  velocity: number;
  lastDragYaw: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __fortStrikeGarage: TurntableSpin | undefined;
}

export interface GarageShowroomSceneProps {
  vehicleId: VehicleId;
  turntable: ISharedValue<TurntableInput>;
}

export function GarageShowroomScene(props: GarageShowroomSceneProps) {
  return (
    <FilamentScene antiAliasing="FXAA" postProcessing shadowing bloomOptions={BLOOM}>
      <Showroom {...props} />
    </FilamentScene>
  );
}

const BLOOM = { enabled: true, strength: 0.16, levels: 6, threshold: true, quality: 'MEDIUM' as const };

function Showroom({ vehicleId, turntable }: GarageShowroomSceneProps) {
  const { engine, transformManager, camera, view, lightManager, scene, workletContext } = useFilamentContext();

  useSceneEnvironment(SHOWROOM_ENVIRONMENT);

  useWorkletEffect(() => {
    'worklet';
    engine.configureHDPipeline(4, true);
  });

  const key = useLightEntity(lightManager, {
    type: 'directional',
    colorKelvin: 6200,
    intensity: 90_000,
    direction: [-0.35, -0.85, -0.4],
    castShadows: true,
  });
  useEntityInScene(scene, key);
  useWorkletEffect(() => {
    'worklet';
    lightManager.setShadowOptions(key, 2048, 1, 30);
  });

  const vehicle = useModel(VEHICLE_MODELS[vehicleId]);
  const platform = useModel(require('../assets/models/garage_platform.glb'));

  const root = vehicle.state === 'loaded' ? vehicle.rootEntity : null;

  // When the selected vehicle changes, take the previous model out of the scene immediately.
  // react-native-filament only removes an asset's entities when its native refcount drops to zero,
  // which (with deferred cleanup + other JS wrappers still referencing it) can leave the old model
  // visible, frozen inside the new one, until garbage collection.
  const loadedAsset = vehicle.state === 'loaded' ? vehicle.asset : null;
  useEffect(() => {
    if (loadedAsset == null) return;
    return () => {
      workletContext.runAsync(() => {
        'worklet';
        scene.removeAssetEntities(loadedAsset);
      });
    };
  }, [loadedAsset, scene, workletContext]);
  const flame = useMemo(
    () => (vehicle.state === 'loaded' ? vehicle.asset.getFirstEntityByName('nitro_flame') ?? null : null),
    [vehicle],
  );
  const isBike = CATALOG_BY_ID[vehicleId].kind === 'bike';

  const renderCallback = useCallback(
    (frame: FrameInfo) => {
      'worklet';
      if (root == null) return;
      const t = turntable.value;
      const dt = Math.min(frame.timeSinceLastFrame, 0.05);
      let spin = global.__fortStrikeGarage;
      if (spin == null) {
        spin = { yaw: 0.6, velocity: 0.35, lastDragYaw: t.dragYaw };
        global.__fortStrikeGarage = spin;
      }
      const delta = t.dragYaw - spin.lastDragYaw;
      spin.lastDragYaw = t.dragYaw;
      if (t.dragging) {
        spin.yaw += delta;
        // Remember the flick speed so the platform keeps spinning after release.
        if (dt > 0) spin.velocity += (delta / dt - spin.velocity) * 0.5;
      } else {
        // Momentum decays toward a gentle idle spin.
        spin.velocity += (0.35 - spin.velocity) * Math.min(1, 2.5 * dt);
        spin.yaw += spin.velocity * dt;
      }
      const yaw = spin.yaw;
      const s = isBike ? 1.45 : 1;
      transformManager.setEntityTRS(root, [0, 0, 0, yaw, 0, isBike ? 0.08 : 0, s, s, s]);
      if (flame != null) transformManager.setEntityTRS(flame, [0, -100, 0, 0, 0, 0, 0.0001, 0.0001, 0.0001]);

      const aspect = view.getAspectRatio();
      if (aspect > 0) camera.setProjection(32, aspect, 0.1, 200, 'vertical');
      const bob = Math.sin(frame.passedSeconds * 0.5) * 0.08;
      camera.lookAt([6.2, 2.1 + bob, 6.4], [0, 0.55, 0], [0, 1, 0]);
    },
    [root, flame, turntable, transformManager, view, camera, isBike],
  );

  return (
    <FilamentView style={styles.fill} renderCallback={renderCallback} enableTransparentRendering={false}>
      <ModelRenderer model={platform} receiveShadow castShadow={false} />
      <ModelRenderer model={vehicle} castShadow receiveShadow />
    </FilamentView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
