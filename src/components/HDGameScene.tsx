/**
 * HD 3D viewport: react-native-filament scene + render loop.
 *
 * Rendering pipeline
 *  - PBR metallic/roughness materials from the .glb assets, IBL (KTX) for reflections/ambient,
 *    HDR KTX skybox, sun DirectionalLight with 2048px cascaded shadow maps.
 *  - 4x MSAA + ACES filmic tone mapping (via our react-native-filament patch: engine.configureHDPipeline)
 *  - Bloom with threshold: emissive materials with strength > 1 (headlights, nitro flames,
 *    tracers, plasma, explosions) glow.
 *
 * Game loop
 *  The FilamentView render callback is a worklet on Filament's render thread. Each frame it:
 *    1. lazily creates the GameSim inside the worklet runtime (kept on `global` across frames),
 *    2. copies the latest touch input from a worklets-core shared value,
 *    3. advances physics/AI at a fixed 1/60 s step,
 *    4. writes entity transforms (one JSI call each) and the spring-damper chase camera,
 *    5. ships audio events every frame and a HUD snapshot at ~10 Hz to the JS thread.
 *  Nothing in this loop touches the React/JS thread synchronously, so UI work never stalls frames.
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
  type Entity,
  type FilamentModel,
  type FrameInfo,
} from 'react-native-filament';
import { useRunOnJS, type ISharedValue } from 'react-native-worklets-core';
import { copyInput, createGameSim, POOL_SIZES, stepGame, type GameSim, type SimSetup } from '../engine/gameSim';
import { buildFortLevel, buildRaceLevel } from '../engine/levelData';
import {
  copyEntitiesToRuntime,
  createRenderCache,
  renderSim,
  type RenderCache,
  type RenderEntities,
} from '../engine/sceneRenderer';
import { VEHICLES } from '../engine/vehicleDynamics';
import { CATALOG_BY_ID, flameOffset, wheelLayout } from '../engine/vehicleCatalog';
import { VEHICLE_MODELS } from '../assets/vehicleModels';
import type { ControlInput, GameMode, VehicleId } from '../types/game';
import { useSceneEnvironment } from './filament/useSceneEnvironment';

const ARENA_ENVIRONMENT = {
  ibl: require('../assets/env/desert_ibl.ktx'),
  iblIntensity: 28_000,
  skybox: { source: require('../assets/env/desert_skybox.ktx') },
};

interface FortStrikeRuntime {
  sim: GameSim;
  cache: RenderCache;
  /** Runtime-owned copy of the entity lists (see copyEntitiesToRuntime). */
  ents: RenderEntities;
  entsVersion: number;
}

declare global {
  // Lives in the Filament worklet runtime's global object (not the JS thread's).
  // `global` (not `globalThis`) is required: the worklets-core Babel plugin treats `global` as a
  // runtime global, whereas `globalThis` would be captured and copied from the JS thread.
  // eslint-disable-next-line no-var
  var __fortStrike: FortStrikeRuntime | undefined;
  // eslint-disable-next-line no-var
  var global: typeof globalThis;
  // eslint-disable-next-line no-var
  var __fortStrikeLastError: string | undefined;
}

// Level layouts are deterministic, build once.
const RACE_LEVEL = buildRaceLevel();
const FORT_LEVEL = buildFortLevel();

/** Sun direction (light travels along -sun). Matches the sun disc baked into desert_skybox.ktx. */
const SUN_DIRECTION: [number, number, number] = [-0.5, -0.45, -0.74];

export interface HDGameSceneProps {
  mode: GameMode;
  vehicleId: VehicleId;
  sessionId: string;
  bestLap: number;
  input: ISharedValue<ControlInput>;
  /** JSON-encoded HudSnapshot (see note in the render callback). */
  onHud: (hudJson: string) => void;
  /** JSON-encoded flat event array. */
  onEvents: (eventsJson: string) => void;
}

export function HDGameScene(props: HDGameSceneProps) {
  return (
    <FilamentScene
      antiAliasing="FXAA"
      postProcessing
      shadowing
      dithering="temporal"
      bloomOptions={BLOOM}
      frameRateOptions={FRAME_RATE}
      dynamicResolutionOptions={DYNAMIC_RESOLUTION}>
      <SceneContent {...props} />
    </FilamentScene>
  );
}

const BLOOM = {
  enabled: true,
  strength: 0.14,
  levels: 6,
  resolution: 384,
  threshold: true,
  highlight: 1000,
  blendMode: 'ADD' as const,
  quality: 'MEDIUM' as const,
};
const FRAME_RATE = { interval: 1, headRoomRatio: 0.1, scaleRate: 1 / 8, history: 15 };
// Lets Filament drop internal resolution under GPU pressure instead of dropping frames / overheating.
const DYNAMIC_RESOLUTION = {
  enabled: true,
  minScale: [0.65, 0.65] as [number, number],
  maxScale: [1, 1] as [number, number],
  quality: 'MEDIUM' as const,
};

/** Instance roots of a (possibly instanced) model. */
function instanceRoots(model: FilamentModel): Entity[] {
  if (model.state !== 'loaded') return [];
  const instances = model.asset.getAssetInstances();
  if (instances.length === 0) return [model.asset.getRoot()];
  return instances.map(i => i.getRoot());
}

function SceneContent({ mode, vehicleId, sessionId, bestLap, input, onHud, onEvents }: HDGameSceneProps) {
  const { engine, transformManager, camera, view, lightManager, scene } = useFilamentContext();
  const cfg = VEHICLES[vehicleId];

  useSceneEnvironment(ARENA_ENVIRONMENT);

  // ---- HD pipeline: 4x MSAA + ACES filmic tone mapping ---------------------------------
  useWorkletEffect(() => {
    'worklet';
    engine.configureHDPipeline(4, true);
  });

  // ---- Sun with high resolution cascaded shadows ----------------------------------------
  const sun = useLightEntity(lightManager, {
    type: 'directional',
    colorKelvin: 5400,
    intensity: 105_000,
    direction: SUN_DIRECTION,
    castShadows: true,
  });
  useEntityInScene(scene, sun);
  useWorkletEffect(() => {
    'worklet';
    lightManager.setShadowOptions(sun, 2048, 3, 160);
  });

  // ---- Models ----------------------------------------------------------------------------
  const isFort = mode === 'fort';
  const worldModel = useModel(isFort ? require('../assets/models/fort_arena.glb') : require('../assets/models/race_track.glb'));
  const vehicleModel = useModel(VEHICLE_MODELS[vehicleId]);
  const turretBase = useModel(require('../assets/models/turret_base.glb'), { instanceCount: FORT_LEVEL.turrets.length });
  const turretHead = useModel(require('../assets/models/turret_head.glb'), { instanceCount: FORT_LEVEL.turrets.length });
  const drone = useModel(require('../assets/models/drone.glb'), { instanceCount: POOL_SIZES.drones });
  const tracer = useModel(require('../assets/models/tracer.glb'), { instanceCount: POOL_SIZES.tracers });
  const plasma = useModel(require('../assets/models/plasma.glb'), { instanceCount: POOL_SIZES.plasma });
  const missile = useModel(require('../assets/models/missile.glb'), { instanceCount: POOL_SIZES.missiles });
  const muzzle = useModel(require('../assets/models/muzzle.glb'), { instanceCount: POOL_SIZES.muzzles });
  const explosion = useModel(require('../assets/models/explosion.glb'), { instanceCount: POOL_SIZES.explosions });
  const smoke = useModel(require('../assets/models/smoke.glb'), { instanceCount: POOL_SIZES.smoke });
  const dust = useModel(require('../assets/models/dust.glb'), { instanceCount: POOL_SIZES.dust });
  const debris = useModel(require('../assets/models/debris.glb'), { instanceCount: POOL_SIZES.debris });
  const pickupHealth = useModel(require('../assets/models/pickup_health.glb'), { instanceCount: POOL_SIZES.pickups });
  const pickupAmmo = useModel(require('../assets/models/pickup_ammo.glb'), { instanceCount: POOL_SIZES.pickups });
  const barrel = useModel(require('../assets/models/barrel.glb'), { instanceCount: FORT_LEVEL.barrels.length });
  const barrier = useModel(require('../assets/models/barrier.glb'), { instanceCount: RACE_LEVEL.barriers.length });
  const checkpoint = useModel(require('../assets/models/checkpoint.glb'), { instanceCount: RACE_LEVEL.checkpoints.length });
  const gate = useModel(require('../assets/models/gate.glb'));
  const captureZone = useModel(require('../assets/models/capture_zone.glb'));

  const all = [
    worldModel, vehicleModel, turretBase, turretHead, drone, tracer, plasma, missile, muzzle, explosion,
    smoke, dust, debris, pickupHealth, pickupAmmo, barrel, barrier, checkpoint, gate, captureZone,
  ];
  const allLoaded = all.every(m => m.state === 'loaded');

  const ents = useMemo<RenderEntities | null>(() => {
    if (!allLoaded || vehicleModel.state !== 'loaded') return null;
    const asset = vehicleModel.asset;
    const entry = CATALOG_BY_ID[vehicleId];
    const nodes = wheelLayout(entry);
    const wheels: Entity[] = [];
    const wheelOffsets: number[][] = [];
    const wheelSteers: boolean[] = [];
    for (const n of nodes) {
      const e = asset.getFirstEntityByName(n.name);
      if (e) {
        wheels.push(e);
        wheelOffsets.push(n.offset);
        wheelSteers.push(n.steers);
      }
    }
    return {
      player: asset.getRoot(),
      wheels,
      wheelOffsets,
      wheelSteers,
      rearAxle: -nodes[nodes.length - 1].offset[2],
      flame: asset.getFirstEntityByName('nitro_flame') ?? null,
      flameOffset: flameOffset(entry),
      turretBases: instanceRoots(turretBase),
      turretHeads: instanceRoots(turretHead),
      drones: instanceRoots(drone),
      tracers: instanceRoots(tracer),
      plasma: instanceRoots(plasma),
      missiles: instanceRoots(missile),
      muzzles: instanceRoots(muzzle),
      explosions: instanceRoots(explosion),
      smoke: instanceRoots(smoke),
      dust: instanceRoots(dust),
      debris: instanceRoots(debris),
      pickupHealth: instanceRoots(pickupHealth),
      pickupAmmo: instanceRoots(pickupAmmo),
      barrels: isFort ? instanceRoots(barrel) : [],
      barriers: isFort ? [] : instanceRoots(barrier),
      checkpoints: isFort ? [] : instanceRoots(checkpoint),
      gate: isFort ? instanceRoots(gate)[0] ?? null : null,
      captureZone: isFort ? instanceRoots(captureZone)[0] ?? null : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allLoaded, vehicleId, isFort]);

  // Models that belong to the other mode are parked out of sight once.
  const parkUnused = useMemo(() => {
    if (!allLoaded) return [] as Entity[];
    return isFort
      ? [...instanceRoots(barrier), ...instanceRoots(checkpoint)]
      : [...instanceRoots(barrel), ...instanceRoots(gate), ...instanceRoots(captureZone), ...instanceRoots(turretBase), ...instanceRoots(turretHead), ...instanceRoots(drone), ...instanceRoots(pickupAmmo), ...instanceRoots(pickupHealth)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allLoaded, isFort]);
  useWorkletEffect(() => {
    'worklet';
    for (let i = 0; i < parkUnused.length; i++) transformManager.setEntityTRS(parkUnused[i], [0, -500, 0, 0, 0, 0, 0.0001, 0.0001, 0.0001]);
  });

  // The setup crosses into the worklet runtime as a JSON string so the sim gets plain native
  // objects (no cross-runtime proxies on the hot path).
  const setupJson = useMemo(() => {
    const setup: SimSetup = {
      sessionId,
      mode,
      cfg,
      race: isFort ? null : RACE_LEVEL,
      fort: isFort ? FORT_LEVEL : null,
      bestLap,
    };
    return JSON.stringify(setup);
    // bestLap is only read at session start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, mode, vehicleId, isFort]);

  const entsVersion = useMemo(() => Math.random(), [ents]);
  const hudToJS = useRunOnJS(onHud, [onHud]);
  const eventsToJS = useRunOnJS(onEvents, [onEvents]);
  const reportErrorJS = useRunOnJS((message: string) => console.error(message), []);

  const renderCallback = useCallback(
    (frameInfo: FrameInfo) => {
      'worklet';
      if (ents == null) return;
      let stage = 'init';
      try {
        let rt = global.__fortStrike;
        if (rt == null || rt.sim.sessionId !== sessionId) {
          const local = copyEntitiesToRuntime(ents);
          rt = { sim: createGameSim(JSON.parse(setupJson)), cache: createRenderCache(local), ents: local, entsVersion };
          global.__fortStrike = rt;
        } else if (rt.entsVersion !== entsVersion) {
          rt.ents = copyEntitiesToRuntime(ents);
          rt.cache = createRenderCache(rt.ents);
          rt.entsVersion = entsVersion;
        }
        const sim = rt.sim;
        stage = 'step';
        copyInput(sim.input, input.value);
        const hudDue = stepGame(sim, frameInfo.timeSinceLastFrame);
        stage = 'render';
        renderSim(sim, rt.ents, rt.cache, transformManager);
        stage = 'camera';

        const aspect = view.getAspectRatio();
        if (aspect > 0) camera.setProjection(sim.cam.fov, aspect, 0.1, 1200, 'vertical');
        camera.lookAt(sim.cam.eye, sim.cam.center, sim.cam.up);

        stage = 'events';
        if (sim.events.length > 0) {
          // Plain strings cross runtimes losslessly; objects arrive on the JS thread as
          // worklets-core proxies whose keys don't spread (Zustand's set() saw nothing).
          eventsToJS(JSON.stringify(sim.events));
          sim.events.length = 0;
        }
        if (hudDue) hudToJS(JSON.stringify(sim.hud));
      } catch (err) {
        // Never let one bad frame kill the render thread; surface it in dev (once per stage).
        if (__DEV__ && global.__fortStrikeLastError !== stage) {
          global.__fortStrikeLastError = stage;
          reportErrorJS('[FortStrike] render loop error at ' + stage + ': ' + String(err));
        }
      }
    },
    [ents, entsVersion, sessionId, setupJson, input, transformManager, view, camera, hudToJS, eventsToJS, reportErrorJS],
  );

  // Free the simulation when the arena unmounts.
  const { workletContext } = useFilamentContext();
  useEffect(() => {
    return () => {
      workletContext.runAsync(() => {
        'worklet';
        global.__fortStrike = undefined;
      });
    };
  }, [workletContext]);

  return (
    <FilamentView style={styles.fill} renderCallback={renderCallback} enableTransparentRendering={false}>
      <ModelRenderer model={worldModel} castShadow receiveShadow />
      <ModelRenderer model={vehicleModel} castShadow receiveShadow />
      <ModelRenderer model={turretBase} castShadow receiveShadow />
      <ModelRenderer model={turretHead} castShadow receiveShadow />
      <ModelRenderer model={drone} castShadow receiveShadow />
      <ModelRenderer model={barrel} castShadow receiveShadow />
      <ModelRenderer model={barrier} castShadow receiveShadow />
      <ModelRenderer model={gate} castShadow receiveShadow />
      <ModelRenderer model={checkpoint} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={captureZone} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={pickupHealth} castShadow receiveShadow={false} />
      <ModelRenderer model={pickupAmmo} castShadow receiveShadow={false} />
      <ModelRenderer model={missile} castShadow receiveShadow={false} />
      <ModelRenderer model={debris} castShadow receiveShadow={false} />
      {/* Emissive/translucent-looking FX never cast or receive shadows. */}
      <ModelRenderer model={tracer} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={plasma} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={muzzle} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={explosion} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={smoke} castShadow={false} receiveShadow={false} />
      <ModelRenderer model={dust} castShadow={false} receiveShadow={false} />
    </FilamentView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
