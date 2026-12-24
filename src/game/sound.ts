// A tiny WebAudio synth: fire, explosion, hit and beam, with no asset files.
import type { SimEvent } from '../contract';

const MUTE_KEY = 'raf-muted';
const VOLUME = 0.25;

export interface Sound {
  play(events: SimEvent[]): void;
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

export function createSound(): Sound {
  let muted = loadMuted();
  let ctx: AudioContext | null = null;
  let out: GainNode | null = null;
  let noise: AudioBuffer | null = null;

  // Browsers only allow audio from a user gesture.
  function unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!ctx) {
      ctx = new AudioContext();
      out = ctx.createGain();
      out.gain.value = VOLUME;
      out.connect(ctx.destination);
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    // A refusal leaves the game silent; the next gesture tries again.
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }
  window.addEventListener('pointerup', unlock);
  window.addEventListener('keydown', unlock);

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
  };

  const VOICE_OF: Partial<Record<SimEvent['type'], keyof typeof VOICES>> = {
    fired: 'fire', impact: 'explosion', damage: 'hit', beam: 'beam',
  };

  return {
    play(events) {
      if (muted || !ctx || ctx.state !== 'running') return;
      const wanted = new Set<keyof typeof VOICES>();
      for (const e of events) {
        const voice = VOICE_OF[e.type];
        // Burn ticks have no hit sound of their own.
        if (voice && !(e.type === 'damage' && e.cause === 'burn')) wanted.add(voice);
      }
      for (const voice of wanted) VOICES[voice](ctx);
    },
    muted: () => muted,
    setMuted(value) {
      muted = value;
      try {
        localStorage.setItem(MUTE_KEY, value ? '1' : '0');
      } catch {
        // storage blocked: the flag lasts for this visit only
      }
    },
  };
}
