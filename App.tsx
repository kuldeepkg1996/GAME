/**
 * FortStrike — HD 3D vehicle racing & tactical fort-capture.
 *
 * App shell: gesture root, safe areas, immersive status bar and a two-screen state machine
 * (Garage hub <-> Arena) driven by the Zustand store.
 */
import React, { useEffect } from 'react';
import { StatusBar, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { soundManager } from './src/audio/soundManager';
import { ArenaGameScreen } from './src/screens/ArenaGameScreen';
import { GarageHubScreen } from './src/screens/GarageHubScreen';
import { SplashScreen } from './src/screens/SplashScreen';
import { useGameStore } from './src/store/useGameStore';

function App() {
  const screen = useGameStore(s => s.screen);
  const musicOn = useGameStore(s => s.musicOn);
  const loadSettings = useGameStore(s => s.loadSettings);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // Theme music plays on the splash and garage, fades out during missions (engine + SFX take over).
  useEffect(() => {
    soundManager.setMusicEnabled(musicOn);
    if (screen === 'arena') soundManager.stopMusic(900);
    else soundManager.playMusic(screen === 'splash' ? 2500 : 1200);
  }, [screen, musicOn]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar hidden />
        {screen === 'splash' ? <SplashScreen /> : screen === 'garage' ? <GarageHubScreen /> : <ArenaGameScreen />}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#04060c' },
});

export default App;
