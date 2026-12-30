// The animals and the fences of a map: one row of data for each kind, the ones that are driven over, the two that take a
// wheel as a standing sword does, whose doing it is, who knows them, and the same on two devices.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLedger, createTally, type MatchFacts } from '../src/awards/tally';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { DriveInput, HazardKind, MatchConfig, Obstacle, SceneryKind, ShellId, Side, SimEvent, VehicleId } from '../src/contract';
import { TABLES } from '../src/i18n';
import { KEEP, Lockstep } from '../src/net/lockstep';
import { Perspective } from '../src/net/perspective';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { KIT } from '../src/render/kit';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { breakScenery, hasAnimals } from '../src/sim/scenery';
import { HAZARDS, SCENERY } from '../src/sim/kinds';
import type { Builder } from '../src/sim/maps/builder';
import { touchedBy, trample } from '../src/sim/obstacles';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { generateMap, pathExists } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, land, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import { cellOf, guns, HOUSE, line, ON_SPAN, POND, RANGE, range, strip, TREE } from './range';
import { copyOf } from './tamper';

/** How often a vehicle is driven, in the match or in a trial. */
const drives = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/sim/vehicle', async (original) => {
  const real = await original<typeof import('../src/sim/vehicle')>();
  return {
    ...real,
    drive: (...args: Parameters<typeof real.drive>) => {
      drives.count++;
      return real.drive(...args);
    },
  };
});

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing
const SPOT = cellOf(20, 30); // far from everybody and everything
const [X, Z] = [20.5, 30.5];
const NEW = ['fence', 'sheep', 'cow', 'rabbit', 'merino', 'deer'] as const;
const HARMLESS = ['fence', 'sheep', 'cow', 'rabbit'] as const;
const HORNED = ['merino', 'deer'] as const;
/** A Howitzer that drives north here only turns, by so little that a tick is enough, and a wheel of it onto this cell. */
const AT_WALL = { x: HOUSE.x0 + 6.96, z: HOUSE.z0 + 5.3, heading: Math.PI + 0.1, yaw: 0 };
const BESIDE_WALL = cellOf(HOUSE.x0 + 8, HOUSE.z0 + 4);
/** And one that a wheel of it is against before that already, and after. */
const BEHIND = cellOf(HOUSE.x0 + 8, HOUSE.z0 + 5);
const setup: MatchSetup = {
  seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'molotov' }, computer: { vehicle: 'howitzer', shell: 'shell' },
};

interface Declared { floor?: Block; fuel?: number[]; barrages?: Barrage[]; tracks?: Track[] }

/** Two humans on the range, which has a piece of this kind on each of these cells. */
function duelWith(kind: SceneryKind, cells: readonly number[], config: Partial<MatchConfig> = {}, { floor, fuel, barrages = [], tracks }: Declared = {}): Duel {
  range(barrages, undefined, fuel, tracks, floor, (b) => void b.scenery.push(...cells.map((cell) => ({ kind, cell }))));
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...config,
  });
}

const left = ({ state }: Duel) => [...state.scenery, ...state.obstacles].map(({ cell }) => cell).sort((a, b) => a - b);
const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: structuredClone(s) }) !== null;
/** Cell, cause and side of each piece that broke. */
const broken = (events: SimEvent[]) => ofType(events, 'sceneryBroken').map((e) => [e.cell, e.cause, 'side' in e ? e.side : null]);

/** Plays on, both sides shooting at nothing, until this turn has begun. */
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  stepWhile(() => state.turnNumber < turn && state.phase !== 'over', () => {
    if (state.phase === 'move') {
      const { turn: side } = state;
      duel.endMove(side);
      duel.setAim(side, AWAY, 0.3);
      duel.fire(side);
    }
    events.push(...duel.step(1 / 60, STILL));
  }, 'no such turn', 20_000);
  return events;
}

describe('the table of the kinds', () => {
  it.each(Object.entries(SCENERY))('%s has every field, a model of the kit and, where it matters to a player, its place in the guidebook', (kind, row) => {
    expect(Object.fromEntries(Object.entries(row).map(([field, value]) => [field, typeof value]))).toEqual({
      name: 'string', model: 'string', driven: 'boolean', hazard: 'boolean', animal: 'boolean', height: 'number',
    });
    expect(row.name).not.toBe('');
    expect(KIT).toHaveProperty(row.model);
    if (row.animal || row.hazard || !row.driven || kind === 'fence') {
      const word = row.name.split(' ')[0].toLowerCase(); // a plural may follow
      expect(TABLES['en-US']['guide.case.animals.body'].toLowerCase()).toContain(word);
    }
  });

  it('says of each what the design says', () => {
    const of = (field: 'driven' | 'hazard' | 'animal') => Object.entries(SCENERY).filter(([, row]) => row[field]).map(([kind]) => kind);
    expect(of('driven')).toEqual(['umbrella', 'fence', 'sheep', 'cow', 'rabbit', 'forklift', 'camel', 'parasol', 'cafeTable', 'merino', 'deer']);
    expect(of('hazard')).toEqual(['merino', 'deer']);
    expect(of('animal')).toEqual(['sheep', 'cow', 'rabbit', 'merino', 'deer']);
    expect(HAZARDS).toEqual(['merino', 'deer']);
  });

  it('is in both guidebooks', () => {
    const zh = TABLES['zh-TW']['guide.case.animals.body'];
    for (const word of ['綿羊', '乳牛', '兔子', '圍欄', '樹叢', '美麗諾羊', '鹿']) expect(zh).toContain(word);
    expect(zh).toContain('綿羊群裡藏著美麗諾羊，碰到會斷輪');
  });
});

describe.each(NEW)('a %s', (kind) => {
  it('is declared and strewn as any scenery, and stands in the match', () => {
    range([], undefined, [], [], undefined, (b: Builder) => {
      b.scenery.push({ kind, cell: SPOT });
      b.strewn.push({ kind, count: 12, area: [2, 12, 2, 12] });
    });
    const { scenery = [] } = generateMap(RANGE, mulberry32(1));
    expect(scenery.map((one) => one.kind)).toEqual(Array(13).fill(kind));
    const duel = createDuel(duelOf(setup));
    expect(left(duel)).toEqual(scenery.map(({ cell }) => cell));
    const { state } = duel;
    expect([state.scenery.length, state.obstacles.length]).toEqual(SCENERY[kind].hazard ? [0, 13] : [13, 0]);
    expect(hasAnimals(state)).toBe(kind !== 'fence');
  });

  it('is in a copy, which is taken, and in the hash', () => {
    const duel = duelWith(kind, [SPOT, SPOT + 3]);
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const s = copyOf(duel);
    expect(JSON.stringify(s.state)).toContain(`"${kind}"`);
    expect([isTaken(s), isCopyOf(s, match, RANGE)]).toEqual([true, true]);
    const other = createDuel(duelOf(match));
    other.load(s);
    expect([left(other), other.hash()]).toEqual([[SPOT, SPOT + 3], duel.hash()]);
    const { state } = other;
    (SCENERY[kind].hazard ? state.obstacles : state.scenery).pop();
    expect(other.hash()).not.toBe(duel.hash());
  });

  it('is refused in a copy when it is forged', () => {
    const duel = duelWith(kind, [SPOT, SPOT + 3]);
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const list = SCENERY[kind].hazard ? 'obstacles' : 'scenery';
    const fits = (change: (state: Snapshot['state'], pieces: { kind: string; cell: number }[]) => void) => {
      const s = copyOf(duel);
      change(s.state, s.state[list]);
      return isTaken(s) && isCopyOf(s, match, RANGE);
    };
    expect(fits(() => {})).toBe(true);
    // That one is gone may well be, but no animal goes here by itself.
    expect(fits((_, pieces) => void pieces.pop())).toBe(!SCENERY[kind].animal);
    if (SCENERY[kind].animal) expect(fits((state, pieces) => void (pieces.pop(), (state.harmed.player = 1)))).toBe(true);
    expect(fits((_, [one]) => void (one.cell += 1))).toBe(false);
    expect(fits((_, pieces) => void pieces.push({ kind, cell: SPOT + 9 }))).toBe(false);
    for (const other of [...Object.keys(SCENERY).filter((of) => of !== kind), 'sword', 'camel', 'toString']) {
      expect(fits((_, [one]) => void (one.kind = other)), other).toBe(false);
    }
    // In the list where it does not belong.
    const wrong = list === 'scenery' ? 'obstacles' : 'scenery';
    expect(fits((state, pieces) => void Object.assign(state, { [list]: [], [wrong]: [...pieces] }))).toBe(false);
  });

  it.each<[ShellId, string]>([['shell', 'blast'], ['lance', 'shot']])('is broken by a %s of the player that comes down there', (playerShell, cause) => {
    const duel = duelWith(kind, [SPOT], { playerShell });
    const events = throwOnto(duel, 'player', [{ x: X, y: 6, z: Z }]);
    expect(broken(events)).toEqual([[SPOT, SCENERY[kind].hazard ? 'shot' : cause, 'player']]);
    expect(left(duel)).toEqual([]);
  });

  it('is broken by fire, by a crater and under rubble, by whoever did it', () => {
    for (const cause of ['fire', 'crater', 'rubble'] as const) {
      for (const by of ['player', 'computer', null] as const) {
        const { state } = duelWith(kind, [SPOT, SPOT + 1]);
        const events: SimEvent[] = [];
        breakScenery({ state, emit: (e) => events.push(e) }, [SPOT], cause, by);
        expect(events).toEqual([{ type: 'sceneryBroken', cell: SPOT, kind, cause, ...(by && { side: by }) }]);
        expect([...state.scenery, ...state.obstacles]).toEqual([{ kind, cell: SPOT + 1 }]);
      }
    }
    const lit = duelWith(kind, [SPOT], { playerShell: 'molotov' }, { floor: Block.Grass });
    expect(broken(throwOnto(lit, 'player', [{ x: X + 1.3, y: 3.5, z: Z }]))).toEqual([[SPOT, expect.stringMatching(/fire|blast/), 'player']]);
  });

  it('is broken by a salvo, by nobody', () => {
    const duel = duelWith(kind, [SPOT], {}, { barrages: [guns([SPOT])] });
    // As a sword, one with horns goes with the ground that the shell digs up.
    expect(broken(until(duel, 4))).toEqual([[SPOT, SCENERY[kind].hazard ? 'crater' : 'blast', null]]);
  });

  it('is broken by a train on its track, by nobody', () => {
    const cell = cellOf(40, 34);
    const duel = duelWith(kind, [cell], {}, { tracks: [line()] });
    expect(broken(until(duel, 6))).toEqual([[cell, 'train', null]]);
    expect(left(duel)).toEqual([]);
  });

  it('is told of to the guest as its own when it is', () => {
    const { state } = duelWith(kind, []);
    const e: SimEvent = { type: 'sceneryBroken', side: 'computer', cell: SPOT, kind, cause: 'vehicle' };
    expect(new Perspective(state, 'computer').event(e)).toEqual({ ...e, side: 'player' });
    const { side: _, ...nobodys } = e;
    expect(new Perspective(state, 'computer').event(nobodys as SimEvent)).toEqual(nobodys);
  });
});

/** One drives east over SPOT, `aside` blocks off its middle; the player in its move, the computer while a shot flies. */
function passBy(duel: Duel, side: Side, aside = 0) {
  if (side === 'computer') {
    duel.endMove('player');
    duel.setAim('player', AWAY, 1.2);
    duel.fire('player');
  }
  const v = duel.state[side];
  Object.assign(v, { x: X - 4, z: Z - aside, heading: 0, yaw: Math.PI / 2 });
  const events: SimEvent[] = [];
  for (let i = 0; i < 70; i++) events.push(...duel.step(1 / 60, { ...STILL, [side]: { x: 1, z: 0 } }));
  expect(v.x).toBeGreaterThan(X + 1);
  return { events, v: structuredClone(v) };
}

describe('a vehicle that drives through', () => {
  it.each(HARMLESS.flatMap((kind) => (['player', 'computer'] as const).map((side) => [kind, side] as const)))('a %s, the %s: breaks it and loses nothing', (kind, side) => {
    const [bare, full] = [[], [SPOT]].map((cells) => {
      const duel = duelWith(kind, cells);
      return { ...passBy(duel, side), left: left(duel) };
    });
    expect(ofType(full.events, 'sceneryBroken')).toEqual([{ type: 'sceneryBroken', side, cell: SPOT, kind, cause: 'vehicle' }]);
    expect(full.events.filter((e) => e.type !== 'sceneryBroken')).toEqual(bare.events);
    expect([full.v, full.left]).toEqual([bare.v, []]);
  });

  it.each<Side>(['player', 'computer'])('a bush, the %s: breaks nothing', (side) => {
    const duel = duelWith('bush', [SPOT]);
    const { events } = passBy(duel, side);
    expect([broken(events), left(duel)]).toEqual([[], [SPOT]]);
  });

  it('a bush that a blast, fire or a train still breaks', () => {
    expect(left(duelWith('bush', [SPOT]))).toEqual([SPOT]);
    const blown = duelWith('bush', [SPOT], { playerShell: 'shell' });
    expect(broken(throwOnto(blown, 'player', [{ x: X + 1, y: 3.01, z: Z }]))).toEqual([[SPOT, 'blast', 'player']]);
    const lit = duelWith('bush', [SPOT], { playerShell: 'molotov' }, { floor: Block.Grass });
    expect(broken(throwOnto(lit, 'player', [{ x: X, y: 3.5, z: Z }])).length).toBe(1);
    const run = duelWith('bush', [cellOf(40, 34)], {}, { tracks: [line()] });
    expect(broken(until(run, 6))).toEqual([[cellOf(40, 34), 'train', null]]);
  });
});

/** The events with a standing sword in the place of each hazard. */
const asSword = (events: SimEvent[]): SimEvent[] => events.map((e) => (
  e.type === 'sceneryBroken' ? { type: 'swordBroken', cell: e.cell, cause: e.cause as 'vehicle' } : e
));

describe.each(HORNED)('a %s, which follows the rule of the standing sword', (kind) => {
  /** The same done with the animal and with a sword in its place. */
  const both = <T>(run: (duel: Duel) => T, config: Partial<MatchConfig> = {}, declared: Declared = {}, cells = [SPOT]) => (
    [kind, 'sword' as const].map((standing) => {
      const duel = duelWith(kind, cells, config, declared);
      if (standing === 'sword') duel.state.obstacles = cells.map((cell) => ({ kind: 'sword', cell }));
      return { duel, result: run(duel) };
    })
  );

  it.each<Side>(['player', 'computer'])('takes the wheel of the %s that touches it, and is gone', (side) => {
    let lost = 0;
    for (const aside of [-1.6, -1.3, -0.6, 0, 0.6, 1.3, 1.6]) {
      const [animal, sword] = both((duel) => passBy(duel, side, aside));
      expect(asSword(animal.result.events), `${aside}`).toEqual(sword.result.events);
      expect(animal.result.v).toEqual(sword.result.v);
      expect(left(animal.duel)).toEqual(left(sword.duel));
      const wheels = ofType(animal.result.events, 'wheelHit');
      lost += wheels.length;
      if (wheels.length === 0) continue;
      expect(wheels[0].side).toBe(side);
      expect([animal.result.v.wheelsHit[wheels[0].wheel], animal.result.v.hp, left(animal.duel)]).toEqual([true, animal.result.v.maxHp, []]);
      const at = animal.result.events.findIndex((e) => e.type === 'sceneryBroken');
      expect(animal.result.events[at]).toEqual({ type: 'sceneryBroken', side, cell: SPOT, kind, cause: 'vehicle' });
      expect(animal.result.events[at + 1].type).toBe('wheelHit');
    }
    expect(lost).toBeGreaterThanOrEqual(2); // a wheel of each side of the vehicle
  });

  it.each<Side>(['player', 'computer'])('takes the wheel that the %s turns into it, against a wall that it does not get past', (side) => {
    const [animal, sword] = both((duel) => {
      if (side === 'computer') {
        duel.endMove('player');
        duel.setAim('player', AWAY, 1.2);
        duel.fire('player');
      }
      duel.step(1 / 60, STILL); // tells what came before
      const v = duel.state[side];
      Object.assign(v, AT_WALL);
      expect(touchedBy(duel.state, v)).toEqual([]);
      const events = duel.step(1 / 60, { ...STILL, [side]: { x: 0, z: -1 } });
      expect([v.x, v.z, v.heading]).toEqual([AT_WALL.x, AT_WALL.z, Math.PI]);
      expect(v.wheelsHit.filter(Boolean).length).toBe(1);
      return events;
    }, {}, {}, [BESIDE_WALL]);
    expect(animal.result.map((e) => e.type)).toEqual(['sceneryBroken', 'wheelHit']);
    expect(broken(animal.result)).toEqual([[BESIDE_WALL, 'vehicle', side]]);
    expect(asSword(animal.result)).toEqual(sword.result);
    expect([left(animal.duel), left(sword.duel)]).toEqual([[], []]);
  });

  it.each<Side>(['player', 'computer'])('takes no wheel of the %s that only turns and was against it before, but breaks one that the turn comes to', (side) => {
    const [animal, sword] = both((duel) => {
      if (side === 'computer') {
        duel.endMove('player');
        duel.setAim('player', AWAY, 1.2);
        duel.fire('player');
      }
      duel.step(1 / 60, STILL);
      const v = duel.state[side];
      Object.assign(v, AT_WALL);
      expect(touchedBy(duel.state, v)).toEqual([BEHIND]); // as a train may have left it
      const events = duel.step(1 / 60, { ...STILL, [side]: { x: 0, z: -1 } });
      expect([v.x, v.z, v.heading]).toEqual([AT_WALL.x, AT_WALL.z, Math.PI]);
      expect(touchedBy(duel.state, v)).toEqual([BEHIND]);
      expect(v.wheelsHit.filter(Boolean).length).toBe(1);
      return events;
    }, {}, {}, [BESIDE_WALL, BEHIND]);
    expect(broken(animal.result)).toEqual([[BESIDE_WALL, 'vehicle', side]]);
    expect(asSword(animal.result)).toEqual(sword.result);
    expect([left(animal.duel), left(sword.duel)]).toEqual([[BEHIND], [BEHIND]]);
  });

  it('stops a shot, which breaks it, as a sword does and a sheep does not', () => {
    const shoot = (duel: Duel) => throwOnto(duel, 'player', [{ x: X - 3, y: 4, z: Z, vel: { x: 30, y: 0, z: 0 } }]);
    const [animal, sword] = both(shoot);
    expect(asSword(animal.result)).toEqual(sword.result);
    expect(broken(animal.result)).toEqual([[SPOT, 'shot', 'player']]);
    const place = (events: SimEvent[]) => ofType(events, 'impact')[0].pos.x;
    expect(place(animal.result)).toBeLessThan(X);
    expect(place(shoot(duelWith('sheep', [SPOT])))).toBeGreaterThan(X + 1);
  });

  it('takes no wheel of a vehicle that a train pushes over it, and is left, but for the track', () => {
    const cells = [...Array(24).keys()].flatMap((i) => [31, 32, 34, 36, 37].map((z) => cellOf(12 + i, z))).sort((a, b) => a - b);
    const [animal, sword] = both((duel) => {
      until(duel, 4);
      Object.assign(duel.state.player, { x: 14.5, z: 35.5 });
      return until(duel, 5);
    }, {}, { tracks: [line()] }, cells);
    expect(ofType(animal.result, 'pushed').length).toBe(1);
    expect(asSword(animal.result)).toEqual(sword.result);
    expect(ofType(animal.result, 'wheelHit')).toEqual([]);
    expect(left(animal.duel)).toEqual(cells.filter((cell) => Math.floor(cell / MAP_W) !== 34));
    expect(new Set(broken(animal.result).map(([, cause, by]) => `${cause} ${by}`))).toEqual(new Set(['train null']));
  });
});

describe('where one with horns stands', () => {
  const ISLAND = cellOf(53, 33);
  const START = cellOf(10, 20);
  const made = (more: (b: Builder) => void, seed = 1, floor = Block.Wood) => {
    range([], undefined, [], [], floor, (b) => {
      b.land(50, 56, 30, 36, 2, Block.Water);
      b.land(53, 53, 33, 33, 3, floor);
      more(b);
    });
    return generateMap(RANGE, mulberry32(seed));
  };

  it.each(HORNED)('a %s that the map declares where none may stand is refused as the map is made', (kind) => {
    const declared = (cell: number) => () => made((b) => void b.scenery.push({ kind: 'bush', cell: SPOT }, { kind, cell }));
    for (const [where, cell] of Object.entries({
      'a start': START, 'the other start': cellOf(54, 20), 'near one': cellOf(17, 20), 'a tree': TREE, 'a building': cellOf(HOUSE.x0 + 1, HOUSE.z0 + 1),
      water: POND, 'an island': ISLAND, 'off the map': MAP_W * MAP_D,
    })) expect(declared(cell), where).toThrow(`declares a ${kind} on cell ${cell}`);
    for (const cell of [SPOT + 1, cellOf(18, 20), cellOf(HOUSE.x0 - 1, HOUSE.z0), POND - 2]) expect(declared(cell), `${cell}`).not.toThrow();
  });

  it('those that it strews keep off all of that, and are as many as there is room for', () => {
    const { scenery = [], terrain, ground } = made((b) => void b.strewn.push({ kind: 'merino', count: 9999, area: [0, MAP_W - 1, 0, MAP_D - 1] }));
    expect(scenery.length).toBeGreaterThan(1900);
    for (const { cell } of scenery) {
      const [x, z] = [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5];
      expect(Math.min(Math.hypot(x - 10, z - 20), Math.hypot(x - 54, z - 20))).toBeGreaterThan(8);
      expect([terrain.kind[cell] === Block.Water, terrain.height[cell] > ground[cell], cell === ISLAND]).toEqual([false, false, false]);
    }
  });

  describe('at the bottom of a pit of one cell, on a hill that vehicles drive up', () => {
    const PIT = cellOf(25, 30);
    const [TOP, DEPTHS] = [7, [0, 1, 2, 3, 4, 5, 6]];
    const hill = (depth: number, more: (b: Builder) => void) => () => made((b) => {
      for (let step = 0; step < 4; step++) b.land(17 + step, 33, 25, 35, 4 + step, Block.Wood);
      b.land(25, 25, 30, 30, TOP - depth, Block.Wood);
      more(b);
    });
    /** Whether any vehicle comes against one there, wherever it drives across. */
    const isMet = (kind: HazardKind, depth: number) => {
      const { terrain } = hill(depth, () => {})();
      const field = { terrain, obstacles: [{ kind, cell: PIT }] };
      const { state } = createDuel(duelOf(setup));
      return (Object.keys(VEHICLES) as VehicleId[]).some((id) => [-1.5, -1, -0.5, 0, 0.5, 1, 1.5].some((aside) => {
        const v = { ...structuredClone(state.player), id, x: 22.5, z: 30.5 + aside, heading: Math.PI / 2, yaw: -Math.PI / 2, wheelsHit: [] };
        refreshVehicle(v, terrain);
        for (let i = 0; i < 60; i++) {
          drive(v, state.computer, terrain, 1, 0, 1 / 60);
          if (touchedBy(field, v).length > 0) return true;
        }
        return false;
      }));
    };

    it.each(HORNED)('a %s may be declared only where a vehicle can come against it', (kind) => {
      const met = DEPTHS.filter((depth) => isMet(kind, depth));
      expect(met).toEqual([0, 1, 2]);
      for (const depth of DEPTHS) {
        const making = expect(hill(depth, (b) => void b.scenery.push({ kind, cell: PIT })), `${depth} deep`);
        if (met.includes(depth)) making.not.toThrow();
        else making.toThrow(`declares a ${kind} on cell ${PIT}`);
      }
    });

    it('none is strewn into one that is too deep', () => {
      const strewn = (depth: number) => hill(depth, (b) => void b.strewn.push({ kind: 'deer', count: 99, area: [23, 27, 28, 32] }))()
        .scenery!.map(({ cell }) => cell);
      expect([strewn(2).length, strewn(2).includes(PIT)]).toEqual([25, true]);
      expect([strewn(4).length, strewn(4).includes(PIT)]).toEqual([24, false]);
    });
  });

  it('no cover that is scattered later cuts one off', () => {
    const cells = [cellOf(1, 1), cellOf(20, 34), cellOf(31, 16), cellOf(33, 38), cellOf(44, 5), cellOf(62, 38)];
    for (let seed = 1; seed <= 20; seed++) {
      const { cover, terrain } = made((b) => void b.scenery.push(...cells.map((cell) => ({ kind: 'deer' as const, cell }))), seed, Block.Grass);
      expect(cover.length).toBeGreaterThan(0);
      for (const cell of cells) expect(pathExists(terrain, START, cell, 0.9), `seed ${seed}, cell ${cell}`).toBe(true);
    }
  });

  it('no cover closes the only lip from which one in a narrow pit is touched, though others lead to its cell', () => {
    const [PIT, LIP] = [cellOf(25, 30), cellOf(24, 30)];
    /** A pit of one cell in a terrace, 3 deep, and 2 from the west, the only ground on which cover may stand. */
    const lipAt = (kind: SceneryKind, seed: number) => {
      const { cover, terrain } = made((b) => {
        b.land(16, 33, 25, 35, 4, Block.Wood);
        b.land(17, 33, 25, 35, 5, Block.Wood);
        b.land(25, 33, 25, 35, 6, Block.Wood);
        b.land(19, 24, 27, 33, 5, Block.Grass);
        b.land(24, 25, 29, 29, 6, Block.Wood);
        b.land(24, 25, 31, 31, 6, Block.Wood);
        b.land(25, 25, 30, 30, 3, Block.Wood);
        b.scenery.push({ kind, cell: PIT });
      }, seed);
      expect(pathExists(terrain, START, PIT, 0.9)).toBe(true); // from one lip or another
      return { cover: cover.length, isOpen: terrain.height[LIP] - terrain.height[PIT] <= 2 && pathExists(terrain, START, LIP, 0.9) };
    };
    const seeds = [...Array(40).keys()];
    expect(seeds.filter((seed) => !lipAt('sheep', seed).isOpen).length).toBeGreaterThan(3); // there is cover that would
    for (const kind of HORNED) {
      const laid = seeds.map((seed) => lipAt(kind, seed));
      expect(laid.filter(({ isOpen }) => !isOpen).length, kind).toBe(0);
      expect(laid.filter(({ cover }) => cover > 0).length).toBeGreaterThan(20);
    }
  });

  it('a harmless one that is declared at a start is cleared away, as what is strewn keeps off it', () => {
    for (const kind of HARMLESS) {
      const { scenery } = made((b) => void b.scenery.push(...[START, START + 1, START + 3, cellOf(54, 20)].map((cell) => ({ kind, cell }))));
      expect(scenery).toEqual([{ kind, cell: START + 3 }]);
    }
  });
});

describe('a vehicle that a crater lets down', () => {
  /** On the edge of a bank, 3 blocks up; at its foot stands one, which only a wheel that comes down by a block touches. */
  const FOOT = cellOf(20, 28);
  const FAR_OFF = cellOf(23, 28);
  function onTheEdge(standing: Obstacle['kind'], side: Side, { edge = 29, barrages = [] as Barrage[] } = {}) {
    range(barrages, undefined, [], [], undefined, (b) => b.land(0, MAP_W - 1, edge, MAP_D - 1, 6, Block.Dirt));
    const duel = createDuel({
      seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
    });
    duel.state.obstacles = [FOOT, FAR_OFF].map((cell) => ({ kind: standing, cell }));
    Object.assign(duel.state[side], { x: 20.5, y: 6, z: 30, heading: Math.PI / 2, yaw: Math.PI / 2 });
    return duel;
  }
  const DIG = [{ x: 20.5, y: 6.3, z: 32.4 }]; // under its other side: neither the crater nor the blast comes to the foot
  const standing = ({ state }: Duel) => state.obstacles.map(({ cell }) => cell);
  const gone = (events: SimEvent[]) => events.filter((e) => e.type === 'sceneryBroken' || e.type === 'swordBroken');

  it.each([...HORNED, 'sword' as const].flatMap((kind) => (['player', 'computer'] as const).map((side) => [kind, side] as const)))(
    'onto a %s loses the wheel that comes against it, and breaks it by the doing of who shot: the %s', (kind, side) => {
      const duel = onTheEdge(kind, side);
      const events = throwOnto(duel, 'player', DIG);
      expect(duel.state[side].y).toBe(5);
      expect(ofType(events, 'wheelHit').map((e) => e.side)).toEqual([side]);
      expect(gone(events)).toEqual([
        kind === 'sword' ? { type: 'swordBroken', cell: FOOT, cause: 'crater' } : { type: 'sceneryBroken', side: 'player', cell: FOOT, kind, cause: 'crater' },
      ]);
      expect(standing(duel)).toEqual([FAR_OFF]);
      expect(events.at(-2)).toEqual(gone(events)[0]); // the last thing that the shot does
      expect(events.at(-1)!.type).toBe('wheelHit');
    },
  );

  it('by a salvo loses it too, and nobody has harmed the animal', () => {
    const duel = onTheEdge('deer', 'computer', { barrages: [guns([cellOf(20, 32)])] });
    const events = until(duel, 4);
    expect(broken(events)).toEqual([[FOOT, 'crater', null]]);
    expect(ofType(events, 'wheelHit').map((e) => e.side)).toEqual(['computer']);
  });

  it('loses nothing to what it was against before: a train has pushed it there', () => {
    const duel = onTheEdge('deer', 'player', { edge: 28 }); // as high as the vehicle
    const events = throwOnto(duel, 'player', DIG);
    expect(duel.state.player.y).toBe(5);
    expect([gone(events), ofType(events, 'wheelHit'), standing(duel)]).toEqual([[], [], [FOOT, FAR_OFF]]);
  });

  /** The other one, with a single point left, where the same explosion reaches it. */
  const doom = (duel: Duel, side: Side) => void Object.assign(duel.state[side], { x: 20.5, y: 6, z: 35, hp: 1 });
  /** That the one left has lost its wheel before the match was told to be over. */
  const endsWith = (events: SimEvent[], kind: Obstacle['kind'], winner: Side, by: Side | null) => {
    expect(events.slice(-4)).toEqual([
      kind === 'sword' ? { type: 'swordBroken', cell: FOOT, cause: 'crater' } : { type: 'sceneryBroken', ...(by && { side: by }), cell: FOOT, kind, cause: 'crater' },
      { type: 'wheelHit', side: winner, wheel: expect.any(Number) },
      expect.objectContaining({ type: 'phase', phase: 'over' }),
      { type: 'over', winner },
    ]);
  };

  it.each([...HORNED, 'sword' as const].flatMap((kind) => (['player', 'computer'] as const).map((side) => [kind, side] as const)))(
    'onto a %s by the shot that wins the match loses the wheel too, and has harmed it: the %s', (kind, side) => {
      for (const shell of ['shell', 'bomb1910'] as const) {
        const duel = onTheEdge(kind, side);
        if (side === 'computer') until(duel, 2);
        duel.changeShell(side, shell);
        doom(duel, side === 'player' ? 'computer' : 'player');
        const events = throwOnto(duel, side, shell === 'shell' ? DIG : [{ x: 20.5, y: 6, z: 34.6 }]);
        expect(duel.state[side].y, shell).toBe(5);
        endsWith(events, kind, side, side);
        expect(duel.state.harmed[side]).toBe(kind === 'sword' ? 0 : 1);
        expect(standing(duel)).toEqual([FAR_OFF]);
      }
    },
  );

  it.each(['the salvo', 'a fire'])('by a salvo loses it also when %s decides the match in the same step', (what) => {
    const duel = onTheEdge('deer', 'computer', { barrages: [guns([cellOf(20, 32)])] });
    until(duel, 2);
    if (what === 'a fire') Object.assign(duel.state.player, { hp: 1, burnStacks: 1, burnTurnsLeft: 4 });
    else doom(duel, 'player');
    const events = until(duel, 4);
    expect(ofType(events, 'damage').find(({ side }) => side === 'player')!.cause).toBe(what === 'a fire' ? 'burn' : 'salvo');
    endsWith(events, 'deer', 'computer', null);
    expect(duel.state.harmed).toEqual({ player: 0, computer: 0 });
  });

  it('loses nothing to what the same shot breaks, nor when it is gone itself', () => {
    const near = onTheEdge('deer', 'player');
    const shot = throwOnto(near, 'player', [{ x: 20.5, y: 6.3, z: 28.9 }]);
    expect(near.state.player.y).toBe(5);
    expect(broken(shot)).toEqual([[FOOT, 'shot', 'player']]);
    expect(standing(near)).toEqual([FAR_OFF]);
    expect(near.state.player.wheelsHit).not.toContain(true);
    const last = onTheEdge('deer', 'player');
    until(last, 2);
    last.state.player.hp = 1;
    const events = throwOnto(last, 'computer', DIG);
    expect([events.at(-1)!.type, ofType(events, 'wheelHit'), standing(last)]).toEqual(['over', [], [FOOT, FAR_OFF]]);
  });
});

describe('the aim line of a player', () => {
  /** All of the field between the two but for what is near either. */
  const WALLS = [...Array(13).keys()].flatMap((i) => [...Array(27).keys()].map((k) => cellOf(19 + k, 14 + i))).filter((cell) => cell % MAP_W < HOUSE.x0 || cell % MAP_W > HOUSE.x0 + 7);
  const SHELLS: ShellId[] = ['shell', 'lance', 'boulder', 'rooster', 'molotov', 'bomb1910', 'mjolnir', 'sword', 'beam'];
  const lines = (duel: Duel, side: Side, pitches = [0.02, 0.12, 0.3, 0.9]) => {
    if (side === 'computer') until(duel, 2);
    duel.endMove(side);
    return pitches.map((pitch) => {
      duel.setAim(side, side === 'player' ? Math.PI / 2 : -Math.PI / 2, pitch);
      return duel.preview(side);
    });
  };

  // But for a 1910 shell, whose fuse either lights: that depends on how high they are.
  it.each<VehicleId>(['howitzer', 'mangonel', 'trebuchet'])('passes one with horns as it does a sheep, for both players, from a %s', (vehicle) => {
    let stopped = 0;
    for (const side of ['player', 'computer'] as const) {
      for (const shell of SHELLS) {
        const config = { playerVehicle: vehicle, computerVehicle: vehicle, playerShell: shell, pvp: { computerShell: shell } };
        const sheep = lines(duelWith('sheep', WALLS, config), side);
        if (shell !== 'bomb1910') for (const kind of HORNED) expect(lines(duelWith(kind, WALLS, config), side), `${side} ${shell} ${kind}`).toEqual(sheep);
        const swords = duelWith('sheep', [], config);
        swords.state.obstacles = WALLS.map((cell) => ({ kind: 'sword', cell }));
        stopped += Number(JSON.stringify(lines(swords, side)) !== JSON.stringify(sheep));
      }
    }
    expect(stopped).toBeGreaterThan(5); // a standing sword is seen by all, and its line ends there
  });

  it('is the same on the two devices of a match, and the shot still ends at the animal', () => {
    const seen = (['sheep', 'deer'] as const).map((kind) => {
      duelWith(kind, WALLS);
      const [host, guest] = (['host', 'guest'] as const).map((role) => new Lockstep(role, 1, setup, () => {}));
      for (const { rules } of [host, guest]) rules.endMove('player');
      host.rules.setAim('player', Math.PI / 2, 0.02);
      guest.rules.setAim('computer', -Math.PI / 2, 0.02);
      return [host.preview(), guest.preview()];
    });
    expect(seen[1]).toEqual(seen[0]);
    const duel = duelWith('deer', WALLS);
    lines(duel, 'player', [0.02]);
    duel.fire('player');
    expect(broken(land(duel))).toEqual([[expect.any(Number), 'shot', 'player']]);
  });
});

describe('whose doing it is', () => {
  const HERD = [...Array(160).keys()].map((i) => cellOf(13 + (i % 16), 25 + Math.floor(i / 16)));

  it.each<Side>(['player', 'computer'])('the side whose shot broke the tank that throws the fire: the %s', (side) => {
    const duel = duelWith('sheep', HERD, {}, { fuel: [SPOT] });
    if (side === 'computer') until(duel, 2);
    const events = throwOnto(duel, side, [{ x: X, y: 3.01, z: Z }]);
    expect(broken(events).length).toBeGreaterThan(3);
    expect(new Set(broken(events).map(([, , by]) => by))).toEqual(new Set([side]));
  });

  it('nobody\'s when a salvo broke the tank', () => {
    const duel = duelWith('sheep', HERD, {}, { fuel: [SPOT], barrages: [guns([SPOT])] });
    const events = until(duel, 4);
    expect(ofType(events, 'fuelBroken').length).toBe(1);
    expect(new Set(broken(events).map(([, , by]) => by))).toEqual(new Set([null]));
  });

  it('is in the copy of a match while that fire is in the air, and is not taken when it cannot be', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const duel = duelWith('sheep', HERD, {}, { fuel: [SPOT] });
    throwAt(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    stepWhile(() => duel.state.fuel.length > 0, () => void duel.step(1 / 60, STILL));
    const s = copyOf(duel);
    expect(s.shots.payloads.map(({ by }) => by)).toEqual(['player', 'player', 'player', 'player']);
    expect([isTaken(s), isCopyOf(s, match, RANGE)]).toEqual([true, true]);
    for (const by of ['computer', 'nobody', null, 1]) {
      const t = structuredClone(s);
      Object.assign(t.shots.payloads[0], { by });
      expect(isTaken(t) && isCopyOf(t, match, RANGE), `${by}`).toBe(false);
    }
    const other = createDuel(duelOf(match));
    other.load(s);
    expect(land(other)).toEqual(land(duel));
  });

  it('is left out of the copy of what a tank throws only where the map can have broken that', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    for (const [declared, mayBeNobodys] of [[{}, false], [{ barrages: [guns([SPOT])] }, true], [{ tracks: [line()] }, true]] as [Declared, boolean][]) {
      const duel = duelWith('sheep', [], {}, { fuel: [SPOT], ...declared });
      const world = mapOf(match);
      const before = copyOf(duel);
      throwAt(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
      stepWhile(() => duel.state.fuel.length > 0, () => void duel.step(1 / 60, STILL));
      const s = copyOf(duel);
      expect(s.shots.payloads.map(({ by }) => by)).toEqual(Array(4).fill('player'));
      const nobodys = structuredClone(s);
      for (const payload of nobodys.shots.payloads) delete payload.by;
      for (const then of [undefined, before]) {
        expect(isTaken(s) && isCopyOf(s, match, RANGE, world, then)).toBe(true);
        expect(isTaken(nobodys) && isCopyOf(nobodys, match, RANGE, world, then), JSON.stringify(declared)).toBe(mayBeNobodys);
      }
    }
  });

  it('is one for all that a tank throws, and stays while they are in the air', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const world = () => mapOf(match);
    const duel = duelWith('sheep', [], {}, { fuel: [SPOT], barrages: [guns([SPOT])] });
    until(duel, 3); // the salvo has broken the tank
    const then = copyOf(duel);
    expect(then.shots.payloads.map(({ fuel, by }) => [fuel, by])).toEqual(Array(4).fill([SPOT, undefined]));
    duel.endMove('player');
    duel.setAim('player', AWAY, 1.2);
    duel.fire('player');
    duel.step(1 / 60, STILL);
    const now = copyOf(duel);
    expect([isTaken(now), isCopyOf(now, match, RANGE, world(), then)]).toEqual([true, true]);
    const balls = (s: Snapshot) => s.shots.payloads.filter(({ fuel }) => fuel !== undefined);
    expect(balls(now).length).toBe(4);
    const one = structuredClone(now);
    balls(one)[0].by = 'player';
    expect(isTaken(one)).toBe(false);
    const all = structuredClone(now);
    for (const ball of balls(all)) ball.by = 'player';
    expect([isTaken(all), isCopyOf(all, match, RANGE, world(), then)]).toEqual([true, false]);
  });

  it('is not said of a shot itself, which has an owner', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const duel = duelWith('sheep', []);
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, 0.5);
    duel.fire('player');
    const s = copyOf(duel);
    expect(isTaken(s) && isCopyOf(s, match, RANGE)).toBe(true);
    s.shots.payloads[0].by = 'player';
    expect(isTaken(s) && isCopyOf(s, match, RANGE)).toBe(false);
  });
});

describe('the computer and the animals with horns', () => {
  /** How many wheels its planned moves cost it, over so many herds, each around it, with a shell coming down where it stands. */
  function lost(mode: 'hard' | 'hell', kind: HazardKind | 'sheep', herds = 40) {
    let [wheels, drives] = [0, 0];
    for (let seed = 1; seed <= herds; seed++) {
      range([]);
      const { state } = createSim({ seed, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty: mode });
      const { computer, player, terrain } = state;
      const dice = mulberry32(seed);
      const cells = new Set<number>();
      while (cells.size < 110) cells.add(cellOf(Math.floor(computer.x - 9 + dice() * 18), Math.floor(computer.z - 9 + dice() * 18)));
      for (const cell of [...cells]) {
        if (Math.hypot((cell % MAP_W) + 0.5 - computer.x, Math.floor(cell / MAP_W) + 0.5 - computer.z) < 3) cells.delete(cell);
      }
      const herd = [...cells].sort((a, b) => a - b).map((cell) => ({ kind, cell }));
      if (kind === 'sheep') state.scenery = herd as typeof state.scenery;
      else state.obstacles = herd as typeof state.obstacles;
      state.salvos = [{ barrage: 'guns', cells: [cellOf(Math.floor(computer.x), Math.floor(computer.z))], lands: 5, hidden: false }];
      const plan = new Tactician(mode, state, mulberry32(3)).planDrive();
      if (!plan) continue;
      drives++;
      const v = structuredClone(computer);
      const stage = { state: { terrain, obstacles: [...state.obstacles] }, emit: (e: SimEvent) => void (wheels += Number(e.type === 'wheelHit')) };
      for (let rest = plan.distance; rest > 1e-6;) {
        const { heading } = v;
        const moved = drive(v, player, terrain, plan.x, plan.z, Math.min(1 / 60, rest / v.speed));
        if (moved > 0 || v.heading !== heading) trample(stage, v, 'vehicle', v.side, moved > 0 ? [] : touchedBy(stage.state, { ...v, heading }));
        if (moved === 0) break;
        rest -= moved;
      }
    }
    expect(drives).toBeGreaterThan(herds / 2);
    return wheels;
  }

  it.each(HORNED.flatMap((kind) => (['hard', 'hell'] as const).map((mode) => [mode, kind] as const)))('%s keeps off a %s unless every way out leads over one', (mode, kind) => {
    expect(lost(mode, kind)).toBeLessThanOrEqual(2);
  });

  interface Driver { wheelCost(input: DriveInput, distance: number): number }
  const driver = (mode: 'hard' | 'hell', state: ReturnType<typeof createSim>['state']) => new Tactician(mode, state, () => 0.5) as unknown as Driver;

  it.each(['hard', 'hell'] as const)('%s knows what a drive into one costs, and that a sheep costs nothing', (mode) => {
    const cost = (kind: SceneryKind) => {
      const { state } = createSimWith(kind, mode);
      Object.assign(state.computer, { x: X - 4, z: Z - 1.3 });
      return driver(mode, state).wheelCost({ x: 1, z: 0 }, 6);
    };
    expect([cost('merino'), cost('deer'), cost('sheep')]).toEqual([1, 1, 0]);
  });

  it.each(['hard', 'hell'] as const)('%s knows that it would only turn a wheel into one, against a wall', (mode) => {
    const cost = (kind: Obstacle['kind'] | 'sheep') => {
      const { state } = createSimWith(kind === 'sword' ? 'sheep' : kind, mode, BESIDE_WALL);
      if (kind === 'sword') state.obstacles = [{ kind, cell: BESIDE_WALL }];
      Object.assign(state.computer, AT_WALL);
      return driver(mode, state).wheelCost({ x: 0, z: -1 }, 3);
    };
    expect([cost('merino'), cost('deer'), cost('sword'), cost('sheep')]).toEqual([1, 1, 0.001, 0]);
  });

  it.each(['hard', 'hell'] as const)('%s knows that a turn costs nothing for one that it is against already', (mode) => {
    for (const kind of [...HORNED, 'sword'] as const) {
      const { state } = createSimWith('sheep', mode);
      state.obstacles = [{ kind, cell: BEHIND }];
      Object.assign(state.computer, AT_WALL);
      expect(touchedBy(state, state.computer)).toEqual([BEHIND]);
      expect(driver(mode, state).wheelCost({ x: 0, z: -1 }, 3), kind).toBe(0);
    }
  });

  it('looks only at those that a drive can come to, and finds what a look at all of them does', () => {
    const { state } = createSimWith('sheep', 'hell');
    const { computer, player, terrain } = state;
    const brain = driver('hell', state);
    const dice = mulberry32(4);
    const herd = (count: number, x0: number, width: number) => {
      const cells = new Set<number>();
      while (cells.size < count) cells.add(cellOf(Math.floor(x0 + dice() * width), Math.floor(dice() * MAP_D)));
      state.obstacles = [...cells].sort((a, b) => a - b).map((cell) => ({ kind: (['sword', 'deer', 'merino'] as const)[cell % 3], cell }));
    };
    const all = ({ x, z }: DriveInput, distance: number) => {
      const v = structuredClone(computer);
      let [cost, met] = [0, 0];
      const stage = { state: { terrain, obstacles: [...state.obstacles] }, emit: (e: SimEvent) => {
        if (e.type === 'wheelHit') cost = Math.max(cost, met);
        else met = e.type === 'swordBroken' ? 0.001 : 1;
      } };
      for (let rest = distance; rest > 1e-6;) {
        const { heading } = v;
        const moved = drive(v, player, terrain, x, z, Math.min(1 / 60, rest / v.speed));
        if (moved > 0 || v.heading !== heading) trample(stage, v, 'vehicle', v.side, moved > 0 ? [] : touchedBy(stage.state, { ...v, heading }));
        if (moved === 0) break;
        rest -= moved;
      }
      return cost;
    };
    const costs = new Set<number>();
    for (let i = 0; i < 300; i++) {
      herd(100, 0, MAP_W);
      Object.assign(computer, { x: 3 + dice() * 58, z: 3 + dice() * 34, wheelsHit: computer.wheelsHit.map(() => dice() < 0.2) });
      const yaw = dice() * 7;
      const input = { x: Math.sin(yaw), z: Math.cos(yaw) };
      const distance = 1 + dice() * 11;
      const cost = brain.wheelCost(input, distance);
      expect(cost, `${i}`).toBe(all(input, distance));
      costs.add(cost);
    }
    expect([...costs].sort()).toEqual([0, 0.001, 1]);
    herd(100, 0, 30);
    Object.assign(computer, { x: 54, z: 20 });
    drives.count = 0;
    expect(brain.wheelCost({ x: -1, z: 0 }, 12)).toBe(0);
    expect(drives.count).toBe(0); // nothing to run into, so no trial
  });

  /** The same with three sheep, or three with horns, just before the player and in the way of a flat shot. */
  function standOff(kind: 'sheep' | HazardKind, mode: 'easy' | 'hard' | 'hell', x = 44.5) {
    const sim = createSimWith('sheep', mode);
    const cells = [33, 34, 35].map((z) => cellOf(13, z));
    if (kind === 'sheep') sim.state.scenery = cells.map((cell) => ({ kind, cell }));
    else sim.state.obstacles = cells.map((cell) => ({ kind, cell }));
    Object.assign(sim.state.player, { x: 10.5, z: 34.5 });
    Object.assign(sim.state.computer, { x, z: 34.5 });
    return sim;
  }

  it('hard and hell know that one with horns stops a shot: hard aims over it, and hell takes another aim', () => {
    const aims = (mode: 'hard' | 'hell', x: number, id: VehicleId = 'howitzer') => (['sheep', ...HORNED] as const).map((kind) => {
      const { state } = standOff(kind, mode, x);
      const { player } = state;
      Object.assign(player, createVehicle('player', id, state.terrain), { x: player.x, z: player.z });
      refreshVehicle(player, state.terrain);
      return new Tactician(mode, state, () => 0.5).aim('shell');
    });
    const [flat, ...over] = aims('hard', 44.5);
    expect(flat.pitch).toBeLessThan(0.3);
    for (const { pitch } of over) expect(pitch).toBeGreaterThan(1);
    const [through, ...other] = aims('hell', 22.5, 'mortar'); // the one that a flat arc pays as much at
    expect(through.pitch).toBeLessThan(0.3);
    for (const aim of other) expect(aim).not.toEqual(through);
  });

  it('easy takes them for sheep: it aims as it would without them', () => {
    const aims = (['sheep', 'deer'] as const).map((kind) => {
      const sim = standOff(kind, 'easy');
      sim.endMove();
      sim.setAim(AWAY, 0.3);
      sim.fire();
      const events: SimEvent[] = [];
      stepWhile(() => !ofType(events, 'fired').some(({ side }) => side === 'computer'), () => {
        Object.assign(sim.state.computer, { x: 44.5, z: 34.5 });
        Object.assign(sim.state.player, { x: 10.5, z: 34.5 });
        events.push(...sim.step(1 / 60, IDLE));
      }, 'it does not fire', 4000);
      const { yaw, pitch } = sim.state.computer;
      return { yaw, pitch };
    });
    expect(aims[1]).toEqual(aims[0]);
  });

  function createSimWith(kind: SceneryKind, difficulty: 'easy' | 'hard' | 'hell', cell = SPOT) {
    range([], undefined, [], [], undefined, (b) => void b.scenery.push({ kind, cell }));
    return createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty });
  }
});

const FACTS: MatchFacts = { turnNumber: 9, hp: 1, maxHp: 5000, harmed: 0 };

describe('the award for sparing the animals', () => {
  const won: SimEvent = { type: 'over', winner: 'player' };
  const counted = (events: SimEvent[], harmed = 0, mode: 'easy' | 'hard' | 'hell' | 'pvp' = 'easy', animals = true) => (
    createTally({ vehicle: 'abrams', computerVehicle: 'abrams', mode, animals }).count(events, { ...FACTS, harmed }).add.kindToAnimals ?? 0
  );

  it.each(['easy', 'hard', 'hell', 'pvp'] as const)('counts a win, %s, on a map that has some, with none harmed by the player', (mode) => {
    expect(counted([won], 0, mode)).toBe(1);
    expect(counted([won], 0, mode, false)).toBe(0);
    expect(counted([{ type: 'over', winner: 'computer' }], 0, mode)).toBe(0);
    for (const harmed of [1, 7]) expect(counted([won], harmed, mode)).toBe(0);
  });

  it.each(NEW)('goes by the match, which counts a %s for the side that broke it and for no other', (kind) => {
    const one = SCENERY[kind].animal ? 1 : 0;
    for (const side of ['player', 'computer'] as const) {
      const other = side === 'player' ? 'computer' : 'player';
      const shot = duelWith(kind, [SPOT]);
      expect(shot.state.harmed).toEqual({ player: 0, computer: 0 });
      if (side === 'computer') until(shot, 2);
      throwOnto(shot, side, [{ x: X, y: 6, z: Z }]);
      expect([left(shot), shot.state.harmed]).toEqual([[], { [side]: one, [other]: 0 }]);
      expect([side, other].map((of) => new Perspective(shot.state, of as Side).state.harmed.player)).toEqual([one, 0]);
    }
    const shelled = duelWith(kind, [SPOT], {}, { barrages: [guns([SPOT])] });
    until(shelled, 4);
    expect([left(shelled), shelled.state.harmed]).toEqual([[], { player: 0, computer: 0 }]);
  });

  it('knows of one that breaks with the shot that ends the match', () => {
    const duel = duelWith('sheep', [cellOf(54, 23)], { playerShell: 'shell' });
    duel.state.computer.hp = 1;
    const events = throwOnto(duel, 'player', [{ x: 54.5, y: 3.01, z: 22 }]);
    expect(events.at(-1)).toEqual(won);
    expect([broken(events).length, duel.state.harmed.player]).toEqual([1, 1]);
    expect(counted(events, duel.state.harmed.player)).toBe(0);
  });
});

describe('two devices', () => {
  const field = (floor = Block.Grass) => range(
    [guns([cellOf(16, 21), cellOf(44, 21)], { rounds: [1, 2] })], undefined, [cellOf(23, 11), cellOf(16, 20), cellOf(44, 22)], [line({ rounds: [1, 2] })], floor,
    (b) => {
      b.scenery.push(...NEW.map((kind, i) => ({ kind, cell: cellOf(12 + 7 * i, 34) }))); // on the track
      b.strewn.push(...(['fence', 'sheep', 'cow', 'rabbit', 'merino', 'deer', 'bush'] as const).map((kind) => (
        { kind, count: 60, area: [2, 61, 2, 37] as [number, number, number, number] }
      )));
    },
  );

  /** Both drive about in the herd and shoot at each other. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Record<Side, Map<number, TickInput>>) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(match.seed + 77);
    const events: SimEvent[] = [];
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    let ways: Record<Side, DriveInput> = STILL;
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 8;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 25 === 0) ways = { player: { x: dice() * 2 - 1, z: dice() * 2 - 1 }, computer: { x: dice() * 2 - 1, z: dice() * 2 - 1 } };
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.02) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = (['molotov', 'shell', 'bomb1910', 'lance', 'sword'] as const)[Math.floor(dice() * 5)];
        const aim = boundAim(Math.atan2(foe.x - me.x, foe.z - me.z) + (dice() - 0.5) * 0.3, 0.05 + dice() * 0.4);
        duel.changeShell(turn, shell);
        duel.endMove(turn);
        duel.setAim(turn, ...aim);
        duel.fire(turn);
        inputs[turn].get(tick)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
      }
      each(duel, ++tick, inputs);
    }
    return events;
  }

  it('play the same match, every copy of it is taken, and one that gets it in the middle goes on alike', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 6; seed++) {
      field(seed % 2 ? Block.Grass : Block.Sand);
      const match = { ...setup, seed };
      const world = mapOf(match);
      const told: SimEvent[] = [];
      let other: Duel | null = null;
      const events = fight(match, (duel, tick, inputs) => {
        const s = duel.save();
        if (!isTaken(s) || !isCopyOf(s, match, RANGE, world)) throw new Error(`refused, seed ${seed}, tick ${tick}`);
        if (other) {
          told.push(...repeatTick(other, inputs, tick - 1));
          if (other.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        } else if (duel.state.turnNumber === 3) {
          other = createDuel(duelOf(match));
          other.load(copyOf(duel));
          expect(other.hash()).toBe(duel.hash());
        }
      });
      expect(ofType(told, 'sceneryBroken').length, `seed ${seed}`).toBeGreaterThan(0);
      expect(told).toEqual(events.slice(events.length - told.length));
      for (const e of ofType(events, 'sceneryBroken')) {
        seen.add(e.kind).add(e.cause).add('side' in e ? e.side : 'nobody');
        if (e.cause === 'vehicle') seen.add(`${e.kind} driven`);
      }
      if (ofType(events, 'wheelHit').length > 0) seen.add('wheel');
    }
    for (const what of [...NEW, 'bush', 'vehicle', 'blast', 'train', 'player', 'computer', 'nobody', 'wheel', 'sheep driven', 'merino driven']) {
      expect(seen).toContain(what);
    }
    expect(seen).not.toContain('bush driven');
  }, 120_000);

  it('are of one hash at the end, link and all, after both drove through a herd and one was repaired', () => {
    field();
    const waiting: [to: number, m: Parameters<Lockstep['receive']>[0]][] = [];
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => void waiting.push([1 - i, structuredClone(m)])));
    const run = (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        host.step(1 / 60, { x: Math.sin(i / 30), z: Math.cos(i / 30) });
        guest.step(1 / 60, { x: -Math.sin(i / 20), z: Math.cos(i / 20) });
        for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      }
    };
    const count = () => host.rules.state.scenery.length + host.rules.state.obstacles.length;
    const all = count();
    run(120);
    expect(count()).toBeLessThan(all);
    const { state } = guest.rules;
    state.obstacles = state.obstacles.slice(3); // it has gone wrong there
    state.scenery = state.scenery.slice(4);
    expect(guest.rules.hash()).not.toBe(host.rules.hash());
    run(200);
    expect(guest.repairs).toBe(1);
    host.endMove();
    run(20);
    host.setAim(AWAY, 0.3);
    host.fire();
    run(400);
    expect(host.rules.state.turnNumber).toBeGreaterThan(1);
    expect([guest.rules.hash(), guest.ticks]).toEqual([host.rules.hash(), host.ticks]);
    expect(guest.rules.state.obstacles).toEqual(host.rules.state.obstacles);
  });

  const factsOf = ({ state: { harmed } }: Lockstep): MatchFacts => ({ ...FACTS, harmed: harmed.player });

  it('have each animal that a side has harmed in the match, and take every copy of it, a second later too', () => {
    for (const seed of [1, 2]) {
      field();
      const match = { ...setup, seed };
      const world = mapOf(match);
      const harmed = { player: 0, computer: 0 };
      let told = 0;
      let then: Snapshot | undefined;
      const all: SimEvent[] = [];
      const events = fight(match, (duel, tick) => {
        if (tick % 5 === 0 && !isCopyOf(duel.save(), match, RANGE, world, then)) throw new Error(`refused, seed ${seed}, tick ${tick}`);
        if (tick % 60 === 0) then = copyOf(duel);
        Object.assign(harmed, duel.state.harmed);
        told++;
      });
      all.push(...events);
      const by = (side: Side) => ofType(all, 'sceneryBroken').filter((e) => 'side' in e && e.side === side && SCENERY[e.kind].animal).length;
      expect(harmed).toEqual({ player: by('player'), computer: by('computer') });
      expect([harmed.player > 0, harmed.computer > 0, told > 300]).toEqual([true, true, true]);
    }
  });

  /** The guest runs over a sheep between two looks at the matches, of which it has lost sight just before, or has not. */
  function overlooked(isLost: boolean) {
    const [SHEEP, FAR_ONE] = [cellOf(50, 20), cellOf(20, 34)];
    range([], undefined, [], [], undefined, (b) => void b.scenery.push(...[SHEEP, FAR_ONE].map((cell) => ({ kind: 'sheep' as const, cell }))));
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const waiting: [to: number, m: Parameters<Lockstep['receive']>[0]][] = [];
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, match, (m) => void waiting.push([1 - i, structuredClone(m)])));
    const refused: boolean[] = [];
    const run = (ticks: number, drive = IDLE) => {
      for (let i = 0; i < ticks; i++) {
        host.step(1 / 60, IDLE);
        guest.step(1 / 60, drive);
        for (const [to, m] of waiting.splice(0)) {
          if (m.t === 'snap') {
            for (const harmed of [{ player: 0, computer: 0 }, { player: 1, computer: 0 }, { player: 0, computer: 2 }]) {
              refused.push(!guest.receive({ ...m, s: { ...structuredClone(m.s), state: { ...structuredClone(m.s.state), harmed } } }));
            }
          }
          if (![host, guest][to].receive(m)) throw new Error('refused');
        }
      }
    };
    host.endMove();
    run(20);
    host.setAim(AWAY, 0.3);
    host.fire();
    stepWhile(() => guest.state.turn !== 'player' || guest.ticks % 60 !== 5, () => run(1));
    if (isLost) guest.rules.state.scenery = guest.rules.state.scenery.filter(({ cell }) => cell !== SHEEP);
    run(30, { x: -1, z: 0 });
    run(12);
    const before = [host, guest].map(({ rules: { state } }) => [state.scenery.map(({ cell }) => cell), state.harmed.computer]);
    run(120);
    return { host, guest, refused, before, left: [FAR_ONE] };
  }

  it('find out that one of them has missed an animal that its vehicle ran over, although nothing else tells them apart', () => {
    const plain = overlooked(false);
    const { host, guest, refused, before, left: rest } = overlooked(true);
    expect(before).toEqual([[rest, 1], [rest, 0]]);
    expect([plain.guest.repairs, host.mismatches, guest.repairs]).toEqual([0, 1, 1]);
    expect(refused).toEqual([true, true, true]); // copies with fewer, of the other side, or with more than there were
    expect([host, guest].map(({ rules }) => [rules.hash(), rules.state.harmed])).toEqual(Array(2).fill([plain.host.rules.hash(), { player: 0, computer: 1 }]));
    expect([host.state.harmed, guest.state.harmed]).toEqual([{ player: 0, computer: 1 }, { player: 1, computer: 0 }]);
    const award = (sim: Lockstep) => createTally({ vehicle: 'howitzer', computerVehicle: 'howitzer', mode: 'pvp', animals: true })
      .count([{ type: 'over', winner: 'player' }], factsOf(sim)).add.kindToAnimals ?? 0;
    expect([award(host), award(guest)]).toEqual([1, 0]);
  });

  it('take no copy in which a side has harmed fewer animals than before, or more than are gone', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const duel = duelWith('sheep', [SPOT, SPOT + 5]);
    const world = mapOf(match);
    const first = copyOf(duel);
    throwOnto(duel, 'player', [{ x: X, y: 6, z: Z }]);
    const then = copyOf(duel);
    until(duel, 2);
    const now = copyOf(duel);
    expect(now.state.harmed).toEqual({ player: 1, computer: 0 });
    const fits = (s: Snapshot, harmed: unknown, from?: Snapshot) => {
      const forged = structuredClone(s);
      Object.assign(forged.state, { harmed });
      return isTaken(forged) && isCopyOf(forged, match, RANGE, world, from);
    };
    for (const from of [undefined, first, then]) expect(fits(now, now.state.harmed, from)).toBe(true);
    expect(fits(now, { player: 0, computer: 0 }, then)).toBe(false);
    expect(fits(now, { player: 2, computer: 0 })).toBe(false);
    expect(fits(now, { player: 1, computer: 1 }, then)).toBe(false);
    expect(fits(now, { player: 0, computer: 0 })).toBe(false); // nothing else on this map can have broken it
    for (const harmed of [undefined, null, 1, {}, { player: 1 }, { player: -1, computer: 0 }, { player: 0.5, computer: 0 }, { player: 1, computer: 0, map: 0 }]) {
      expect(fits(now, harmed), JSON.stringify(harmed)).toBe(false);
    }
    // While a side drives, the other one harms none.
    const driving = duelWith('sheep', [SPOT, SPOT + 5]);
    const start = copyOf(driving);
    Object.assign(driving.state.player, { x: X - 1.4, z: Z });
    driving.step(1 / 60, { ...STILL, player: { x: 1, z: 0 } });
    const moved = copyOf(driving);
    expect(moved.state.harmed).toEqual({ player: 1, computer: 0 });
    expect([fits(moved, moved.state.harmed, start), fits(moved, { player: 0, computer: 1 }, start)]).toEqual([true, false]);
    expect(fits(moved, { player: 0, computer: 0 }, start)).toBe(false);
  });

  it('take one in which an animal is gone by nobody only where the map can have broken it, by what it sends or by a bridge that falls', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' } };
    const shells = { playerShell: 'shell', pvp: { computerShell: 'shell' } } as const;
    for (const [declared, mayBeNobodys] of [[{}, false], [{ barrages: [guns([cellOf(30, 34)])] }, true], [{ tracks: [line()] }, true]] as [Declared, boolean][]) {
      const duel = duelWith('sheep', [SPOT], shells, declared);
      const world = mapOf(match);
      const start = copyOf(duel);
      Object.assign(duel.state.player, { x: X - 1.4, z: Z });
      duel.step(1 / 60, { ...STILL, player: { x: 1, z: 0 } });
      const moved = copyOf(duel);
      expect(moved.state.harmed).toEqual({ player: 1, computer: 0 });
      moved.state.harmed.player = 0;
      expect(isTaken(moved) && isCopyOf(moved, match, RANGE, world, start), JSON.stringify(declared)).toBe(mayBeNobodys);
    }

    // Who comes ashore from a bridge that has fallen runs over what is there by nobody's doing.
    range([], undefined, [], [], undefined, (b) => {
      strip({ deep: false, points: 1 })(b);
      for (let z = 5; z <= 15; z++) for (const x of [40, 41, 42, 49, 50, 51]) b.scenery.push({ kind: 'sheep', cell: cellOf(x, z) });
    });
    const duel = createDuel(duelOf(match));
    const world = mapOf(match);
    const start = copyOf(duel);
    Object.assign(duel.state.computer, ON_SPAN);
    const events = throwOnto(duel, 'player', [{ x: ON_SPAN.x, y: 3.5, z: ON_SPAN.z - 2.2 }]);
    expect(ofType(events, 'ashore').length).toBe(1);
    expect(broken(events).map(([, , by]) => by)).toContain(null);
    const now = copyOf(duel);
    expect([isTaken(now), isCopyOf(now, match, RANGE, world, start)]).toEqual([true, true]);
  });

  /**
   * A guest that goes wrong twice: it misses the sheep that its own vehicle runs over, and the animals at the foot of the bank
   * that a salvo lets the host's vehicle down onto. Each has the events of its match by their ticks, and its ledger.
   */
  function sideBySide(goesWrong: boolean) {
    const [SHEEP, HERD] = [[cellOf(14, 19), cellOf(50, 19), cellOf(44, 34)], [...Array(7).keys()].map((i) => cellOf(18 + i, 17))];
    range([guns([19, 20, 21].map((x) => cellOf(x, 21)))], { first: { x: 10, z: 19, height: 6 }, second: { x: 54, z: 19, height: 6 } }, [], [], undefined, (b) => {
      b.land(0, MAP_W - 1, 18, MAP_D - 1, 6, Block.Dirt);
      b.land(28, 36, 17, 17, 5, Block.Dirt); // a way down
      b.land(28, 36, 16, 16, 4, Block.Dirt);
      b.scenery.push(...SHEEP.map((cell) => ({ kind: 'sheep' as const, cell })), ...HERD.map((cell) => ({ kind: 'merino' as const, cell })));
    });
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    const waiting: [to: number, m: Parameters<Lockstep['receive']>[0]][] = [];
    const seats = (['host', 'guest'] as const).map((role, i) => {
      const sim = new Lockstep(role, 1, match, (m) => void waiting.push([1 - i, structuredClone(m)]));
      const tally = createTally({ vehicle: 'howitzer', computerVehicle: 'howitzer', mode: 'pvp', animals: true });
      const ledger = createLedger(tally, KEEP);
      const log = new Map<number, SimEvent[]>();
      sim.onEvents = (tick, events) => {
        if (log.has(tick)) throw new Error(`tick ${tick} is told twice`);
        log.set(tick, events);
        ledger.count(tick, events, factsOf(sim));
      };
      sim.onRewind = (tick) => {
        for (const key of [...log.keys()]) if (key >= tick) log.delete(key);
        ledger.rewind(tick);
      };
      return { sim, tally, ledger, log };
    });
    const [host, guest] = seats.map(({ sim }) => sim);
    let [starts, wrong] = [Infinity, 0];
    const play = (sim: Lockstep, i: number, to: number): DriveInput => {
      const { state } = sim;
      if (state.turn !== 'player') return IDLE;
      if (state.phase === 'aim') {
        sim.setAim(AWAY, 0.3);
        sim.fire();
      } else if (state.phase === 'move') {
        const left = to - state.player.x;
        if (state.turnNumber > 2 || Math.abs(left) < 0.2) sim.endMove();
        else if (i >= starts || sim === host) return { x: Math.sign(left), z: 0 };
      }
      return IDLE;
    };
    for (let i = 0; i < 1500; i++) {
      const { state } = guest.rules;
      if (state.turnNumber === 2 && state.phase === 'move' && starts === Infinity && i % 60 === 5) {
        starts = i;
        if (goesWrong) state.scenery = [];
        wrong = 1;
      } else if (wrong === 1 && state.turnNumber === 2 && state.phase === 'flight' && state.projectiles.length === 0) {
        if (goesWrong) state.obstacles = [];
        wrong = 2;
      }
      const inputs = [play(host, i, 20.5), play(guest, i, 46)];
      [host, guest].forEach((sim, k) => void sim.step(1 / 60, inputs[k]));
      for (const [to, m] of waiting.splice(0)) if (![host, guest][to].receive(m)) throw new Error('refused');
    }
    expect(wrong).toBe(2);
    return seats.map(({ sim, tally, ledger, log }) => ({
      sim, log: [...log].sort(([a], [b]) => a - b), total: ledger.total,
      won: tally.count([{ type: 'over', winner: 'player' }], factsOf(sim)).add,
    }));
  }

  it('have the same match and the same awards at the end, whatever of it one has missed before it was repaired', () => {
    const [[host, guest], [plainHost, plainGuest]] = [sideBySide(true), sideBySide(false)];
    expect([guest.sim.repairs, plainGuest.sim.repairs, host.sim.repairs]).toEqual([2, 0, 0]);
    const ends = [host, guest, plainHost, plainGuest].map(({ sim }) => [sim.ticks, sim.rules.hash()]);
    expect(ends).toEqual(Array(4).fill([1500, ends[0][1]]));
    // What there was to miss: a sheep that each ran over, and an animal that took a wheel of the vehicle that came down on it.
    const events = host.log.flatMap(([, of]) => of);
    expect(broken(events).filter(([, cause]) => cause === 'vehicle').map(([, , by]) => by)).toEqual(['player', 'computer']);
    expect(ofType(events, 'wheelHit').map(({ side }) => side)).toContain('player');
    expect(broken(events)).toContainEqual([expect.any(Number), 'crater', null]);
    expect(host.log).toEqual(plainHost.log);
    expect(guest.log).toEqual(plainGuest.log);
    expect(guest.log.length).toBe(1500);
    expect([guest.total, guest.won]).toEqual([plainGuest.total, plainGuest.won]);
    expect(guest.won).not.toHaveProperty('kindToAnimals');
    expect([host.total, host.won]).toEqual([plainHost.total, plainHost.won]);
  });

  it('take no copy in which one that is known to be gone is back', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'howitzer', shell: 'lance' }, computer: { vehicle: 'howitzer', shell: 'lance' } };
    for (const kind of HORNED) {
      const duel = duelWith(kind, [SPOT, SPOT + 5]);
      const world = mapOf(match);
      const before = copyOf(duel);
      expect(broken(throwOnto(duel, 'player', [{ x: X, y: 6, z: Z }]))).toEqual([[SPOT, 'shot', 'player']]);
      const then = copyOf(duel);
      duel.step(1 / 60, STILL);
      const now = copyOf(duel);
      expect(now.state.obstacles).toEqual([{ kind, cell: SPOT + 5 }]);
      expect(isTaken(now) && isCopyOf(now, match, RANGE, world, then)).toBe(true);
      now.state.obstacles.unshift({ kind, cell: SPOT });
      now.state.harmed.player = 0;
      expect([isTaken(now), isCopyOf(now, match, RANGE, world, before)]).toEqual([true, true]); // it was there once
      expect(isCopyOf(now, match, RANGE, world, then)).toBe(false);
    }
  });

  it('take no copy after any step with a hazard exchanged or made up', () => {
    const tampers: Record<string, (s: Snapshot, dice: () => number) => void> = {
      'another kind': ({ state }) => void state.obstacles.filter(({ kind }) => kind !== 'sword').slice(0, 1).forEach((one) => (one.kind = one.kind === 'deer' ? 'merino' : 'deer')),
      'a sword of it': ({ state }) => void state.obstacles.filter(({ kind }) => kind !== 'sword').slice(0, 1).forEach((one) => (one.kind = 'sword')),
      'a new one': ({ state }, dice) => {
        const cell = Math.floor(dice() * MAP_W * MAP_D);
        if (state.obstacles.some((of) => of.cell === cell)) return;
        state.obstacles = [...state.obstacles, { kind: 'deer' as const, cell }].sort((a, b) => a.cell - b.cell);
      },
    };
    const done: Record<string, number> = {};
    field();
    const world = mapOf(setup);
    const luck = mulberry32(5);
    fight(setup, (duel, tick) => {
      const s = duel.save();
      if (luck() > 0.02) return;
      const honest = JSON.stringify(s);
      for (const [name, tamper] of Object.entries(tampers)) {
        const t = JSON.parse(honest) as Snapshot;
        tamper(t, luck);
        if (JSON.stringify(t) === honest) continue;
        const { cell } = t.state.obstacles.find((one, i) => JSON.stringify(one) !== JSON.stringify(s.state.obstacles[i])) ?? { cell: -1 };
        if (name === 'a new one' && world.scenery?.some((of) => of.cell === cell && of.kind === 'deer')) continue;
        if (isTaken(t) && isCopyOf(t, setup, RANGE, world, s)) throw new Error(`taken with ${name}, tick ${tick}`);
        done[name] = (done[name] ?? 0) + 1;
      }
    });
    for (const name of Object.keys(tampers)) expect(done[name], name).toBeGreaterThan(5);
  });
});
