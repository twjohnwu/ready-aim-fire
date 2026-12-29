import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type SimEvent, type VehicleState } from '../src/contract';
import { outBy } from '../src/render/beyond';
import { MapScene, TRAIN_LENGTH } from '../src/render/mapscene';
import { CLEAR, type Kit } from '../src/render/outskirts';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { at, EXITS, MOUTH, SUMMITS } from '../src/render/themes/railway';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { OPEN_GROUND, reachesTrack } from '../src/sim/maps/builder';
import { BRIDGES, CROSS_LANES, MAIN_LANES, railway, RIVER } from '../src/sim/maps/railway';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected } from '../src/sim/terrain';
import { pushedTo } from '../src/sim/train';
import { createVehicle, drive } from '../src/sim/vehicle';
import { IDLE, ofType } from './helpers';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const RADII = Object.values(VEHICLES).map((v) => v.radius);
const WIDEST = Math.max(...RADII);
const NARROWEST = Math.min(...RADII);
const DECKS = Object.values(BRIDGES);
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const CELLS = Array.from({ length: MAP_W * MAP_D }, (_, c) => c);
const world = (seed: number) => generateMap('railway', mulberry32(seed));
const TRACKS = railway(mulberry32(1)).tracks;
const onTrack = (cell: number) => TRACKS.some((t) => reachesTrack(t, xOf(cell), zOf(cell)));
const inRiver = (x: number) => x >= RIVER[0] && x <= RIVER[1];
const deckAt = (cell: number) => inRiver(xOf(cell)) && DECKS.some(([a, b]) => zOf(cell) >= a && zOf(cell) <= b);

/** The cells of each wagon: a building with a load of metal that is no cover object. */
function wagons({ buildings, cover, terrain }: GeneratedMap): number[][] {
  const covered = new Set(cover.flatMap((c) => c.cells));
  return buildings.map((b) => b.cells).filter((cells) => !covered.has(cells[0]) && cells.some((c) => terrain.kind[c] === Block.Metal));
}

/** The terrain with these cells walled off. */
const without = ({ terrain }: GeneratedMap, gone: (cell: number) => boolean) => (
  { ...terrain, height: terrain.height.map((h, c) => (gone(c) ? 255 : h)) }
);

describe('Railway', () => {
  it('has a line from west to east and one from north to south, which cross in the middle', () => {
    const [main, cross] = railway(mulberry32(1)).tracks;
    expect([main.id, main.along, main.lanes]).toEqual(['main', 'x', [19, 21]]);
    expect([cross.id, cross.along, cross.lanes]).toEqual(['cross', 'z', [30, 33]]);
    expect(main.lanes[0]).toBeLessThanOrEqual(MAP_D / 2);
    expect(main.lanes[1]).toBeGreaterThanOrEqual(MAP_D / 2);
    expect(cross.lanes[0]).toBeLessThan(MAP_W / 2);
    expect(cross.lanes[1]).toBeGreaterThanOrEqual(MAP_W / 2);
    for (const seed of SEEDS) {
      const { terrain, ground, tracks } = world(seed);
      expect(tracks).toEqual([main, cross]);
      for (const c of CELLS.filter(onTrack)) expect([terrain.height[c], ground[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, OPEN_GROUND]);
    }
  });

  it('runs trains every 3 to 5 rounds on every difficulty and between two players, unseen on hell only', () => {
    const { tracks } = world(1);
    for (const track of tracks!) expect(track.rounds).toEqual([3, 5]);
    const how = (difficulty: Difficulty, pvp = false) => runningIn(tracks, { difficulty, pvp }).map((t) => [t.id, t.hidden]);
    for (const difficulty of ['easy', 'hard'] as const) expect(how(difficulty)).toEqual([['main', false], ['cross', false]]);
    expect(how('hell')).toEqual([['main', true], ['cross', true]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) expect(how(difficulty, true)).toEqual([['main', false], ['cross', false]]);
  });

  it('has a river from edge to edge with three unbreakable spans over it, the one in the middle for the line', () => {
    expect(RIVER[0]).toBeGreaterThan(CROSS_LANES[1]);
    expect(BRIDGES.rail[0]).toBeLessThanOrEqual(MAIN_LANES[0]);
    expect(BRIDGES.rail[1]).toBeGreaterThanOrEqual(MAIN_LANES[1]);
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.spans!.map((s) => s.unbreakable)).toEqual([true, true, true]);
      expect(map.deep).toBeUndefined();
      const decked = map.spans!.flatMap((s) => s.cells);
      expect(decked.sort((a, b) => a - b)).toEqual(CELLS.filter(deckAt));
      for (const c of CELLS.filter((c) => inRiver(xOf(c)) && !deckAt(c))) {
        expect([map.terrain.kind[c], map.terrain.height[c]], `${seed}: ${c}`).toEqual([Block.Water, OPEN_GROUND - 1]);
      }
      expect(CELLS.filter((c) => map.terrain.kind[c] === Block.Water && !inRiver(xOf(c)))).toEqual([]);
    }
  });

  it('has a level crossing over the north-south line at the head of each road bridge', () => {
    for (const seed of SEEDS) {
      const { terrain } = world(seed);
      for (const [z0, z1] of [BRIDGES.upper, BRIDGES.lower]) {
        for (let z = z0; z <= z1; z++) {
          for (let x = CROSS_LANES[0]; x <= CROSS_LANES[1]; x++) expect(terrain.kind[cellOf(x, z)]).toBe(Block.Wood);
        }
      }
    }
  });

  it('lets the widest vehicle over each bridge alone, and from each start to each, for 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      const { starts } = map;
      for (const [z0, z1] of DECKS) {
        const middle = z0 + 2;
        const only = without(map, (c) => deckAt(c) && (zOf(c) < z0 || zOf(c) > z1));
        for (const { x, z } of [starts!.first, starts!.second]) {
          expect(pathExists(map.terrain, cellAt(x, z), cellOf(RIVER[0] + 1, middle), WIDEST), `seed ${seed}: row ${middle}`).toBe(true);
        }
        const [west, east] = [starts!.first, starts!.second].map(({ x, z }) => cellAt(x, z));
        expect(pathExists(only, west, east, WIDEST), `seed ${seed}: only over row ${middle}`).toBe(true);
        expect(pathExists(only, east, west, WIDEST), `seed ${seed}: only back over row ${middle}`).toBe(true);
      }
    }
  }, 120_000);

  it('has no way from start to start that keeps off the lines', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const [from, to] = [map.starts!.first, map.starts!.second].map(({ x, z }) => cellAt(x, z));
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
      expect(pathExists(without(map, onTrack), from, to, NARROWEST), `seed ${seed}`).toBe(false);
    }
  });

  it('has no way from bank to bank that keeps off the lines, for a vehicle of any size', () => {
    for (const seed of SEEDS) {
      const { terrain } = world(seed);
      // For the middle of a hull alone, whatever is in the way of the rest of it or too high.
      const isFree = (cell: number) => terrain.kind[cell] !== Block.Water && !onTrack(cell);
      const seen = new Set(CELLS.filter((c) => xOf(c) > RIVER[1] && isFree(c)));
      expect(seen.size).toBeGreaterThan(0);
      for (const c of seen) { // grows as it goes
        const [x, z] = [xOf(c), zOf(c)];
        for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
          if (nx >= 0 && nx < MAP_W && nz >= 0 && nz < MAP_D && isFree(cellOf(nx, nz))) seen.add(cellOf(nx, nz));
        }
      }
      expect([...seen].filter((c) => xOf(c) < RIVER[0]), `seed ${seed}`).toEqual([]);
      expect([...seen].some((c) => deckAt(c))).toBe(true); // it does get onto the bridges
    }
  });

  it('has the line right at the western end of each bridge, where the narrowest vehicle comes off it', () => {
    const { terrain } = world(1);
    const id = Object.values(VEHICLES).find(({ radius }) => radius === NARROWEST)!.id;
    const other = { ...createVehicle('computer', 'mortar', terrain), x: -50, z: -50 };
    for (const [z0, z1] of DECKS) {
      for (let z = z0; z <= z1; z++) {
        const v = { ...createVehicle('player', id, terrain), x: RIVER[1] + 1.5, z: z + 0.5 };
        for (let i = 0; i < 600 && v.x >= RIVER[0]; i++) drive(v, other, terrain, -1, 0, 1 / 60);
        if (v.x < RIVER[0]) expect(onTrack(cellAt(v.x, v.z)), `row ${z}`).toBe(true);
        else expect([z0, z1], `row ${z}`).toContain(z); // too near the edge of the deck
      }
    }
  });

  it('starts both two clear rows off the line, with nothing standing within 5 blocks', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.starts).toEqual({ first: { x: 9.5, z: 16.5 }, second: { x: 54.5, z: 24.5 } });
      expect(MAIN_LANES[0] - Math.floor(map.starts!.first.z) - 1).toBe(2);
      expect(Math.floor(map.starts!.second.z) - MAIN_LANES[1] - 1).toBe(2);
      for (const c of CELLS.filter((c) => nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5))) {
        expect([map.terrain.height[c], map.terrain.kind[c] === Block.Water, onTrack(c) && deckAt(c)], `${seed}: ${c}`)
          .toEqual([OPEN_GROUND, false, false]);
      }
    }
  });

  it('has 8 to 12 wagons on two sidings a bank, none on a line or a bridge, with a gap around each', () => {
    const counts = new Set<number>();
    for (const seed of SEEDS) {
      const map = world(seed);
      const all = wagons(map);
      counts.add(all.length);
      expect(all.length, `seed ${seed}`).toBeGreaterThanOrEqual(8);
      expect(all.length, `seed ${seed}`).toBeLessThanOrEqual(12);
      const west = all.filter(([c]) => xOf(c) < RIVER[0]);
      expect(Math.abs(west.length * 2 - all.length)).toBeLessThanOrEqual(1);
      expect(new Set(all.map(([c]) => xOf(c))).size).toBe(4);
      for (const cells of all) {
        expect(cells).toHaveLength(12);
        expect(cells.filter((c) => onTrack(c) || deckAt(c))).toEqual([]);
        const load = cells.filter((c) => map.terrain.height[c] === OPEN_GROUND + 2);
        expect(load).toHaveLength(8);
        for (const c of cells) expect(map.terrain.height[c]).toBe(OPEN_GROUND + (load.includes(c) ? 2 : 1));
      }
      expect(map.cover.map((c) => c.shape)).not.toContain('container');
    }
    expect(counts.size).toBeGreaterThan(2);
  });

  it('keeps the two embankments, cut through for the line, and the roads over them', () => {
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      for (const x0 of [21, 40]) {
        for (const z of [0, 8, 14, 25, 31, 39]) {
          expect([0, 1, 2, 3, 4, 5].map((i) => ground[cellOf(x0 + i, z)] - OPEN_GROUND), `${x0}, ${z}`).toEqual([1, 2, 2, 2, 2, 1]);
        }
        for (let z = BRIDGES.rail[0]; z <= BRIDGES.rail[1]; z++) expect(terrain.height[cellOf(x0 + 2, z)]).toBe(OPEN_GROUND);
      }
    }
  });

  it('has a fuel tank on each bank off the lines and one at the head of a road bridge', () => {
    const third = new Set<number>();
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(map.fuel).toHaveLength(3);
      expect(map.fuel).toContain(cellOf(9, 9));
      expect(map.fuel).toContain(cellOf(54, 30));
      const [other] = map.fuel.filter((c) => c !== cellOf(9, 9) && c !== cellOf(54, 30));
      expect([cellOf(29, 8), cellOf(38, 31)]).toContain(other);
      third.add(other);
      const fits = standing(map.terrain, WIDEST);
      for (const cell of map.fuel) {
        expect(onTrack(cell)).toBe(false);
        expect(fits(xOf(cell), zOf(cell)), `seed ${seed}: ${cell}`).toBe(true);
        for (const { x, z } of [map.starts!.first, map.starts!.second]) {
          expect(pathExists(map.terrain, cellAt(x, z), cell, WIDEST), `seed ${seed}: ${cell}`).toBe(true);
        }
      }
    }
    expect(third.size).toBe(2);
  });

  it('is generated for 200 seeds, with a way from start to start', () => {
    for (let seed = 1; seed <= 200; seed++) expect(startsConnected(world(seed)), `seed ${seed}`).toBe(true);
  }, 60_000);

  it('is the same for the same seed, and others differ only in what is drawn by chance', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    const [a, b] = [world(1), world(2)];
    expect(a.terrain.height).not.toEqual(b.terrain.height);
    expect([b.starts, b.tracks, b.spans, b.scenery, b.landmarks, b.bigTree]).toEqual([a.starts, a.tracks, a.spans, a.scenery, a.landmarks, a.bigTree]);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'railway', seed: 1 }).state.map).toBe('railway');
  });

  it('has a hill with a tunnel at each end of both lines, beyond where the camera may stand and clear of the river', () => {
    expect(THEMES.railway.landmarks).toHaveLength(4);
    for (const { x, z } of SUMMITS) {
      expect(outBy(x, z)).toBeGreaterThan(CLEAR);
      expect(inRiver(Math.floor(x))).toBe(false);
    }
  });

  it('has its hills and the mouths of its tunnels on the bank, each mouth about the line where a train starts and ends', () => {
    const boxes: { x: [number, number]; z: [number, number] }[] = [];
    const add = (x0: number, x1: number, z0: number, z1: number) => void boxes.push({ x: [x0, x1], z: [z0, z1] });
    THEMES.railway.dress!({
      fine: true, seed: 1, snow: false, chance: () => 0.99, ground: () => OPEN_GROUND, flat() {},
      box: (x0: number, x1: number, _y0: number, _y1: number, z0: number, z1: number) => add(x0, x1, z0, z1),
      stops: (x0: number, x1: number, z0: number, z1: number) => add(x0, x1, z0, z1),
    } as unknown as Kit);
    // Up to the far end of the hills; beyond them something may stand on an island.
    const near = boxes.filter(({ z: [z0, z1] }) => (z1 <= 0 || z0 >= MAP_D) && z1 > -36 && z0 < MAP_D + 36);
    expect(near.length).toBeGreaterThan(20);
    expect(near.filter(({ x: [x0, x1] }) => x1 > RIVER[0] && x0 < RIVER[1] + 1)).toEqual([]);

    const [state, scene] = [createDuel({ seed: 1, map: 'railway', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } }).state,
      new MapScene(new Res(), { glow: { sprite() {} }, haze() {}, jolt() {} } as never)];
    for (const [i, track] of (['main', 'cross'] as const).entries()) {
      scene.begin([{ type: 'trainPassed', track, direction: 1 }], state, TRACKS);
      const { train } = scene;
      const places: { x: number; z: number }[] = [];
      for (let n = 0; scene.playing; n++) {
        if (n > 10_000) throw new Error('it never ends');
        scene.update(1 / 600);
        if (train.visible) places.push({ x: train.position.x, z: train.position.z });
      }
      const [from, to] = [at(EXITS[2 * i], MOUTH, 0), at(EXITS[2 * i + 1], MOUTH + TRAIN_LENGTH, 0)]; // the tail of it is in the mouth
      for (const [is, meant] of [[places[0], from], [places.at(-1)!, to]]) expect(Math.hypot(is.x - meant.x, is.z - meant.z), track).toBeLessThan(0.3);
    }
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'railway', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 240_000);
});

describe('a train on Railway', () => {
  it.each([['', true], [', nor where that is gone', false]] as const)('pushes no vehicle into the river or across it but by the rail bridge, from any place on either line%s', (_name, isBridged) => {
    const map = world(1);
    // With the bridge there is no water in any lane: only without it can a push that skips water show.
    if (!isBridged) for (const c of map.spans!.flatMap(({ cells }) => cells)) map.terrain.kind[c] = Block.Water;
    let stopped = 0;
    for (const { id } of Object.values(VEHICLES)) {
      const fits = standing(map.terrain, VEHICLES[id].radius);
      const v = createVehicle('player', id, map.terrain);
      const other = { ...createVehicle('computer', 'mortar', map.terrain), x: -50, z: -50 };
      for (const track of map.tracks!) {
        for (const c of CELLS.filter((c) => reachesTrack(track, xOf(c), zOf(c)) && fits(xOf(c), zOf(c)))) {
          for (const direction of [1, -1] as const) {
            Object.assign(v, { x: xOf(c) + 0.5, z: zOf(c) + 0.5 });
            const to = pushedTo(map, v, other, track, direction);
            if (!to) {
              stopped++;
              continue;
            }
            // Every cell of the lane that its middle comes over, not only the last one.
            const way = [to.x - v.x, to.z - v.z];
            for (let n = 0; n <= Math.abs(way[0] + way[1]); n++) {
              const under = cellAt(v.x + Math.sign(way[0]) * n, v.z + Math.sign(way[1]) * n);
              expect(map.terrain.kind[under], `${id} at ${c}, over ${under}`).not.toBe(Block.Water);
            }
            expect(map.terrain.kind[cellAt(to.x, to.z)], `${id} at ${c}`).not.toBe(Block.Water);
            expect(fits(Math.floor(to.x), Math.floor(to.z)), `${id} at ${c}`).toBe(true);
            expect(reachesTrack(track, Math.floor(to.x), Math.floor(to.z))).toBe(true);
          }
        }
      }
    }
    expect(stopped).toBeGreaterThan(0);
  }, 60_000);

  it('pushes a vehicle from the bank onto the whole rail bridge, and from there to the other bank, one way and the other', () => {
    const map = world(1);
    const main = map.tracks!.find(({ id }) => id === 'main')!;
    const lane = 20;
    for (let x = RIVER[0]; x <= RIVER[1]; x++) {
      expect(map.spans!.some(({ cells }) => cells.includes(cellOf(x, lane))) && map.terrain.kind[cellOf(x, lane)] !== Block.Water).toBe(true);
    }
    const other = { ...createVehicle('computer', 'mortar', map.terrain), x: -50, z: -50 };
    for (const [from, to, direction] of [[RIVER[0] - 1, RIVER[1], 1], [RIVER[0], RIVER[1] + 1, 1], [RIVER[1] + 1, RIVER[0], -1], [RIVER[1], RIVER[0] - 1, -1]] as const) {
      const v = Object.assign(createVehicle('player', 'abrams', map.terrain), { x: from + 0.5, z: lane + 0.5 });
      expect(pushedTo(map, v, other, main, direction)).toEqual({ x: to + 0.5, z: lane + 0.5 });
    }
  });

  /** Plays on, both sides shooting at nothing, until `done`. */
  function until(duel: Duel, done: () => boolean): SimEvent[] {
    const { state } = duel;
    const events: SimEvent[] = [];
    for (let i = 0; !done() && state.phase !== 'over'; i++) {
      if (i > 60_000) throw new Error('that never came');
      if (state.phase === 'move') {
        duel.endMove(state.turn);
        duel.setAim(state.turn, Math.PI, 0.3);
        duel.fire(state.turn);
      }
      events.push(...duel.step(1 / 60, { player: IDLE, computer: IDLE }));
    }
    return events;
  }

  it.each([1, -1] as const)('takes a vehicle that stands on the rail bridge along, direction %i', (direction) => {
    const duel = createDuel({
      seed: 1, map: 'railway', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' },
    });
    const { state } = duel;
    until(duel, () => state.trains.length > 0);
    const [run] = state.trains;
    Object.assign(run, { track: 'main', direction });
    const v: VehicleState = state.player;
    Object.assign(v, { x: RIVER[0] + 1.5, z: MAIN_LANES[0] + 1.5 });
    const events = until(duel, () => state.turnNumber >= run.arrives);
    expect(ofType(events, 'trainPassed')).toHaveLength(1);
    expect(ofType(events, 'damage').filter((e) => e.cause === 'train' && e.side === 'player')).toHaveLength(1);
    expect(state.terrain.kind[cellAt(v.x, v.z)]).not.toBe(Block.Water);
    expect(direction * (v.x - (RIVER[0] + 1.5))).toBeGreaterThanOrEqual(3);
  });
});
