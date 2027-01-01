// Deep water: who comes to be over it drowns, and nobody drives into it. It is met when the bridge over it falls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { MatchConfig, Side, SimEvent, VehicleState } from '../src/contract';
import { createDuel, type Duel } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { mulberry32 } from '../src/sim/rng';
import { isDrowned, isOnWater } from '../src/sim/span';
import { Builder } from '../src/sim/maps/builder';
import { cellAt, generateMap, type Starts } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';
import { cellOf, FIRM_ROWS, guns, line, ON_FIRM, ON_SPAN, RANGE, range, SPAN_ROWS, STRIP, strip } from './range';

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing

afterEach(() => void vi.restoreAllMocks());

interface Field { more?: (b: Builder) => void; config?: Partial<MatchConfig>; tracks?: Track[]; barrages?: Barrage[]; floor?: Block }

function field({ more = strip({ points: 1 }), config, tracks, barrages = [], floor }: Field = {}): Duel {
  range(barrages, undefined, [], tracks, floor, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}

const put = (v: VehicleState, { x, z }: { x: number; z: number }) => void Object.assign(v, { x, z });
/** On the first span, but farther from its middle than a blast there reaches. */
const EDGE = { x: 43.7, z: ON_SPAN.z };
const over = ({ x, z }: { x: number; z: number }) => ({ x, y: 3.6, z });

/** Plays on, both sides shooting at nothing, until this turn has begun or the match is over. */
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  stepWhile(() => state.turnNumber < turn && state.phase !== 'over', () => {
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, AWAY, 0.3);
      duel.fire(state.turn);
    }
    events.push(...duel.step(1 / 60, STILL));
  }, 'no such turn', 60_000);
  return events;
}

describe('a vehicle over deep water', () => {
  it('drowns as the span under it falls, whatever it has left and unhurt by the shot', () => {
    const duel = field();
    const { state } = duel;
    put(state.computer, EDGE);
    const { maxHp } = state.computer;
    const events = throwOnto(duel, 'player', [over({ x: 48.5, z: ON_SPAN.z })]);
    expect(ofType(events, 'damage')).toEqual([
      { type: 'damage', side: 'computer', amount: maxHp, cause: 'drowned', part: null, crit: false, halved: false, hpAfter: 0, by: 'player' },
    ]);
    expect([state.phase, state.winner, state.computer.hp, state.computer.y]).toEqual(['over', 'player', 0, 2]);
    expect(isDrowned(state, state.computer)).toBe(true);
    expect(isDrowned(state, state.player)).toBe(false);
    expect(events.filter((e) => ['burn', 'procEffect', 'transform', 'ashore'].includes(e.type))).toEqual([]);
  });

  it('drowns by its own shot as by that of the other one, which then has won', () => {
    const duel = field();
    put(duel.state.player, EDGE);
    throwOnto(duel, 'player', [over({ x: 48.5, z: ON_SPAN.z })]);
    expect([duel.state.winner, duel.state.player.hp]).toEqual(['computer', 0]);
  });

  it('drowns when a salvo of the map drops it', () => {
    const duel = field({ barrages: [guns([cellOf(48, 10)])] });
    put(duel.state.computer, EDGE);
    const events = until(duel, 9);
    expect(ofType(events, 'salvoLanded').length).toBeGreaterThan(0);
    expect(ofType(events, 'damage').map(({ cause, side }) => [cause, side])).toEqual([['drowned', 'computer']]);
    expect(duel.state.winner).toBe('player');
  });

  it('is gone with its bike when it is a Kamikaze Tank', () => {
    const duel = field({ config: { computerVehicle: 'runner' } });
    put(duel.state.computer, EDGE);
    const events = throwOnto(duel, 'player', [over({ x: 48.5, z: ON_SPAN.z })]);
    expect(ofType(events, 'transform')).toEqual([]);
    expect([duel.state.computer.id, duel.state.computer.hp, duel.state.winner]).toEqual(['runner', 0, 'player']);
  });

  it('and so is the bike that the same shot has made of it', () => {
    const duel = field({ config: { computerVehicle: 'runner' } });
    put(duel.state.computer, EDGE);
    duel.state.computer.hp = 100;
    const events = throwOnto(duel, 'player', [over({ x: 45.5, z: ON_SPAN.z })]);
    expect(events.map(({ type }) => type).filter((type) => ['transform', 'spanFell', 'over'].includes(type))).toEqual(['transform', 'spanFell', 'over']);
    expect([duel.state.computer.id, duel.state.computer.hp]).toEqual(['runnerBike', 0]);
  });

  it('cannot have driven there: the edge of it stops a vehicle as any water does', () => {
    for (const deep of [true, false]) {
      const duel = field({ more: strip({ deep }) });
      const { state } = duel;
      for (const [from, way] of [[{ x: 40.5, z: 17.5 }, { x: 1, z: 0 }], [ON_FIRM, { x: 0, z: 1 }], [ON_SPAN, { x: 0.3, z: -1 }]] as const) {
        put(state.player, from);
        state.player.energy = 100;
        for (let i = 0; i < 240; i++) duel.step(1 / 60, { player: way, computer: IDLE });
        expect([isOnWater(state, state.player), state.player.hp > 0], `${deep} ${from.x} ${from.z}`).toEqual([false, true]);
        expect(state.player.x !== from.x || state.player.z !== from.z).toBe(true);
      }
      vi.restoreAllMocks();
    }
  });

  it('nor when it dodges: it stays on the deck to its very edge', () => {
    const duel = field({ config: { playerShell: 'lance' } });
    const { state } = duel;
    put(state.computer, ON_FIRM);
    duel.endMove('player');
    duel.setAim('player', AWAY, 1.2);
    duel.fire('player');
    stepWhile(() => state.projectiles.length > 0, () => void duel.step(1 / 60, { player: IDLE, computer: { x: 0, z: 1 } }));
    expect(state.computer.z).toBeGreaterThan(ON_FIRM.z);
    expect([isOnWater(state, state.computer), state.phase]).toEqual([false, 'flight']);
  });
});

describe('a vehicle that a train pushes', () => {
  const z = 34.5;
  /** Ground but for these columns of the track, which are deep water. */
  const pools = (...columns: [number, number][]) => (b: Builder) => columns.forEach(([x0, x1]) => b.deepWater(x0, x1, 33, 35));
  function crossed(more: (b: Builder) => void, x: number) {
    const duel = field({ more, tracks: [line()], config: { playerShell: 'lance', pvp: { computerShell: 'lance' } } });
    until(duel, 4);
    duel.state.trains[0].direction = 1;
    put(duel.state.player, { x, z });
    const events = until(duel, 5);
    return { duel, events, player: duel.state.player };
  }

  it('comes to stand before the water, not in it nor beyond', () => {
    const { player, events } = crossed(pools([24, 27]), 14.5);
    expect(ofType(events, 'pushed').length).toBe(1);
    expect(player.x).toBe(17.5);
  });

  it('stays where it is when nothing before the water is far enough, and does not drown', () => {
    for (const x of [20.5, 22.5]) { // 3 blocks on from 20.5 its hull would reach the water, but not its middle
      const { duel, player, events } = crossed(pools([24, 27]), x);
      expect([player.x, player.pushed, ofType(events, 'pushed')]).toEqual([x, false, []]);
      expect(ofType(events, 'damage').map(({ cause }) => cause)).toEqual(['train']);
      expect(duel.state.phase).toBe('move');
      vi.restoreAllMocks();
    }
  });

  it('is not set beyond water that is nearer than the least push', () => {
    const { player } = crossed((b) => b.land(17, 17, 33, 35, 2, Block.Water), 15.4);
    expect(player.x).toBe(15.4);
  });
});

describe('what a map declares', () => {
  const made = (more: (b: Builder) => void, starts?: Starts) => {
    range([], starts, [], [], Block.Grass, more);
    return generateMap(RANGE, mulberry32(3));
  };

  it('is there to the cell, on the map and in the match, and nowhere on a map without it', () => {
    const world = made(strip());
    const cells = (rows: readonly [number, number]) => {
      const all: number[] = [];
      for (let z = rows[0]; z <= rows[1]; z++) for (let x = STRIP.x0; x <= STRIP.x1; x++) all.push(cellOf(x, z));
      return all;
    };
    expect(world.spans?.map(({ cells: of }) => of)).toEqual([cells(SPAN_ROWS), cells(FIRM_ROWS)]);
    expect(world.spans?.map(({ points, lost, unbreakable }) => [points, lost, unbreakable])).toEqual([[3, 0, undefined], [3, 0, true]]);
    expect(world.deep).toEqual(cells([0, MAP_D - 1]));
    vi.restoreAllMocks();
    const plain = createDuel({ seed: 1, map: 'farm', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    expect(Object.keys(plain.state).filter((key) => ['spans', 'deep'].includes(key))).toEqual([]);
  });

  it('ground laid over deep water is ground, and shallow water is not deep', () => {
    const { deep } = made((b) => {
      b.deepWater(20, 25, 4, 6);
      b.land(20, 22, 4, 6, 3, Block.Sand);
      b.land(26, 27, 4, 6, 2, Block.Water);
    });
    expect(deep).toEqual([4, 5, 6].flatMap((z) => [23, 24, 25].map((x) => cellOf(x, z))));
  });

  it('is a mistake when a start is in deep water, or so near that its ground would be levelled up to it', () => {
    const starts = { first: { x: 10.5, z: 20.5 }, second: { x: 50.5, z: 20.5 } };
    expect(() => made((b) => b.deepWater(8, 12, 18, 22), starts)).toThrow(/start/);
    expect(() => made((b) => b.deepWater(15, 15, 20, 20), starts)).toThrow(/start/);
    expect(() => made((b) => b.deepWater(16, 16, 20, 20), starts)).not.toThrow();
    expect(() => made((b) => b.land(15, 15, 20, 20, 2, Block.Water), starts)).not.toThrow(); // shallow: as ever
    const bridged = (b: Builder) => {
      b.land(14, 16, 0, MAP_D - 1, 2, Block.Water);
      b.span(14, 16, 18, 22, { kind: Block.Wood });
    };
    expect(() => made(bridged, starts)).toThrow(/start/);
  });

  it('is a mistake when a span is not over water, not above it, twice in a place, or of no or too many points', () => {
    const wet = (b: Builder) => b.deepWater(20, 25, 4, 9);
    const wrong: ((b: Builder) => void)[] = [
      (b) => b.span(19, 25, 4, 6, { kind: Block.Stone }),
      (b) => b.span(20, 25, 4, 6, { kind: Block.Stone, height: 2 }),
      (b) => (b.span(20, 25, 4, 6, { kind: Block.Stone }), b.span(20, 25, 6, 8, { kind: Block.Stone })),
      (b) => b.span(20, 25, 4, 6, { kind: Block.Stone, points: 0 }),
      (b) => b.span(20, 25, 4, 6, { kind: Block.Stone, points: 10 }),
      (b) => (b.span(20, 25, 4, 6, { kind: Block.Stone }), b.deepWater(20, 20, 4, 4)),
      (b) => (b.span(20, 25, 4, 6, { kind: Block.Stone }), b.fill(24, 27, 4, 4, 8, Block.Brick)),
    ];
    for (const [i, more] of wrong.entries()) expect(() => made((b) => (wet(b), more(b))), `${i}`).toThrow(/span/);
    // The whole deck again, with water laid between: each of the two is all right by itself.
    const twice = (b: Builder) => (wet(b), b.span(20, 25, 4, 6, { kind: Block.Stone, points: 1 }), wet(b), b.span(20, 25, 4, 6, { kind: Block.Stone }));
    expect(() => made(twice)).toThrow('two spans over one cell');
    expect(() => made((b) => (wet(b), b.span(20, 25, 4, 6, { kind: Block.Stone, points: 6 }), b.land(20, 25, 5, 5, 3, Block.Rail)))).not.toThrow();
  });

  it('no scattered cover stands on a span', () => {
    range([], undefined, [], [], Block.Grass, (b) => {
      b.land(20, 40, 0, MAP_D - 1, 2, Block.Water);
      b.span(20, 40, 0, MAP_D - 1, { kind: Block.Stone });
    });
    for (let seed = 1; seed <= 20; seed++) {
      const { cover, spans } = generateMap(RANGE, mulberry32(seed));
      expect(cover.flatMap(({ cells }) => cells).filter((cell) => spans![0].cells.includes(cell))).toEqual([]);
    }
  });
});

const sides: Side[] = ['player', 'computer'];
describe('a vehicle over shallow water', () => {
  it.each(sides)('comes ashore on the nearest free place, unhurt: the %s', (side) => {
    const duel = field({ more: strip({ deep: false, points: 1 }) });
    const { state } = duel;
    put(state[side], { x: 44.2, z: 10.2 });
    const events = throwOnto(duel, 'player', [over({ x: 48.5, z: 10.5 })]);
    const v = state[side];
    expect(ofType(events, 'damage')).toEqual([]);
    expect(ofType(events, 'ashore')).toEqual([{ type: 'ashore', side, from: { x: 44.2, y: 2, z: 10.2 }, to: { x: v.x, y: 3, z: v.z } }]);
    expect([v.x, v.z, state.terrain.kind[cellAt(v.x, v.z)]]).toEqual([41.5, 10.5, Block.Wood]);
    expect(state.phase).toBe('flight');
  });

  it('not where another one stands, a sword, or a fire', () => {
    const duel = field({ more: strip({ deep: false, points: 1 }), floor: Block.Grass });
    const { state } = duel;
    put(state.computer, { x: 44.2, z: 10.2 });
    put(state.player, { x: 41.2, z: 12.5 });
    state.burning = [{ cell: cellOf(41, 9), until: 4 }];
    state.obstacles = [{ kind: 'sword', cell: cellOf(41, 7) }];
    throwOnto(duel, 'player', [over({ x: 48.5, z: 10.5 })]);
    const { x, z } = state.computer;
    expect(Math.hypot(x - state.player.x, z - state.player.z)).toBeGreaterThan(2);
    expect(state.burning.some(({ cell }) => cell === cellAt(x, z))).toBe(false);
    expect(isOnWater(state, state.computer)).toBe(false);
  });

  it('drowns only when there is no place for it on the whole map', () => {
    const duel = field({ more: strip({ deep: false, points: 1 }) });
    const { state } = duel;
    put(state.computer, { x: 44.2, z: 10.2 });
    for (let cell = 0; cell < MAP_W * MAP_D; cell++) if (state.terrain.kind[cell] === Block.Wood && cell % MAP_W > 12) state.terrain.height[cell] = 3 + (cell % 2) * 9;
    for (let cell = 0; cell < MAP_W * MAP_D; cell++) if (cell % MAP_W <= 12) state.terrain.kind[cell] = Block.Water;
    const [, firm] = state.spans!;
    for (const cell of firm.cells) state.terrain.kind[cell] = Block.Water;
    const events = throwOnto(duel, 'player', [over({ x: 48.5, z: 10.5 })]);
    expect(ofType(events, 'damage').map(({ cause }) => cause)).toEqual(['drowned']);
  });
});
