// The sound of the airliner that passes over Hong Kong: once a pass, where and when it sounds, and what cuts it off.
import type * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapId, Sim } from '../src/contract';
import { startGame } from '../src/game/game';
import { JET_SECONDS } from '../src/game/sound';

const seen = vi.hoisted(() => ({ effects: [] as string[], scene: null as unknown }));

// The real synth, without the buttons of the overlay, which also tells what it was asked for.
vi.mock('../src/game/sound', async (original) => {
  const real = await original<typeof import('../src/game/sound')>();
  return {
    ...real,
    createSound: () => {
      const sound = real.createSound();
      return { ...sound, effect: (name: Parameters<typeof sound.effect>[0]) => (seen.effects.push(name), sound.effect(name)) };
    },
  };
});
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      seen.scene = scene;
    }
  },
}));
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, toast: nothing, showResult: nothing, showError: nothing, setMuted: nothing,
      awardNotice: nothing, showMap: nothing, updateHud: nothing, hitBanner: nothing,
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

interface Node { to: unknown[] }
/** A source that was started: an oscillator, or noise that loops. */
interface Source extends Node { loop: boolean; at: number; until: number }

/** A stand-in for WebAudio that keeps each source, and whether it leads to the effects' master gain. */
function fakeAudio() {
  const sources: Source[] = [];
  const gains: (Node & { gain: { value: number } })[] = [];
  const param = () => {
    const p = {
      value: 0,
      setValueAtTime() {}, setTargetAtTime(v: number) { p.value = v; },
      exponentialRampToValueAtTime() {}, cancelScheduledValues() {},
    };
    return p;
  };
  const node = () => {
    const n = {
      type: '', buffer: null, loop: false, onended: null, gain: param(), frequency: param(), to: [] as unknown[],
      at: 0, until: Infinity,
      connect(into: unknown) { n.to.push(into); },
      disconnect() {},
      start(at = 0) {
        n.at = Math.max(at, audio.currentTime);
        sources.push(n);
      },
      stop(at: number) { n.until = at; },
    };
    return n;
  };
  const audio = {
    state: 'running', sampleRate: 8, currentTime: 0, destination: {},
    createOscillator: node,
    createGain: () => {
      const n = node();
      gains.push(n);
      return n;
    },
    createBufferSource: node, createBiquadFilter: node, createDynamicsCompressor: node,
    createBuffer: () => ({ getChannelData: () => new Float32Array(8) }),
  };
  const leadsTo = (from: Node, to: unknown): boolean => from === to || (from.to ?? []).some((n) => leadsTo(n as Node, to));
  return {
    audio,
    /** The effects' master gain: the first that is made. */
    master: () => gains[0].gain.value,
    heard: (s: Source) => leadsTo(s, gains[0]),
    sources,
  };
}

const stubAudio = (stored: Record<string, string>) => {
  const fake = fakeAudio();
  vi.stubGlobal('AudioContext', function () {
    return fake.audio;
  });
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored[key] ?? null, setItem() {} });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  return fake;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function synth(stored: Record<string, string> = {}) {
  const fake = stubAudio(stored);
  const page = new EventTarget();
  vi.stubGlobal('window', page);
  const { createSound } = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
  const sound = createSound();
  page.dispatchEvent(new Event('click')); // the gesture that unlocks audio
  /** What a pass schedules. */
  const jet = () => {
    const from = fake.sources.length;
    sound.effect('jet');
    return fake.sources.slice(from);
  };
  return { sound, jet, ...fake };
}

describe('the jet', () => {
  it('roars for as long as the pass, its noise looped', async () => {
    const { jet } = await synth();
    const sources = jet();
    expect(sources.filter((s) => s.loop)).toHaveLength(2);
    for (const s of sources) expect(s.until - s.at).toBeCloseTo(JET_SECONDS);
  });

  it('never overlaps itself, but may sound again once cut off by a hush', async () => {
    const { jet, audio, sound } = await synth();
    expect(jet().length).toBeGreaterThan(0);
    audio.currentTime = JET_SECONDS - 0.1;
    expect(jet()).toEqual([]);
    audio.currentTime = JET_SECONDS + 0.01;
    expect(jet().length).toBeGreaterThan(0);
    sound.effect('hush');
    expect(jet().length).toBeGreaterThan(0);
  });

  it.each(['won', 'lost', 'none'] as const)('is cut off as the result sounds (%s), and none starts until the next hush', async (result) => {
    const { jet, sound, audio } = await synth();
    const played = jet();
    audio.currentTime = 2;
    sound.outcome?.(result);
    for (const s of played) expect(s.until).toBeLessThan(2.3);
    audio.currentTime = 60;
    expect(jet()).toEqual([]);
    sound.effect('hush');
    expect(jet().length).toBeGreaterThan(0);
  });

  it.each(['hidden', 'hush'] as const)('stops at once by: %s, and leaves nothing behind that a later one could stop again', async (how) => {
    const { jet, sound, audio } = await synth();
    const played = jet();
    audio.currentTime = 2;
    const stop = () => {
      if (how === 'hush') return sound.effect('hush');
      Object.assign(document, { hidden: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.assign(document, { hidden: false });
    };
    stop();
    for (const s of played) expect(s.until).toBeLessThan(2.3);
    const ends = played.map((s) => s.until);
    audio.currentTime = 5;
    stop();
    expect(played.map((s) => s.until)).toEqual(ends);
    expect(jet().length).toBeGreaterThan(0); // the next pass is heard
  });

  it('stays silent on the result screen also once the page was hidden', async () => {
    const { jet, sound } = await synth();
    jet();
    sound.outcome?.('won');
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.assign(document, { hidden: false });
    expect(jet()).toEqual([]);
  });

  it('goes through the sound switch and volume', async () => {
    const half = await synth({ 'raf-sound-volume': '50' });
    const sources = half.jet();
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every(half.heard)).toBe(true);
    expect(half.master()).toBeCloseTo(0.5 * 0.25);
    half.sound.setMuted(true); // a pass under way goes quiet with the master
    expect(half.master()).toBe(0);
  });

  it.each<Record<string, string>>([{ 'raf-muted': '1' }, { 'raf-sound-volume': '0' }])('schedules nothing with %o', async (stored) => {
    const { jet } = await synth(stored);
    expect(jet()).toEqual([]);
  });
});

const FRAME = 1000 / 60; // ms

/** A match against the computer through the game itself, in which nobody has to do anything. */
function play(map: MapId) {
  seen.effects = [];
  const fake = stubAudio({});
  let nextFrame: (time: number) => void = () => {};
  let now = 0;
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  const query = `?vehicle=abrams&enemy=abrams&shell=lance&seed=1&map=${map}&q=low`;
  const page = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), location: { search: query } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  page.dispatchEvent(new Event('click'));
  const { sim } = (page as unknown as { __raf: { sim: Sim } }).__raf;
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      fake.audio.currentTime += FRAME / 1000;
      nextFrame((now += FRAME));
    }
  };
  const plane = () => (seen.scene as THREE.Scene).getObjectByName('airliner');
  frames(3);
  return { sim, frames, plane, fake };
}
const jets = () => seen.effects.filter((name) => name === 'jet').length;

describe('the airliner over Hong Kong', () => {
  it('is heard once for each pass, as it sets out', () => {
    const { frames, plane } = play('hongkong');
    let passes = 0;
    let visible = false;
    for (let i = 0; i < 130 * 60; i++) {
      frames(1);
      const now = plane()!.visible;
      if (now && !visible) passes++;
      expect(jets()).toBe(passes);
      visible = now;
    }
    expect(passes).toBeGreaterThanOrEqual(2);
  });

  it.each(['airport', 'taipei', 'farm'] as const)('is not heard on %s', (map) => {
    const { frames } = play(map);
    frames(65 * 60);
    expect(jets()).toBe(0);
  });

  it('is cut off when the result comes, and not heard on the result screen', () => {
    const { sim, fake, frames, plane } = play('hongkong');
    for (let i = 0; jets() === 0 && i < 61 * 60; i++) frames(1);
    expect(plane()!.visible).toBe(true);
    const roar = fake.sources.filter((s) => s.loop && s.until - s.at > JET_SECONDS - 1);
    expect(roar).toHaveLength(2);
    sim.state.phase = 'over';
    sim.state.winner = 'computer';
    frames(200); // past the wait for the result screen
    for (const s of roar) expect(s.until).toBeLessThan(fake.audio.currentTime + 0.3);
    const before = fake.sources.length;
    for (let i = 0; jets() === 1 && i < 61 * 60; i++) frames(1);
    expect(jets()).toBe(2); // it flies on behind the result
    expect(fake.sources.length).toBe(before);
  });
});
