// The two tunes of Taipei's garbage truck: their notes, where and when they sound, and that they leave the match alone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type MapId, type Sim, type SimEvent } from '../src/contract';
import { startGame } from '../src/game/game';
import { TUNES } from '../src/game/sound';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { digest } from './script';

const seen = vi.hoisted(() => ({ effects: [] as string[] }));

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
    render(): void {}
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

interface Note { wave: string; hz: number; at: number; until: number; heard: boolean }
interface Node { to: unknown[] }

/** A stand-in for WebAudio that keeps each oscillator, and whether it leads to the effects' master gain. */
function fakeAudio() {
  const oscillators: (Node & { type: string; pitch: number; at: number; until: number })[] = [];
  const gains: (Node & { gain: { value: number } })[] = [];
  const param = () => {
    const p = {
      value: 0, set: undefined as number | undefined,
      setValueAtTime(v: number) { p.set ??= v; },
      setTargetAtTime(v: number) { p.value = v; },
      exponentialRampToValueAtTime() {}, cancelScheduledValues() {},
    };
    return p;
  };
  const node = () => {
    const n = {
      type: '', buffer: null, loop: false, onended: null, gain: param(), frequency: param(), to: [] as unknown[],
      pitch: 0, at: 0, until: 0,
      connect(into: unknown) { n.to.push(into); },
      disconnect() {},
      start(at = 0) { n.at = at; n.pitch = n.frequency.set ?? 0; },
      stop(at: number) { n.until = at; },
    };
    return n;
  };
  const audio = {
    state: 'running', sampleRate: 8, currentTime: 0, destination: {},
    createOscillator: () => {
      const n = node();
      oscillators.push(n);
      return n;
    },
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
    notes: (): Note[] => oscillators.map((o) => ({ wave: o.type, hz: o.pitch, at: o.at, until: o.until, heard: leadsTo(o, gains[0]) })),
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

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nameOf = (hz: number) => {
  const n = Math.round(12 * Math.log2(hz / 440)) + 57;
  return `${NAMES[n % 12]}${Math.floor(n / 12)}`;
};
/** The notes of the chime's main voice. */
const melody = (notes: Note[]) => notes.filter((n) => n.wave === 'triangle').map((n) => nameOf(n.hz));

async function synth(stored: Record<string, string> = {}) {
  const fake = stubAudio(stored);
  const page = new EventTarget();
  vi.stubGlobal('window', page);
  const { createSound } = await vi.importActual<typeof import('../src/game/sound')>('../src/game/sound');
  const sound = createSound();
  page.dispatchEvent(new Event('click')); // the gesture that unlocks audio
  /** What the truck schedules. */
  const tune = () => {
    const from = fake.notes().length;
    sound.effect('truckTune');
    return fake.notes().slice(from);
  };
  return { sound, tune, ...fake };
}

const ELISE = ['E5', 'D#5', 'E5', 'D#5', 'E5', 'B4', 'D5', 'C5', 'A4'];
const PRAYER = ['A#4', 'D#5', 'G5', 'A#5', 'D#6', 'G6', 'F6', 'F6'];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the tunes', () => {
  it('are the two melodies, each 6 to 10 seconds', () => {
    expect(TUNES.elise.notes.slice(0, ELISE.length).map(([note]) => note)).toEqual(ELISE);
    expect(TUNES.prayer.notes.slice(0, PRAYER.length).map(([note]) => note)).toEqual(PRAYER);
    for (const { unit, notes } of Object.values(TUNES)) {
      const seconds = unit * notes.reduce((sum, [, units]) => sum + units, 0);
      expect(seconds).toBeGreaterThanOrEqual(6);
      expect(seconds).toBeLessThanOrEqual(10);
    }
  });

  it('are chosen by chance, and sound at their pitches', async () => {
    const { tune, sound } = await synth();
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const elise = tune();
    expect(melody(elise).slice(0, ELISE.length)).toEqual(ELISE);
    expect(elise.find((n) => nameOf(n.hz) === 'A4')!.hz).toBeCloseTo(440, 5);
    sound.effect('hush');
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    expect(melody(tune()).slice(0, PRAYER.length)).toEqual(PRAYER);
  });

  it('never overlap: not again before the last one has ended, unless that was cut off', async () => {
    const { tune, audio, sound } = await synth();
    const first = tune();
    const end = Math.max(...first.map((n) => n.until));
    audio.currentTime = end - 0.1;
    expect(tune()).toEqual([]);
    audio.currentTime = end + 0.01;
    expect(tune().length).toBeGreaterThan(0);
    sound.effect('hush');
    expect(tune().length).toBeGreaterThan(0);
  });

  it.each(['won', 'lost', 'none'] as const)('are cut off as the result sounds (%s), and none starts until the next hush', async (result) => {
    const { tune, sound, audio, notes } = await synth();
    const played = tune().length;
    audio.currentTime = 1; // well inside the tune
    sound.outcome?.(result);
    expect(notes().slice(0, played).filter((n) => n.until > 1.3)).toEqual([]);
    expect(tune()).toEqual([]);
    audio.currentTime = 60; // long after it would have ended
    expect(tune()).toEqual([]);
    sound.effect('hush');
    expect(tune().length).toBeGreaterThan(0);
  });

  it('go through the sound switch and volume', async () => {
    const half = await synth({ 'raf-sound-volume': '50' });
    const notes = half.tune();
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n) => n.heard)).toBe(true);
    expect(half.master()).toBeCloseTo(0.5 * 0.25); // the slider at 50 is a quarter of the gain
    half.sound.setVolume(100);
    expect(half.master()).toBeCloseTo(0.5);
    half.sound.setMuted(true); // a tune under way goes quiet with the master
    expect(half.master()).toBe(0);
  });

  it.each<Record<string, string>>([{ 'raf-muted': '1' }, { 'raf-sound-volume': '0' }])('schedule nothing with %o', async (stored) => {
    const { tune } = await synth(stored);
    expect(tune()).toEqual([]);
  });
});

const FRAME = 1000 / 60; // ms

/** A match against the computer through the game itself, the player shooting at nothing. */
function play(map: MapId, stored: Record<string, string> = {}) {
  seen.effects = [];
  const fake = stubAudio(stored);
  let nextFrame: (time: number) => void = () => {};
  let now = 0;
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  const query = `?vehicle=abrams&enemy=abrams&shell=lance&seed=1&map=${map}&q=low`;
  const page = Object.assign(new EventTarget(), { location: { search: query } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  page.dispatchEvent(new Event('click'));
  const { sim } = (page as unknown as { __raf: { sim: Sim } }).__raf;
  const events: SimEvent[] = [];
  const { step } = sim;
  vi.spyOn(sim, 'step').mockImplementation((dt, input) => {
    const told = step.call(sim, dt, input);
    events.push(...told);
    return told;
  });
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      fake.audio.currentTime += FRAME / 1000;
      nextFrame((now += FRAME));
    }
  };
  const until = (turn: number) => {
    for (let n = 0; sim.state.turnNumber < turn && sim.state.phase !== 'over'; n++) {
      if (n > 20_000) throw new Error('condition not reached');
      const { state } = sim;
      if (state.turn === 'player' && state.phase === 'move') {
        sim.endMove();
        sim.setAim(Math.PI, 0.3);
        sim.fire();
      }
      frames(1);
    }
    frames(2);
  };
  frames(3);
  return { sim, events, until, frames, fake };
}
const tunes = () => seen.effects.filter((name) => name === 'truckTune').length;
/** The pitches of the chime, which alone among the sounds has both waves at one pitch and time. */
const chimed = (notes: Note[]) => notes.filter((a) => a.wave === 'triangle'
  && notes.some((b) => b.wave === 'square' && b.hz === a.hz && b.at === a.at && b.until === a.until));

describe('the garbage truck', () => {
  it('plays as the match and each turn begin', () => {
    const { until, sim, fake } = play('taipei');
    expect(tunes()).toBe(1);
    expect(chimed(fake.notes()).length).toBeGreaterThan(0);
    until(4);
    expect(tunes()).toBe(sim.state.turnNumber);
  });

  // The last three have stone that stands above the ground too.
  it.each(['farm', 'downtown', 'railway', 'dubai'] as const)('is not heard on %s', (map) => {
    const { until } = play(map);
    until(3);
    expect(tunes()).toBe(0);
  });

  it('is silent once nothing of it stands', () => {
    const { until, sim } = play('taipei');
    const { kind, height } = sim.state.terrain;
    const truck = [...kind.keys()].filter((c) => kind[c] === Block.Stone && height[c] > OPEN_GROUND);
    expect(truck).toHaveLength(10);
    for (const cell of truck) (kind[cell] = Block.Rubble), (height[cell] = OPEN_GROUND);
    const before = tunes();
    until(3);
    expect(tunes()).toBe(before);
  });

  it('is cut off when the result comes, and does not begin again', () => {
    const { sim, fake, frames } = play('taipei');
    const tune = chimed(fake.notes());
    // The match is decided as the tune of its first turn has just begun.
    sim.state.phase = 'over';
    sim.state.winner = 'computer';
    frames(200); // past the wait for the result screen
    const now = fake.audio.currentTime;
    expect(now).toBeLessThan(Math.max(...tune.map((n) => n.until))); // as scheduled, it would sound on
    const still = chimed(fake.notes()).filter((n) => n.until > now);
    expect(still).toEqual([]);
    expect(tunes()).toBe(1);
  });

  it('leaves the match as it is: the same digest with the sound on and off', () => {
    const run = (stored: Record<string, string>) => {
      const { until, events, fake } = play('taipei', stored);
      until(7);
      return { digest: digest(events), events: events.length, chimed: chimed(fake.notes()).length };
    };
    const on = run({});
    const off = run({ 'raf-muted': '1' });
    expect(on.chimed).toBeGreaterThan(0);
    expect(off.chimed).toBe(0);
    expect(on.events).toBeGreaterThan(0);
    expect(off.digest).toBe(on.digest);
  });
});
