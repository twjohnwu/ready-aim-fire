import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_IDS } from '../src/sim/terrain';
import type { Sim, UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import {
  BAR, BATTLES, battleOf, compile, createMusic, CROSS_FADE, DEFEAT, DUCK, gainOf, HAZARD_DUCK, LOOK_AHEAD, MENU, VICTORY,
  type Piece,
} from '../src/game/music';
import { createSound, type Sound } from '../src/game/sound';
import type { SceneRenderer } from '../src/render';
import type { AudioHandlers } from '../src/ui/audio';
import { oldField } from './oldfield';

// ---------- a fake audio context whose clock the tests move ----------

class Param {
  steps: { kind: 'set' | 'line' | 'curve' | 'target'; value: number; at: number }[] = [];
  value = 1;
  setValueAtTime(value: number, at: number) {
    this.steps.push({ kind: 'set', value, at });
  }
  linearRampToValueAtTime(value: number, at: number) {
    this.steps.push({ kind: 'line', value, at });
  }
  exponentialRampToValueAtTime(value: number, at: number) {
    this.steps.push({ kind: 'curve', value, at });
  }
  setTargetAtTime(value: number, at: number) {
    this.steps.push({ kind: 'target', value, at });
  }
  cancelScheduledValues(at: number) {
    this.steps = this.steps.filter((s) => s.at < at);
  }
  /** The value at `t`, for straight lines. */
  read(t: number): number {
    let last = { value: this.value, at: 0 };
    for (const step of this.steps) {
      if (step.at > t) return step.kind === 'line' ? last.value + ((step.value - last.value) * (t - last.at)) / (step.at - last.at) : last.value;
      last = step;
    }
    return last.value;
  }
}
class Node {
  gain = new Param();
  frequency = new Param();
  type = '';
  loop = false;
  to: Node | null = null;
  from = -1;
  until = Infinity;
  onended: (() => void) | null = null;
  constructor(readonly context: FakeContext | null, readonly kind: string) {}
  connect(to: Node) {
    this.to = to;
    this.context?.connected.add(this);
  }
  disconnect() {
    this.context?.connected.delete(this);
  }
  start(at = 0) {
    this.from = at;
    this.context!.sources.push(this);
    this.context!.playing.add(this);
  }
  stop(at = 0) {
    this.until = at;
  }
}
class FakeContext {
  static made: FakeContext[] = [];
  state = 'suspended';
  onstatechange: (() => void) | null = null;
  sampleRate = 8;
  currentTime = 0;
  destination = new Node(null, 'destination');
  limiter: Node | null = null;
  gains: Node[] = [];
  /** All that was ever started, what still counts as playing, and every node still wired up. */
  sources: Node[] = [];
  playing = new Set<Node>();
  connected = new Set<Node>();
  constructor() {
    FakeContext.made.push(this);
  }
  set(state: string) {
    this.state = state;
    this.onstatechange?.();
  }
  resume() {
    this.set('running');
    return Promise.resolve();
  }
  createGain() {
    const node = new Node(this, 'gain');
    this.gains.push(node);
    return node;
  }
  suspend() {
    this.set('suspended');
    return Promise.resolve();
  }
  createOscillator = () => new Node(this, 'osc');
  createBufferSource = () => new Node(this, 'noise');
  createBiquadFilter = () => new Node(this, 'filter');
  createDynamicsCompressor = () => (this.limiter = new Node(this, 'limiter'));
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });

  /** The two gains that go straight into the limiter. */
  get effects() {
    return this.gains[0];
  }
  get master() {
    return this.gains[1];
  }
  isMusic(node: Node): boolean {
    for (let at: Node | null = node; at; at = at.to) if (at === this.master) return true;
    return false;
  }
  notes = () => this.sources.filter((s) => this.isMusic(s));
  /** Notes of the music that sound or are about to. */
  live = () => [...this.playing].filter((s) => this.isMusic(s));
}

/** The context of the music and the buttons, and that of the sounds of the match. */
const audio = () => FakeContext.made[1];
const match = () => FakeContext.made[0];
let page: EventTarget & { location?: unknown };
let shown: EventTarget & { hidden: boolean };
let stored: Map<string, string>;
const session = { type: 'auto' };

/** Moves both clocks on; a source that has come to its end says so, while the context runs. */
function pass(seconds: number, each = 0.05): void {
  for (let n = Math.round(seconds / each); n > 0; n--) {
    for (const context of FakeContext.made) {
      if (context.state !== 'running') continue;
      context.currentTime += each;
      for (const node of context.playing) {
        if (node.until > context.currentTime) continue;
        context.playing.delete(node);
        node.onended?.();
      }
    }
    vi.advanceTimersByTime(each * 1000);
  }
}
const gesture = () => page.dispatchEvent(new Event('pointerup'));
function hide(hidden: boolean): void {
  shown.hidden = hidden;
  shown.dispatchEvent(new Event('visibilitychange'));
}

const frequency = (node: Node) => node.frequency.steps[0]?.value;
const hz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
/** When the lead of this piece begins each of its notes from its first bar on. */
function leadOf(piece: Piece): { at: number; hz: number }[] {
  const { notes, step } = compile(piece);
  return notes.flatMap((list, i) => list.filter((n) => n.voice === 'lead').map((n) => ({ at: i * step, hz: hz(n.pitch) })));
}
const level = (source: Node) => source.to!.gain.steps[1].value;
/** Notes of the voices that can be told by wave and level. */
const leads = (nodes = audio().notes()) => nodes.filter((n) => n.kind === 'osc' && level(n) === 0.32);
const arps = (nodes = audio().notes()) => nodes.filter((n) => n.type === 'square' && level(n) === 0.12);
const opening = (piece: Piece) => leadOf(piece).slice(0, 6).map((n) => n.hz);

beforeEach(() => {
  vi.useFakeTimers();
  FakeContext.made = [];
  stored = new Map();
  session.type = 'auto';
  page = new EventTarget();
  shown = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', shown);
  vi.stubGlobal('navigator', { audioSession: session, language: 'en-US' });
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  const music = createMusic();
  const sound = createSound(undefined, undefined, music.attach);
  return { music, sound };
}
const fire = (sound: ReturnType<typeof createSound>) => (
  sound.play([{ type: 'fired', side: 'player', shell: 'shell', proc: false }])
);

// ---------- the pieces ----------

const PIECES: [string, Piece, number][] = [
  ['menu', MENU, 24], ['battle 1', BATTLES[0], 32], ['battle 2', BATTLES[1], 32], ['battle 3', BATTLES[2], 32],
  ['victory', VICTORY, 2], ['defeat', DEFEAT, 2],
];

describe.each(PIECES)('the data of %s', (_name, piece, bars) => {
  const score = compile(piece);

  it('has the declared length, in the notation and in steps', () => {
    let count = 0;
    for (const section of piece.sections) {
      const chords = section.chords.split(' ');
      const lead = section.lead.split('|').map((bar) => bar.trim().split(/\s+/));
      count += chords.length;
      expect(lead).toHaveLength(chords.length);
      for (const chord of chords) expect(chord).toMatch(/^[A-G][#b]?m?$/);
      for (const bar of lead) {
        for (const token of bar) expect(token).toMatch(/^([A-G][#b]?\d|-)(\/\d+)?$/);
        const steps = bar.reduce((sum, token) => sum + Number(token.split('/')[1] ?? 2), 0);
        expect(steps, bar.join(' ')).toBe(BAR);
      }
      expect(section.bass).toMatch(/^[R58.]{16}$/);
      for (const { beat, hat } of [section, ...(piece.tense ? [piece.tense] : [])]) {
        expect(beat).toMatch(/^[ks.]{16}$/);
        expect(hat).toMatch(/^[h.]{16}$/);
      }
    }
    expect(count).toBe(bars);
    expect(score.notes).toHaveLength(bars * BAR);
  });

  it('keeps every note in range, long enough to swell and fall, and inside the piece', () => {
    const ranges = { lead: [60, 86], pad: [55, 66], bass: [40, 63], arp: [67, 90], kick: [0, 0], snare: [0, 0], hat: [0, 0] };
    score.notes.forEach((notes, at) => {
      for (const note of notes) {
        const [low, high] = ranges[note.voice];
        expect(note.pitch).toBeGreaterThanOrEqual(low);
        expect(note.pitch).toBeLessThanOrEqual(high);
        expect(note.seconds).toBeGreaterThan(0.035);
        expect(at * score.step + note.seconds).toBeLessThanOrEqual(score.notes.length * score.step + 0.1);
      }
    });
  });

  it('never sounds more than eight notes at once', () => {
    for (const only of ['tense', 'calm']) {
      const all = score.notes.flatMap((notes, at) => notes
        .filter((n) => !n.only || n.only === only)
        .map((n) => ({ from: at * score.step, to: at * score.step + n.seconds - 1e-6 })));
      const most = Math.max(...all.map(({ from }) => all.filter((n) => n.from <= from && from < n.to).length));
      expect(most).toBeLessThanOrEqual(8);
    }
  });
});

it('repeats no four bars of a battle right away, and has three different battles', () => {
  const tunes = BATTLES.map((piece) => leadOf(piece).slice(0, 12).map((n) => n.hz).join());
  expect(new Set(tunes).size).toBe(3);
  for (const piece of BATTLES) {
    const bars = piece.sections.flatMap((s) => s.lead.split('|').map((bar) => bar.trim()));
    for (let i = 0; i + 8 <= bars.length; i++) expect(bars.slice(i, i + 4)).not.toEqual(bars.slice(i + 4, i + 8));
  }
});

it('gives the same map the same battle, and each battle a fair share of the maps', () => {
  const share = new Map(BATTLES.map((piece) => [piece, 0]));
  for (const map of MAP_IDS) {
    expect(battleOf(map)).toBe(battleOf(map));
    share.set(battleOf(map), share.get(battleOf(map))! + 1);
  }
  for (const maps of share.values()) expect(maps).toBeGreaterThanOrEqual(3);
});

// ---------- playing ----------

describe('the music on its own', () => {
  it('starts on the title with the first gesture and loops without a gap', () => {
    const { music } = setup();
    music.menu();
    pass(1);
    expect([FakeContext.made.length, vi.getTimerCount()]).toEqual([0, 0]);
    gesture();
    const { step, notes } = compile(MENU);
    const loop = notes.length * step;
    pass(2 * loop + 5);
    const heard = leads();
    const wanted = leadOf(MENU);
    const origin = heard[0].from;
    for (let i = 0; i < wanted.length * 2 + 3; i++) {
      const note = wanted[i % wanted.length];
      const at = origin + Math.floor(i / wanted.length) * loop + note.at;
      expect(heard[i].from).toBeCloseTo(at, 6);
      expect(frequency(heard[i])).toBeCloseTo(note.hz, 6);
      if (i > 0) expect(heard[i - 1].until).toBeLessThanOrEqual(heard[i].from + 1e-9);
    }
  });

  it('keeps to its grid when a slow frame blocks the timer', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(1);
    const origin = leads()[0].from;
    audio().currentTime += 1.5;
    pass(2);
    const { step } = compile(battleOf('highway'));
    for (const note of audio().notes()) {
      const steps = (note.from - origin) / step;
      // One that is a little late starts at once; none piles up.
      expect(Math.abs(steps - Math.round(steps)) * step).toBeLessThan(0.051);
    }
    const starts = audio().notes().map((n) => n.from);
    for (const at of starts) expect(starts.filter((other) => other === at).length).toBeLessThanOrEqual(8);
  });

  it('cross-fades from the menu to a battle', () => {
    const { music } = setup();
    music.menu();
    gesture();
    pass(5);
    const before = audio().currentTime;
    const old = leads().at(-1)!.to!.to!;
    music.battle('highway');
    pass(CROSS_FADE / 2);
    const now = audio().currentTime;
    const fresh = leads().at(-1)!.to!.to!;
    expect(fresh).not.toBe(old);
    expect(old.gain.read(now)).toBeCloseTo(0.5, 1);
    expect(fresh.gain.read(now)).toBeCloseTo(0.5, 1);
    pass(1);
    expect(audio().connected.has(old)).toBe(false);
    expect(fresh.gain.read(audio().currentTime)).toBe(1);
    const battle = leads().filter((n) => n.from >= before && n.to!.to === fresh);
    expect(battle.slice(0, 6).map(frequency)).toEqual(opening(battleOf('highway')).slice(0, battle.length));
  });

  it('does not start again when the same screen is shown again', () => {
    const { music } = setup();
    music.menu();
    gesture();
    pass(10);
    music.menu();
    pass(10);
    const wanted = leadOf(MENU);
    leads().forEach((note, i) => expect(frequency(note)).toBeCloseTo(wanted[i % wanted.length].hz, 6));
  });

  it('is tense from bar line to bar line only', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    const bar = compile(battleOf('highway')).step * BAR;
    pass(bar * 1.4);
    const origin = leads()[0].from;
    expect(arps()).toHaveLength(0);
    music.follow(false, true);
    pass(bar * 2);
    music.follow(false, false);
    pass(bar * 3);
    const bars = arps().map((n) => (n.from - origin) / bar);
    expect(bars[0]).toBeCloseTo(2, 6);
    expect(bars.at(-1)!).toBeCloseTo(4 - 1 / BAR, 6);
    expect(bars).toHaveLength(2 * BAR);
  });

  it('ducks and comes back in straight lines', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    const duck = audio().gains.find((g) => g.to === audio().master)!;
    music.follow(true, false);
    music.follow(true, false);
    pass(0.1);
    const half = duck.gain.read(audio().currentTime);
    expect(half).toBeGreaterThan(DUCK);
    expect(half).toBeLessThan(1);
    pass(0.5);
    expect(duck.gain.read(audio().currentTime)).toBe(DUCK);
    music.follow(false, false);
    pass(0.6);
    expect(duck.gain.read(audio().currentTime)).toBe(1);
  });

  it('goes lower under a hazard sound than under a scene, and to the lower of the two under both', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    const duck = audio().gains.find((g) => g.to === audio().master)!;
    const at = (scene: boolean, hazard: boolean) => {
      music.follow(scene, false, hazard);
      pass(0.6);
      return duck.gain.read(audio().currentTime);
    };
    expect(HAZARD_DUCK).toBe(0.25);
    expect([at(false, true), at(true, true), at(true, false), at(false, false)]).toEqual([HAZARD_DUCK, HAZARD_DUCK, DUCK, 1]);
    // Down as fast as for a scene, and back up as slowly.
    music.follow(false, false, true);
    pass(0.2);
    expect(duck.gain.read(audio().currentTime)).toBe(HAZARD_DUCK);
    music.follow(true, false, false);
    pass(0.2);
    expect(duck.gain.read(audio().currentTime)).toBeLessThan(DUCK);
  });

  it('is at full gain again by the first note of the phrase of the result', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    const duck = audio().gains.find((g) => g.to === audio().master)!;
    music.follow(false, false, true);
    pass(0.6);
    const now = audio().currentTime;
    music.result(true, false);
    expect(duck.gain.read(now)).toBeCloseTo(HAZARD_DUCK, 6); // no jump
    pass(0.2); // within the look-ahead of its first note
    // The phrase is scheduled after what is left of the battle, into a bus of its own.
    const phrase = leads().at(-1)!.to!.to;
    const first = leads().find((n) => n.to!.to === phrase)!.from;
    expect(first).toBeGreaterThan(now);
    expect(duck.gain.read(first)).toBe(1);
  });

  it('is at full gain by the first note also where the music is switched on again right after the result', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    const duck = audio().gains.find((g) => g.to === audio().master)!;
    music.setOn(false);
    music.follow(false, false, true);
    pass(0.6);
    music.result(true, false);
    const count = leads().length;
    music.setOn(true);
    pass(0.2);
    const first = leads()[count];
    expect(frequency(first)).toBeCloseTo(leadOf(VICTORY)[0].hz, 6);
    expect(duck.gain.read(first.from)).toBe(1);
  });

  it('falls as fast for a scene that takes over while it is still on its way down', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    const duck = audio().gains.find((g) => g.to === audio().master)!;
    music.follow(false, false, true);
    pass(0.05);
    const between = duck.gain.read(audio().currentTime);
    expect(between).toBeGreaterThan(DUCK);
    music.follow(true, false, false);
    expect(duck.gain.read(audio().currentTime)).toBeCloseTo(between, 6); // no jump
    pass(0.2);
    expect(duck.gain.read(audio().currentTime)).toBe(DUCK);
  });

  it.each([[true, VICTORY], [false, DEFEAT]])('plays the phrase of the result once (won: %s)', (won, phrase) => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(5);
    const before = leads().length;
    const from = audio().currentTime;
    music.result(won, false);
    pass(20);
    const { step, notes } = compile(phrase);
    const seconds = notes.length * step;
    expect(seconds).toBeGreaterThanOrEqual(2);
    expect(seconds).toBeLessThanOrEqual(4);
    const wave = phrase.wave;
    const phrased = leads().slice(before).filter((n) => n.type === wave && n.from >= from + 0.3);
    expect(phrased.map(frequency).slice(-leadOf(phrase).length)).toEqual(leadOf(phrase).map((n) => n.hz));
    expect([vi.getTimerCount(), audio().live().length]).toEqual([0, 0]);
    const count = leads().length;
    music.menu();
    pass(4);
    expect(leads().slice(count).map(frequency).slice(0, 4)).toEqual(opening(MENU).slice(0, 4));
  });

  it('goes on to the menu by itself where two humans choose again', () => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    pass(2);
    music.result(true, true);
    pass(8);
    expect(vi.getTimerCount()).toBe(1);
    const menu = new Set(leadOf(MENU).map((n) => n.hz));
    for (const note of leads().slice(-4)) expect(menu.has(frequency(note))).toBe(true);
  });

  it.each([
    ['switched off', (m: ReturnType<typeof createMusic>, off: boolean) => m.setOn(!off)],
    ['at volume 0', (m: ReturnType<typeof createMusic>, off: boolean) => m.setVolume(off ? 0 : 60)],
    ['on a hidden page', (_m: unknown, off: boolean) => hide(off)],
    ['with the context suspended', (_m: unknown, off: boolean) => audio().set(off ? 'interrupted' : 'running')],
  ] as const)('has no timer and no nodes %s, and goes on from a bar line', (_name, turn) => {
    const { music } = setup();
    music.battle('highway');
    gesture();
    const bar = compile(battleOf('highway')).step * BAR;
    pass(bar * 2.5);
    turn(music, true);
    pass(0.2);
    const count = audio().sources.length;
    expect([vi.getTimerCount(), audio().live().filter((n) => audio().connected.has(n)).length]).toEqual([0, 0]);
    expect([...audio().connected].filter((n) => audio().isMusic(n)).map((n) => n.kind)).toEqual(['gain', 'gain']);
    pass(3);
    expect(audio().sources).toHaveLength(count);
    turn(music, false);
    pass(bar);
    const first = leads(audio().notes().filter((n) => audio().sources.indexOf(n) >= count)).slice(0, 4);
    const third = leadOf(battleOf('highway')).filter((n) => n.at >= bar * 2 - 1e-9).slice(0, 4);
    expect(first.map(frequency)).toEqual(third.map((n) => n.hz));
  });

  it('keeps few notes alive over half an hour, and lets go of all of them', () => {
    const { music } = setup();
    music.battle('tokyo');
    gesture();
    let most = 0;
    let wired = 0;
    for (let minute = 0; minute < 30; minute++) {
      music.follow(minute % 2 === 1, minute % 3 === 1);
      if (minute % 10 === 9) music.menu();
      if (minute % 10 === 0) music.battle('tokyo');
      for (let i = 0; i < 60; i++) {
        pass(1);
        most = Math.max(most, audio().live().length);
        wired = Math.max(wired, audio().connected.size);
      }
      audio().sources.length = 0;
      audio().gains.length = 2;
    }
    expect(most).toBeLessThanOrEqual(40); // scheduled ahead and sounding, in a cross-fade too
    expect(wired).toBeLessThanOrEqual(100);
    music.setOn(false);
    pass(0.2);
    expect(audio().live()).toHaveLength(0);
    // Left: the effects' gain, the limiter and the two gains of the music.
    expect(audio().connected.size).toBeLessThanOrEqual(5);
    expect(vi.getTimerCount()).toBe(0);
  }, 60_000);
});

describe('the settings', () => {
  it('has the levels of before by default, and music at a quarter of the effects', () => {
    const { music, sound } = setup();
    music.menu();
    gesture();
    expect([sound.muted(), sound.volume(), music.on(), music.volume()]).toEqual([false, 100, true, 60]);
    expect(match().effects.gain.value).toBe(0.5);
    expect(match().effects.to).toBe(match().limiter);
    expect(audio().effects.gain.value).toBe(0.5); // that of the buttons
    expect(audio().master.gain.read(0) / 0.5).toBeCloseTo(0.25, 2);
    expect(audio().effects.to).toBe(audio().limiter);
    expect(audio().master.to).toBe(audio().limiter);
  });

  it.each(['', '-5', '101', '1e2', '55.5', 'NaN', 'loud'])('takes the defaults for a stored %j', (bad) => {
    for (const key of ['raf-sound-volume', 'raf-music-volume', 'raf-music']) stored.set(key, bad);
    const { music, sound } = setup();
    expect([sound.volume(), music.on(), music.volume()]).toEqual([100, true, 60]);
  });

  it('keeps each setting under a key of its own, for the next visit', () => {
    stored.set('raf-muted', '1'); // by a version without the music
    const old = setup();
    expect([old.sound.muted(), old.music.on()]).toEqual([true, true]);
    old.sound.setMuted(false);
    old.sound.setVolume(35);
    old.music.setOn(false);
    old.music.setVolume(80);
    expect(Object.fromEntries(stored)).toEqual({
      'raf-muted': '0', 'raf-sound-volume': '35', 'raf-music': '0', 'raf-music-volume': '80',
    });
    const { sound, music } = setup();
    expect([sound.muted(), sound.volume(), music.on(), music.volume()]).toEqual([false, 35, false, 80]);
  });

  it.each([
    [true, true], [true, false], [false, true], [false, false],
  ])('plays what is on: effects %s, music %s', (effects, tunes) => {
    const { music, sound } = setup();
    sound.setMuted(!effects);
    music.setOn(tunes);
    music.menu();
    gesture();
    pass(1);
    const before = match().sources.length;
    fire(sound);
    expect(match().sources.length > before).toBe(effects);
    expect(audio().notes().length > 0).toBe(tunes);
    expect(vi.getTimerCount()).toBe(tunes ? 1 : 0);
    expect(session.type).toBe(effects || tunes ? 'playback' : 'ambient');
  });

  it('moves the levels at once and smoothly, and plays no effect at 0', () => {
    const { music, sound } = setup();
    music.menu();
    gesture();
    pass(1);
    sound.setVolume(50);
    for (const { effects } of [match(), audio()]) {
      expect(effects.gain.steps.at(-1)).toMatchObject({ kind: 'target', value: 0.5 * gainOf(50) });
    }
    const before = audio().master.gain.read(audio().currentTime);
    music.setVolume(100);
    expect(audio().master.gain.read(audio().currentTime)).toBeCloseTo(before, 6);
    pass(0.1);
    expect(audio().master.gain.read(audio().currentTime)).toBeCloseTo(0.35, 6);
    sound.setVolume(0);
    const [count, shots] = [audio().sources.length, match().sources.length];
    fire(sound);
    sound.sample();
    expect([audio().sources.length, match().sources.length]).toEqual([count, shots]);
    expect(sound.muted()).toBe(false);
    sound.setVolume(20);
    sound.sample();
    expect(audio().sources).toHaveLength(count + 1);
  });
});

// ---------- in the game ----------

const ui = vi.hoisted(() => ({ handlers: null as unknown, paused: false, picks: null as unknown }));
vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    ui.handlers = handlers;
    const nothing = () => {};
    /** The screens of two players, of which a test picks a vehicle. */
    const versus = new Proxy({}, {
      get: (_target, name) => (name === 'showPicks' ? (picks: unknown) => (ui.picks = picks) : nothing),
    });
    return new Proxy({}, {
      get: (_target, name) => (
        name === 'stick' ? () => ({ x: 0, y: 0 }) : name === 'paused' ? () => ui.paused
          : name === 'versus' ? versus : nothing
      ),
    });
  },
}));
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

describe('the music of the game', () => {
  const FRAME = 1 / 60; // s
  let nextFrame: (time: number) => void;
  let now = 0;
  function frames(n: number): void {
    for (let i = 0; i < n; i++) {
      pass(FRAME, FRAME);
      nextFrame((now += FRAME * 1000));
    }
  }

  function begin(query: string) {
    now = 0;
    ui.paused = false;
    page.location = { search: `?${query}&q=low`, hash: '' };
    vi.stubGlobal('location', page.location);
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, new EventTarget() as HTMLElement);
    gesture();
    frames(3);
    return ui.handlers as UiHandlers & { audio: AudioHandlers };
  }
  const running = () => (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  const duckNow = () => audio().gains.find((g) => g.to === audio().master)!.gain.read(audio().currentTime);

  it('goes from the menu to the battle of the map, and back with a new match', () => {
    const handlers = begin('map=battlefield&seed=1');
    frames(120);
    expect(leads().slice(0, 4).map(frequency)).toEqual(opening(MENU).slice(0, 4));
    let count = leads().length;
    handlers.onStart('howitzer', 'shell');
    frames(150);
    const wave = leads().slice(count).filter((n) => n.type === 'square');
    expect(wave.slice(0, 4).map(frequency)).toEqual(opening(battleOf('battlefield')).slice(0, 4));
    handlers.onQuit();
    count = leads().length;
    frames(150);
    expect(leads().at(-1)!.type).toBe('triangle');
    expect(leads().length).toBeGreaterThan(count);
  });

  it.each([
    ['sudden death', (sim: Sim, on: boolean) => (sim.state.quietTurns = on ? 20 : 0)],
    ['low HP', (sim: Sim, on: boolean) => (sim.state.computer.hp = on ? sim.state.computer.maxHp * 0.29 : sim.state.computer.maxHp)],
  ])('is tense in %s, and no longer', (_name, set) => {
    begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    expect(arps()).toHaveLength(0);
    set(running().sim, true);
    frames(240);
    expect(arps().length).toBeGreaterThan(10);
    set(running().sim, false);
    frames(150);
    const count = arps().length;
    frames(240);
    expect(arps()).toHaveLength(count);
  });

  it('ducks for a hazard sound as long as it lasts', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    frames(150);
    expect(duckNow()).toBe(1);
  });

  it('is not ducked while the match is paused, and is again afterwards', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    ui.paused = true;
    frames(40); // less than what is left of the sound, where its context goes on
    expect(duckNow()).toBe(1);
    ui.paused = false;
    frames(20);
    expect(duckNow()).toBe(HAZARD_DUCK);
  });

  // The sounds go on there.
  it('is ducked for a hazard that still sounds without graphics, until it ends', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    vi.spyOn(running().renderer, 'contextLost').mockReturnValue(true);
    frames(3);
    expect(duckNow()).toBe(1);
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    frames(150);
    expect(duckNow()).toBe(1);
  });

  it('is not ducked for a hazard that still sounds when the result is shown', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    running().sim.state.winner = 'player';
    running().sim.state.phase = 'over';
    for (let i = 0; i < 12; i++) {
      (handlers.audio.sound as Sound).effect('scootersRun');
      frames(40);
    }
    expect(duckNow()).toBe(1);
    // The phrase is over by now; its notes are the last ones, all into one bus.
    const phrase = leads().at(-1)!.to!.to;
    const first = leads().find((n) => n.to!.to === phrase)!;
    expect(frequency(first)).toBeCloseTo(leadOf(VICTORY)[0].hz, 6);
    expect(audio().gains.find((g) => g.to === audio().master)!.gain.read(first.from)).toBe(1);
  });

  it('is not ducked for a hazard that was cut off as the page was hidden', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    hide(true);
    pass(0.6); // no frame comes while the page is hidden
    expect(duckNow()).toBe(1);
  });

  it('is not ducked for a hazard between two phones once the page is hidden', () => {
    const handlers = begin('map=battlefield&seed=5&pvp=loopback');
    frames(10);
    (ui.picks as { onPick(vehicle: string, shell: string): void }).onPick('howitzer', 'shell');
    frames(60);
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    hide(true);
    pass(0.6); // no frame comes while the page is hidden
    expect(duckNow()).toBe(1);
  });

  it('is not ducked for a scene or a wind-up while the result is shown', () => {
    begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    running().sim.state.winner = 'player';
    running().sim.state.phase = 'over';
    frames(60 * 8);
    vi.spyOn(running().renderer, 'inScene').mockReturnValue(true);
    frames(60);
    expect(duckNow()).toBe(1);
    vi.spyOn(running().renderer, 'inScene').mockReturnValue(false);
    vi.spyOn(running().renderer, 'windingUp').mockReturnValue(true);
    frames(60);
    expect(duckNow()).toBe(1);
  });

  it('is ducked for a hazard between two phones also while paused, until the sound ends', () => {
    const handlers = begin('map=battlefield&seed=5&pvp=loopback');
    frames(10);
    (ui.picks as { onPick(vehicle: string, shell: string): void }).onPick('howitzer', 'shell');
    frames(60);
    expect(duckNow()).toBe(1);
    ui.paused = true;
    frames(3);
    const ticks = vi.spyOn(running().renderer, 'frame'); // which every tick of the match calls
    (handlers.audio.sound as Sound).effect('scootersRun');
    frames(30);
    expect(duckNow()).toBe(HAZARD_DUCK);
    frames(150);
    expect(duckNow()).toBe(1);
    expect(ticks).not.toHaveBeenCalled();
  });

  it('ducks for a wind-up and for a scene', () => {
    oldField();
    begin('vehicle=howitzer&shell=beam&enemy=ballista&map=battlefield&seed=1');
    const { sim, renderer } = running();
    sim.endMove();
    sim.setAim(1.571, -0.012);
    sim.fire();
    const seen = { windUp: 1, scene: 1 };
    for (let i = 0; i < 1500; i++) {
      frames(1);
      if (renderer.windingUp()) seen.windUp = Math.min(seen.windUp, duckNow());
      if (renderer.inScene()) seen.scene = Math.min(seen.scene, duckNow());
      if (seen.scene === DUCK && !renderer.inScene() && !renderer.windingUp()) break;
    }
    expect(seen).toEqual({ windUp: DUCK, scene: DUCK });
    let back = 0;
    for (let i = 0; i < 1500 && back < 1; i++) {
      frames(1);
      back = duckNow();
    }
    expect(back).toBe(1);
  });

  it('ends with the phrase of the result and is silent until the title', () => {
    const handlers = begin('vehicle=howitzer&map=battlefield&seed=1');
    frames(60);
    running().sim.state.winner = 'player';
    running().sim.state.phase = 'over';
    frames(60 * 8);
    expect(vi.getTimerCount()).toBe(0);
    expect(leads().slice(-7).map(frequency)).toEqual(leadOf(VICTORY).slice(-7).map((n) => n.hz));
    handlers.onRestart();
    frames(60);
    expect(leads().at(-1)!.type).toBe('triangle');
    expect(LOOK_AHEAD).toBeLessThan(CROSS_FADE);
  });

  it('is unlocked by a first tap that switches the music on', () => {
    stored.set('raf-music', '0');
    now = 0;
    page.location = { search: '?q=low', hash: '' };
    vi.stubGlobal('location', page.location);
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, new EventTarget() as HTMLElement);
    gesture(); // heard by the window before the button acts
    (ui.handlers as { audio: AudioHandlers }).audio.music.setOn(true);
    frames(30);
    expect(leads().length).toBeGreaterThan(0);
  });
});
