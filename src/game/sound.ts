// A tiny WebAudio synth: fire, explosion, hit, beam and deflect, with no asset files.
import type { SimEvent } from '../contract';

const MUTE_KEY = 'raf-muted';
const VOLUME = 0.5; // phone speakers lose the low notes; the compressor stops clipping
/** Events that browsers count as a user gesture; iOS versions differ in which. */
const GESTURES = ['pointerup', 'touchend', 'click', 'keydown'] as const;

export interface Sound {
  play(events: SimEvent[]): void;
  /** A moment of a slow-motion scene that no event stands for. */
  effect(name: 'deflect' | 'shotDown'): void;
  muted(): boolean;
  setMuted(value: boolean): void;
}

function loadMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false; // storage blocked: play with sound
  }
}

/**
 * iOS mutes Web Audio while the ring/silent switch is on silent, unless the page says
 * it is playing media (Safari 16.4 and later). Muted, it leaves other apps' music alone.
 */
function setAudioSession(muted: boolean): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = muted ? 'ambient' : 'playback';
}

export function createSound(): Sound {
  let muted = loadMuted();
  let ctx: AudioContext | null = null;
  let out: GainNode | null = null;
  let noise: AudioBuffer | null = null;

  /** A refusal leaves the game silent; the next gesture tries again. */
  function resume(audio: AudioContext): boolean {
    // Besides 'suspended', iOS has 'interrupted' (call, lock screen, app switch).
    if (audio.state === 'running' || audio.state === 'closed') return false;
    audio.resume().catch(() => {});
    return true;
  }

  // Browsers only allow audio from a user gesture.
  function unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!ctx) {
      ctx = new AudioContext();
      out = ctx.createGain();
      out.gain.value = VOLUME;
      const limiter = ctx.createDynamicsCompressor();
      out.connect(limiter);
      limiter.connect(ctx.destination);
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      setAudioSession(muted);
    }
    if (!resume(ctx)) return;
    // Older iOS also wants a sound started inside the gesture: one silent sample.
    const kick = ctx.createBufferSource();
    kick.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    kick.connect(ctx.destination);
    kick.start();
  }
  // Capture: audio is unlocked before the button that was pressed acts.
  for (const type of GESTURES) window.addEventListener(type, unlock, true);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ctx) resume(ctx);
  });

  /** Gain that falls from level to silence over the given seconds. */
  function envelope(audio: AudioContext, level: number, seconds: number): GainNode {
    const gain = audio.createGain();
    gain.gain.setValueAtTime(level, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
    gain.connect(out!);
    return gain;
  }

  function tone(audio: AudioContext, type: OscillatorType, from: number, to: number,
    level: number, seconds: number): void {
    const osc = audio.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, audio.currentTime);
    osc.frequency.exponentialRampToValueAtTime(to, audio.currentTime + seconds);
    osc.connect(envelope(audio, level, seconds));
    osc.start();
    osc.stop(audio.currentTime + seconds);
  }

  function rumble(audio: AudioContext, cutoff: number, level: number, seconds: number): void {
    const source = audio.createBufferSource();
    source.buffer = noise;
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    source.connect(filter);
    filter.connect(envelope(audio, level, seconds));
    source.start();
    source.stop(audio.currentTime + seconds);
  }

  const VOICES = {
    fire(audio: AudioContext) {
      tone(audio, 'square', 180, 50, 0.5, 0.18);
      rumble(audio, 1800, 0.6, 0.2);
    },
    explosion(audio: AudioContext) {
      rumble(audio, 600, 1, 0.7);
      tone(audio, 'sine', 90, 30, 0.8, 0.5);
    },
    hit(audio: AudioContext) {
      tone(audio, 'triangle', 420, 110, 0.7, 0.15);
    },
    beam(audio: AudioContext) {
      tone(audio, 'sawtooth', 1400, 200, 0.4, 0.45);
    },
    collapse(audio: AudioContext) {
      rumble(audio, 260, 0.9, 1.5);
    },
    deflect(audio: AudioContext) {
      tone(audio, 'square', 700, 1800, 0.25, 0.1);
    },
  };

  const VOICE_OF: Partial<Record<SimEvent['type'], keyof typeof VOICES>> = {
    fired: 'fire', impact: 'explosion', damage: 'hit', beam: 'beam', collapse: 'collapse',
  };

  /** The context to play on, if anything may sound now. */
  const audible = (): AudioContext | null => (!muted && ctx?.state === 'running' ? ctx : null);

  return {
    play(events) {
      const audio = audible();
      if (!audio) return;
      const wanted = new Set<keyof typeof VOICES>();
      for (const e of events) {
        const voice = VOICE_OF[e.type];
        // Burn ticks have no hit sound of their own.
        if (voice && !(e.type === 'damage' && e.cause === 'burn')) wanted.add(voice);
      }
      for (const voice of wanted) VOICES[voice](audio);
    },
    effect(name) {
      const audio = audible();
      if (audio) VOICES[name === 'deflect' ? 'deflect' : 'hit'](audio);
    },
    muted: () => muted,
    setMuted(value) {
      muted = value;
      setAudioSession(value);
      try {
        localStorage.setItem(MUTE_KEY, value ? '1' : '0');
      } catch {
        // storage blocked: the flag lasts for this visit only
      }
    },
  };
}
