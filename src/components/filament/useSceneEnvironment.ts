/**
 * Image-based lighting + skybox, applied exactly once per loaded buffer.
 *
 * Replaces react-native-filament's <EnvironmentalLight> / <Skybox>: EnvironmentalLight frees its
 * KTX buffer inside a worklet effect whose dependency list is re-derived every render, so when a
 * scene re-renders while its models stream in (the arena loads ~20), the effect re-runs and calls
 * setIndirectLight on an already-freed buffer ("Pointer FilamentBuffer has already been manually
 * released!"), which blanked the arena on device. Here the effect is keyed explicitly on the buffer
 * and buffers are released only when the scene unmounts.
 */
import { useEffect } from 'react';
import { useBuffer, useFilamentContext, type BufferSource } from 'react-native-filament';

export interface SceneEnvironmentOptions {
  ibl: BufferSource;
  iblIntensity: number;
  /** KTX cubemap skybox, or a solid color. */
  skybox: { source: BufferSource } | { color: string };
}

export function useSceneEnvironment({ ibl, iblIntensity, skybox }: SceneEnvironmentOptions): void {
  const { engine, workletContext } = useFilamentContext();
  const iblBuffer = useBuffer({ source: ibl, releaseOnUnmount: true });

  const skyboxSource = 'source' in skybox ? skybox.source : null;
  const skyboxColor = 'color' in skybox ? skybox.color : null;
  // useBuffer needs a source even when the skybox is a solid color; reuse the IBL file then.
  const skyBuffer = useBuffer({ source: skyboxSource ?? ibl, releaseOnUnmount: true });

  useEffect(() => {
    if (iblBuffer == null) return;
    workletContext.runAsync(() => {
      'worklet';
      engine.setIndirectLight(iblBuffer, iblIntensity, 3);
    });
  }, [engine, workletContext, iblBuffer, iblIntensity]);

  useEffect(() => {
    if (skyboxColor != null) {
      workletContext.runAsync(() => {
        'worklet';
        engine.createAndSetSkyboxByColor(skyboxColor, false, undefined);
      });
      return;
    }
    if (skyBuffer == null) return;
    workletContext.runAsync(() => {
      'worklet';
      engine.createAndSetSkyboxByTexture(skyBuffer, false, undefined);
    });
  }, [engine, workletContext, skyBuffer, skyboxColor]);
}
