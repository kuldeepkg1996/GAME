/**
 * Animated splash / title screen.
 *
 * Synthwave horizon (striped sun, scrolling perspective grid), rotating crosshair emblem, staggered
 * title reveal with a light sweep, and a loading bar driven by real asset preloading (all SFX + the
 * theme music). The theme starts here and keeps playing into the garage. Everything animates on the
 * UI thread with Reanimated; no 'worklet' directives (auto-workletized, see babel.config.js).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { soundManager } from '../audio/soundManager';
import { useGameStore } from '../store/useGameStore';

const TITLE = 'FORTSTRIKE';
const MIN_SPLASH_MS = 2800;
/** Never block on a sound that fails to load. */
const MAX_LOAD_WAIT_MS = 7000;
const GRID_LINES = 11;
const GRID_RAYS = 13;
const SUN_BANDS = ['#ffe45c', '#ffc94a', '#ffa244', '#ff8140', '#ff6149', '#ff4766', '#ff3a7f', '#f2338f'];

export function SplashScreen() {
  const { width, height } = useWindowDimensions();
  const enterGarage = useGameStore(s => s.enterGarage);
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);
  const [leaving, setLeaving] = useState(false);

  // ---- Shared animation drivers --------------------------------------------------------------
  const intro = useSharedValue(0); // scene fade/rise
  const grid = useSharedValue(0); // 0..1 looping floor scroll
  const spin = useSharedValue(0); // emblem rotation
  const sweep = useSharedValue(0); // light sweep across the title
  const pulse = useSharedValue(0); // "tap to deploy"
  const loadBar = useSharedValue(0);
  const exit = useSharedValue(0);

  useEffect(() => {
    intro.value = withTiming(1, { duration: 1400, easing: Easing.out(Easing.cubic) });
    grid.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.linear }), -1, false);
    spin.value = withRepeat(withTiming(1, { duration: 9000, easing: Easing.linear }), -1, false);
    sweep.value = withDelay(
      1700,
      withRepeat(withSequence(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), withDelay(2600, withTiming(0, { duration: 0 }))), -1, false),
    );
  }, [intro, grid, spin, sweep]);

  // ---- Preload audio + start the theme --------------------------------------------------------
  useEffect(() => {
    soundManager.load();
    const st = useGameStore.getState();
    soundManager.setMusicEnabled(st.musicOn);
    soundManager.playMusic(2500);
    const start = Date.now();
    let loaded = false;
    const finish = () => {
      const wait = Math.max(0, MIN_SPLASH_MS - (Date.now() - start));
      setTimeout(() => setReady(true), wait);
    };
    const unsub = soundManager.onProgress(p => {
      setProgress(p);
      if (p >= 1 && !loaded) {
        loaded = true;
        finish();
      }
    });
    const fallback = setTimeout(() => {
      if (!loaded) {
        loaded = true;
        setReady(true);
      }
    }, MAX_LOAD_WAIT_MS);
    return () => {
      unsub();
      clearTimeout(fallback);
    };
  }, []);

  useEffect(() => {
    loadBar.value = withTiming(ready ? 1 : progress * 0.95, { duration: 300 });
  }, [progress, ready, loadBar]);

  useEffect(() => {
    if (ready) pulse.value = withRepeat(withTiming(1, { duration: 850, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [ready, pulse]);

  const deploy = () => {
    if (!ready || leaving) return;
    setLeaving(true);
    exit.value = withTiming(1, { duration: 650, easing: Easing.in(Easing.cubic) }, finished => {
      if (finished) scheduleOnRN(enterGarage);
    });
  };

  // ---- Geometry ---------------------------------------------------------------------------------
  const horizon = height * 0.6;
  const floorH = height - horizon;
  const sun = Math.min(height * 0.5, 300);

  // ---- Styles -----------------------------------------------------------------------------------
  const sceneStyle = useAnimatedStyle(() => ({ opacity: intro.value }));
  const sunStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(intro.value, [0, 1], [sun * 0.45, 0]) }],
  }));
  const emblemStyle = useAnimatedStyle(() => ({
    opacity: intro.value,
    transform: [{ rotate: `${spin.value * 360}deg` }, { scale: interpolate(intro.value, [0, 1], [0.6, 1]) }],
  }));
  const sweepStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: interpolate(sweep.value, [0, 1], [-220, width * 0.75]) }, { skewX: '-20deg' }],
    opacity: sweep.value > 0 && sweep.value < 1 ? 0.55 : 0,
  }));
  const barStyle = useAnimatedStyle(() => ({ width: `${loadBar.value * 100}%` }));
  const tapStyle = useAnimatedStyle(() => ({
    opacity: interpolate(pulse.value, [0, 1], [0.45, 1]),
    transform: [{ scale: interpolate(pulse.value, [0, 1], [0.98, 1.04]) }],
  }));
  const flashStyle = useAnimatedStyle(() => ({
    opacity: exit.value < 0.25 ? exit.value * 2.4 : interpolate(exit.value, [0.25, 1], [0.6, 0]),
  }));
  const blackoutStyle = useAnimatedStyle(() => ({ opacity: interpolate(exit.value, [0.2, 1], [0, 1], 'clamp') }));

  const rays = useMemo(() => Array.from({ length: GRID_RAYS }, (_, i) => (i - (GRID_RAYS - 1) / 2) / ((GRID_RAYS - 1) / 2)), []);

  return (
    <Pressable style={styles.root} onPress={deploy}>
      <Animated.View style={[StyleSheet.absoluteFill, sceneStyle]}>
        {/* Sky glow */}
        <View style={[styles.glow, { width: sun * 3.2, height: sun * 3.2, borderRadius: sun * 1.6, left: width / 2 - sun * 1.6, top: horizon - sun * 1.9 }]} />
        <View style={[styles.glowInner, { width: sun * 1.9, height: sun * 1.9, borderRadius: sun * 0.95, left: width / 2 - sun * 0.95, top: horizon - sun * 1.2 }]} />

        {/* Synthwave sun, clipped at the horizon */}
        <View style={[styles.sunClip, { top: 0, height: horizon }]} pointerEvents="none">
          <Animated.View
            style={[
              styles.sun,
              { width: sun, height: sun, borderRadius: sun / 2, left: width / 2 - sun / 2, top: horizon - sun * 0.72 },
              sunStyle,
            ]}>
            {SUN_BANDS.map((c, i) => (
              <View key={c} style={{ height: sun / SUN_BANDS.length, backgroundColor: c }}>
                {i >= 4 ? <View style={[styles.sunStripe, { height: 2 + (i - 3) * 2.2, top: (sun / SUN_BANDS.length) * 0.35 }]} /> : null}
              </View>
            ))}
          </Animated.View>
        </View>

        {/* Floor + perspective grid */}
        <View style={[styles.floor, { top: horizon, height: floorH }]}>
          {rays.map(k => (
            <View
              key={k}
              style={[
                styles.ray,
                {
                  left: width / 2,
                  // Long enough to reach the bottom edge at any angle: floorH / cos(angle).
                  height: Math.min(floorH / Math.max(Math.cos((k * 72 * Math.PI) / 180), 0.08), width * 1.5),
                  transform: [{ rotate: `${-k * 72}deg` }],
                },
              ]}
            />
          ))}
          {Array.from({ length: GRID_LINES }, (_, i) => (
            <GridLine key={i} index={i} progress={grid} floorH={floorH} />
          ))}
        </View>
        <View style={[styles.horizon, { top: horizon - 1 }]} />
      </Animated.View>

      {/* Emblem + title */}
      <View style={[styles.titleBlock, { top: horizon * 0.16 }]} pointerEvents="none">
        <Animated.View style={[styles.emblem, emblemStyle]}>
          <View style={styles.emblemInner} />
          {[0, 90, 180, 270].map(r => (
            <View key={r} style={[styles.emblemTick, { transform: [{ rotate: `${r}deg` }, { translateY: -33 }] }]} />
          ))}
        </Animated.View>
        <View style={styles.titleRow}>
          {TITLE.split('').map((ch, i) => (
            <TitleLetter key={i} ch={ch} index={i} />
          ))}
          <Animated.View style={[styles.sweep, sweepStyle]} />
        </View>
        <Tagline />
      </View>

      {/* Loader / call to action */}
      <View style={styles.footer} pointerEvents="none">
        {ready ? (
          <Animated.Text style={[styles.tap, tapStyle]}>TAP TO DEPLOY</Animated.Text>
        ) : (
          <Text style={styles.loadingText}>LOADING ASSETS {Math.round(progress * 100)}%</Text>
        )}
        <View style={styles.barTrack}>
          <Animated.View style={[styles.barFill, barStyle]} />
        </View>
        <Text style={styles.credit}>♪ “Breach Protocol” — original FortStrike theme</Text>
      </View>

      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, flashStyle]} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.blackout, blackoutStyle]} />
    </Pressable>
  );
}

/** One horizontal grid line; quadratic spacing fakes perspective, `progress` scrolls it toward the camera. */
function GridLine({ index, progress, floorH }: { index: number; progress: SharedValue<number>; floorH: number }) {
  const style = useAnimatedStyle(() => {
    const t = (index + progress.value) / GRID_LINES;
    // Transform-only (no layout props) so the scroll stays on the compositor.
    return {
      opacity: 0.15 + 0.85 * t,
      transform: [{ translateY: floorH * t * t }, { scaleY: 1 + t * 2 }],
    };
  });
  return <Animated.View style={[styles.gridLine, style]} />;
}

function TitleLetter({ ch, index }: { ch: string; index: number }) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withDelay(600 + index * 75, withSpring(1, { damping: 11, stiffness: 140 }));
  }, [v, index]);
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, v.value * 1.4),
    transform: [{ translateY: interpolate(v.value, [0, 1], [34, 0]) }, { scale: interpolate(v.value, [0, 1], [1.5, 1]) }],
  }));
  return <Animated.Text style={[styles.title, style]}>{ch}</Animated.Text>;
}

function Tagline() {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withDelay(1600, withTiming(1, { duration: 700 }));
  }, [v]);
  const style = useAnimatedStyle(() => ({
    opacity: v.value,
    transform: [{ scaleX: interpolate(v.value, [0, 1], [1.25, 1]) }],
  }));
  return <Animated.Text style={[styles.tagline, style]}>RACE · RAID · CAPTURE</Animated.Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#04060c', overflow: 'hidden' },
  glow: { position: 'absolute', backgroundColor: 'rgba(255, 70, 140, 0.10)' },
  glowInner: { position: 'absolute', backgroundColor: 'rgba(255, 140, 70, 0.12)' },
  sunClip: { position: 'absolute', left: 0, right: 0, overflow: 'hidden' },
  sun: {
    position: 'absolute',
    overflow: 'hidden',
    shadowColor: '#ff4d8a',
    shadowOpacity: 0.9,
    shadowRadius: 40,
    shadowOffset: { width: 0, height: 0 },
  },
  sunStripe: { position: 'absolute', left: 0, right: 0, backgroundColor: '#04060c' },
  floor: { position: 'absolute', left: 0, right: 0, overflow: 'hidden', backgroundColor: '#070413' },
  ray: { position: 'absolute', top: 0, width: 1.5, marginLeft: -0.75, backgroundColor: 'rgba(255, 60, 180, 0.55)', transformOrigin: 'top' },
  gridLine: { position: 'absolute', top: 0, left: 0, right: 0, height: 1, backgroundColor: 'rgba(255, 60, 180, 0.8)' },
  horizon: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: '#7ff3ff',
    shadowColor: '#7ff3ff',
    shadowOpacity: 1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 0 },
    elevation: 8,
  },
  titleBlock: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  emblem: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 2,
    borderColor: '#7ff3ff',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  emblemInner: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: '#ff4d8a' },
  emblemTick: { position: 'absolute', width: 3, height: 14, borderRadius: 2, backgroundColor: '#7ff3ff' },
  titleRow: { flexDirection: 'row', overflow: 'hidden', paddingHorizontal: 12 },
  title: {
    color: '#ffffff',
    fontSize: 64,
    fontWeight: '900',
    letterSpacing: 6,
    textShadowColor: '#3fe6ff',
    textShadowRadius: 18,
    textShadowOffset: { width: 0, height: 0 },
  },
  sweep: { position: 'absolute', top: 0, bottom: 0, width: 70, backgroundColor: 'rgba(255,255,255,0.9)' },
  tagline: { color: '#ffd24a', fontSize: 14, fontWeight: '800', letterSpacing: 6, marginTop: 4 },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 26, alignItems: 'center' },
  loadingText: { color: 'rgba(220,240,255,0.8)', fontSize: 12, fontWeight: '800', letterSpacing: 3, marginBottom: 8 },
  tap: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: 6,
    marginBottom: 8,
    textShadowColor: '#ff4d8a',
    textShadowRadius: 14,
    textShadowOffset: { width: 0, height: 0 },
  },
  barTrack: { width: 340, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: '#7ff3ff' },
  credit: { color: 'rgba(220,235,255,0.4)', fontSize: 10, fontWeight: '600', marginTop: 10, letterSpacing: 1 },
  flash: { backgroundColor: '#ffffff' },
  blackout: { backgroundColor: '#000000' },
});
