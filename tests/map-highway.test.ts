import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type Side, type SimEvent, SUDDEN_DEATH_TURNS, type Terrain, type VehicleState } from '../src/contract';
import { drawMap } from '../src/net/draw';
import { createDuel, createSim, type Duel, VEHICLES } from '../src/sim';
import { pointsTaken } from '../src/sim/collapse';
import { isHeldUp } from '../src/sim/deck';
import { footingOf, LEVEL, WIDEST_RADIUS, WIDTHS } from '../src/sim/footing';
import { BRIDGES, DECK_TOP, highway, JAMS, PIECES, ROADS } from '../src/sim/maps/highway';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { generateMap, type GeneratedMap, MAP_IDS, pathExists } from '../src/sim/terrain';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { bestOf, IDLE, msLimit, ofType, throwOnto } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('highway', mulberry32(seed));
const starts = [cellOf(2, 12), cellOf(61, 27)];
const SMALLEST = Math.min(...Object.values(VEHICLES).map((v) => v.radius));
const decksOf = ({ buildings }: GeneratedMap) => buildings.filter(({ slabs }) => slabs?.[0].deck);
const ridersOf = ({ buildings }: GeneratedMap) => buildings.filter(({ on }) => on !== undefined);
const topOf = (terrain: Terrain, x: number, z: number) => terrain.roof!.decks!.top[cellOf(x, z)];
const isRoadRow = (z: number) => ROADS.some(([z0, z1]) => z >= z0 && z <= z1);

/** The feet of the four ramps, each on the open road at the side of its hill: on the north road and on the south one, those in the west first. */
const FEET = [[cellOf(4, 1), cellOf(59, 1)], [cellOf(4, 38), cellOf(59, 38)]];
/** The three vehicles of the jam at one of them. */
const jamAt = ({ buildings, ground }: GeneratedMap, road: number, end: number) => buildings.filter(({ cells, on }) => (
  on === undefined && cells.length > 0 && ground[cells[0]] === OPEN_GROUND && (zOf(cells[0]) < 20 ? 0 : 1) === road && cells.some((c) => xOf(c) === JAMS[end])
));
/** The terrain with these shot away, or with all that stands on the roads. */
function opened(map: GeneratedMap, gone = map.buildings.filter(({ on }) => on === undefined)): Terrain {
  const height = map.terrain.height.slice();
  for (const { cells } of gone) for (const c of cells) height[c] = map.ground[c];
  return { ...map.terrain, height };
}

const match = (seed = 1): Duel => createDuel({
  seed, map: 'highway', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
});
/** Three shells on one place, the two sides in turn, `first` the one whose turn it is. */
const fell = (duel: Duel, x: number, z: number, first: Side = 'player'): SimEvent[] => {
  const other: Side = first === 'player' ? 'computer' : 'player';
  return [first, other, first].flatMap((side) => throwOnto(duel, side, [{ x, z, y: DECK_TOP + 0.6 }]));
};
/** The middle of each piece of the north bridge, clear of the other ones. */
const HIT = [{ x: 14.5, z: 11.5 }, { x: 36.5, z: 11.5 }, { x: 50.5, z: 11.5 }];
const standing = (duel: Duel) => PIECES.map(([x0]) => topOf(duel.state.terrain, x0, 12) > 0);

describe('Highway', () => {
  it('has a hill at each end, two roads, and two bridges of three pieces of 3 points at the height of the hills', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (let c = 0; c < MAP_W * MAP_D; c++) {
        const [x, z] = [xOf(c), zOf(c)];
        const isHill = x <= 7 || x >= 56;
        if (isHill && z >= 7 && z <= 32) expect(map.ground[c], `${x}, ${z}`).toBe(DECK_TOP);
        if (!isHill) expect(map.ground[c], `${x}, ${z}`).toBe(OPEN_GROUND);
      }
      const decks = decksOf(map);
      expect(decks.map(({ points, slabs }) => [points, slabs![0].cells.length, slabs![0].top])).toEqual(Array(6).fill([3, 16 * 7, DECK_TOP]));
      expect(decks.map(({ slabs }) => [Math.min(...slabs![0].cells.map(xOf)), Math.min(...slabs![0].cells.map(zOf))]))
        .toEqual(BRIDGES.flatMap(([z0]) => PIECES.map(([x0]) => [x0, z0])));
      expect(map.cover).toEqual([]);
    }
  });

  it('starts both in the middle lane of their bridge, at its height, the player north-west and the computer south-east', () => {
    const map = world(1);
    expect(map.starts).toEqual({ first: { x: 2.5, z: 12.5, height: DECK_TOP }, second: { x: 61.5, z: 27.5, height: DECK_TOP } });
    expect([map.terrain.height[starts[0]], map.terrain.height[starts[1]]]).toEqual([DECK_TOP, DECK_TOP]);
    const { state: { player, computer } } = match();
    expect([player.y, computer.y, 'deck' in player, 'deck' in computer]).toEqual([DECK_TOP, DECK_TOP, false, false]);
    expect([topOf(map.terrain, 8, 12), topOf(map.terrain, 55, 27)]).toEqual([DECK_TOP, DECK_TOP]);
  });

  it('is built by the same plan turned by half a turn, but for where each jam and vehicle is', () => {
    const map = world(3);
    const turned = (c: number) => MAP_W * MAP_D - 1 - c;
    for (let c = 0; c < MAP_W * MAP_D; c++) expect(map.ground[c]).toBe(map.ground[turned(c)]);
    expect(map.fuel.filter((c) => isHeldUp(map.terrain, c))).toEqual([cellOf(17, 13), turned(cellOf(17, 13))]);
  });

  it('drops only the piece that is hit', () => {
    for (const i of [0, 1, 2]) {
      const duel = match();
      fell(duel, HIT[i].x, HIT[i].z);
      expect(standing(duel)).toEqual([0, 1, 2].map((k) => k !== i));
      expect(PIECES.map(([x0]) => topOf(duel.state.terrain, x0, 27) > 0)).toEqual([true, true, true]);
    }
  });

  it('drops the middle piece too once both beside it are down', () => {
    const duel = match();
    fell(duel, HIT[0].x, HIT[0].z);
    expect(standing(duel)).toEqual([false, true, true]);
    fell(duel, HIT[2].x, HIT[2].z, 'computer');
    expect(standing(duel)).toEqual([false, false, false]);
  });

  it('brings down who rides a piece for 2000, to stay below, and destroys who is under it', () => {
    const duel = match();
    const { terrain, player, computer } = duel.state;
    const place = terrain.roof!.decks!.of[cellOf(36, 12)];
    Object.assign(player, { x: 37.5, z: 12.5, y: DECK_TOP, deck: place });
    refreshVehicle(player, terrain);
    Object.assign(computer, { x: 27.5, z: 12.5, y: OPEN_GROUND });
    delete computer.deck;
    refreshVehicle(computer, terrain);
    const events = fell(duel, HIT[1].x, HIT[1].z);
    expect(ofType(events, 'damage').filter((e) => e.cause === 'fell').map((e) => [e.side, e.amount])).toEqual([['player', 2000]]);
    expect([duel.state.player.y, 'deck' in duel.state.player]).toEqual([OPEN_GROUND, false]);
    expect(ofType(events, 'damage').filter((e) => e.cause === 'crushed').map((e) => e.side)).toEqual(['computer']);
    expect(duel.state.computer.hp).toBe(0);
  });

  it('has five vehicles of 3 points on each bridge, cars and a truck that bar its whole width in the middle', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const riders = ridersOf(map);
      expect(riders).toHaveLength(10);
      for (const { points, slabs } of riders) {
        expect([points, slabs![0].top - slabs![0].bottom]).toEqual([3, slabs![0].cells.length === 6 ? 2 : 3]);
        const xs = slabs![0].cells.map(xOf);
        expect([Math.min(...xs) >= 10, Math.max(...xs) <= 53], `seed ${seed}`).toEqual([true, true]); // 2 cells from the hills
      }
      // With the other hill walled off, so that no way leads round over the ground.
      for (const [start, from, z] of [[starts[0], 8, 12], [starts[1], 55, 27]]) {
        const walls = Array.from({ length: MAP_W * MAP_D }, (_, c) => c).filter((c) => (from < 32 ? xOf(c) >= 56 : xOf(c) <= 7));
        const footing = footingOf(map.terrain, walls);
        for (const width of WIDTHS.keys()) {
          const reached = footing.from(start, width);
          expect(reached[cellOf(from, z) + LEVEL], `seed ${seed}: onto the bridge`).toBe(1);
          expect(reached[cellOf(MAP_W - 1 - from, z) + LEVEL], `seed ${seed}: past the jam`).toBe(0);
        }
      }
    }
  });

  it('lets a truck on a bridge be cover', () => {
    const map = world(1);
    const truck = ridersOf(map).map(({ slabs }) => slabs![0]).find(({ cells }) => Math.min(...cells.map(xOf)) >= 43 && zOf(cells[0]) < 20)!;
    const [x, z] = [Math.min(...truck.cells.map(xOf)) + 3, zOf(truck.cells[0])];
    const [near, far] = z === 9 ? [z + 3.5, z - 0.5] : [z - 1.5, z + 2.5];
    const duel = match();
    const v: VehicleState = duel.state.player;
    Object.assign(v, { x: x + 0.5, z: near, y: DECK_TOP, deck: map.terrain.roof!.decks!.of[cellOf(x, z)] });
    expect(blastReaches(duel.state.terrain, v, { x: x + 0.5, y: DECK_TOP + 0.6, z: far }, 6)).toBe(false);
  });

  it('has a jam of two cars and a truck at the foot of each ramp, across the whole road and under no bridge', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const road of [0, 1]) {
        for (const end of [0, 1]) {
          const jam = jamAt(map, road, end);
          expect(jam.map(({ cells }) => cells.length).sort((a, b) => a - b), `seed ${seed}`).toEqual([6, 6, 12]);
          for (const { cells } of jam) for (const c of cells) expect([isRoadRow(zOf(c)), topOf(map.terrain, xOf(c), zOf(c))]).toEqual([true, 0]);
        }
      }
    }
  });

  it('leads from the foot of no ramp to anywhere but back up while the jams stand, for every vehicle', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const map = world(seed);
      for (const terrain of [map.terrain, { ...map.terrain, roof: undefined }]) {
        const footing = footingOf(terrain);
        for (const width of WIDTHS.keys()) {
          for (const [end, foot] of FEET.flatMap((feet) => [...feet.entries()])) {
            const reached = footing.from(foot, width);
            expect(reached[starts[end]], `seed ${seed}: up to the start`).toBe(1);
            const beyond = [...reached.subarray(0, LEVEL).keys()].filter((c) => reached[c] === 1 && (end === 0 ? xOf(c) > 7 : xOf(c) < 56));
            expect(beyond, `seed ${seed}, foot ${foot}, width ${width}`).toEqual([]);
          }
        }
      }
    }
  });

  it('lets not even the narrowest vehicle squeeze past a jam', () => {
    const { state: { terrain, player, computer } } = createDuel({
      seed: 1, map: 'highway', playerVehicle: 'mortar', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
    });
    expect(VEHICLES[player.id].radius).toBe(SMALLEST);
    for (let z = 1; z <= 6; z += 0.25) {
      for (const dz of [-1, -0.3, 0, 0.3, 1]) {
        Object.assign(player, { x: 5.5, z, y: terrain.height[cellOf(5, Math.floor(z))] });
        refreshVehicle(player, terrain);
        for (let i = 0; i < 300; i++) {
          player.energy = 100;
          drive(player, computer, terrain, 1, i < 150 ? 0 : dz, 1 / 60);
        }
        expect(player.x, `from row ${z}, ${dz}`).toBeLessThan(JAMS[0]);
        expect(player.x, `from row ${z}, ${dz}`).toBeGreaterThan(6);
      }
    }
  });

  it('opens for the widest vehicle as a jam is shot away: to the ground under both bridges, and with both of a road up to the other start', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      for (const road of [0, 1]) {
        for (const end of [0, 1]) {
          const one = footingOf(opened(map, jamAt(map, road, end))).from(FEET[road][end], 0);
          for (const [x, z] of [[31, 12], [32, 27], [20, 20]]) expect(one[cellOf(x, z)], `seed ${seed}, road ${road}, end ${end}`).toBe(1);
          expect(one[starts[1 - end]], `seed ${seed}: the other ramps are still barred`).toBe(0);
        }
        const terrain = opened(map, [...jamAt(map, road, 0), ...jamAt(map, road, 1)]);
        expect([pathExists(terrain, starts[0], starts[1], WIDEST_RADIUS), pathExists(terrain, starts[1], starts[0], WIDEST_RADIUS)], `seed ${seed}, road ${road}`).toEqual([true, true]);
      }
    }
  });

  it('is opened for the widest vehicle by shells, over what they leave of a jam', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const [duel, map] = [match(seed), world(seed)];
      const { terrain } = duel.state;
      const isOpen = () => footingOf(terrain).from(FEET[0][0], 0)[cellOf(31, 12)] === 1;
      expect(isOpen()).toBe(false);
      const cells = jamAt(map, 0, 0).flatMap((one) => one.cells).sort((a, b) => Math.abs(zOf(a) - 3) - Math.abs(zOf(b) - 3)); // the middle lane first
      let shells = 0;
      for (; !isOpen() && shells < 9; shells++) {
        const c = cells.find((cell) => terrain.height[cell] >= OPEN_GROUND + 2)!;
        throwOnto(duel, shells % 2 === 0 ? 'player' : 'computer', [{ x: xOf(c) + 0.5, z: zOf(c) + 0.5, y: terrain.height[c] + 1 }]);
      }
      expect([isOpen(), shells >= 3], `seed ${seed}: ${shells} shells`).toEqual([true, true]);
    }
  });

  it('leads the widest vehicle from each start down a ramp, under both bridges and up to the other start', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const open = opened(map);
      const way = [starts[0], cellOf(12, 2), cellOf(12, 37), cellOf(51, 37), starts[1]];
      const back = [starts[1], cellOf(51, 37), cellOf(51, 2), cellOf(12, 2), starts[0]];
      for (const stops of [way, back]) {
        for (let i = 1; i < stops.length; i++) expect(pathExists(open, stops[i - 1], stops[i], WIDEST_RADIUS), `seed ${seed}: ${stops[i]}`).toBe(true);
      }
    }
  });

  it('can be driven down the ramp from the start', () => {
    const { state: { terrain, player, computer } } = match();
    for (let i = 0; i < 600 && player.z > 2.5; i++) {
      player.energy = 100;
      drive(player, computer, terrain, 0, -1, 1 / 60);
    }
    expect([player.z <= 2.5, player.y]).toEqual([true, OPEN_GROUND]);
  });

  it('has a tank on each bridge behind a wreck, in reach of the start there, and one on the ground under one, in reach once a jam is open', () => {
    const under = new Set<number>();
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      expect(map.fuel).toHaveLength(3);
      const ground = map.fuel.filter((c) => !isHeldUp(map.terrain, c));
      expect(ground).toHaveLength(1);
      under.add(ground[0]);
      if (seed > 20) continue;
      const footing = footingOf(map.terrain);
      const reached = footing.from(starts[0], 0);
      expect(reached[ground[0]]).toBe(0);
      expect(footingOf(opened(map, jamAt(map, 0, 0))).from(starts[0], 0)[ground[0]]).toBe(1);
      expect(footingOf(opened(map, jamAt(map, 1, 1))).from(starts[1], 0)[ground[0]]).toBe(1);
      expect(reached[cellOf(17, 13) + LEVEL], `seed ${seed}`).toBe(1);
      expect(footing.from(starts[1], 0)[cellOf(46, 26) + LEVEL], `seed ${seed}`).toBe(1);
      for (const [x, z] of [[19, 13], [44, 26]]) {
        const wreck = ridersOf(map).find(({ slabs }) => slabs![0].cells.includes(cellOf(x, z)));
        expect(wreck!.slabs![0].cells).toHaveLength(6);
      }
    }
    expect([...under].sort((a, b) => a - b)).toEqual([cellOf(31, 12), cellOf(32, 27)]);
    expect([topOf(world(1).terrain, 31, 12), topOf(world(1).terrain, 32, 27)]).toEqual([DECK_TOP, DECK_TOP]);
  });

  it('builds for seeds 1 to 300, the median well within 30 ms', () => {
    const median = bestOf(msLimit(30), () => {
      const times = Array.from({ length: 300 }, (_, i) => {
        const begun = performance.now();
        world(i + 1);
        return performance.now() - begun;
      }).sort((a, b) => a - b);
      console.log(`highway: built in ${times[150].toFixed(2)} ms median, ${times[299].toFixed(2)} ms at most`);
      return times[150];
    });
    expect(median).toBeLessThan(msLimit(30));
  }, 60_000);

  it('is the same for the same seed, and others differ in the vehicles', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(world(1).terrain.height).not.toEqual(world(2).terrain.height);
    expect(highway(mulberry32(1)).riders).not.toEqual(highway(mulberry32(2)).riders);
    const [a, b] = [world(1), world(2)];
    for (let c = 0; c < MAP_W * MAP_D; c++) if (!isRoadRow(zOf(c))) expect(a.terrain.height[c]).toBe(b.terrain.height[c]);
    expect(a.terrain.kind[cellOf(30, 20)]).toBe(Block.Grass);
  });

  it('is among the maps of the random draw, by its place in the list, in a match and between two phones', () => {
    const place = MAP_IDS.indexOf('highway');
    const drawn = (roll: number) => {
      const seeded = mulberry32(1);
      let first: number | null = roll; // the map is the first thing drawn
      const rng = () => {
        const next = first ?? seeded();
        first = null;
        return next;
      };
      return [createMatch({ playerVehicle: 'abrams', playerShell: 'shell', seed: 1 }, rng).state.map, drawMap(() => roll)];
    };
    expect([place - 0.01, place, place + 0.99, place + 1.01].map((at) => drawn(at / MAP_IDS.length)))
      .toEqual([MAP_IDS[place - 1], 'highway', 'highway', MAP_IDS[place + 1]].map((id) => [id, id]));
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner', { timeout: 120_000, retry: 2 }, (difficulty) => {
    let slowest = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const run = () => {
        let worst = 0;
        let last = performance.now();
        const result = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'highway', seed, difficulty }, IDLE, (sim) => {
          const now = performance.now();
          if (sim.state.turn === 'computer') worst = Math.max(worst, now - last);
          last = now;
        });
        return { ...result, worst };
      };
      const { sim, worst } = run();
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
      const best = difficulty === 'hell' ? bestOf(msLimit(20), (n) => (n === 0 ? worst : run().worst)) : worst;
      slowest = Math.max(slowest, best);
    }
    console.log(`highway, ${difficulty}: the slowest step of the computer's turns took ${slowest.toFixed(2)} ms`);
    if (difficulty === 'hell') expect(slowest).toBeLessThan(msLimit(20));
  }); // the 20 ms is the rules' cost: a miss under the load of the whole run is tried again

  /** Places on the ground below and between the bridges, clear of all that stands there. */
  const BELOW = [[20.5, 12.5], [44.5, 27.5], [31.5, 20.5], [28.5, 12.5], [36.5, 27.5]] as const;

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('comes to an end against %s with both below the bridges, behind jams that the human cannot open', (difficulty) => {
    const ends = { shot: 0, sudden: 0 };
    let longest = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const [playerShell, other] = [(['molotov', 'lance', 'rooster'] as const)[seed % 3], Math.floor(seed / SELECTABLE.length)];
      const sim = createSim({
        seed, map: 'highway', difficulty, playerShell, playerVehicle: SELECTABLE[seed % SELECTABLE.length], computerVehicle: SELECTABLE[other % SELECTABLE.length],
      });
      const { state } = sim;
      state.shellChangesLeft = 0;
      expect(pointsTaken(state.player.id, playerShell)).toBe(0);
      for (const [v, i] of [[state.player, seed], [state.computer, seed + 1 + (seed % (BELOW.length - 1))]] as const) {
        const [x, z] = BELOW[i % BELOW.length];
        Object.assign(v, { x, z, y: OPEN_GROUND });
        refreshVehicle(v, state.terrain);
      }
      const from = footingOf(state.terrain).from(cellOf(Math.floor(state.player.x), Math.floor(state.player.z)), 0);
      expect([from[cellOf(Math.floor(state.computer.x), Math.floor(state.computer.z))], from[starts[0]], from[starts[1]]], `seed ${seed}: shut in together`).toEqual([1, 0, 0]);

      const rng = mulberry32(seed);
      let [turn, steps] = [state.turnNumber, 0];
      while (state.phase !== 'over') {
        if (state.turnNumber !== turn) [turn, steps] = [state.turnNumber, 0];
        if (++steps > 60 * 60) throw new Error(`seed ${seed}: turn ${turn} does not end, in ${state.phase} of the ${state.turn}`);
        if (turn > 400) throw new Error(`seed ${seed}: the match does not end`);
        if (state.turn === 'player' && state.phase === 'move') {
          sim.endMove();
          sim.setAim(rng() * 6 - 3, rng()); // anywhere
          expect(sim.fire()).toBe(true);
        }
        sim.step(1 / 60, IDLE);
      }
      expect(state.winner, `seed ${seed}`).not.toBeNull();
      ends[state.quietTurns >= SUDDEN_DEATH_TURNS ? 'sudden' : 'shot']++;
      longest = Math.max(longest, state.turnNumber);
    }
    console.log(`highway, ${difficulty}, both below: ${ends.shot} ended by a shot and ${ends.sudden} by sudden death, after ${longest} turns at most`);
  }, 120_000);

  it.each(['hard', 'hell'] as Difficulty[])('%s fires in every turn of 20 matches, behind its jams as well', (difficulty) => {
    for (let seed = 1; seed <= 20; seed++) {
      const { sim, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'highway', seed, difficulty });
      expect(sim.state.phase, `seed ${seed}`).toBe('over');
      expect(ofType(events, 'passed').filter(({ side }) => side === 'computer'), `seed ${seed}`).toEqual([]);
      if (sim.state.turnNumber > 1) expect(ofType(events, 'fired').filter(({ side }) => side === 'computer').length, `seed ${seed}`).toBeGreaterThan(0);
    }
  }, 120_000);
});
