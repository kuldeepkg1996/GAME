# FortStrike

HD 3D vehicle racing & tactical fort-capture for React Native CLI — built entirely on free,
open-source libraries (Google Filament via `react-native-filament`, no Unity/Unreal, no paid SDKs).

- **Mode A – Circuit Race:** 3-lap spline circuit, ordered checkpoints, boost pads, off-road dirt
  sector, destructible barriers, best-lap persistence per vehicle.
- **Mode B – Fort Assault:** breach the gate, destroy 9 turrets + 6 drones (Phase 1), then hold the
  12 m capture zone for 20 s against reinforcement waves (Phase 2).
- **Vehicles:** *Interceptor GT* (4-wheel grip model, handbrake drift that builds nitro) and
  *Valkyrie 1000RR* (lean angle from `atan(v·ω/g)`, wheelie impulse on nitro launch).
- **Weapons:** twin autocannon (hitscan + aim assist + pooled tracers) and homing missile (6 s cooldown,
  area damage, chain-reacting fuel barrels).

## Quick start

```sh
npm install                 # also applies patches/ via patch-package (required, see below)
cd ios && pod install && cd ..
npm run ios                 # or: npm run android
```

Generated assets are already in `src/assets`. To regenerate them (deterministic):

```sh
npm run gen:assets   # models, skybox, SFX
npm run gen:music    # theme music (src/assets/audio/theme_music.mp3)
```

Other scripts: `npm test` (engine + full mission-flow tests), `npm run typecheck`,
`npm run lint:worklets` (see "Worklet rules").

## Pinned versions — read before upgrading

| Package | Version | Why pinned |
|---|---|---|
| react-native | 0.83.10 | `react-native-filament` 1.11 and `react-native-worklets-core` 1.6 obtain the JS runtime through the legacy bridge (`RCTCxxBridge` / `CatalystInstance`), which RN 0.88 removed (iOS fails to compile). 0.83 is the line RNF is developed against. |
| react-native-reanimated | 4.6.0 | Last line supporting RN 0.83 (4.7+ needs 0.87+). |
| react-native-worklets | 0.12.3 | Pairs with Reanimated 4.6. |
| react-native-filament | 1.11.0 | `patches/react-native-filament+1.11.0.patch` is version specific. |
| react-native-worklets-core | 1.6.3 | Filament's worklet runtime. |
| react-native-gesture-handler | 2.31.0 | Built against RN 0.83; every 3.x release targets 0.85+ and fails to link on 0.83. |

## Splash screen & music

- **Native launch screen** (no white flash while JS boots): Android 12+ SplashScreen API
  (`res/values-v31/styles.xml`) and a layer-list window background for older versions, both using the
  vector crosshair emblem `res/drawable/splash_emblem.xml`; iOS `LaunchScreen.storyboard` is restyled to match.
- **Animated title screen** (`src/screens/SplashScreen.tsx`): synthwave horizon, scrolling perspective grid,
  staggered title reveal, and a loading bar driven by real audio preload progress, then *TAP TO DEPLOY*.
- **Theme music "Breach Protocol"**: an original 65 s seamless loop (A minor, 118 BPM, 44.1 kHz stereo,
  192 kbps MP3) synthesized by `scripts/generateMusic.mjs`, so there are no licensing questions. It plays on the
  splash and garage, fades out during missions, and has a persisted ♪ toggle in the garage.

## Real-vehicle 3D models

The 8 real vehicles' in-game bodies are reconstructed from their photos with the open-source TripoSR
image-to-3D model (MIT), normalized to each vehicle's real dimensions and Draco-compressed (16–24k triangles).
Being adaptations of the CC BY-SA 4.0 photos below, those models are likewise CC BY-SA 4.0 with the same
attribution. Pipeline and regeneration steps: `scripts/ai3d/README.md`.

## Photo credits

The garage shows real photos of each licensed-style vehicle, from Wikimedia Commons, used under their free
licences (Commons' 1280 px renditions, resized only). Refresh with `npm run fetch:photos`.

| Photo | Author | Licence | Source |
|---|---|---|---|
| BMW M4 Competition (G82) | Alexander Migl | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:BMW_M4_(G82)_Competition_1X7A0305.jpg) |
| Audi R8 V10 performance quattro, NYIAS 2019 | Kevauto | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:2019_Audi_R8_V10_performance_quattro_front_NYIAS_2019.jpg) |
| Porsche 911 Turbo S (992) | Alexander Migl | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Porsche_992_Turbo_S_1X7A0413.jpg) |
| Mercedes-AMG GT Black Series | Alexander-93 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Mercedes-AMG_GT_Black_Series_IMG_0324.jpg) |
| BMW S 1000 RR, Tokyo Motorcycle Show 2023 | Ohgud.kibn7ewyu2 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:BMW_MOTORRAD_S1000RR_at_50th_Tokyo_Motorcycle_Show_(2023).jpg) |
| Ducati Panigale V4 S | AVMOTO | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Ducati_Panigale_V4S_2025.jpg) |
| Kawasaki Ninja H2 | Rikita | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Kawasaki_Ninja_H2.jpg) |
| Yamaha YZF-R1 (2015 model pictured) | Rainmaker47 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:2015_Yamaha_YZF-R1_crop.JPG) |

## Architecture

```
 UI thread (Reanimated 4)          JS thread                       Filament render thread (worklets-core)
 ───────────────────────           ─────────                       ──────────────────────────────────────
 VirtualJoystick / CombatControls  ArenaGameScreen                  HDGameScene renderCallback (every vsync)
   gesture + knob animation ─────► controls ref ──► ControlInput ─►   copyInput
   (scheduleOnRN)                                   shared value      stepGame  (fixed 1/60 s physics + AI)
                                                                      renderSim (1 JSI call per entity)
                                   Zustand store  ◄── HudSnapshot ──  camera.lookAt / setProjection
                                   TacticalHUD        (~10 Hz)
                                   soundManager   ◄── audio events ── (flat number array, per frame)
```

```
src/
├── assets/{models,env,audio}   procedural .glb (Draco, PBR, emissive strength), KTX sky/IBL, .wav SFX
├── types/game.ts               shared types (VehicleConfig, EnemyEntity, Projectile, MissionState, ...)
├── store/useGameStore.ts       Zustand: screen/mode/vehicle + throttled HUD + AsyncStorage best laps
├── audio/soundManager.ts       react-native-sound voice pools, stereo pan + distance attenuation, RPM pitch
├── engine/                     ── all render-thread worklets ──
│   ├── levelData.ts            track spline + fort layout (shared with the asset generator)
│   ├── physicsWorld.ts         fixed timestep, circle-vs-box, raycasts, LOS, sensors, explosion impulse
│   ├── vehicleDynamics.ts      car drift/grip solver, bike lean/wheelie solver, vehicle configs
│   ├── enemyAI.ts              turret + drone FSM (PATROL→ALERT→ATTACK→DESTROYED), lead targeting
│   ├── objectPool.ts           zero-allocation pools with round-robin recycling
│   ├── gameSim.ts              orchestrator: weapons, damage, explosions, missions, chase camera, HUD
│   └── sceneRenderer.ts        sim state → entity transforms
├── components/
│   ├── HDGameScene.tsx         Filament view, PBR/IBL/shadows/bloom, models, render loop
│   ├── GaragePreview3D.tsx     turntable gesture (UI side) …
│   ├── GarageShowroomScene.tsx … and its Filament scene (render side)
│   ├── VirtualJoystick.tsx     left-thumb analog stick
│   ├── CombatControls.tsx      gas / brake-drift / nitro / fire / missile (multi-touch)
│   └── TacticalHUD.tsx         vitals, speedometer, radar, capture ring, objectives, result/pause overlays
└── screens/{GarageHubScreen,ArenaGameScreen}.tsx
```

## Rendering pipeline

- PBR metallic/roughness materials; emissive materials use `KHR_materials_emissive_strength` (6–40×)
  so headlights, nitro flames, tracers, plasma and fireballs exceed 1.0 and feed the bloom pass.
- `EnvironmentalLight` (KTX IBL) + HDR RGBA16F KTX skybox whose sun disc matches the sun light.
- Directional sun, **2048 px, 3-cascade** shadow maps; FX meshes never cast/receive shadows.
- **4× MSAA + ACES filmic tone mapping**, FXAA, temporal dithering, thresholded bloom.
- Dynamic resolution (min 65 %) lets Filament drop internal resolution under GPU/thermal pressure
  instead of dropping frames.

### The Filament patch (`patches/react-native-filament+1.11.0.patch`)

RNF 1.11's JS API doesn't expose everything the brief requires, so the patch adds:

| Method | Purpose |
|---|---|
| `engine.configureHDPipeline(msaaSamples, aces)` | MSAA sample count + ACES `ColorGrading` |
| `lightManager.setShadowOptions(entity, mapSize, cascades, far)` | 2048 px cascaded shadows |
| `transformManager.setEntityTRS(entity, [px,py,pz,yaw,pitch,roll,sx,sy,sz])` | one JSI call per entity instead of four (scale/rotZ/rotY/translate), fed from a reused array |

## Physics: why not Rapier or Bullet?

- `@dimforge/rapier3d-compat` needs WebAssembly, which Hermes and the worklet runtimes don't provide.
- RNF's Bullet bindings have rigid bodies but no raycast vehicle, ray queries or sensors, and every
  query would cross JSI.

So `physicsWorld.ts` implements exactly what an arcade racer/shooter needs — fixed 1/60 s steps
(accumulator, clamped against hitches), circle-vs-AABB contact with restitution, 3D slab raycasts,
line of sight, sphere sensors, radial explosion impulses, ballistic debris — as allocation-free worklets.

## Worklet rules (important)

1. **Babel plugins are scoped per file** (`babel.config.js`). Reanimated's plugin rewrites every
   `'worklet'` function during traversal while worklets-core only runs at Program exit, so listing both
   globally makes Reanimated win and emit a format the worklets-core runtime rejects — which would also
   break react-native-filament's own internal worklets. Filament-side files (`src/engine/**`,
   `HDGameScene.tsx`, `GarageShowroomScene.tsx`, RNF, worklets-core) get worklets-core; everything
   else gets Reanimated. Adding a new Filament render-thread file? Add it to `FILAMENT_WORKLET_FILES`.
2. **Declare before use.** A worklets-core worklet captures its closure when it's *defined*, so a
   worklet calling a same-file function declared further down captures `undefined`. Mutual recursion
   is therefore impossible — which is why damage handlers enqueue explosions and `flushExplosions`
   drains the queue each step. `npm run lint:worklets` enforces this.
3. Use `global`, not `globalThis`, for render-thread state (the plugin treats `global` as a runtime
   global but would capture-and-copy `globalThis` from the JS thread).
4. UI files never write `'worklet'`; gesture and animated-style callbacks are auto-workletized.

## Performance notes

- All pools (tracers 40, plasma 36, missiles 6, muzzle 6, explosions 16, smoke 32, dust 28, debris 36,
  pickups 8, drones 16) are allocated once per mission; hidden instances are parked once and skipped.
- The sim never allocates in the hot path; the HUD snapshot (10 Hz) and audio-event batches are the only
  per-frame/periodic objects that cross to JS.
- The level/vehicle setup crosses into the worklet runtime as a JSON string so the sim works on plain
  native objects, and entity lists are copied into runtime-owned arrays once per session.

## Controls

Left stick: steer (X) / throttle-reverse (Y). Right cluster: **GAS**, **BRK/DRIFT** (hold with steering
above ~40 km/h to drift and charge nitro), **N₂O**, **FIRE** (hold), **MSL** (tap; homes on the target
in front).

## Known limitations

- Art is procedural (primitive-based PBR models). Drop artist-made `.glb` files into
  `src/assets/models/` keeping the node names `wheel_*` / `nitro_flame` to upgrade visuals.
- The IBL is Filament's prefiltered default environment rather than a desert-specific capture;
  generate one with Filament's `cmgen` from an HDRI to match the skybox exactly.
- HUD "glass" is translucent panels without real background blur (no blur library in the stack).
- SFX are synthesized `.wav` files (react-native-sound plays wav natively; no encoder needed).
# GAME
# GAME
