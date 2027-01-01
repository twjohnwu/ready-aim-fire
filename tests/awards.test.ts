import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim, SimEvent, VehicleId } from '../src/contract';
import { addCounts, forPvp, loadAwards, loadCounts, resetAwards } from '../src/awards/store';
import { AWARDS, awardName, awardNeed, heldLevel, levelOf } from '../src/awards/table';
import { createLedger, createTally, type Delta, type MatchFacts } from '../src/awards/tally';
import { setLang, TABLES, type Lang } from '../src/i18n';
import type { SceneRenderer } from '../src/render';
import { createDuel } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { SHELLS, VEHICLES } from '../src/sim/data';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { PEARL_POINTS, PEARL_TOP } from '../src/sim/maps/shanghai';
import { refreshVehicle } from '../src/sim/vehicle';
import { SHELL_ORDER } from '../src/ui/shell-order';
import { IDLE, ofType, rig, shoot, stepWhile, throwAt, throwOnto } from './helpers';

/** The game with its whole overlay, on stand-ins for the GPU and the page. */
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 100 }),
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

/** What the game makes its pictures with; none unless a test sets one. */
const portraits = vi.hoisted(() => ({ picture: undefined as import('../src/ui/pictures').Picture | undefined }));
vi.mock('../src/render/portraits', () => ({ createPortraits: () => portraits.picture }));

/** As much of an element as the overlay touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  scrollTop = 0;
  private text = '';
  hidden = false;
  disabled = false;
  innerHTML = '';
  alt = '';
  src = '';
  style = { setProperty: () => {} };
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(' ').filter((n) => n !== name);
      this.className = [...names, ...(on ? [name] : [])].join(' ');
    },
  };
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  attributes: Record<string, string> = {};
  focus(): void {}
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  remove(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all(selector.slice(1))[0] ?? null;
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

let nextFrame: (time: number) => void;
let now: number;
let root: Node;
let store: Map<string, string>;
let page: EventTarget & { __raf?: { sim: Sim; renderer: SceneRenderer } };

const stored = () => JSON.parse(store.get('raf-awards') ?? 'null') as { v: number; counts: Record<string, number> };
const storedFloors = () => JSON.parse(store.get('raf-award-floors') ?? 'null') as { v: number; floors: Record<string, number> } | null;
/** Fills a store that knows of the raised levels. */
function keep(counts: object, floors: object = {}): void {
  store.set('raf-awards', JSON.stringify({ v: 1, counts }));
  store.set('raf-award-floors', JSON.stringify({ v: 1, floors }));
}

beforeEach(() => {
  now = 0;
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
  });
  vi.stubGlobal('navigator', {}); // without locks, so that all is written at once
  portraits.picture = undefined;
  resetAwards(); // forgets counts an earlier test could not write
  store.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLang('zh-TW');
});

// ---------- counting ----------

const AT = { x: 0, y: 0, z: 0 };
const FACTS: MatchFacts = { turnNumber: 9, hp: 5000, maxHp: 10000, harmed: 0 };

const hit = (
  side: 'player' | 'computer', cause: 'direct' | 'blast' | 'burn' | 'reflect' | 'kill', hpAfter: number,
  part: 'body' | 'wheel' | 'barrel' | null = null,
): SimEvent => ({ type: 'damage', side, amount: 1, cause, part, crit: part === 'barrel', halved: false, hpAfter, by: (cause === 'reflect') === (side === 'player') ? 'player' : 'computer' });
const turn = (side: 'player' | 'computer'): SimEvent => ({ type: 'phase', turn: side, phase: 'move' });

const RECORDED: SimEvent[] = [
  turn('player'),
  { type: 'fired', side: 'player', shell: 'molotov', proc: false },
  hit('computer', 'direct', 9500, 'barrel'),
  { type: 'burn', side: 'computer', stacks: 1 },
  { type: 'collapse', cells: [1] },
  turn('computer'),
  hit('computer', 'burn', 9300), // the player's fire
  { type: 'fired', side: 'computer', shell: 'rooster', proc: false },
  { type: 'blocked', side: 'player' },
  { type: 'dodged', side: 'player' },
  { type: 'dodged', side: 'computer' },
  hit('player', 'direct', 9000, 'body'),
  { ...hit('computer', 'blast', 9200), by: 'computer' } as SimEvent, // its own blast
  { type: 'collapse', cells: [2] },
  { type: 'burn', side: 'computer', stacks: 0 },
  turn('player'),
  { type: 'fired', side: 'player', shell: 'beam', proc: false },
  { type: 'beam', side: 'player', from: AT, to: AT, result: 'vehicle' },
  hit('computer', 'direct', 6200, 'wheel'),
  turn('computer'),
  { type: 'fired', side: 'computer', shell: 'beam', proc: false },
  { type: 'beam', side: 'computer', from: AT, to: AT, result: 'reflected' },
  hit('computer', 'reflect', 4200),
  { type: 'blocked', side: 'player' }, // not a rooster this time
  turn('player'),
  { type: 'fired', side: 'player', shell: 'lance', proc: true },
  { type: 'procEffect', shell: 'lance', pos: AT },
  hit('computer', 'kill', 0, 'body'),
  { type: 'over', winner: 'player' },
];

const EXPECTED: Delta = {
  add: {
    'shell.molotov': 1, 'shell.beam': 1, 'shell.lance': 1, direct: 3, barrel: 1, wheel: 1, collapse: 1,
    damage: 500 + 200 + 3000 + 2000 + 4200, roosterDown: 1, dodge: 1, beamHit: 1, reflect: 1, 'kill.lance': 1,
    'matches.hard': 1, 'vehicle.ballista': 1, 'wins.hard': 1, 'won.hard.ballista': 1, 'healthy.hard': 1,
  },
  min: { 'fastest.hard': 5 },
};

const tally = () => createTally({ vehicle: 'ballista', computerVehicle: 'abrams', mode: 'hard' });

describe('counting', () => {
  it('counts each thing once, and only what the player did', () => {
    expect(tally().count(RECORDED, FACTS)).toEqual(EXPECTED);
  });

  it('gives the same however the events are cut into steps', () => {
    const counter = tally();
    const sum: Delta = { add: {}, min: {} };
    for (const e of RECORDED) {
      const { add, min } = counter.count([e], FACTS);
      for (const [key, n] of Object.entries(add)) sum.add[key] = (sum.add[key] ?? 0) + n;
      Object.assign(sum.min, min);
    }
    expect(sum).toEqual(EXPECTED);
  });

  it('counts the enemy vehicles that the player\'s shot paralysed, and no others', () => {
    const paralysed = (side: 'player' | 'computer'): SimEvent => ({ type: 'paralysed', side });
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'mjolnir', proc: false }, paralysed('computer'), paralysed('player'),
      turn('computer'), { type: 'fired', side: 'computer', shell: 'mjolnir', proc: false }, paralysed('computer'), paralysed('player'),
    ], FACTS);
    expect(add).toEqual({ 'shell.mjolnir': 1, paralyse: 1 });
  });

  it('counts the swords that the player\'s throw left standing, and no others', () => {
    const landed: SimEvent = { type: 'swordLanded', cell: 3 };
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'sword', proc: false }, landed, landed,
      turn('computer'), { type: 'fired', side: 'computer', shell: 'sword', proc: false }, landed,
    ], FACTS);
    expect(add).toEqual({ 'shell.sword': 1, swordStood: 2 });
  });

  it('gives no wheel hit for a vehicle that runs its own wheel into a sword during the player\'s shot', () => {
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'shell', proc: false },
      { type: 'swordBroken', cell: 3, cause: 'vehicle' }, { type: 'wheelHit', side: 'computer', wheel: 0 },
    ], FACTS);
    expect(add).toEqual({ 'shell.shell': 1 });
  });

  it('counts the runner bike as driven, and no healthy win after it split off', () => {
    const counter = createTally({ vehicle: 'runner', computerVehicle: 'abrams', mode: 'easy' });
    const { add } = counter.count(
      [{ type: 'transform', side: 'player', to: 'runnerBike' }, { type: 'over', winner: 'player' }],
      { turnNumber: 4, hp: 3000, maxHp: 3000, harmed: 0 },
    );
    expect(add).toMatchObject({ 'vehicle.runner': 1, 'vehicle.runnerBike': 1, 'won.easy.runner': 1 });
    expect(add).not.toHaveProperty(['healthy.easy']);
    expect(add).not.toHaveProperty(['won.easy.runnerBike']);
  });

  it('counts no bike as driven that was crushed together with its Runner, and all that both of them had as damage of the other side', () => {
    const played = (player: VehicleId, computer: VehicleId) => {
      const duel = createDuel({ seed: 1, map: 'shanghai', playerVehicle: player, computerVehicle: computer, playerShell: 'shell', pvp: { computerShell: 'shell' } });
      const { state } = duel;
      const counter = createTally({ vehicle: player, computerVehicle: computer, mode: 'pvp' });
      const onto = { x: 25, y: OPEN_GROUND + PEARL_TOP + 0.6, z: 9 }; // of the Pearl Tower
      for (let n = 0; n < PEARL_POINTS - 1; n++) throwOnto(duel, n % 2 ? 'computer' : 'player', [onto]);
      if (computer === 'runner') throwOnto(duel, 'computer', []); // at nothing, so that the last one is of the player
      const runner = player === 'runner' ? state.player : state.computer;
      Object.assign(runner, { x: 31.5, z: 8.5 }); // between the pieces that it falls in
      refreshVehicle(runner, state.terrain);
      throwAt(duel, player === 'runner' ? 'computer' : 'player', [onto]);
      counter.count([{ type: 'fired', side: state.turn, shell: 'shell', proc: false }], FACTS);
      const [sum, events]: [Delta, SimEvent[]] = [{ add: {}, min: {} }, []];
      stepWhile(() => state.phase !== 'over', () => {
        const step = duel.step(1 / 60, { player: IDLE, computer: IDLE });
        events.push(...step);
        for (const [key, n] of Object.entries(counter.count(step, FACTS).add)) sum.add[key] = (sum.add[key] ?? 0) + n;
      });
      expect(events.filter(({ type }) => type === 'damage' || type === 'transform').map(({ type }) => type)).toEqual(['damage', 'transform', 'damage']);
      return sum.add;
    };
    const lost = played('runner', 'howitzer');
    expect(lost).toMatchObject({ losses: 1, 'vehicle.runner': 1 });
    expect(lost).not.toHaveProperty(['vehicle.runnerBike']);
    expect(played('howitzer', 'runner')).toMatchObject({ wins: 1, damage: VEHICLES.runner.maxHp + VEHICLES.runnerBike.maxHp });
  });

  it('counts a bike as driven that is crushed later than it split off', () => {
    const counter = createTally({ vehicle: 'runner', computerVehicle: 'abrams', mode: 'pvp' });
    const crushed: SimEvent = { type: 'damage', side: 'player', amount: 1, cause: 'crushed', part: null, crit: false, halved: false, hpAfter: 0, by: 'computer' };
    counter.count([crushed, { type: 'transform', side: 'player', to: 'runnerBike' }], FACTS);
    expect(counter.count([crushed, { type: 'over', winner: 'computer' }], FACTS).add).toMatchObject({ 'vehicle.runner': 1, 'vehicle.runnerBike': 1 });
  });

  it('counts the damage and the hits that the player has caused, in whosever turn', () => {
    const counter = tally();
    const by = (cause: 'direct' | 'blast', hpAfter: number, who: 'player' | 'computer' | 'field') => ({ ...hit('computer', cause, hpAfter, 'body'), by: who }) as SimEvent;
    counter.count([turn('player'), { type: 'fired', side: 'player', shell: 'shell', proc: false }], FACTS);
    expect(counter.count([by('blast', 9900, 'field'), by('direct', 9800, 'field'), by('direct', 9500, 'player')], FACTS).add).toEqual({ damage: 300, direct: 1 });
    counter.count([turn('computer'), { type: 'fired', side: 'computer', shell: 'shell', proc: false }], FACTS);
    expect(counter.count([by('blast', 9400, 'computer'), by('direct', 9200, 'player')], FACTS).add).toEqual({ damage: 200, direct: 1 });
  });

  it('takes back what a repair replaces, and counts what it brings', () => {
    const [ledger, plain] = [createLedger(tally(), 60), createLedger(tally(), 60)];
    const past = RECORDED.slice(0, 4);
    const wrong: SimEvent[] = [
      { type: 'transform', side: 'player', to: 'runnerBike' }, { type: 'fired', side: 'player', shell: 'beam', proc: false },
      { type: 'dodged', side: 'player' },
    ];
    for (const l of [ledger, plain]) past.forEach((e, i) => l.count(i, [e], FACTS));
    wrong.forEach((e, i) => ledger.count(10 + i, [e], FACTS));
    expect(ledger.total).not.toEqual(plain.total);
    ledger.rewind(10);
    expect(ledger.total).toEqual(plain.total);
    for (const l of [ledger, plain]) RECORDED.slice(4).forEach((e, i) => l.count(10 + i, [e], FACTS));
    expect(ledger.total).toEqual(plain.total);
    expect(ledger.total.add).toEqual(EXPECTED.add);
    ledger.rewind(1000); // nothing has been counted since
    expect(ledger.total.add).toEqual(EXPECTED.add);
  });

  it('reads a real shot of the rules', () => {
    const { sim } = rig('howitzer', 'tiger2');
    const events = shoot(sim);
    const counter = createTally({ vehicle: 'howitzer', computerVehicle: 'tiger2', mode: 'easy' });
    const lost = sim.state.computer.maxHp - sim.state.computer.hp;
    expect(ofType(events, 'fired')).toHaveLength(1);
    expect(counter.count(events, FACTS).add).toMatchObject({ 'shell.shell': 1, direct: 1, damage: lost });
  });
});

// ---------- storage ----------

describe('storage', () => {
  it.each([
    ['missing', undefined], ['not JSON', '{'], ['null', 'null'], ['a number', '7'], ['an old version', '{"v":0,"counts":{"direct":9}}'],
    ['no version', '{"direct":9}'], ['no counts', '{"v":1}'], ['counts of the wrong type', '{"v":1,"counts":"x"}'],
  ])('starts empty when it is %s', (_name, text) => {
    if (text !== undefined) store.set('raf-awards', text);
    expect(loadCounts().direct).toBeUndefined();
    expect(stored().v).toBe(1);
  });

  it('takes only plain numbers', () => {
    store.set('raf-awards', '{"v":1,"counts":{"direct":2,"dodge":-1,"wheel":"3","barrel":null,"beamHit":1e999}}');
    expect(loadCounts()).toEqual({ direct: 2 });
  });

  it('survives storage that is blocked, and keeps the counts for the visit', () => {
    const refuse = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(addCounts({ add: { direct: 10 }, min: {} })).toContainEqual({ id: 'effect.direct', level: 1 });
    expect(addCounts({ add: { direct: 1 }, min: {} })).toEqual([]);
    expect(loadCounts().direct).toBe(11);
    vi.stubGlobal('localStorage', undefined);
    expect(() => addCounts({ add: { direct: 1 }, min: {} })).not.toThrow();
  });

  it('takes over the win records once', async () => {
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    store.set('raf-record-hell', JSON.stringify({ wins: 1, losses: 0 }));
    const seeded = { 'wins.easy': 4, 'matches.easy': 6, 'wins.hard': 0, 'matches.hard': 0, 'wins.hell': 1, 'matches.hell': 1 };
    expect(loadCounts()).toEqual(seeded);
    store.set('raf-record', JSON.stringify({ wins: 9, losses: 2 }));
    vi.resetModules();
    expect((await import('../src/awards/store')).loadCounts()).toEqual(seeded);
    expect(levelOf(AWARDS.find((a) => a.id === 'mode.hell.first')!, loadCounts())).toBe(1);
  });

  it('is emptied by a reset, and the records do not fill it again', () => {
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    loadCounts();
    resetAwards();
    expect(loadCounts()).toEqual({});
    expect(store.get('raf-record')).toContain('4');
  });

  it('tells a crossed threshold once, also after a reload', async () => {
    const shot = { add: { 'shell.beam': 1 }, min: {} };
    for (let i = 1; i < 10; i++) expect(addCounts(shot)).toEqual([]);
    expect(addCounts(shot)).toEqual([{ id: 'use.shell.beam', level: 1 }]);
    for (let i = 11; i < 60; i++) expect(addCounts(shot)).toEqual([]);
    expect(addCounts(shot)).toEqual([{ id: 'use.shell.beam', level: 2 }]);
    vi.resetModules();
    const again = await import('../src/awards/store');
    expect(again.addCounts(shot)).toEqual([]);
    expect(again.loadCounts()['shell.beam']).toBe(61);
  });

  it('keeps the fastest win, and a damage made of fractions reaches its whole number', () => {
    const win = (turns: number) => addCounts({ add: {}, min: { 'fastest.easy': turns } });
    expect(win(9)).toEqual([{ id: 'mode.easy.fastest', level: 2 }]);
    expect(win(12)).toEqual([]);
    expect(loadCounts()['fastest.easy']).toBe(9);
    for (let i = 0; i < 5; i++) addCounts({ add: { damage: 10000 / 6 }, min: {} });
    expect(addCounts({ add: { damage: 10000 / 6 }, min: {} })).toEqual([{ id: 'effect.damage', level: 1 }]);
  });
});

describe('a store of version 1.5.0', () => {
  const award = (id: string) => AWARDS.find((a) => a.id === id)!;
  const held = (id: string) => {
    const { counts, floors } = loadAwards();
    return heldLevel(award(id), counts, floors);
  };
  /** As that version has written it. */
  const old = (counts: object) => JSON.stringify({ v: 1, counts });
  const one = (key: string, amount = 1) => ({ add: { [key]: amount }, min: {} });

  /** A count, the award, and its level by the levels of 1.5.0 and by those of now. */
  const EARNED: [key: string, count: number, id: string, had: number, now: number][] = [
    ['wins.easy', 1, 'mode.easy.wins', 1, 0], ['wins.hard', 10, 'mode.hard.wins', 2, 1], ['wins.hell', 50, 'mode.hell.wins', 4, 3],
    ['matches.easy', 200, 'mode.easy.matches', 4, 3], ['fastest.easy', 18, 'mode.easy.fastest', 1, 0], ['fastest.hell', 7, 'mode.hell.fastest', 3, 2],
    ['healthy.hard', 20, 'mode.hard.healthy', 3, 2], ['vehicle.howitzer', 3, 'use.vehicle.howitzer', 1, 0], ['shell.beam', 30, 'use.shell.beam', 2, 1],
    ['reflect', 3, 'effect.reflect', 2, 1], ['direct', 9, 'effect.direct', 1, 0], ['damage', 20000 - 1e-7, 'effect.damage', 2, 1], ['dodge', 75, 'effect.dodge', 4, 3],
  ];

  it('loses no medal, for one player and for two, and its counts stay as they are', () => {
    const counts: Record<string, number> = { ...Object.fromEntries(EARNED), swordStood: 4 };
    for (const [key, n, id] of EARNED) if (!id.startsWith('mode.')) counts[`pvp.${key}`] = n;
    Object.assign(counts, { 'pvp.wins': 1, 'pvp.losses': 30, 'pvp.matches': 31 });
    store.set('raf-awards', old(counts));
    expect(loadCounts()).toEqual(counts);
    for (const [, , id, had, now] of EARNED) {
      expect([held(id), levelOf(award(id), counts)], id).toEqual([had, now]);
      if (!id.startsWith('mode.')) expect([held(`pvp.${id}`), levelOf(award(`pvp.${id}`), counts)], `pvp.${id}`).toEqual([had, now]);
    }
    expect(['pvp.wins', 'pvp.losses', 'pvp.matches', 'mode.hell.first', 'effect.swordStood'].map(held)).toEqual([1, 3, 2, 1, 0]);
    expect(stored()).toEqual({ v: 1, counts }); // as that version has it
    expect(storedFloors()).toMatchObject({ v: 1, floors: { 'mode.easy.wins': 1, 'pvp.losses': 3 } });
  });

  it('keeps the medals of one level: every vehicle, every shell and every instant kill', () => {
    const vehicles = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
    const kills = ['kill.lance', 'kill.boulder', 'kill.rooster'];
    const all = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, 1]));
    store.set('raf-awards', old({ ...all(vehicles.map((id) => `won.easy.${id}`)), ...all(SHELL_ORDER.map((id) => `pvp.shell.${id}`)), ...all(kills) }));
    expect(['mode.easy.all', 'pvp.combo.shells', 'combo.kills', 'mode.hard.all', 'combo.shells', 'pvp.combo.kills'].map(held)).toEqual([1, 1, 1, 0, 0, 0]);
  });

  it('tells no medal again that it had, and the next one at the count that it now takes', async () => {
    store.set('raf-awards', old({ 'wins.easy': 1, 'pvp.wins': 10, direct: 150, 'fastest.easy': 18 }));
    const told = (delta: Delta, times: number) => Array.from({ length: times }, () => addCounts(delta)).map((list) => list.map(({ id, level }) => `${id} ${level}`).join());
    // One Easy win was Bronze: Silver comes with the 30th, not Bronze again with the 5th.
    expect(told(one('wins.easy'), 28).filter(Boolean)).toEqual([]);
    expect(told(one('wins.easy'), 1)).toEqual(['mode.easy.wins 2']);
    // Two players, 10 wins were Silver: Gold comes with the 60th.
    expect(told(forPvp(one('wins')), 49).filter(Boolean)).toEqual([]);
    vi.resetModules(); // the page is loaded again
    const again = await import('../src/awards/store');
    expect(again.addCounts(forPvp(one('wins')))).toEqual([{ id: 'pvp.wins', level: 3 }]);
    // 150 direct hits were Gold: the 300 of now are that same medal, the 1000 the next one.
    expect(addCounts(one('direct', 849))).toEqual([]);
    expect(addCounts(one('direct'))).toEqual([{ id: 'effect.direct', level: 4 }]);
    // A win in 18 turns was Bronze.
    const win = (turns: number) => addCounts({ add: {}, min: { 'fastest.easy': turns } });
    expect([win(14), win(10), win(9)]).toEqual([[], [], [{ id: 'mode.easy.fastest', level: 2 }]]);
  });

  it('is read once: what is counted from then on goes by the levels of now alone', async () => {
    store.set('raf-awards', old({ 'wins.easy': 1 }));
    loadCounts();
    const first = [...store];
    vi.resetModules();
    const again = await import('../src/awards/store');
    expect(again.loadAwards().floors).toEqual({ 'mode.easy.wins': 1 });
    expect([...store]).toEqual(first);
    again.addCounts(one('dodge')); // one was Bronze by the old levels
    again.addCounts(one('wins.easy', 9)); // ten were Silver
    vi.resetModules();
    const { floors, counts } = (await import('../src/awards/store')).loadAwards();
    expect([floors, counts]).toEqual([{ 'mode.easy.wins': 1 }, { 'wins.easy': 10, dodge: 1 }]);
  });

  it('is not what a new player has, nor one from before there were awards', () => {
    loadCounts();
    expect(storedFloors()).toEqual({ v: 1, floors: {} });
    addCounts(one('direct'));
    expect([held('effect.direct'), storedFloors()]).toEqual([0, { v: 1, floors: {} }]);
    store.clear();
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    expect([loadAwards().floors, held('mode.easy.wins')]).toEqual([{}, 0]);
  });

  it('leaves nothing behind after a reset', () => {
    store.set('raf-awards', old({ 'wins.easy': 200 }));
    loadCounts();
    resetAwards();
    expect([loadAwards(), held('mode.easy.wins')]).toEqual([{ counts: {}, floors: {} }, 0]);
  });

  it('keeps its medals for the visit when nothing can be written', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'raf-awards' ? old({ 'wins.easy': 1 }) : null),
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(addCounts(one('wins.easy', 4))).toEqual([]);
    expect([held('mode.easy.wins'), loadCounts()['wins.easy']]).toEqual([1, 5]);
  });

  it('may be damaged or made up: only the levels that an award has are taken, and nothing is thrown', () => {
    const texts = ['1', '[]', '"x"', 'null', '{"v":1,"counts":[]}', '{"v":1,"levels":2}', '{"v":1,"levels":"2","counts":{"direct":"1e9"}}', '{"v":1,"counts":{"__proto__":5,"constructor":1,"wins.easy":{}}}'];
    for (const floors of ['null', '7', '"x"', '[1,2]', '{"mode.easy.wins":"4","effect.direct":-1,"effect.dodge":2.5,"effect.wheel":5,"effect.luck":2,"nothing":1,"__proto__":3,"constructor":1}']) {
      texts.push(`{"v":1,"levels":2,"counts":{},"floors":${floors}}`);
    }
    for (const text of texts) {
      store.clear();
      store.set('raf-awards', text);
      expect(loadAwards().floors, text).toEqual({});
      expect(AWARDS.filter(({ id }) => held(id) !== 0), text).toEqual([]);
      expect(() => addCounts(one('direct')), text).not.toThrow();
    }
    keep({ 'wins.easy': 200, wheel: 200 }, { 'mode.easy.wins': 4, 'effect.wheel': 5 });
    expect(loadAwards().floors).toEqual({ 'mode.easy.wins': 4 });
  });

  it('may be written by a page of that version that is still open: no floor goes, and nothing is granted early', () => {
    store.set('raf-awards', old({ 'pvp.wins': 9, 'wins.easy': 1 }));
    expect([held('pvp.wins'), held('mode.easy.wins')]).toEqual([1, 1]);
    const floors = store.get('raf-award-floors');
    expect(addCounts(one('pvp.wins'))).toEqual([]);
    // The other page counts a loss: it reads the counts and writes them anew, as it knows them.
    const { counts } = stored();
    expect(counts['pvp.wins']).toBe(10);
    store.set('raf-awards', old({ ...counts, 'pvp.losses': 1 }));
    expect([held('pvp.wins'), held('mode.easy.wins')]).toEqual([1, 1]);
    for (let i = 11; i < 20; i++) expect(addCounts(one('pvp.wins')), `win ${i}`).toEqual([]);
    expect(addCounts(one('pvp.wins'))).toEqual([{ id: 'pvp.wins', level: 2 }]);
    expect([loadCounts()['pvp.losses'], store.get('raf-award-floors')]).toEqual([1, floors]);
  });

  it('is not read by the old levels again when only the counts could be written', async () => {
    store.set('raf-awards', old({ 'pvp.wins': 9 }));
    const { setItem, getItem } = localStorage;
    vi.stubGlobal('localStorage', {
      getItem,
      setItem: (key: string, value: string) => {
        if (key === 'raf-award-floors') throw new Error('full');
        setItem(key, value);
      },
    });
    addCounts(one('pvp.wins'));
    expect([held('pvp.wins'), stored().counts]).toEqual([1, { 'pvp.wins': 9 }]);
    vi.stubGlobal('localStorage', { getItem, setItem });
    vi.resetModules();
    expect((await import('../src/awards/store')).loadAwards()).toEqual({ counts: { 'pvp.wins': 9 }, floors: { 'pvp.wins': 1 } });
  });
});

describe('the store of the levels that awards do not fall below', () => {
  const held = (id: string) => {
    const { counts, floors } = loadAwards();
    return heldLevel(AWARDS.find((a) => a.id === id)!, counts, floors);
  };

  it('is taken over from a build in development, which kept it with the counts, and moved', () => {
    store.set('raf-awards', '{"v":1,"levels":2,"counts":{"pvp.wins":10,"wins.easy":1},"floors":{"pvp.wins":1}}');
    expect([held('pvp.wins'), held('mode.easy.wins')]).toEqual([1, 0]);
    expect([stored(), storedFloors()]).toEqual([{ v: 1, counts: { 'pvp.wins': 10, 'wins.easy': 1 } }, { v: 1, floors: { 'pvp.wins': 1 } }]);
  });

  /** What is wrong as a whole, what is wrong in the levels, and what is no level of an award. */
  const HOSTILE = [
    '', '{', 'null', '1', '[]', '"x"', 'true', '{}', '{"v":1}', '{"v":2,"floors":{"pvp.wins":2}}', '{"v":"1","floors":{"pvp.wins":2}}', '{"floors":{"pvp.wins":2}}',
    ...['null', '7', '"x"', '[1,2]', '{"pvp.wins":"2"}', '{"pvp.wins":-1}', '{"pvp.wins":0}', '{"pvp.wins":2.5}', '{"pvp.wins":5}', '{"pvp.wins":1e999}', '{"pvp.wins":[2]}', '{"pvp.wins":{"a":1}}',
      '{"pvp.wins":true}', '{"effect.luck":2}', '{"nothing":1}', '{"__proto__":{"pvp.wins":2}}', '{"constructor":1,"toString":1}', `{"${'x'.repeat(100_000)}":1}`,
    ].map((floors) => `{"v":1,"floors":${floors}}`),
    '['.repeat(100_000),
  ];

  it.each(HOSTILE.map((text) => [text.slice(0, 60), text]))('may be damaged or made up, and then no medal comes of it: %s', (_name, text) => {
    store.set('raf-awards', '{"v":1,"counts":{"pvp.wins":10}}');
    store.set('raf-award-floors', text);
    expect([loadAwards(), held('pvp.wins')]).toEqual([{ counts: { 'pvp.wins': 10 }, floors: {} }, 1]);
    expect(addCounts({ add: { 'pvp.wins': 1 }, min: {} })).toEqual([]);
    expect(storedFloors()).toEqual({ v: 1, floors: {} });
    expect(({} as Record<string, unknown>)['pvp.wins']).toBeUndefined();
  });

  it('keeps its good levels beside bad ones', () => {
    store.set('raf-awards', '{"v":1,"counts":{"pvp.wins":10,"dodge":75,"wins.easy":200}}');
    store.set('raf-award-floors', '{"v":1,"more":1,"floors":{"pvp.wins":2,"effect.dodge":9,"mode.easy.wins":4}}');
    expect(loadAwards().floors).toEqual({ 'pvp.wins': 2, 'mode.easy.wins': 4 });
  });

  it('has only what the win records earn when the counts are damaged: they begin again from those', () => {
    store.set('raf-record', JSON.stringify({ wins: 12, losses: 0 }));
    for (const text of [undefined, '{', '{"v":0,"counts":{"direct":9}}', '{"v":1,"counts":"x"}']) {
      if (text !== undefined) store.set('raf-awards', text);
      store.set('raf-award-floors', '{"v":1,"floors":{"pvp.wins":2,"mode.easy.wins":4}}');
      expect(loadAwards().floors, text).toEqual({ 'mode.easy.wins': 2 });
      expect([stored(), storedFloors()], text).toMatchObject([{ v: 1, counts: { 'wins.easy': 12 } }, { v: 1, floors: { 'mode.easy.wins': 2 } }]);
    }
  });

  it('goes with the counts that a page of 1.5.0 has reset, and is stored so', () => {
    store.set('raf-awards', '{"v":1,"counts":{"wins.easy":1,"pvp.wins":30,"dodge":5,"shell.lance":1}}');
    expect(['mode.easy.wins', 'pvp.wins', 'effect.dodge'].map(held)).toEqual([1, 3, 2]);
    store.set('raf-awards', '{"v":1,"counts":{}}'); // the reset of that page knows nothing of the floors
    expect(AWARDS.filter(({ id }) => held(id) !== 0)).toEqual([]);
    expect(storedFloors()).toEqual({ v: 1, floors: {} });
    addCounts({ add: { 'wins.easy': 1 }, min: {} }); // it was Bronze once
    expect(held('mode.easy.wins')).toBe(0);
  });

  it('comes down to what the counts since such a reset have earned by the old levels', () => {
    const counts = { 'wins.easy': 200, 'pvp.wins': 10, 'fastest.easy': 7, 'fastest.hell': 7 };
    store.set('raf-awards', JSON.stringify({ v: 1, counts }));
    expect(['mode.easy.wins', 'pvp.wins', 'mode.easy.fastest', 'mode.hell.fastest'].map(held)).toEqual([4, 2, 3, 3]);
    store.set('raf-awards', '{"v":1,"counts":{"wins.easy":12,"pvp.wins":10,"fastest.easy":18}}');
    const floors = { 'mode.easy.wins': 2, 'pvp.wins': 2, 'mode.easy.fastest': 1 };
    expect(loadAwards().floors).toEqual(floors);
    expect([storedFloors(), stored()]).toEqual([{ v: 1, floors }, { v: 1, counts: { 'wins.easy': 12, 'pvp.wins': 10, 'fastest.easy': 18 } }]);
  });
});

// ---------- definitions ----------

describe('the award table', () => {
  it('asks for exactly these levels', () => {
    const vehicles = Object.keys(VEHICLES);
    const choosable = Object.values(VEHICLES).filter((v) => v.selectable).length;
    const common: Record<string, number[]> = {
      ...Object.fromEntries(vehicles.map((id) => [`use.vehicle.${id}`, [5, 25, 75, 200]])),
      ...Object.fromEntries(Object.keys(SHELLS).map((id) => [`use.shell.${id}`, [10, 60, 200, 600]])),
      'combo.shells': [Object.keys(SHELLS).length],
      'effect.kill.lance': [1, 5, 20, 60],
      'effect.kill.rooster': [1, 5, 20, 60],
      'effect.kill.boulder': [1, 5, 20, 60],
      'combo.kills': [3],
      'effect.reflect': [1, 5, 20, 60],
      'effect.beamHit': [5, 30, 120, 400],
      'effect.roosterDown': [1, 5, 20, 60],
      'effect.collapse': [3, 15, 50, 150],
      'effect.direct': [10, 75, 300, 1000],
      'effect.barrel': [3, 15, 60, 200],
      'effect.wheel': [5, 30, 120, 400],
      'effect.paralyse': [1, 5, 20, 60],
      'effect.swordStood': [10, 50, 200, 600],
      'effect.dodge': [3, 15, 50, 150],
      'effect.kindToAnimals': [1, 5, 20, 60],
      'effect.damage': [10000, 100000, 500000, 2000000],
      'effect.luck': [1],
    };
    const mode = (name: string, wins: number[]) => ({
      [`mode.${name}.wins`]: wins,
      [`mode.${name}.matches`]: [10, 50, 150, 500],
      [`mode.${name}.fastest`]: [14, 9, 6, 3],
      [`mode.${name}.healthy`]: [3, 15, 50, 150],
      [`mode.${name}.all`]: [choosable],
    });
    const expected = {
      ...mode('easy', [5, 30, 100, 300]),
      ...mode('hard', [3, 20, 60, 200]),
      ...mode('hell', [1, 10, 30, 100]),
      'mode.hell.first': [1],
      ...common,
      'pvp.wins': [3, 20, 60, 200],
      'pvp.losses': [3, 20, 60, 200],
      'pvp.matches': [5, 40, 120, 400],
      ...Object.fromEntries(Object.entries(common).map(([id, levels]) => [`pvp.${id}`, levels])),
    };
    expect(Object.fromEntries(AWARDS.map((a) => [a.id, a.levels]))).toEqual(expected);
    for (const { id, levels, lower } of AWARDS) {
      for (let i = 1; i < levels.length; i++) {
        expect(lower ? levels[i - 1] - levels[i] : levels[i] - levels[i - 1], id).toBeGreaterThan(0);
      }
    }
  });

  it('has a name and a requirement in every language for every award', () => {
    for (const lang of Object.keys(TABLES) as Lang[]) {
      setLang(lang);
      for (const award of AWARDS) {
        for (const text of [awardName(award), awardNeed(award, award.levels[0])]) {
          expect(text, `${lang} ${award.id}`).toMatch(/^[^{}]+$/);
        }
      }
    }
  });

  it('has one row for each id, with one level or four that get harder', () => {
    expect(new Set(AWARDS.map((a) => a.id)).size).toBe(AWARDS.length);
    for (const { id, levels, lower, of } of AWARDS) {
      expect(levels.length, id).toBe(typeof of === 'string' && id !== 'mode.hell.first' && of.replace('pvp.', '') !== 'luck' ? 4 : 1);
      expect([...levels].sort((a, b) => (lower ? b - a : a - b)), id).toEqual(levels);
    }
  });

  it('has a usage award for every vehicle and shell of the data lists', () => {
    for (const id of Object.keys(VEHICLES)) expect(AWARDS.map((a) => a.of)).toContain(`vehicle.${id}`);
    for (const id of Object.keys(SHELLS)) expect(AWARDS.map((a) => a.of)).toContain(`shell.${id}`);
  });

  it('asks for a win with the vehicles that can be chosen', () => {
    const all = AWARDS.find((a) => a.id === 'mode.easy.all')!;
    const choosable = Object.values(VEHICLES).filter((v) => v.selectable);
    expect(all.levels).toEqual([choosable.length]);
    expect(levelOf(all, Object.fromEntries(choosable.map((v) => [`won.easy.${v.id}`, 1])))).toBe(1);
  });
});

// ---------- in the game ----------

const FRAME = 1000 / 60;

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += FRAME));
}

const click = (node: Node) => void node.dispatchEvent(new Event('click'));
function touch(node: Node): void {
  for (const type of ['pointerdown', 'pointerup']) {
    node.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: 5, clientY: 5 }));
  }
}

const one = (name: string) => root.all(name)[0];
const notice = () => one('raf-award-slot').textContent;

/** A fresh page load. */
async function load(query = '') {
  vi.resetModules();
  (await import('./oldfield')).oldField(); // scripted shots must not depend on the real map's layout
  page = Object.assign(new EventTarget(), {
    setTimeout: () => 0, clearTimeout: () => {}, matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query.includes('reduced-motion') }),
    location: { search: `?${query}&map=battlefield&seed=1&q=low` },
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', (page as unknown as Window).location);
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: 'test', maxTouchPoints: 0 });
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hidden: false, createElement: () => new Node(), documentElement: new Node(),
  }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  root = new Node();
  const { startGame } = await import('../src/game/game');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement);
  frames(2);
}

const busy = (renderer: SceneRenderer) => renderer.inScene() || renderer.windingUp() || renderer.collapsing();

/** Frames until the check holds; no notice may be up in any frame of a scene or wind-up. */
function watch(done: () => boolean, seen: Set<string>): void {
  const { renderer } = page.__raf!;
  for (let i = 0; i < 4000 && !done(); i++) {
    frames(1);
    if (busy(renderer)) expect(notice()).toBe('');
    if (notice()) seen.add(notice());
  }
  expect(done()).toBe(true);
}

function fire(sim: Sim): void {
  const { player, computer, playerShell, terrain } = sim.state;
  sim.endMove();
  const aim = exactAim(player, computer, playerShell, terrain);
  sim.setAim(aim.yaw, aim.pitch);
  expect(sim.fire()).toBe(true);
}

describe('in a match', () => {
  it('counts a whole match of the played mode, once, and keeps it over a reload', async () => {
    store.set('raf-difficulty', 'hard');
    // one short of a first level, so that this match reaches it
    const counts0 = { 'wins.hard': 2, 'matches.hard': 2, 'vehicle.howitzer': 4, direct: 9 };
    keep(counts0);
    store.set('raf-record-hard', JSON.stringify({ wins: 2, losses: 0 }));
    await load();
    click(one('raf-primary'));
    click(root.all('raf-card').filter((c) => c.textContent.startsWith(VEHICLES.howitzer.nameEn)).at(-1)!); // the HUD's come first
    click(root.all('raf-card').filter((c) => c.textContent.startsWith(SHELLS.shell.nameEn)).at(-1)!);
    frames(2);
    const { sim } = page.__raf!;
    sim.state.fuel = []; // the computer would fetch one, and from there beat a player that never moves
    const seen = new Set<string>();
    let shots = 0;
    while (!sim.state.winner) {
      watch(() => !!sim.state.winner || (sim.state.turn === 'player' && sim.state.phase === 'move'), seen);
      if (sim.state.winner) break;
      fire(sim);
      shots += 1;
      watch(() => !!sim.state.winner || sim.state.turn === 'computer', seen);
      expect(shots).toBeLessThan(60);
    }
    watch(() => one('raf-result-awards') !== undefined, seen);

    expect(sim.state.winner).toBe('player');
    const { counts } = stored();
    expect(counts).toMatchObject({
      'matches.hard': 3, 'wins.hard': 3, 'vehicle.howitzer': 5, 'shell.shell': shots,
    });
    expect(counts['fastest.hard']).toBe(Math.ceil(sim.state.turnNumber / 2));
    expect(counts.direct).toBeGreaterThan(9);
    expect(counts.damage).toBeGreaterThan(0);
    expect(JSON.parse(store.get('raf-record-hard')!).wins).toBe(counts['wins.hard']);
    expect([...seen].join()).toContain('Award earned');
    const listed = one('raf-result-awards').textContent;
    expect(listed).toContain(`${VEHICLES.howitzer.nameEn} Crew`);
    expect(listed).toContain('Dead On');
    expect(notice()).toBe('');

    await load();
    expect(stored().counts).toEqual(counts);
  });

  it('counts a shot once although its events are shown after the wind-up', async () => {
    await load('vehicle=howitzer&shell=beam&enemy=tiger2');
    const { sim, renderer } = page.__raf!;
    frames(3);
    sim.endMove();
    sim.setAim(1.571, -0.012);
    sim.fire();
    frames(1);
    expect(renderer.windingUp()).toBe(true);
    const counted = stored().counts;
    expect(counted).toMatchObject({ 'shell.beam': 1, beamHit: 1, direct: 1 });
    watch(() => sim.state.turn === 'computer', new Set());
    frames(30);
    expect(stored().counts).toMatchObject({
      'shell.beam': 1, beamHit: 1, direct: 1, damage: sim.state.computer.maxHp - sim.state.computer.hp,
    });
  });

  it('holds its notices back while a scene, a wind-up or a collapse plays', async () => {
    // the first shot reaches two first levels
    keep({ 'shell.shell': 9, direct: 9 });
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    const { sim, renderer } = page.__raf!;
    const playing = vi.spyOn(renderer, 'inScene').mockReturnValue(false);
    fire(sim);
    watch(() => sim.state.projectiles.length === 0, new Set());
    watch(() => notice() !== '', new Set());
    const first = notice();

    for (const flag of ['inScene', 'windingUp', 'collapsing'] as const) {
      const spy = flag === 'inScene' ? playing : vi.spyOn(renderer, flag);
      spy.mockReturnValue(true);
      frames(1);
      expect(notice(), flag).toBe('');
      spy.mockReturnValue(false);
      frames(1);
      expect(notice(), flag).toBe(first); // it comes back
    }
    watch(() => notice() !== '' && notice() !== first, new Set()); // then the next one, on its own
    expect(one('raf-award-slot').all('raf-earned')).toHaveLength(1);
  });
});

describe('the shell picker', () => {
  it('keeps its close button in its own head, not in the corner of the screen', async () => {
    await load();
    const [close] = one('raf-picker').all('raf-back');
    expect(close.className.split(' ')).not.toContain('raf-corner');
  });

  const entries = () => one('raf-picker').all('raf-card');
  const open = () => touch(one('raf-shell'));
  const shut = () => click(one('raf-picker').all('raf-back')[0]);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const alts = () => entries().map((e) => e.all('raf-picture').map((slot) => slot.children.map((image) => image.alt)));
  const names = () => entries().map((e) => [[e.all('raf-shell-name')[0].textContent]]);

  it('shows every shell with its picture, named in the language of the moment, asked for once', async () => {
    const picture = vi.fn(async (kind: string, id: string) => `data:${kind}/${id}`);
    portraits.picture = picture;
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    expect(picture).not.toHaveBeenCalled();
    open();
    expect(one('raf-picker').hidden).toBe(false);
    await settle();
    expect(alts()).toEqual(names());
    expect(entries()).toHaveLength(Object.keys(SHELLS).length);
    shut();
    open();
    await settle();
    expect(alts()).toEqual(names());
    expect(picture.mock.calls).toEqual(SHELL_ORDER.map((id) => ['shell', id, expect.any(Function)]));

    const before = names();
    touch(one('raf-lang')); // in the settings
    expect(names()).not.toEqual(before);
    expect(alts()).toEqual(names());
  });

  it('is text only without a maker of pictures', async () => {
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    open();
    expect(one('raf-picker').hidden).toBe(false);
    await settle();
    expect(one('raf-picker').all('raf-picture')).toEqual([]);
  });
});

describe('the awards screen', () => {
  const row = (id: string) => root.all('raf-award').find((n) => n.attributes['data-award'] === id)!;
  const dimmed = (id: string) => row(id).className.includes('raf-dimmed');

  it('shows every award by section, earned or dimmed, and resets after a yes', async () => {
    store.set('raf-record-hell', JSON.stringify({ wins: 1, losses: 0 }));
    await load();
    click(one('raf-to-awards'));
    for (const section of ['modes', 'vehicles', 'shells', 'effects']) expect(one(`raf-awards-${section}`)).toBeDefined();
    expect(root.all('raf-award')).toHaveLength(AWARDS.length);
    expect([dimmed('mode.hell.wins'), dimmed('mode.hell.first'), dimmed('mode.easy.wins')]).toEqual([false, false, true]);
    expect(row('mode.hell.wins').textContent).toContain('Bronze\u30001 / 10');
    expect(row('mode.easy.wins').textContent).toContain('Wins on Easy: 5');
    expect(row('mode.easy.fastest').textContent).toContain('No win yet');

    const dialog = root.all('raf-confirm').find((n) => n.textContent.includes('Erase'))!;
    click(one('raf-reset'));
    expect(dialog.hidden).toBe(false);
    touch(dialog.all('raf-no')[0]);
    expect([dialog.hidden, stored().counts['wins.hell']]).toEqual([true, 1]);

    click(one('raf-reset'));
    touch(dialog.all('raf-yes')[0]);
    expect([dialog.hidden, stored().counts]).toEqual([true, {}]);
    expect(dimmed('mode.hell.wins')).toBe(true);

    click(one('raf-to-awards'));
    expect(one('raf-to-awards')).toBeDefined();
    expect(root.all('raf-award')).toHaveLength(0);
  });

  it('shows the medals of a store of 1.5.0 as they were, and what the next one takes by now', async () => {
    const counts = { 'wins.easy': 1, 'wins.hard': 100, 'fastest.easy': 18, dodge: 2, 'pvp.wins': 10 };
    store.set('raf-awards', JSON.stringify({ v: 1, counts }));
    await load();
    click(one('raf-to-awards'));
    const ids = ['mode.easy.wins', 'mode.hard.wins', 'mode.easy.fastest', 'effect.dodge', 'pvp.wins', 'effect.wheel'];
    expect(ids.map(dimmed)).toEqual([false, false, false, false, false, true]);
    const state = (id: string) => row(id).all('raf-award-state')[0].textContent;
    expect(ids.map(state)).toEqual([
      'Bronze\u30001 / 30', 'Legend\u3000100', 'Bronze\u3000Best: 18 turns / 9', 'Bronze\u30002 / 15', 'Silver\u300010 / 60', 'Not earned\u30000 / 5',
    ]);
    expect(row('mode.easy.wins').textContent).toContain('Wins on Easy: 30');
    expect(stored().counts).toEqual(counts);
  });

  it('says of a highest medal from before the levels were raised that it is held, and asks for nothing more', async () => {
    store.set('raf-awards', JSON.stringify({ v: 1, counts: { 'wins.easy': 200, 'wins.hard': 200, 'wins.hell': 50, 'pvp.wins': 30 } }));
    await load();
    click(one('raf-to-awards'));
    const ids = ['mode.easy.wins', 'mode.hard.wins', 'mode.hell.wins', 'pvp.wins'];
    const parts = (id: string, part: string) => row(id).all(part).map((n) => n.textContent);
    expect(ids.map((id) => parts(id, 'raf-award-state'))).toEqual([['Legend\u3000200'], ['Legend\u3000200'], ['Legend\u300050'], ['Gold\u300030 / 200']]);
    // Only the second has what its highest level takes by now; the last one still has a level to reach.
    expect(ids.map((id) => parts(id, 'raf-award-need').length)).toEqual([0, 1, 0, 1]);
    expect(row('mode.easy.wins').textContent).not.toContain('300');
    expect(row('pvp.wins').textContent).toContain('200');
  });
});
