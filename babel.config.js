/**
 * Two incompatible worklet runtimes are in play, so each Babel plugin is scoped to its own files:
 *
 *  - react-native-worklets-core -> Filament render thread: react-native-filament itself, the game
 *    engine (src/engine) and the components that host Filament render callbacks.
 *  - react-native-worklets (Reanimated 4) -> UI thread: everything else (gestures, animated styles,
 *    Reanimated / Gesture Handler internals).
 *
 * They cannot simply be listed together: the Reanimated plugin rewrites every 'worklet' function
 * during traversal, while worklets-core only runs on Program exit, so Reanimated would always win and
 * emit a format (numeric hash, array closure) that the worklets-core runtime rejects. That would
 * break react-native-filament's own internal worklets too.
 *
 * Rule of thumb: Filament files use explicit 'worklet' directives; UI files never do (Reanimated
 * auto-workletizes gesture / animated-style callbacks).
 */
const FILAMENT_WORKLET_FILES = [
  /node_modules[\\/]react-native-filament[\\/]/,
  /node_modules[\\/]react-native-worklets-core[\\/]/,
  /[\\/]src[\\/]engine[\\/]/,
  /[\\/]src[\\/]components[\\/]HDGameScene\.tsx$/,
  /[\\/]src[\\/]components[\\/]GarageShowroomScene\.tsx$/,
  /[\\/]src[\\/]components[\\/]filament[\\/]/,
];

module.exports = {
  presets: ['module:@react-native/babel-preset'],
  overrides: [
    {
      test: FILAMENT_WORKLET_FILES,
      plugins: [['react-native-worklets-core/plugin']],
    },
    {
      exclude: FILAMENT_WORKLET_FILES,
      plugins: ['react-native-worklets/plugin'],
    },
  ],
};
