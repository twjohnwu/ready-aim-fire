// The Ballista, the Mangonel and the Trebuchet are of wood: what a fire does to them, and what the computer makes of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { SimEvent, VehicleId } from '../src/contract';
import { setLang, t, TABLES, type Lang } from '../src/i18n';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { burnDamage, DODGE_COST, igniteVehicle, WOOD_BURN } from '../src/sim/damage';
import type { Arena } from '../src/sim/damage';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { createUi, type OverlayHandlers } from '../src/ui';
import { install } from './fakedom';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';
import { cellOf, RANGE, range } from './range';

const WOODEN: VehicleId[] = ['ballista', 'mangonel', 'trebuchet'];
const ALL = Object.keys(VEHICLES) as VehicleId[];
const LANGS = Object.keys(TABLES) as Lang[];
const STILL = { player: IDLE, computer: IDLE };
const CELL = cellOf(20, 30); // far from everybody and everything
const [X, Z] = [20.5, 30.5];

afterEach(() => {
  setLang('zh-TW'); // before the page goes, which overlays still draw on
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Two humans on grass, the second one in this vehicle. */
function duelWith(computerVehicle: VehicleId, fuel: readonly number[] = [], seed = 1): Duel {
  range([], undefined, fuel);
  const duel = createDuel({ seed, map: RANGE, playerVehicle: 'abrams', computerVehicle, playerShell: 'lance', pvp: { computerShell: 'lance' } });
  const { kind } = duel.state.terrain;
  kind.forEach((of, cell) => void (of === Block.Wood && (kind[cell] = Block.Grass)));
  return duel;
}

/** Plays on, both sides shooting at nothing, until so many more turns have begun. */
function pass(duel: Duel, turns: number): SimEvent[] {
  const { state } = duel;
  const last = state.turnNumber + turns;
  const events: SimEvent[] = [];
  stepWhile(() => state.turnNumber < last, () => {
    if (state.phase === 'move') {
      const { turn } = state;
      duel.endMove(turn);
      duel.setAim(turn, Math.PI, 0.3); // off the map
      duel.fire(turn);
    }
    events.push(...duel.step(1 / 60, STILL));
  }, 'no such turn', 20_000);
  return events;
}

const burnt = (events: SimEvent[]) => ofType(events, 'damage').filter((e) => e.cause === 'burn').map((e) => [e.side, e.amount]);

describe('a fire on a vehicle of wood', () => {
  it('those three are, by their data', () => {
    expect(ALL.filter((id) => VEHICLES[id].wooden)).toEqual(WOODEN);
  });

  it.each(ALL)('burns for what the %s is made of', (id) => {
    expect([1, 2, 3].map((stacks) => burnDamage(id, stacks))).toEqual(WOODEN.includes(id) ? [250, 350, 450] : [200, 300, 400]);
  });

  it('goes by the data alone', () => {
    try {
      VEHICLES.howitzer.wooden = true;
      expect(burnDamage('howitzer', 1)).toBe(250);
    } finally {
      delete VEHICLES.howitzer.wooden;
    }
  });

  it.each([['trebuchet', 1, 250], ['ballista', 2, 350], ['mangonel', 3, 450], ['howitzer', 3, 400]] as const)(
    'the %s with %i stacks loses %i once in each of four turns', (id, stacks, amount) => {
      const duel = duelWith(id);
      for (let i = 0; i < stacks; i++) igniteVehicle({ state: duel.state, emit: () => {} } as unknown as Arena, duel.state.computer, 'player');
      const had = duel.state.computer.hp;
      const turns = [1, 2, 3, 4, 5].map(() => burnt(pass(duel, 1)));
      expect(turns).toEqual([...Array(4).fill([['computer', amount]]), []]);
      expect(duel.state.computer.hp).toBe(had - 4 * amount);
    });

  it.each([['mangonel', 250], ['howitzer', 200]] as const)('burning ground lights the %s for %i', (id, amount) => {
    const duel = duelWith(id);
    Object.assign(duel.state.computer, { x: X, z: Z });
    duel.state.burning = [{ cell: CELL, until: 3 }];
    expect(burnt(pass(duel, 1))).toEqual([['computer', amount]]);
  });

  it.each([['trebuchet', 250], ['howitzer', 200]] as const)('the fireballs of a fuel tank light the %s for %i', (id, amount) => {
    let lit = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const duel = duelWith(id, [CELL], seed);
      Object.assign(duel.state.computer, { x: X + 2.5, z: Z });
      throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
      if (duel.state.computer.burnStacks === 0) continue;
      lit += 1;
      duel.state.burning = []; // the ground would light it again
      expect(burnt(pass(duel, 1)), `seed ${seed}`).toEqual([['computer', amount]]);
    }
    expect(lit).toBeGreaterThan(0);
  });
});

describe('the computer reckons a fire', () => {
  type Inner = {
    expected(shell: 'molotov', now: object): number;
    worth(v: object, wasHit: boolean): number;
  };
  function brain(mode: 'hard' | 'hell', playerVehicle: VehicleId, computerVehicle: VehicleId) {
    range([]);
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle, computerVehicle, playerShell: 'shell', difficulty: mode });
    return { state, inner: new Tactician(mode, state, mulberry32(3)) as unknown as Inner };
  }

  // 0.6 of the shots hit, 0.2 land beside; a fire of four turns, and 500 for the bottle.
  it.each([['ballista', 'howitzer', 1500, 1000], ['howitzer', 'ballista', 1300, 800]] as const)(
    'on a %s, of a bottle that its own %s throws, by what the target is made of', (target, own, hit, near) => {
      const { inner } = brain('hard', target, own);
      const now = { hp: 10000, burnStacks: 0, burnTurnsLeft: 0 };
      expect(inner.expected('molotov', now)).toBeCloseTo(0.6 * hit + 0.2 * near, 6);
      // A second stack: the four turns of it, less what the first would still have done.
      const more = 4 * burnDamage(target, 2) - 2 * burnDamage(target, 1);
      expect(inner.expected('molotov', { ...now, burnStacks: 1, burnTurnsLeft: 2 })).toBeCloseTo(0.6 * (500 + more) + 0.2 * more, 6);
    });

  it.each(['hard', 'hell'] as const)('on the ground under it, on %s, by what it is made of itself', (mode) => {
    const loss = (own: VehicleId, other: VehicleId) => {
      const { state, inner } = brain(mode, other, own);
      const before = inner.worth(state.computer, false);
      state.burning = [{ cell: Math.floor(state.computer.z) * MAP_W + Math.floor(state.computer.x), until: 9 }];
      return before - inner.worth(state.computer, false);
    };
    expect(loss('howitzer', 'ballista')).toBeCloseTo(2.8, 6);
    expect(loss('ballista', 'howitzer')).toBeCloseTo(3.5, 6);
  });
});

describe('what is said of it', () => {
  beforeEach(() => void install()); // the listeners of earlier overlays still hear a change of language

  function open() {
    const page = install();
    const handlers = {
      onStart() {}, onRestart() {}, onResultMenu() {}, onQuit() {}, onMute() {}, pairing: { onPairing() {}, onLink() {} },
      audio: {
        sound: { volume: () => 50, setVolume() {}, sample() {} },
        music: { on: () => true, setOn() {}, volume: () => 50, setVolume() {} },
      },
    };
    const ui = createUi(page.root as unknown as HTMLElement, handlers as unknown as OverlayHandlers);
    ui.showTitle();
    return { page, press: (name: string) => void page.click(page.root.all(name)[0]) };
  }
  const LINE = { 'zh-TW': '木造：燃燒傷害 +50', 'en-US': 'Wooden: burns for 50 more' };
  it.each(LANGS)('the cards and the guidebook have the line for exactly those three, in %s', (lang) => {
    expect(WOOD_BURN).toBe(50);
    const { page, press } = open();
    setLang(lang);
    press('raf-start');
    const cards = page.root.all('raf-select')[0].all('raf-card').slice(1); // after the random one
    const selectable = ALL.filter((id) => VEHICLES[id].selectable);
    expect(cards).toHaveLength(selectable.length);
    expect(selectable.filter((_, i) => cards[i].textContent.includes(LINE[lang]))).toEqual(WOODEN);
    const other = open();
    setLang(lang);
    other.press('raf-to-guide');
    const entries = other.page.root.all('raf-guide-entry');
    const told = entries.filter((n) => n.querySelectorAll('li').some((li) => li.textContent === LINE[lang]));
    expect(told.map((n) => n.attributes['data-id'])).toEqual(WOODEN);
  });

  it.each(LANGS)('no text names 10 for the energy of a dodge, in %s', (lang) => {
    setLang(lang);
    const about = Object.values(TABLES[lang]).filter((text) => /dodg|閃避/i.test(text));
    expect(about.length).toBeGreaterThan(5);
    for (const text of about) expect(text.replace(/\d+%/g, ''), text).not.toMatch(/\b10\b/);
    expect(t('guide.ability.dodge', { chance: 10, cost: DODGE_COST })).toMatch(lang === 'en-US' ? /up to 5\b/ : /最多耗 5 能量/);
  });
});
