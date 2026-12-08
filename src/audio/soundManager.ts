/**
 * Spatial-ish audio on react-native-sound.
 *
 * The simulation computes stereo pan + distance-attenuated volume per event (relative to the
 * player's heading) so this layer only has to play voices. Short SFX use small round-robin voice
 * pools so rapid autocannon fire can overlap. The engine is a seamless loop whose playback speed
 * (pitch) tracks RPM.
 */
import { Image } from 'react-native';
import Sound from 'react-native-sound';
import {
  EV_BARRIER,
  EV_BOOST,
  EV_CAPTURE_TICK,
  EV_CHECKPOINT,
  EV_EXPLOSION,
  EV_HIT,
  EV_LAP,
  EV_MISSILE,
  EV_PICKUP,
  EV_SCREECH,
  EV_SHOOT,
  EV_SIREN,
  EVENT_STRIDE,
} from '../engine/gameSim';

type VoiceKey = 'shoot' | 'explosion' | 'missile' | 'hit' | 'pickup' | 'tick' | 'siren' | 'screech' | 'boost';

const SOURCES: Record<VoiceKey, { file: number; voices: number }> = {
  shoot: { file: require('../assets/audio/shoot.wav'), voices: 6 },
  explosion: { file: require('../assets/audio/explosion.wav'), voices: 4 },
  missile: { file: require('../assets/audio/missile.wav'), voices: 2 },
  hit: { file: require('../assets/audio/hit.wav'), voices: 3 },
  pickup: { file: require('../assets/audio/pickup.wav'), voices: 2 },
  tick: { file: require('../assets/audio/capture_tick.wav'), voices: 2 },
  siren: { file: require('../assets/audio/siren.wav'), voices: 1 },
  screech: { file: require('../assets/audio/screech.wav'), voices: 2 },
  boost: { file: require('../assets/audio/boost.wav'), voices: 2 },
};

const ENGINE_SOURCE: number = require('../assets/audio/engine.wav');
const MUSIC_SOURCE: number = require('../assets/audio/theme_music.mp3');
const MUSIC_VOLUME = 0.7;

/**
 * react-native-sound 0.13 only accepts a filename/URL string (despite its typings advertising
 * `require()` ids), so bundled assets are resolved to a URI first: a Metro http URL in debug, a
 * packaged resource in release. The base path must be '' (not omitted): passing the callback as the
 * 2nd argument makes 0.13 prepend the function itself to the path.
 */
function loadSound(asset: number, onDone?: () => void): Sound {
  const resolved = Image.resolveAssetSource(asset);
  return new Sound(resolved?.uri ?? '', '', () => onDone?.());
}

class SoundManager {
  private pools = new Map<VoiceKey, { voices: Sound[]; next: number }>();
  private engine: Sound | null = null;
  private engineRunning = false;
  private loaded = false;
  private music: Sound | null = null;
  private musicVolume = 0;
  private musicWanted = false;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;
  private total = 0;
  private done = 0;
  private progressListeners = new Set<(progress: number) => void>();
  muted = false;
  musicEnabled = true;

  /** Preloads every SFX voice, the engine loop and the theme music. Safe to call repeatedly. */
  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    Sound.setCategory('Playback', true);
    const counts = (Object.keys(SOURCES) as VoiceKey[]).reduce((n, k) => n + SOURCES[k].voices, 0);
    this.total = counts + 2;
    const tick = () => {
      this.done++;
      const p = this.done / this.total;
      this.progressListeners.forEach(l => l(p));
    };
    // Music first so it can start as early as possible on the splash screen.
    this.music = loadSound(MUSIC_SOURCE, () => {
      tick();
      if (this.musicWanted) this.startMusicNow();
    });
    (Object.keys(SOURCES) as VoiceKey[]).forEach(key => {
      const { file, voices } = SOURCES[key];
      const list: Sound[] = [];
      for (let i = 0; i < voices; i++) list.push(loadSound(file, tick));
      this.pools.set(key, { voices: list, next: 0 });
    });
    this.engine = loadSound(ENGINE_SOURCE, tick);
  }

  /** Subscribe to preload progress (0..1). Returns an unsubscribe function. */
  onProgress(listener: (progress: number) => void): () => void {
    this.progressListeners.add(listener);
    if (this.total > 0) listener(this.done / this.total);
    return () => this.progressListeners.delete(listener);
  }

  // ---- Theme music ---------------------------------------------------------------------------

  /** Starts (or fades back in) the looping theme. Waits for the file if it's still loading. */
  playMusic(fadeMs = 1500): void {
    this.musicWanted = true;
    if (!this.musicEnabled || !this.music) return;
    if (!this.music.isLoaded()) return; // startMusicNow() runs from the load callback
    this.startMusicNow(fadeMs);
  }

  private startMusicNow(fadeMs = 1500): void {
    const m = this.music;
    if (!m || !this.musicEnabled || !this.musicWanted) return;
    if (!m.isPlaying()) {
      m.setNumberOfLoops(-1);
      m.setVolume(this.musicVolume);
      m.play();
    }
    this.fadeMusicTo(MUSIC_VOLUME, fadeMs);
  }

  /** Fades the theme out and pauses it (e.g. when a mission starts). */
  stopMusic(fadeMs = 900): void {
    this.musicWanted = false;
    this.fadeMusicTo(0, fadeMs, () => this.music?.pause());
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    if (enabled && this.musicWanted) this.startMusicNow(600);
    else if (!enabled) this.fadeMusicTo(0, 400, () => this.music?.pause());
  }

  private fadeMusicTo(target: number, ms: number, onDone?: () => void): void {
    const m = this.music;
    if (this.fadeTimer) clearInterval(this.fadeTimer);
    this.fadeTimer = null;
    if (!m) return;
    const steps = Math.max(1, Math.round(ms / 50));
    const from = this.musicVolume;
    let i = 0;
    this.fadeTimer = setInterval(() => {
      i++;
      const k = i / steps;
      // Equal-power style curve sounds smoother than linear volume ramps.
      this.musicVolume = from + (target - from) * Math.sin((k * Math.PI) / 2);
      m.setVolume(this.musicVolume);
      if (i >= steps) {
        if (this.fadeTimer) clearInterval(this.fadeTimer);
        this.fadeTimer = null;
        this.musicVolume = target;
        onDone?.();
      }
    }, 50);
  }

  private play(key: VoiceKey, volume: number, pan: number): void {
    if (this.muted) return;
    const pool = this.pools.get(key);
    if (!pool) return;
    const v = pool.voices[pool.next];
    pool.next = (pool.next + 1) % pool.voices.length;
    if (!v.isLoaded()) return;
    v.stop();
    v.setVolume(Math.max(0, Math.min(1, volume)));
    v.setPan(Math.max(-1, Math.min(1, pan)));
    v.play();
  }

  /** Consumes the flat [code, pan, volume, value] event array produced by the simulation. */
  handleEvents(events: number[]): void {
    for (let i = 0; i + EVENT_STRIDE - 1 < events.length; i += EVENT_STRIDE) {
      const code = events[i];
      const pan = events[i + 1];
      const vol = events[i + 2];
      switch (code) {
        case EV_SHOOT:
          this.play('shoot', vol, pan);
          break;
        case EV_MISSILE:
          this.play('missile', vol, pan);
          break;
        case EV_EXPLOSION:
          this.play('explosion', vol, pan);
          break;
        case EV_HIT:
        case EV_BARRIER:
          this.play('hit', vol, pan);
          break;
        case EV_PICKUP:
          this.play('pickup', vol, pan);
          break;
        case EV_CAPTURE_TICK:
        case EV_CHECKPOINT:
          this.play('tick', vol, pan);
          break;
        case EV_SIREN:
        case EV_LAP:
          this.play('siren', vol, pan);
          break;
        case EV_SCREECH:
          this.play('screech', vol, pan);
          break;
        case EV_BOOST:
          this.play('boost', vol, pan);
          break;
      }
    }
  }

  startEngine(): void {
    const e = this.engine;
    if (!e || this.engineRunning || this.muted) return;
    if (!e.isLoaded()) {
      setTimeout(() => this.startEngine(), 250);
      return;
    }
    this.engineRunning = true;
    e.setNumberOfLoops(-1);
    e.setVolume(0.35);
    e.play();
  }

  /** speedRatio 0..~1.3, boosting raises pitch further. Called at HUD rate (~10 Hz). */
  updateEngine(speedRatio: number, boosting: boolean): void {
    const e = this.engine;
    if (!e || !this.engineRunning) return;
    const rpm = 0.75 + Math.min(1.4, speedRatio) * 1.1 + (boosting ? 0.25 : 0);
    e.setSpeed(rpm);
    e.setVolume(0.25 + Math.min(1, speedRatio) * 0.3);
  }

  stopEngine(): void {
    if (this.engine && this.engineRunning) this.engine.stop();
    this.engineRunning = false;
  }
}

export const soundManager = new SoundManager();
