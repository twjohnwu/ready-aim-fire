// Decks: slabs on which vehicles stand and drive, over a ground on which others do. What gets onto one and what keeps off its edges,
// what a shot does to either level, and how one falls, with what is on it, onto what is under it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { Fall, MatchConfig, ShellId, Side, SimEvent, Terrain, Vec3, VehicleId, VehicleState } from '../src/contract';
import { createDuel, createSim, SHELLS, VEHICLES, type Duel } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import { FALL_DAMAGE } from '../src/sim/deck';
import { fuelUnderTree } from '../src/sim/fuel';
import { footingOf, WIDTHS } from '../src/sim/footing';
import type { Builder } from '../src/sim/maps/builder';
import { type Forecast, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { passingOf } from '../src/sim/slabplan';
import { Tactician } from '../src/sim/tactics';
import { generateMap, LARGE_CRATER_RADIUS, MAP_IDS, type Starts } from '../src/sim/terrain';
import { drive, refreshVehicle, setDown } from '../src/sim/vehicle';
import { flyFirst, IDLE, msLimit, ofType, throwAt, throwOnto, type Spot } from './helpers';
import {
  CAR, cellOf, cellsOfDeck, DECK, DECKS, decks, HILL_STARTS, ON_DECK, ON_HILL, ON_PIECE, overWater, PIECES, pieces, RANGE, range, SHORT, shortDeck, STRIP, traffic, TRUCK, WATER_STARTS,
} from './range';

afterEach(() => void vi.restoreAllMocks());

const ALL = Object.keys(VEHICLES) as VehicleId[];
const STILL = { player: IDLE, computer: IDLE };
const EAST = Math.PI / 2;
const FAR = { x: 50.5, z: 8.5 };
const ON = { ...ON_DECK[0], y: DECK.top + 0.6 };
const FLOOR = { ...ON_DECK[0], y: 3.6 };

function field(more: (b: Builder) => void = decks(), config: Partial<MatchConfig> = {}, fuel: number[] = [], floor = Block.Wood, starts?: Starts): Duel {
  range([], starts, fuel, [], floor, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}

/** The place of a deck in the list of the buildings: they come after the house, and what stands on them after both. */
const placeOf = (i: 0 | 1) => 1 + i;
const down = (v: VehicleState, { x, z }: { x: number; z: number }, terrain: Terrain) => {
  delete v.deck;
  Object.assign(v, { x, z, y: 3 });
  refreshVehicle(v, terrain);
};
const up = (v: VehicleState, i: 0 | 1, terrain: Terrain, spot: { x: number; z: number } = ON_DECK[i]) => {
  Object.assign(v, spot, { deck: placeOf(i), y: DECK.top });
  refreshVehicle(v, terrain);
};
const go = (v: VehicleState, other: VehicleState, terrain: Terrain, dx: number, dz: number, seconds = 5) => {
  for (let i = 0; i < seconds * 60; i++) {
    v.energy = 100;
    drive(v, other, terrain, dx, dz, 1 / 60);
  }
};
const harm = (events: SimEvent[]) => ofType(events, 'damage').map((e) => [e.side, e.cause, e.amount]);
const lostOf = (duel: Duel) => duel.save().lost.slice(1);
/** Three shells on the first deck, or whichever is at this place; the events of the last one. */
function fell(duel: Duel, spot: Spot = ON): SimEvent[] {
  throwOnto(duel, 'player', [spot]);
  throwOnto(duel, 'computer', [spot]);
  return throwOnto(duel, 'player', [spot]);
}
/** Two of its points, by the table alone. */
function weaken(duel: Duel, place = placeOf(0)): void {
  const copy = structuredClone(duel.save());
  copy.lost[place] = 2;
  duel.load(copy);
}

describe('a deck over a bridge that can go', () => {
  const made = (...how: Parameters<typeof overWater>) => () => {
    range([], WATER_STARTS, [], [], Block.Wood, overWater(...how));
    try {
      return generateMap(RANGE, mulberry32(1));
    } finally {
      vi.restoreAllMocks();
    }
  };

  it('has no way off by that: the map is refused with one that any shot sinks or that opens for boats, and is not with a way over the ground', () => {
    for (const by of ['span', 'drawbridge'] as const) {
      expect(made(by), by).toThrow(/leave no way o/);
      const { buildings } = made(by, true)();
      const { leads } = buildings.find(({ slabs }) => slabs?.[0].deck)!;
      expect(new Set(leads!.ground.map((cell) => cell % MAP_W)).has(25), by).toBe(true);
    }
    expect(made('unbreakable')).not.toThrow();
  });

  it('is asked of the halves of a drawbridge even when no shot can break them', () => {
    const { spans } = made('drawbridge', true)();
    expect([passingOf({ spans }), passingOf({ spans }, [1])]).toEqual([[], spans![1].cells]);
  });
});

describe('the decks of a map', () => {
  it('are buildings of their own, and what stands on one is another, which names it', () => {
    field(decks({}, traffic));
    const { buildings, terrain } = generateMap(RANGE, mulberry32(1));
    expect(buildings.slice(1).map(({ on, points, cells, slabs }) => [on, points, cells.length, slabs!.map((slab) => [slab.deck, slab.rides, slab.bottom, slab.top])])).toEqual([
      [undefined, 3, 0, [[true, undefined, 7, 8]]], [undefined, 3, 0, [[true, undefined, 7, 8]]],
      [placeOf(1), 3, 0, [[undefined, true, 8, CAR.top]]], [placeOf(1), 3, 0, [[undefined, true, 8, TRUCK.top]]],
    ]);
    const { decks: levels, bottom, top } = terrain.roof!;
    for (const cell of [...CAR.cells, ...TRUCK.cells]) expect([levels!.top[cell], levels!.of[cell], bottom[cell]]).toEqual([8, placeOf(1), 7]);
    expect([top[CAR.cells[0]], top[TRUCK.cells[0]]]).toEqual([CAR.top, TRUCK.top]);
  });

  it('are on Highway alone: two bridges of three pieces of 3 points each, at the height of its hills', () => {
    expect(MAP_IDS.filter((map) => generateMap(map, mulberry32(3)).terrain.roof?.decks)).toEqual(['highway']);
    const { buildings } = generateMap('highway', mulberry32(3));
    const spans = buildings.filter(({ slabs }) => slabs?.[0].deck).map(({ points, slabs: [{ cells, top }] = [] }) => {
      const xs = cells.map((cell) => cell % MAP_W);
      const zs = cells.map((cell) => Math.floor(cell / MAP_W));
      return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs), cells.length, top, points];
    });
    expect(spans).toEqual([[9, 15], [24, 30]].flatMap(([z0, z1]) => [[8, 23], [24, 39], [40, 55]].map(([x0, x1]) => [x0, x1, z0, z1, 112, 8, 3])));
  });

  it.each<[string, (b: Builder) => void]>([
    ['a slab near a start', (b) => b.slab(6, 14, 18, 22, { kind: Block.Road, deck: true })],
    ['leave no way onto it', (b) => b.slab(20, 24, 4, 8, { kind: Block.Road, deck: true })],
    ['a slab over water', (b) => (b.deepWater(22, 23, 24, 28), decks()(b))],
    ['a slab over another one', decks({}, (b) => b.slab(24, 26, 26, 30, { kind: Block.Road, deck: true }))],
    ['stands only partly on its deck', decks({}, (b, one) => b.on(one, 24, 25, 24, 24, { kind: Block.Metal, height: 10 }))],
    ['stands only partly on its deck', (b) => (decks()(b), b.on(7, 20, 21, 24, 24, { kind: Block.Metal, height: 10 }))],
    ['too low to stand in the way', decks({}, (b, one) => b.on(one, 20, 21, 24, 24, { kind: Block.Metal, height: 9 }))],
    ['two things on one cell of a deck', decks({}, (b, one, two) => (traffic(b, one, two), b.on(two, 27, 28, 24, 24, { kind: Block.Metal, height: 10 })))],
    ['without room for a vehicle under it', decks({ bottom: 6, top: 8 })],
    ['a deck over a track', decks({}, (b) => b.tracks.push({ id: 'line', along: 'z', lanes: [21, 23], rounds: [1, 1], modes: { easy: 'marked', hard: 'marked', hell: 'marked', pvp: 'marked' } }))],
    ['a deck in a drop table', decks({}, (b, one) => b.drop([{ falls: [one] }]))],
    ['nothing for a deck to hold', decks({}, (b, one) => b.hold(one, [cellOf(22, 26)]))],
    ['on a deck that is not there', decks({}, (b, one) => b.hold(one, [cellOf(27, 26)]))],
    ['under what stands on its deck', decks({}, (b, one, two) => (traffic(b, one, two), b.scenery.push({ kind: 'bush', cell: CAR.cells[0] }), b.hold(two, [CAR.cells[0]])))],
    ['an animal on a deck', decks({}, (b, one) => (b.scenery.push({ kind: 'merino', cell: cellOf(22, 26) }), b.hold(one, [cellOf(22, 26)])))],
    // Walls all around under the first one: who falls there would not get out.
    ['shut in who falls', (b) => (b.fill(19, 25, 23, 23, 8, Block.Brick), b.fill(19, 25, 29, 29, 8, Block.Brick), decks({}, (_, __, two) => void b.slabs.splice(two, 1))(b), b.fill(25, 25, 24, 28, 8, Block.Brick))],
    // A hill to which nothing leads but the deck.
    ['shut in who is on cell', (b) => (decks()(b), b.land(32, 35, 24, 28, 3, Block.Wood))],
    // The same with a truck across the second one: whoever has shot that away gets there after all.
    ['shut in who is on cell', decks({}, (b, _one, two) => (b.land(32, 35, 24, 28, 3, Block.Wood), b.on(two, 29, 29, 24, 28, { kind: Block.Metal, height: 12 })))],
    ['decks that meet at a corner, where they may join in a straight line only', decks({}, (b) => void b.slab(20, 24, 29, 33, { kind: Block.Road, deck: true }))],
    ['a deck over the way onto another one', decks({}, (b) => void b.slab(17, 19, 24, 28, { kind: Block.Road, deck: true, bottom: 12, top: 13 }))],
    // A ramp from the north that ends beside the first one, under its edge.
    ['a deck, or something on one, in the way of who is on the ground beside it', decks({}, (b) => [4, 5, 6].forEach((height, i) => b.land(20, 24, 21 + i, 21 + i, height, Block.Wood)))],
  ])('are refused: %s', (why, more) => {
    expect(() => field(more)).toThrow(why);
  });

  it('may be laid in more than two pieces, though one in the middle is cut off when both beside it are down', () => {
    const three = (b: Builder) => {
      decks({}, () => void b.slabs.splice(0))(b);
      for (const [x0, x1] of [[20, 22], [23, 26], [27, 29]]) b.slab(x0, x1, DECK.z0, DECK.z1, { kind: Block.Road, deck: true });
    };
    expect(() => field(three)).not.toThrow();
  });

  it('may be ten in a line, with twelve signs beside them, and the map is still made in no time', () => {
    const more = (b: Builder) => {
      for (const [x0, way] of [[17, 1], [49, -1]]) for (let step = 0; step < 6; step++) b.land(x0 - step * way, x0 - step * way, 24, 28, Math.max(3, 8 - step), Block.Wood);
      for (let i = 0; i < 10; i++) b.slab(18 + i * 3, 20 + i * 3, 24, 28, { kind: Block.Road, deck: true });
      for (let i = 0; i < 12; i++) {
        const [x, z] = [13 + (i % 6) * 7, i < 6 ? 12 : 34];
        b.drop([{ any: true, falls: [b.slab(x, x + 1, z, z, { kind: Block.Wood, bottom: 8, top: 10 })], harm: 300, stands: [b.dormant(x, x + 1, z, z, { kind: Block.Wood, height: 5 })] }]);
      }
    };
    range([], undefined, [], [], Block.Wood, more);
    const start = performance.now();
    const { buildings } = generateMap(RANGE, mulberry32(1));
    expect([buildings.filter(({ leads }) => leads).length, buildings.filter(({ drop }) => drop).length]).toEqual([10, 12]);
    expect(performance.now() - start).toBeLessThan(msLimit(1000)); // every way in which they can come down would be some millions
  });

  it('are a level of their own for the ways of every width, also with one or both of them down', () => {
    const duel = field();
    const { terrain } = duel.state;
    const CELLS = terrain.height.length;
    const [start, over, under] = [cellOf(10, 20), cellOf(22, 26) + CELLS, cellOf(22, 26)];
    const footing = footingOf(terrain);
    for (const width of WIDTHS.keys()) {
      const reached = footing.from(start, width);
      expect([reached[over], reached[cellOf(27, 26) + CELLS], reached[under]]).toEqual([1, 1, 1]);
      expect([footing.fits(cellOf(22, 24) + CELLS, width), footing.from(over, width)[start]]).toEqual([false, 1]); // half over the rail
    }
    fell(duel);
    const after = footingOf(duel.state.terrain);
    expect([after.fits(over, 0), after.from(start, 0)[cellOf(27, 26) + CELLS], after.from(start, 0)[under]]).toEqual([false, 1, 1]);
  });
});

describe('a vehicle and a deck', () => {
  it.each(ALL)('%s drives up a ramp, over both and down again, and another one under them', (id) => {
    const { state: { terrain, player, computer } } = field();
    const v = { ...player, id, speed: VEHICLES[id].speed };
    down(v, { x: 12.5, z: 26.5 }, terrain);
    const levels = new Set<number | undefined>();
    let farthest = 0;
    for (let i = 0; i < 1200; i++) {
      v.energy = 100;
      const { y } = v;
      drive(v, computer, terrain, 1, 0, 1 / 60);
      expect(Math.abs(v.y - y)).toBeLessThanOrEqual(1);
      expect(v.deck === undefined || v.y === DECK.top).toBe(true);
      levels.add(v.deck);
      farthest = Math.max(farthest, v.x);
    }
    expect([...levels]).toEqual([undefined, placeOf(0), placeOf(1)]);
    expect([farthest > 38, 'deck' in v, v.y]).toEqual([true, false, 3]);
    down(v, { x: 22.5, z: 21.5 }, terrain);
    for (let i = 0; i < 600; i++) {
      v.energy = 100;
      drive(v, computer, terrain, 0, 1, 1 / 60);
      expect([v.y, 'deck' in v]).toEqual([3, false]);
    }
    expect(v.z).toBeGreaterThan(DECK.z1 + 3);
  });

  it('stays on it at every edge, whichever way it drives, and nothing on the ground gets onto it there', () => {
    const { state: { terrain, player: v, computer } } = field();
    for (const [dx, dz] of [[0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      up(v, 0, terrain);
      for (let i = 0; i < 400; i++) {
        v.energy = 100;
        drive(v, computer, terrain, dx, dz, 1 / 60);
        const isOver = v.x >= DECK.x0 && v.x < DECK.x1 + 1;
        if (!isOver) break; // it has slid along the rail onto a hill
        expect([v.y, v.deck !== undefined, v.z > DECK.z0 && v.z < DECK.z1 + 1]).toEqual([DECK.top, true, true]);
      }
    }
    down(v, { x: 22.5, z: 21.5 }, terrain);
    go(v, computer, terrain, 0, 1, 2);
    expect(v.y).toBe(3);
  });

  it('stays at the broken end of it once the next one is down', () => {
    const duel = field();
    const { terrain, player: v, computer } = duel.state;
    down(v, FAR, terrain);
    fell(duel, { ...ON_DECK[1], y: ON.y });
    up(v, 0, duel.state.terrain);
    go(v, computer, duel.state.terrain, 1, 0);
    expect([v.deck, v.y]).toEqual([placeOf(0), DECK.top]);
    expect(v.x).toBeLessThan(DECKS[1][0]);
  });

  it('is not in the way of one on the other level, and is of one on its own', () => {
    const { state: { terrain, player: v, computer } } = field();
    up(computer, 0, terrain);
    down(v, { x: 22.5, z: 21.5 }, terrain);
    go(v, computer, terrain, 0, 1);
    expect(v.z).toBeGreaterThan(DECK.z1);
    down(v, ON_HILL[0], terrain);
    go(v, computer, terrain, 1, 0);
    expect(v.x).toBeLessThan(ON_DECK[0].x - 2);
  });

  it('has a car and a truck on it in its way, and not from under it', () => {
    const { state: { terrain, player: v, computer } } = field(decks({}, traffic));
    for (const [id, passes] of [['runnerBike', true], ['tiger2', false]] as const) {
      const one = { ...v, id };
      up(one, 0, terrain);
      go(one, computer, terrain, 1, 0);
      expect([id, one.x > DECK.x1]).toEqual([id, passes]);
    }
    down(v, { x: 27, z: 22.4 }, terrain);
    go(v, computer, terrain, 0, 1);
    expect(v.z).toBeGreaterThan(DECK.z1);
  });

  it('has its level kept in the hash and in a copy, and none on the ground', () => {
    const duel = field();
    const { player, terrain } = duel.state;
    down(player, ON_DECK[0], terrain);
    const ground = duel.hash();
    expect('deck' in duel.save().state.player).toBe(false);
    up(player, 0, terrain);
    expect(duel.hash()).not.toBe(ground);
    const copy = structuredClone(duel.save());
    expect(copy.state.player).toMatchObject({ deck: placeOf(0), y: DECK.top });
    const other = field();
    other.load(copy);
    expect([other.state.player.deck, other.hash()]).toEqual([placeOf(0), duel.hash()]);
  });

  it('is on the ground once it is set down there, however high it comes from', () => {
    const { state: { terrain, player: v } } = field();
    for (const y of [DECK.top, DECK.top - 1, 3]) {
      up(v, 0, terrain);
      v.y = y;
      setDown(v, terrain, ON_DECK[1]);
      expect([y, v.x, v.y, 'deck' in v]).toEqual([y, ON_DECK[1].x, 3, false]);
    }
  });

  it('does not slow in a crater under the deck that it is on', () => {
    const { state: { terrain, player: v } } = field();
    terrain.crater[cellOf(22, 26)] = 1;
    up(v, 0, terrain);
    expect(v.speed).toBe(VEHICLES[v.id].speed);
    down(v, ON_DECK[0], terrain);
    expect(v.speed).toBeLessThan(VEHICLES[v.id].speed);
  });
});

describe('a blast and a deck', () => {
  it('does not go through it, either way, and reaches who is on its own side', () => {
    const { state: { terrain, player: v } } = field();
    up(v, 0, terrain);
    expect([blastReaches(terrain, v, { ...ON, x: 21 }, 3), blastReaches(terrain, v, { ...ON_DECK[0], y: 6.5 }, 5)]).toEqual([true, false]);
    down(v, ON_DECK[0], terrain);
    expect([blastReaches(terrain, v, { ...FLOOR, x: 21 }, 3), blastReaches(terrain, v, { ...ON_DECK[0], y: 8 }, 6)]).toEqual([true, false]);
  });

  it('is stopped by the truck, which is hurt by one on the deck and by none under it', () => {
    const duel = field(decks({}, traffic));
    const behind = { x: 27, z: 27.2 };
    throwOnto(duel, 'player', [{ ...behind, y: ON.y }]);
    expect(lostOf(duel)).toEqual([0, 1, 0, 1]);
    throwOnto(duel, 'computer', [{ x: 27, z: 28.5, y: 6 }]);
    expect(lostOf(duel).slice(2)).toEqual([0, 1]);
  });

  it('a shell on it takes a point, digs nothing, and none of the ground under it', () => {
    const duel = field();
    const before = structuredClone(duel.state.terrain);
    throwOnto(duel, 'player', [ON]);
    const { height, kind, crater } = duel.state.terrain;
    expect({ height, kind, crater }).toEqual({ height: before.height, kind: before.kind, crater: before.crater });
    expect(lostOf(duel)).toEqual([1, 0]);
  });

  it('a sword does not stand on it, and one does under it', () => {
    const duel = field(decks(), { playerShell: 'sword', pvp: { computerShell: 'sword' } });
    throwOnto(duel, 'player', [{ ...ON, vel: { x: 0, y: -1, z: 0 } }]);
    expect(duel.state.obstacles.filter(({ cell }) => cell === cellOf(22, 26))).toEqual([]);
    throwOnto(duel, 'computer', [{ ...FLOOR, vel: { x: 0, y: -1, z: 0 } }]);
    expect(duel.state.obstacles).toContainEqual({ kind: 'sword', cell: cellOf(22, 26) });
  });

  it('a sword stands under it where a tank lies on it, which stays there', () => {
    const TANK = cellOf(22, 26);
    const duel = field(decks({}, (b, one) => b.hold(one, [TANK])), { playerShell: 'sword' }, [TANK]);
    throwOnto(duel, 'player', [{ ...FLOOR, vel: { x: 0, y: -1, z: 0 } }]);
    expect([duel.state.obstacles.filter(({ cell }) => cell === TANK), duel.state.fuel]).toEqual([[{ kind: 'sword', cell: TANK }], [TANK]]);
  });

  it('a tree that falls onto it breaks the tank on it, and spares the one under it', () => {
    const [HELD, LOW] = [cellOf(20, 25), cellOf(20, 27)];
    field(decks({}, (b, one) => b.hold(one, [HELD])), {}, [HELD, LOW]);
    const world = generateMap(RANGE, mulberry32(1));
    expect(fuelUnderTree({ ...world, bigTree: cellOf(18, 26) }, world.fuel)).toEqual([HELD]);
  });

  it('tells which of two that are over each other it has hit', () => {
    for (const [side, other] of [['player', 'computer'], ['computer', 'player']] as const) {
      const duel = field(decks({ points: 9 }), { playerVehicle: 'trebuchet', computerVehicle: 'trebuchet' });
      const { state } = duel;
      up(state[side], 0, state.terrain);
      down(state[other], ON_DECK[0], state.terrain);
      if (other === 'computer') throwOnto(duel, 'player', []); // its shot is the one to come
      const top = throwOnto(duel, other, [{ ...ON_DECK[0], y: 14 }]);
      expect(ofType(top, 'impact').filter(({ on }) => on === 'vehicle').map(({ struck }) => struck)).toEqual([side]);
      vi.restoreAllMocks();
    }
  });

  it('who is on it does not catch fire from the ground that burns under it', () => {
    const duel = field(decks(), {}, [], Block.Grass);
    const { state } = duel;
    state.burning = [{ cell: cellOf(22, 26), until: 99 }];
    up(state.player, 0, state.terrain);
    throwOnto(duel, 'player', [{ ...FAR, y: 5 }]);
    throwOnto(duel, 'computer', [{ ...FAR, y: 5 }]);
    throwOnto(duel, 'player', [{ ...FAR, y: 5 }]);
    expect(state.player.burnStacks).toBe(0);
  });

  it('a Molotov on it sets who is there on fire, and nothing under it nor the deck', () => {
    const duel = field(decks(), { playerShell: 'molotov' }, [], Block.Grass);
    const { state } = duel;
    up(state.computer, 0, state.terrain);
    throwOnto(duel, 'player', [{ ...ON_DECK[0], y: DECK.top + 0.4 }]);
    expect(state.computer.burnStacks).toBe(1);
    expect(state.burning.filter(({ cell }) => [...cellsOfDeck(0), ...cellsOfDeck(1)].includes(cell))).toEqual([]);
  });
});

describe('what lies on a deck', () => {
  const TANK = cellOf(22, 26);
  const [HELD, LOW] = [cellOf(23, 26), cellOf(21, 26)];
  const lying = (b: Builder, one: number) => {
    b.scenery.push({ kind: 'fence', cell: HELD }, { kind: 'fence', cell: LOW });
    b.hold(one, [TANK, HELD]);
  };

  it('is taken and driven through by who is on it, and not by who is under it, and the other way round', () => {
    for (const isUp of [true, false]) {
      const duel = field(decks({}, lying), {}, [TANK]);
      const { state } = duel;
      const { player: v } = state;
      if (isUp) up(v, 0, state.terrain, { x: 24.3, z: 26.5 });
      else down(v, { x: 24.3, z: 26.5 }, state.terrain);
      down(state.computer, FAR, state.terrain);
      for (let i = 0; i < 60; i++) duel.step(1 / 60, { player: { x: -1, z: 0 }, computer: IDLE });
      expect(v.x).toBeLessThan(21.8);
      expect([state.fuel.includes(TANK), state.scenery.map(({ cell }) => cell)]).toEqual([!isUp, [isUp ? LOW : HELD]]);
      vi.restoreAllMocks();
    }
  });

  it('is broken by a blast on it and by none under it, and the other way round', () => {
    for (const [spot, isTaken] of [[{ ...ON, x: 21.6 }, true], [{ ...FLOOR, x: 21.6 }, false]] as const) {
      const duel = field(decks({}, lying), {}, [TANK]);
      const events = throwOnto(duel, 'player', [spot]);
      expect(ofType(events, 'fuelBroken').length === 1).toBe(isTaken);
      expect(duel.state.scenery.map(({ cell }) => cell)).toEqual([isTaken ? LOW : HELD]);
      vi.restoreAllMocks();
    }
  });

  it.each<ShellId>(['lance', 'rooster', 'mjolnir'])('is broken by a %s that comes down right on it, and not under it', (playerShell) => {
    for (const [y, isBroken] of [[ON.y, true], [FLOOR.y, false]] as const) {
      const duel = field(decks({}, lying), { playerShell }, [TANK]);
      const events = throwOnto(duel, 'player', [{ ...ON_DECK[0], y }]);
      expect([y, ofType(events, 'fuelBroken').length]).toEqual([y, isBroken ? 1 : 0]);
      vi.restoreAllMocks();
    }
  });

  it('is broken by the beam that passes over the deck, and not through it from below; one on the ground the other way round', () => {
    for (const [isHeld, isUp, isBroken] of [[true, true, true], [true, false, false], [false, false, true], [false, true, false]] as const) {
      const duel = field(decks({}, (b, one) => { if (isHeld) b.hold(one, [TANK]); }), { playerShell: 'beam' }, [TANK]);
      const { state } = duel;
      const { player: v } = state;
      down(state.computer, FAR, state.terrain);
      if (isUp) up(v, 0, state.terrain, { x: 27.5, z: 26.5 });
      else down(v, { x: 27.5, z: 26.5 }, state.terrain);
      duel.endMove('player');
      duel.setAim('player', -EAST, 0);
      const broken: SimEvent[] = [];
      duel.fire('player');
      for (let i = 0; i < 30; i++) broken.push(...duel.step(1 / 60, STILL));
      expect([isHeld, isUp, !state.fuel.includes(TANK)]).toEqual([isHeld, isUp, isBroken]);
      vi.restoreAllMocks();
    }
  });
});

describe('a deck that falls', () => {
  it('goes with the third point, alone, with what it carries, and leaves flat rubble and an open road', () => {
    const duel = field(decks({}, traffic));
    down(duel.state.player, FAR, duel.state.terrain);
    down(duel.state.computer, { x: 54, z: 33 }, duel.state.terrain);
    const events = fell(duel, { ...ON_DECK[1], x: 29, y: ON.y });
    expect(ofType(events, 'slabFell').map(({ deckOf, rides, cells }) => [deckOf, rides, cells.length])).toEqual([[placeOf(1), undefined, 25], [undefined, true, 2], [undefined, true, 2]]);
    const { terrain } = duel.state;
    for (const cell of cellsOfDeck(1)) expect([terrain.height[cell], terrain.kind[cell], terrain.roof!.top[cell], terrain.roof!.decks!.top[cell]]).toEqual([3, Block.Rubble, 0, 0]);
    expect([duel.save().collapsed, terrain.roof!.slabs.length, terrain.roof!.decks!.top[cellOf(22, 26)]]).toEqual([[2, 3, 4], 1, 8]);
    const v = { ...duel.state.player };
    down(v, { x: 27.5, z: 21.5 }, terrain);
    go(v, duel.state.computer, terrain, 0, 1);
    expect(v.z).toBeGreaterThan(DECK.z1 + 1);
  });

  it('breaks the truck on it alone with three shells of its own, which leaves the deck clear', () => {
    const duel = field(decks({ points: 9 }, traffic));
    fell(duel, { x: 27, z: 28.5, y: TRUCK.top + 0.6 });
    expect(lostOf(duel)[3]).toBe(3);
    const { terrain } = duel.state;
    expect([terrain.roof!.top[TRUCK.cells[0]], terrain.roof!.decks!.top[TRUCK.cells[0]], terrain.kind[TRUCK.cells[0]]]).toEqual([8, 8, Block.Wood]);
  });

  it('drops who is on it to the ground under it for 2000, who then stays there', () => {
    const duel = field();
    const { state } = duel;
    up(state.computer, 0, state.terrain, { x: 23.7, z: 26.2 });
    down(state.player, FAR, state.terrain);
    weaken(duel);
    const { hp } = duel.state.computer;
    const events = throwOnto(duel, 'player', [{ x: 19.4, z: 26.5, y: ON.y }]);
    expect(FALL_DAMAGE).toBe(2000);
    expect(harm(events)).toEqual([['computer', 'fell', 2000]]);
    const { computer } = duel.state;
    expect([computer.hp, computer.y, 'deck' in computer]).toEqual([hp - 2000, 3, false]);
    expect([Math.floor(computer.x), Math.floor(computer.z)]).toEqual([23, 26]);
    expect(ofType(events, 'droppedOff')).toMatchObject([{ side: 'computer', from: { x: 23.7, y: 8, z: 26.2 }, to: { x: 23.5, y: 3, z: 26.5 } }]);
    const types = events.map(({ type }) => type);
    expect(types.indexOf('slabFell')).toBeLessThan(types.indexOf('droppedOff'));
    expect(types.indexOf('droppedOff')).toBeLessThan(types.indexOf('damage'));
  });

  it('comes down on the nearest place where it fits, clear of who is under it', () => {
    const duel = field();
    const { state } = duel;
    up(state.computer, 0, state.terrain);
    down(state.player, ON_DECK[0], state.terrain);
    weaken(duel);
    const events = throwOnto(duel, 'player', [{ x: 19.4, z: 26.5, y: ON.y }]);
    expect(harm(events).slice(0, 2).map(([side, cause]) => [side, cause])).toEqual([['computer', 'fell'], ['player', 'crushed']]);
    const { player, computer } = duel.state;
    expect([player.hp, duel.state.winner]).toEqual([0, 'computer']);
    expect(Math.hypot(player.x - computer.x, player.z - computer.z)).toBeGreaterThanOrEqual(VEHICLES.howitzer.radius * 2);
    // Three steps over the ground: the first of all cells that are so far, whether the deck was over them or not.
    const far = Math.abs(computer.x - ON_DECK[0].x) + Math.abs(computer.z - ON_DECK[0].z);
    expect([far, computer.x, computer.z]).toEqual([3, 22.5, 23.5]);
  });

  it('is lost with its deck when there is no room for it on all the ground, a Kamikaze Tank with its motorbike', () => {
    for (const computerVehicle of ['howitzer', 'runner'] as const) {
      const duel = field(pieces(), { computerVehicle });
      const { state } = duel;
      up(state.computer, 0, state.terrain, ON_PIECE[0]);
      down(state.player, ON_PIECE[0], state.terrain); // in its way under the deck, with nothing but water around that
      weaken(duel);
      const isOwn = (cell: number) => cell % MAP_W >= PIECES[0][0] && cell % MAP_W <= PIECES[0][1] && cell >= DECK.z0 * MAP_W && cell < (DECK.z1 + 1) * MAP_W;
      const { terrain } = duel.state;
      for (let cell = 0; cell < MAP_W * MAP_D; cell++) if (!isOwn(cell)) [terrain.height[cell], terrain.kind[cell]] = [2, Block.Water];
      const { hp } = duel.state.computer;
      const events = throwOnto(duel, 'player', [{ x: 20.4, z: 24.4, y: ON.y }]);
      expect(harm(events)[0]).toEqual(['computer', 'fell', hp]);
      expect([duel.state.computer.hp, duel.state.computer.y, ofType(events, 'transform')]).toEqual([0, 3, []]);
      expect(ofType(events, 'droppedOff')).toMatchObject([{ side: 'computer', to: { ...ON_PIECE[0], y: 3 } }]);
      vi.restoreAllMocks();
    }
  });

  it('takes the last piece with it that no way leads off any more, whole or not, and who is on that', () => {
    const duel = field(pieces({}, (b, [, middle]) => b.on(middle, 25, 25, 24, 24, { kind: Block.Metal, height: 10 })));
    const { state } = duel;
    down(state.player, FAR, state.terrain);
    down(state.computer, { x: 54.5, z: 33.5 }, state.terrain);
    const first = fell(duel, { ...ON_PIECE[0], x: 20.4, y: ON.y });
    expect(ofType(first, 'slabFell').map(({ deckOf }) => deckOf)).toEqual([1]);
    up(duel.state.computer, 0, duel.state.terrain, ON_PIECE[1]);
    duel.state.computer.deck = 2;
    weaken(duel, 3);
    const { hp } = duel.state.computer;
    const last = throwOnto(duel, 'computer', [{ ...ON_PIECE[2], x: 29.6, y: ON.y }]);
    expect(ofType(last, 'slabFell').map(({ deckOf, rides }) => [deckOf, rides])).toEqual([[3, undefined], [2, undefined], [undefined, true]]);
    expect([harm(last), duel.state.computer.hp, 'deck' in duel.state.computer, duel.state.computer.y]).toEqual([[['computer', 'fell', FALL_DAMAGE]], hp - FALL_DAMAGE, false, 3]);
    expect([duel.save().collapsed, lostOf(duel)]).toEqual([[1, 2, 3, 4], [3, 0, 3, 0]]);
    expect(duel.state.terrain.kind[cellOf(PIECES[1][0], 26)]).toBe(Block.Rubble);
  });

  it('sets who was on it down by the way that is the shortest to drive from there, and not across a wall', () => {
    const wall = (b: Builder) => (shortDeck()(b), b.land(SHORT.x0, SHORT.x1, 29, 29, 6, Block.Wood));
    const duel = field(wall, { computerVehicle: 'quarryback' }, [], Block.Wood, HILL_STARTS);
    const { state } = duel;
    down(state.player, { x: 24.5, z: 24.6 }, state.terrain); // so that there is no room for another one under it
    up(state.computer, 0, state.terrain, { x: 24.5, z: 27.25 });
    weaken(duel);
    const [event] = ofType(throwOnto(duel, 'player', [{ x: 21.4, z: 24.4, y: ON.y }]), 'droppedOff');
    expect([event.to.z < 25.5, event.to.y]).toEqual([true, 3]); // to the north: beyond the wall in the south it is nearer as the crow flies
    expect(Math.hypot(24.5 - event.from.x, 32.5 - event.from.z)).toBeLessThan(Math.hypot(event.to.x - event.from.x, event.to.z - event.from.z));
  });

  it('crushes who is under it, whatever it had, and spares who is beside that or on the next deck', () => {
    for (const [spot, dies] of [[ON_DECK[0], true], [{ x: 22.5, z: 22.9 }, false]] as const) {
      const duel = field();
      down(duel.state.computer, spot, duel.state.terrain);
      up(duel.state.player, 1, duel.state.terrain);
      weaken(duel);
      const events = throwOnto(duel, 'player', [{ x: 22.5, z: 27.9, y: ON.y }]);
      expect(harm(events)).toEqual(dies ? [['computer', 'crushed', VEHICLES.howitzer.maxHp]] : []);
      expect(duel.state.player.deck).toBe(placeOf(1));
      vi.restoreAllMocks();
    }
  });

  it('names the winner only after both have had theirs', () => {
    const duel = field();
    const { state } = duel;
    down(state.computer, ON_DECK[0], state.terrain);
    up(state.player, 0, state.terrain, { x: 23.4, z: 26.5 });
    state.player.hp = 1500;
    weaken(duel);
    const events = throwOnto(duel, 'player', [{ x: 19.4, z: 26.5, y: ON.y }]);
    expect(harm(events).map(([side, cause]) => [side, cause])).toEqual([['player', 'fell'], ['computer', 'crushed']]);
    expect([duel.state.phase, duel.state.winner]).toEqual(['over', 'player']);
    expect(events.at(-1)!.type).toBe('over');
  });

  it('leaves a Kamikaze Tank its motorbike, on it and under it', () => {
    for (const isUp of [true, false]) {
      const duel = field(decks(), { computerVehicle: 'runner' });
      const { state } = duel;
      if (isUp) up(state.computer, 0, state.terrain);
      else down(state.computer, ON_DECK[0], state.terrain);
      state.computer.hp = 1200;
      weaken(duel);
      throwOnto(duel, 'player', [{ x: 24.4, z: 24.4, y: ON.y }]);
      const { computer, phase } = duel.state;
      expect([isUp, computer.id, computer.y, 'deck' in computer, computer.hp > 0, phase !== 'over']).toEqual([isUp, 'runnerBike', 3, false, true, true]);
      vi.restoreAllMocks();
    }
  });

  it('hurts who is on it by the blast that brings it down as well, once', () => {
    const duel = field();
    up(duel.state.computer, 0, duel.state.terrain);
    weaken(duel);
    const events = throwOnto(duel, 'player', [{ x: 24.2, z: 26.5, y: ON.y }]);
    expect(harm(events).map(([, cause]) => cause)).toEqual(['fell', 'blast']);
  });

  it('breaks the tanks on it and under it, which burst down there', () => {
    const [raised, low] = [cellOf(20, 24), cellOf(24, 28)];
    const duel = field(decks({}, (b, one) => b.hold(one, [raised])), {}, [raised, low]);
    weaken(duel);
    const events = throwOnto(duel, 'player', [{ ...ON_DECK[0], y: ON.y }]);
    expect(ofType(events, 'fuelBroken').map(({ cell }) => cell).sort((a, b) => a - b)).toEqual([raised, low]);
    expect(duel.state.fuel).toEqual([]);
  });
});

describe('a shot at a deck', () => {
  const WAYS = {
    'along it': { from: { x: 21.7, z: 26.5 }, isUp: true, yaw: EAST, pitch: 0.02 },
    'onto it': { from: { x: 12.5, z: 32.5 }, isUp: false, yaw: 2.1, pitch: 0.62 },
    'from under it': { from: ON_DECK[0], isUp: false, yaw: EAST, pitch: 0.5 },
    'off it': { from: ON_DECK[0], isUp: true, yaw: 0, pitch: 0.1 },
  } as const;
  const shells = Object.keys(SHELLS) as ShellId[];

  it.each(shells.flatMap((shell) => (Object.keys(WAYS) as (keyof typeof WAYS)[]).map((way) => [shell, way] as const)))('%s %s: lands where the marker is', (playerShell, name) => {
    const { from, isUp, yaw, pitch } = WAYS[name];
    const duel = field(decks({}, traffic), { playerVehicle: 'trebuchet', playerShell });
    const { state } = duel;
    if (isUp) up(state.player, 0, state.terrain, from);
    else down(state.player, from, state.terrain);
    down(state.computer, FAR, state.terrain);
    duel.endMove('player');
    duel.setAim('player', yaw, pitch);
    const { landing } = duel.preview('player');
    duel.fire('player');
    const { events, place } = playerShell === 'beam' ? { events: duel.step(1 / 60, STILL), place: null } : flyFirst(state, () => duel.step(1 / 60, STILL));
    const end = place ?? ofType(events, 'beam')[0].to;
    if (playerShell !== 'bomb1910') expect(landing).toEqual(end);
    else for (const axis of ['x', 'y', 'z'] as const) expect(landing![axis]).toBeCloseTo(end[axis], 9);
  });

  it('strikes who is on it from above, and the deck over who is under it', () => {
    for (const isUp of [true, false]) {
      const duel = field(decks(), { computerVehicle: 'trebuchet' }); // which dodges nothing
      const { state } = duel;
      down(state.player, FAR, state.terrain);
      if (isUp) up(state.computer, 1, state.terrain);
      else down(state.computer, ON_DECK[1], state.terrain);
      const events = throwOnto(duel, 'player', [{ ...ON_DECK[1], y: 14 }]);
      expect(ofType(events, 'impact')[0].on).toBe(isUp ? 'vehicle' : 'ground');
      expect(harm(events).map(([side, cause]) => [side, cause])).toEqual(isUp ? [['computer', 'direct']] : []);
      vi.restoreAllMocks();
    }
  });
});

describe('what a forecast makes of a deck', () => {
  /** The rules of the shots alone, on the map of this match. */
  const shotsOf = (duel: Duel) => {
    const world = generateMap(RANGE, mulberry32(1));
    const { save } = duel;
    const record = save();
    world.buildings.forEach((building, i) => void Object.assign(building, { lost: record.lost[i], collapsed: record.collapsed.includes(i) }));
    const shots = new Projectiles({ state: duel.state, world: { ...world, terrain: duel.state.terrain }, rng: () => 0.5, emit: () => {} }, world.buildings, 1);
    shots.load(structuredClone(record.shots));
    return shots;
  };

  it('is what the match then does: when it falls, whose deck it was, and what is left', () => {
    for (const isUp of [true, false]) {
      const duel = field(decks({}, traffic));
      const { state } = duel;
      if (isUp) up(state.computer, 0, state.terrain);
      else down(state.computer, ON_DECK[0], state.terrain);
      down(state.player, FAR, state.terrain);
      weaken(duel);
      throwAt(duel, 'player', [{ x: 23.9, z: 24.4, y: 12 }]);
      const { x, z } = duel.state.computer;
      const seen: Forecast = shotsOf(duel).forecast(1 / 60);
      expect([duel.state.computer.x, duel.state.computer.z, duel.state.terrain.roof!.slabs.length]).toEqual([x, z, 4]);
      const events: { step: number; event: SimEvent }[] = [];
      for (let step = 0; duel.state.projectiles.length > 0; step++) for (const event of duel.step(1 / 60, STILL)) events.push({ step, event });
      const fall = events.find(({ event }) => event.type === 'slabFell')!;
      expect(seen.falls.map(({ step, deck, parts }) => [step, deck, parts[0].cells.length])).toEqual([[fall.step, placeOf(0), 25]]);
      const { height, kind, roof } = duel.state.terrain;
      expect([seen.after.height, seen.after.kind, seen.after.roof!.decks]).toEqual([height, kind, roof!.decks]);
      vi.restoreAllMocks();
    }
  });

  it('is the same of a piece that goes with the last one that led off it', () => {
    const duel = field(pieces());
    const { state } = duel;
    down(state.player, FAR, state.terrain);
    down(state.computer, { x: 54.5, z: 33.5 }, state.terrain);
    fell(duel, { ...ON_PIECE[0], x: 20.4, y: ON.y });
    weaken(duel, 3);
    throwAt(duel, 'computer', [{ ...ON_PIECE[2], y: 12 }]);
    const seen: Forecast = shotsOf(duel).forecast(1 / 60);
    expect(seen.falls.map(({ deck }) => deck)).toEqual([3, 2]);
  });
});

it('a match with decks is the same twice', () => {
  const play = () => {
    const duel = field(decks({}, traffic), { playerVehicle: 'mangonel', computerVehicle: 'runner' });
    const { state } = duel;
    up(state.player, 0, state.terrain);
    down(state.computer, ON_DECK[1], state.terrain);
    const hashes: number[] = [];
    for (let turn = 0; turn < 6 && duel.state.phase !== 'over'; turn++) {
      const side: Side = turn % 2 === 0 ? 'player' : 'computer';
      throwOnto(duel, side, [{ ...ON_DECK[turn % 2], y: 12 }, { x: 24, z: 25, y: 13 }]);
      hashes.push(duel.hash());
    }
    vi.restoreAllMocks();
    return hashes;
  };
  expect(play()).toEqual(play());
});

describe('what the computer makes of a deck', () => {
  const SMART = ['hard', 'hell'] as const;
  type Level = (typeof SMART)[number];
  type Inside = { isThreatened(v: VehicleState): boolean; mayLeave(from: readonly { cells: readonly number[] }[], time: number): boolean; onArc: { drops?: true } | null; escapes: Map<number, boolean>; nextFalls(v: VehicleState): Fall[];
    bombAt(aim: { yaw: number; pitch: number }, radius: number): { pos: Vec3; inAir?: boolean } | null; strikes(over: Fall, pos: Vec3, radius: number, terrain: Terrain, inAir?: boolean): boolean };
  const inside = (tactician: Tactician) => tactician as unknown as Inside;
  const newTactician = (difficulty: Level, state: Duel['state'], seed = 1) => new Tactician(difficulty, state, mulberry32(seed), new Uint8Array(MAP_W * MAP_D).fill(3));
  function thinks(difficulty: Level, style = {}, config: Partial<MatchConfig> = {}, more = decks(style)) {
    range([], undefined, [], [], Block.Wood, more);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty, ...config });
    const { state } = sim;
    down(state.player, FAR, state.terrain);
    return { sim, state, tactician: newTactician(difficulty, state) };
  }
  const endOf = (state: Duel['state'], plan: { x: number; z: number; distance: number } | null) => {
    const v = { ...state.computer };
    if (plan) for (let left = plan.distance; left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  };

  it('both fear for the one that they stand on, by what the player can still fire, and hell alone for one over it', () => {
    for (const difficulty of SMART) {
      const fears = (isUp: boolean, points: number, shellChangesLeft = 1) => {
        const { state, tactician } = thinks(difficulty, { points });
        state.shellChangesLeft = shellChangesLeft;
        if (isUp) up(state.computer, 0, state.terrain);
        else down(state.computer, ON, state.terrain);
        vi.restoreAllMocks();
        return inside(tactician).isThreatened(state.computer);
      };
      expect([1, 3, 4].map((points) => fears(true, points)), difficulty).toEqual([true, true, false]);
      expect([1, 2, 3].map((points) => fears(true, points, 0)), difficulty).toEqual([true, false, false]);
      expect([1, 3, 4].map((points) => fears(false, points)), difficulty).toEqual(difficulty === 'hell' ? [true, true, false] : [false, false, false]);
    }
  });

  it.each(SMART)('%s gets off a weak one, and ends no drive on one', (difficulty) => {
    for (const [i, spot] of [ON_DECK[0], { x: 24.5, z: 26.5 }, ON_DECK[1]].entries()) {
      const { state, tactician } = thinks(difficulty, { points: 1 });
      up(state.computer, i < 2 ? 0 : 1, state.terrain, spot);
      const plan = tactician.planDrive();
      expect([plan !== null, endOf(state, plan).deck], `${i}`).toEqual([true, undefined]);
      vi.restoreAllMocks();
    }
    const { state, tactician } = thinks(difficulty, { points: 1 });
    for (const spot of [ON_HILL[0], ON_HILL[1], { x: 17.5, z: 26.5 }, { x: 19.6, z: 25.8 }]) {
      state.computer.hp = 100;
      Object.assign(state.computer, spot, { y: 8 });
      refreshVehicle(state.computer, state.terrain);
      expect(endOf(state, tactician.planDrive()).deck, JSON.stringify(spot)).toBe(undefined);
    }
  });

  it('hell gets out from under a weak one, and stops under none', () => {
    for (const spot of [ON_DECK[0], { x: 25, z: 25 }, { x: 22.5, z: 22 }, { x: 27, z: 31.5 }]) {
      const { state, tactician } = thinks('hell', { points: 1 });
      down(state.computer, spot, state.terrain);
      const end = endOf(state, tactician.planDrive());
      expect([...cellsOfDeck(0), ...cellsOfDeck(1)].includes(cellOf(Math.floor(end.x), Math.floor(end.z))) && end.deck === undefined, JSON.stringify(spot)).toBe(false);
      vi.restoreAllMocks();
    }
  });

  it('hell drives off the one that the shot in the air brings down, and hard does not dodge onto it', () => {
    const { sim, state } = thinks('hell', { points: 1 }, { playerVehicle: 'trebuchet', computerVehicle: 'abrams' });
    up(state.computer, 0, state.terrain, { x: 20.6, z: 26.5 });
    down(state.player, { x: 50.5, z: 26.5 }, state.terrain);
    sim.endMove();
    sim.setAim(-EAST, solvePitch(state.player, { x: 24.3, y: DECK.top, z: 26.5 }, true));
    sim.fire();
    const events: SimEvent[] = [];
    for (let i = 0; state.projectiles.length > 0 && i < 900; i++) events.push(...sim.step(1 / 60, IDLE));
    expect([ofType(events, 'slabFell').length, ofType(events, 'droppedOff'), harm(events)]).toEqual([1, [], []]);
    vi.restoreAllMocks();
    for (const points of [1, 9]) {
      const { state: near, tactician } = thinks('hard', { points });
      Object.assign(near.computer, { x: 19.7, z: 26.5, y: 8 });
      refreshVehicle(near.computer, near.terrain);
      expect(tactician.dodgesOntoFalling({ x: 1, z: 0 }, 0.5), `${points}`).toBe(points === 1);
      vi.restoreAllMocks();
    }
  });

  /** What it throws where both stay as they are, and what comes of it. */
  function thrown(difficulty: Level, style: object, set: (state: Duel['state']) => void, config: Partial<MatchConfig> = {}) {
    const { state, tactician } = thinks(difficulty, style, config);
    state.beamCooldown.computer = 1;
    set(state);
    const shell = tactician.chooseShell();
    const { onArc } = inside(tactician);
    const aim = tactician.aim(shell);
    vi.restoreAllMocks();
    const duel = field(decks(style), { computerVehicle: state.computer.id, playerVehicle: state.player.id, pvp: { computerShell: shell } });
    throwOnto(duel, 'player', [{ x: 60.5, y: 4, z: 37.5 }]);
    for (let i = 0; duel.state.turn !== 'computer' || duel.state.phase !== 'move'; i++) {
      if (i > 900) throw new Error('no turn');
      duel.step(1 / 60, STILL);
    }
    for (const side of ['player', 'computer'] as const) {
      delete duel.state[side].deck;
      Object.assign(duel.state[side], structuredClone(state[side]));
    }
    duel.endMove('computer');
    duel.setAim('computer', aim.yaw, aim.pitch);
    expect(duel.fire('computer')).toBe(true);
    const events: SimEvent[] = [];
    for (let i = 0; (duel.state.phase as string) === 'flight' && i < 1200; i++) events.push(...duel.step(1 / 60, STILL));
    return { events, shell, drops: onArc?.drops === true, winner: duel.state.winner, fallen: ofType(events, 'slabFell').map(({ deckOf }) => deckOf) };
  }

  it('hell drops the deck of the player, and one onto the player, where that is worth more than its best shot, and hard does not think of it', () => {
    const on = (isUp: boolean) => (state: Duel['state']) => {
      if (isUp) up(state.player, 0, state.terrain);
      else down(state.player, ON, state.terrain);
      down(state.computer, isUp ? { x: 44.5, z: 26.5 } : { x: 22.5, z: 8.5 }, state.terrain); // from where the hills are in no arc
    };
    for (const isUp of [true, false]) {
      const hell = thrown('hell', { points: 1 }, on(isUp));
      expect([isUp, hell.drops, hell.fallen.includes(1), harm(hell.events).filter(([, cause]) => cause === 'fell' || cause === 'crushed').map(([side]) => side)]).toEqual([isUp, true, true, ['player']]);
      expect([isUp, thrown('hell', { points: 9 }, on(isUp)).drops]).toEqual([isUp, false]);
      expect([isUp, thrown('hard', { points: 1 }, on(isUp)).drops]).toEqual([isUp, false]);
    }
  });

  it('hell does so from a deck of its own that is as weak, and keeps that', () => {
    const hell = thrown('hell', { points: 1 }, (state) => {
      up(state.player, 0, state.terrain, { x: 21.5, z: 26.5 });
      up(state.computer, 1, state.terrain, { x: 28.5, z: 26.5 });
    });
    expect([hell.drops, hell.fallen]).toEqual([true, [1]]);
  });

  it('neither brings down the one that it stands on alone, nor along with the player unless that cannot get off and is lost by it', () => {
    let shots = 0;
    for (const difficulty of SMART) {
      for (const computerVehicle of ['howitzer', 'mangonel'] as const) {
        for (let i = 0; i < 12; i++) {
          const { events } = thrown(difficulty, { points: 1 + (i % 3) }, (state) => {
            up(state.computer, (i % 2) as 0 | 1, state.terrain, { x: ON_DECK[i % 2].x + (i % 4) * 0.4 - 0.6, z: 25.6 + (i % 5) * 0.4 });
            if (i % 3) down(state.player, { x: 20 + i, z: 26.5 }, state.terrain);
            else down(state.player, { x: 44.5, z: 20 + i }, state.terrain);
          }, { computerVehicle });
          expect(ofType(events, 'droppedOff').filter(({ side }) => side === 'computer'), `${difficulty} ${computerVehicle} ${i}`).toEqual([]);
          shots++;
        }
      }
      const both = (more: Partial<VehicleState>, config: Partial<MatchConfig> = {}) => thrown(difficulty, { points: 1 }, (state) => {
        up(state.computer, 0, state.terrain, { x: 20.7, z: 25.2 });
        up(state.player, 0, state.terrain, { x: 24, z: 27.6 });
        Object.assign(state.player, more);
      }, config);
      expect(both({ hp: 1500 }).fallen, difficulty).toEqual([]);
      expect(both({ brokenDown: true }).fallen, difficulty).toEqual([]);
      shots += 2;
      if (difficulty === 'hard') continue; // which fires at the player, and at nothing else
      const { state, tactician } = thinks('hell', { points: 1 });
      up(state.computer, 0, state.terrain, { x: 20.7, z: 25.2 });
      up(state.player, 0, state.terrain, { x: 24, z: 27.6 });
      const mayFire = (more: Partial<VehicleState>, shell: ShellId = 'shell') => {
        Object.assign(state.player, { hp: 5000, brokenDown: false }, more);
        inside(tactician).escapes.clear();
        return tactician.mayFire(shell, { yaw: 0.9, pitch: -0.2 }); // which goes off beside both of them
      };
      expect([mayFire({}), mayFire({ hp: 1500 }), mayFire({ brokenDown: true }), mayFire({ hp: 1500, brokenDown: true })]).toEqual([false, false, false, true]);
      expect(mayFire({ hp: 1500, brokenDown: true }, 'bomb1910')).toBe(false); // whose blast it is in itself
      Object.assign(state.player, { id: 'runner' });
      expect(mayFire({ hp: 1500, brokenDown: true })).toBe(false); // it goes on as its bike
    }
    expect(shots).toBe(52);
  });

  it('knows that the player leaves one only where it meets the ground, and the ground under one by any side of it', () => {
    const { state, tactician } = thinks('hell', {}, { playerVehicle: 'abrams' });
    const leaves = (time: number) => inside(tactician).mayLeave([{ cells: cellsOfDeck(0) }], time);
    const second = 1 / state.player.speed; // for one block
    up(state.player, 0, state.terrain, { x: 22.5, z: 27.9 });
    expect([leaves(1.3 * second), leaves(2.6 * second)]).toEqual([false, true]); // over the rail beside it, and to the hill
    down(state.player, { x: 22.5, z: 27.9 }, state.terrain);
    expect([leaves(1 * second), leaves(1.3 * second)]).toEqual([false, true]);
  });

  it('knows by the hull of the player whether it gets off in time, and by the way that this has to drive', () => {
    // Two barriers across a deck that ends in the air in the west, each with a gap at the other end: the only way off is around both.
    const [spot, cells] = [{ x: 18.9, z: 24.5 }, Array.from({ length: 12 * 5 }, (_, i) => cellOf(18 + (i % 12), DECK.z0 + Math.floor(i / 12)))];
    const bars = (b: Builder) => {
      for (let step = 0; step <= 5; step++) b.land(30 + step, 30 + step, DECK.z0, DECK.z1, 8 - Math.max(0, step - 1), Block.Wood);
      const deck = b.slab(18, 29, DECK.z0, DECK.z1, { kind: Block.Road, deck: true });
      b.on(deck, 20, 20, 24, 26, { kind: Block.Metal, height: 10 });
      b.on(deck, 23, 23, 26, 28, { kind: Block.Metal, height: 10 });
    };
    const leaves = (playerVehicle: VehicleId, blocks: number) => {
      const { state, tactician } = thinks('hell', {}, { playerVehicle }, bars);
      up(state.player, 0, state.terrain, spot);
      vi.restoreAllMocks();
      return inside(tactician).mayLeave([{ cells }], blocks / state.player.speed);
    };
    expect([leaves('abrams', 13), leaves('abrams', 99)]).toEqual([false, false]); // no gap is wide enough for it
    const { state, tactician } = thinks('hell', {}, { playerVehicle: 'runner' }, bars);
    Object.assign(state.player, { id: 'runnerBike' });
    up(state.player, 0, state.terrain, spot);
    const { speed } = state.player;
    const isOff = (blocks: number) => inside(tactician).mayLeave([{ cells }], blocks / speed);
    expect([isOff(13), isOff(24)]).toEqual([false, true]); // eleven blocks as the crow flies
  });

  it('hell fears for a piece that would hang by nothing once the next one is down', () => {
    const fears = (points: number) => {
      const { state, tactician } = thinks('hell', {}, {}, pieces({}, (b, [, middle]) => void (b.slabs[middle].points = points)));
      const { terrain } = state;
      const { falls } = terrain.roof!;
      vi.restoreAllMocks();
      Object.assign(state.computer, ON_PIECE[1], { deck: 2, y: DECK.top });
      refreshVehicle(state.computer, terrain);
      return [falls.filter(({ deck }) => deck === 2).length, inside(tactician).isThreatened(state.computer)];
    };
    expect(fears(9)).toEqual([1, false]); // the two others hold it, each alone
    const { state, tactician } = thinks('hell', {}, {}, (b) => {
      pieces({ points: 9 }, (_, [, , last]) => void (b.slabs[last].points = 1))(b);
      b.slabs.shift();
      b.land(20, 22, 24, 28, 3, Block.Wood);
    });
    vi.restoreAllMocks();
    Object.assign(state.computer, ON_PIECE[1], { deck: 1, y: DECK.top });
    refreshVehicle(state.computer, state.terrain);
    expect(inside(tactician).isThreatened(state.computer)).toBe(true); // by the last point of the one that it hangs by
  });

  it('gives the player as long to get off the one that both are on as just this shot is in the air', () => {
    const { state, tactician } = thinks('hell', { points: 1 }, { computerVehicle: 'trebuchet' });
    up(state.computer, 0, state.terrain, { x: 20.7, z: 26.5 });
    up(state.player, 0, state.terrain, { x: 24, z: 26.5 });
    state.player.hp = 1500;
    vi.restoreAllMocks();
    const goal = { x: 24, y: DECK.top, z: 26.5 };
    const [flat, high] = [false, true].map((isHigh) => tactician.mayFire('shell', { yaw: EAST, pitch: solvePitch(state.computer, goal, isHigh) }));
    expect([flat, high]).toEqual([true, false]);
  });

  it('hell knows that a 1910 on a high arc comes down before it goes off, and what one does high over the ground beside a deck', () => {
    const { state, tactician } = thinks('hell', { points: 1 });
    up(state.player, 0, state.terrain);
    down(state.computer, { x: 60.5, z: 3.5 }, state.terrain);
    vi.restoreAllMocks();
    const { bombAt, nextFalls, strikes } = inside(tactician);
    const end = bombAt.call(tactician, { yaw: -1.03, pitch: 1.2 }, LARGE_CRATER_RADIUS)!;
    expect([end.inAir, end.pos.y < 10]).toEqual([false, true]);
    const [over] = nextFalls.call(tactician, state.player);
    const goesOff = (z: number, y: number) => strikes.call(tactician, over, { x: 22.5, y, z }, LARGE_CRATER_RADIUS, state.terrain, true);
    expect([goesOff(22.9, 9.5), goesOff(18.5, 9.5), goesOff(22.9, 14)]).toEqual([true, false, false]);
  });

  it('keeps away from a player on its own level, not from one that is over it or under it', () => {
    const { state, tactician } = thinks('hell', { points: 9 });
    up(state.player, 0, state.terrain);
    down(state.computer, { x: 23.5, z: 26.5 }, state.terrain);
    expect(tactician.retreat()).toBe(null);
    down(state.player, { x: 21.5, z: 22.6 }, state.terrain);
    expect(tactician.retreat()).not.toBe(null);
  });
});
