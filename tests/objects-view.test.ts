// What stands on the map is drawn by what the rules say was laid there, so the same before and after the match is loaded anew.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type MapId, type MapObject, type MatchState, type Side } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { type Buildings, Layout, Prop } from '../src/render/buildings';
import { Falling, PIECE_CAP } from '../src/render/collapse';
import { Covers } from '../src/render/cover';
import type { Quality } from '../src/render/quality';
import { Sculptor } from '../src/render/sculpt';
import { TerrainView } from '../src/render/terrain';
import { Tile } from '../src/render/textures';
import { CHUNK_D } from '../src/render/volume';
import { createDuel, type Duel, type DuelConfig, mapOfDuel } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { CARGO, SHIP, WAYS } from '../src/sim/maps/warehouse';
import { type CoverObject, type GeneratedMap, LARGE_CRATER_RADIUS, OPEN_GROUND } from '../src/sim/terrain';
import { boxesOf, facesOf, pictureOf } from './drawn';
import { changed, ofType, throwOnto } from './helpers';
import { cellOf } from './range';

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

const FRAME = 1 / 60;
/** In so many frames all chunks that are owed have been built, whatever each took. */
const SETTLED = 40;
/** The port yard, also for a map that is made to be one. */
const port = MAPS.warehouse.make;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

const configOf = (map: MapId, seed: number): DuelConfig => ({
  seed, map, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
});
const middle = (cells: readonly number[]) => ({
  x: cells.reduce((sum, cell) => sum + (cell % MAP_W) + 0.5, 0) / cells.length,
  z: cells.reduce((sum, cell) => sum + Math.floor(cell / MAP_W) + 0.5, 0) / cells.length,
});

/** The first match of these whose map has something that `find` takes. */
function matchWith<T>(map: MapId, find: (world: GeneratedMap) => T | undefined): { state: MatchState; world: GeneratedMap; found: T } {
  for (const seed of SEEDS) {
    const world = mapOfDuel(configOf(map, seed));
    const found = find(world);
    if (found !== undefined) return { state: createDuel(configOf(map, seed)).state, world, found };
  }
  throw new Error(`no such thing on ${map}`);
}

/** Right beside one of these cells, or at a corner of it. */
const touches = (i: number, cells: readonly number[]) => cells.some((cell) => (
  Math.abs((i % MAP_W) - (cell % MAP_W)) <= 1 && Math.abs(Math.floor(i / MAP_W) - Math.floor(cell / MAP_W)) <= 1
));

/** As a bite leaves these cells: see bite() in collapse.ts. */
function bite({ terrain }: MatchState, { ground }: GeneratedMap, cells: readonly number[]): void {
  for (const cell of cells) [terrain.height[cell], terrain.kind[cell]] = [ground[cell], Block.Rubble];
}

describe.each(['high', 'low'] as Quality[])('what stands on the map, %s quality', (quality) => {
  let renderer: SceneRenderer;
  let view: TerrainView;
  let falling: Falling;
  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const [load, loadFalling] = [TerrainView.prototype.load, Falling.prototype.load];
    vi.spyOn(TerrainView.prototype, 'load').mockImplementation(function (this: TerrainView, ...args) {
      view = this;
      load.apply(this, args);
    });
    vi.spyOn(Falling.prototype, 'load').mockImplementation(function (this: Falling, ...args) {
      falling = this;
      loadFalling.apply(this, args);
    });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  type Cells = Record<string, Uint8Array>;
  const covers = () => {
    const { covers: low, sculptor } = view as unknown as { covers?: Covers; sculptor?: { covers: Covers } };
    return low ?? sculptor!.covers;
  };
  /** What each of these cells is drawn as: its cover with where that lies, and its building. */
  const drawn = ({ terrain }: MatchState, cells: readonly number[]) => cells.map((i) => {
    const [cover, house] = [covers() as unknown as Cells, view.buildings as Buildings];
    return [
      covers().intact(terrain, i) && ['type', 'base', 'x0', 'z0', 'w', 'd'].map((layer) => cover[layer][i]),
      house.intact(terrain, i) && [house.style[i], house.tone[i], house.seed[i], house.props[i], house.props[i] & (Prop.Escape | Prop.Stoop) ? house.face[i] : 0],
    ];
  });

  const settle = (state: MatchState) => {
    for (let n = 0; n < SETTLED; n++) renderer.frame(state, FRAME);
  };
  /** What the meshes show on each cell once all of it is built. */
  const shown = (state: MatchState) => {
    settle(state);
    return pictureOf(view);
  };
  /** The cells that are drawn otherwise. */
  const unlike = (one: readonly string[], other: readonly string[]) => one.flatMap((text, i) => (text === other[i] ? [] : [i]));
  /** The column of each of these cells is there, as high as the rules have it, and looks like what it is of; in high quality, on which the sides tell it, by its top. */
  const expectDrawn = ({ terrain }: MatchState, cells: readonly number[], tiles: readonly Tile[]) => {
    if (view.fine) {
      const all = facesOf(view);
      for (const i of cells) expect(Math.max(...all[i].filter(({ dir }) => dir === 2).map(({ y }) => y + 1)), `cell ${i}`).toBeGreaterThanOrEqual(terrain.height[i] * 4 - 2);
      return;
    }
    const all = boxesOf(view);
    for (const i of cells) expect(all[i].filter(({ mesh, size, side }) => mesh === 0 && size[1] === terrain.height[i] && tiles.includes(side)), `cell ${i}`).toHaveLength(1);
  };

  it.each<[string, MapId, readonly Tile[], (world: GeneratedMap) => readonly number[] | undefined]>([
    ['a truck', 'highway', [Tile.Plain], (world) => world.buildings.find(({ cells: [first, ...rest] }) => (
      rest.length === 11 && world.terrain.kind[first] === Block.Metal && world.terrain.height[first] === world.ground[first] + 3
    ))?.cells],
    ['a container', 'airport', [Tile.Plain], (world) => world.cover.find(({ shape }) => shape === 'container')?.cells],
    ['a barrier', 'farm', [Tile.Concrete], (world) => world.cover.find(({ shape, cells }) => shape === 'barrier' && cells.length === 3)?.cells],
    ['a house', 'downtown', [Tile.Brick, Tile.Brownstone, Tile.Deco, Tile.Glass], (world) => world.buildings.find(({ cells: [first, ...rest] }) => rest.length > 11 && world.terrain.height[first] > 7)?.cells],
  ])('%s that has lost a part is drawn after a repair as the rest of it was before', (what, map, tiles, find) => {
    const { state, world, found } = matchWith(map, find);
    renderer.loadMatch(state);
    const cells = [...found].sort((a, b) => a - b);
    // The middle of a barrier, else the corner with the first cell, from which a building is told.
    const gone = what === 'a barrier' ? [cells[1]]
      : cells.filter((i) => Math.abs((i % MAP_W) - (cells[0] % MAP_W)) < 2 && Math.floor(i / MAP_W) - Math.floor(cells[0] / MAP_W) < 2);
    const left = cells.filter((i) => !gone.includes(i));
    const before = drawn(state, left);
    expect(before.every(([cover, house]) => cover || house)).toBe(true);
    expectDrawn(state, cells, tiles);
    const whole = shown(state);
    bite(state, world, gone);
    renderer.handle([changed(state.terrain, gone)], state);
    const live = shown(state);
    expectDrawn(state, left, tiles);
    // What is not right beside the part that is gone looks as before; nothing of that part is left.
    const far = left.filter((i) => !touches(i, gone));
    expect(far.length > 0 || what === 'a barrier').toBe(true);
    expect(unlike(whole, live).filter((i) => far.includes(i))).toEqual([]);
    expect(unlike(whole, live)).toEqual(expect.arrayContaining(gone));
    renderer.loadMatch(state);
    expect(drawn(state, left)).toEqual(before);
    expect(drawn(state, gone)).toEqual(gone.map(() => [false, false]));
    const anew = shown(state);
    expect(unlike(live, anew).filter((i) => cells.includes(i))).toEqual([]);
  });

  it('two houses wall to wall, of one kind and height, are two', () => {
    const { state, found: [one, two] } = matchWith('paris', ({ buildings, terrain: { kind, height } }) => {
      const pairs = buildings.flatMap((a) => buildings.map((b) => [a.cells, b.cells]));
      return pairs.find(([a, b]) => a !== b && a.length > 1 && b.length > 1 && kind[a[0]] === kind[b[0]] && height[a[0]] === height[b[0]]
        && a.some((i) => b.includes(i + 1) || b.includes(i + MAP_W)));
    });
    renderer.loadMatch(state);
    const seedsOf = (cells: readonly number[]) => [...new Set(cells.map((i) => view.buildings.seed[i]))];
    expect([seedsOf(one).length, seedsOf(two).length]).toEqual([1, 1]);
    expect(seedsOf(one)).not.toEqual(seedsOf(two));
  });

  const cargoCells = () => CARGO.flatMap(([x, z]) => [cellOf(x, z), cellOf(x + 1, z), cellOf(x, z + 1), cellOf(x + 1, z + 1)]);
  /** One hit on the ship of the port, which is one stage of it: its cargo, itself, or the two heaps. */
  const strikeShip = (duel: Duel) => {
    const events = throwOnto(duel, 'player', [{ x: (SHIP[0] + SHIP[1] + 1) / 2, y: 11.6, z: (SHIP[2] + SHIP[3] + 1) / 2 }]);
    if (duel.state.phase !== 'over') events.push(...throwOnto(duel, 'computer', []));
    return events;
  };

  it('what rises in the middle of a match is drawn at once as it is after a repair', () => {
    const duel = createDuel(configOf('warehouse', 1));
    const { state } = duel;
    renderer.loadMatch(state);
    const cargo = cargoCells();
    expect(drawn(state, cargo)).toEqual(cargo.map(() => [false, false]));
    const open = shown(state);
    renderer.handle(strikeShip(duel), state);
    expect(cargo.every((i) => state.terrain.height[i] > OPEN_GROUND)).toBe(true);
    const live = shown(state);
    expectDrawn(state, cargo, [Tile.Metal]);
    expect(unlike(open, live)).toEqual(expect.arrayContaining(cargo));
    const told = drawn(state, cargo);
    expect(told.every(([cover, house]) => cover || house)).toBe(true);
    renderer.loadMatch(state);
    expect(drawn(state, cargo)).toEqual(told);
    expect(unlike(live, shown(state))).toEqual([]);
  });

  /**
   * Each of these cells of cargo is drawn as the shed that its stack is, which no plain column of metal is: in low quality under a roof; in high,
   * with a window set back by a voxel from each side that is open, under the roof.
   */
  const expectCargo = ({ terrain }: MatchState, cells: readonly number[]) => {
    if (!view.fine) {
      const all = boxesOf(view);
      for (const i of cells) expect(all[i].filter(({ mesh, size }) => mesh === 0 && size[1] === terrain.height[i]).map(({ top }) => top), `cell ${i}`).toEqual([Tile.Roof]);
      return;
    }
    const all = facesOf(view);
    for (const i of cells) {
      // By the direction that a face looks in: the neighbour there, and which of the four voxels along that axis is one in from that side.
      for (const [dir, j, inner] of [[0, i + 1, 2], [1, i - 1, 1], [4, i + MAP_W, 2], [5, i - MAP_W, 1]]) {
        if (terrain.height[j] >= terrain.height[i]) continue;
        const window = all[i].filter((face) => face.dir === dir && face.y === terrain.height[i] * 4 - 3 && (dir < 2 ? face.x : face.z) % 4 === inner);
        expect(window.length, `cell ${i}, side ${dir}`).toBeGreaterThan(0);
      }
    }
  };
  /** Nothing is drawn on any of these cells that reaches more than a block over the open ground, as rubble does not. */
  const expectNoCargo = (cells: readonly number[]) => {
    const tops: number[][] = view.fine
      ? facesOf(view).map((all) => all.map(({ y }) => (y + 1) / 4))
      : boxesOf(view).map((all) => all.map(({ at, size }) => at[1] + size[1] / 2));
    for (const i of cells) expect(Math.max(0, ...tops[i]), `cell ${i}`).toBeLessThanOrEqual(OPEN_GROUND + 1);
  };

  it('what has risen and then loses a part, and the last of it, is drawn in play as after a repair', () => {
    const duel = createDuel(configOf('warehouse', 1));
    const { state } = duel;
    const world = mapOfDuel(configOf('warehouse', 1));
    renderer.loadMatch(state);
    renderer.handle(strikeShip(duel), state);
    const cargo = cargoCells();
    let before = shown(state);
    expectCargo(state, cargo);
    for (const gone of [cargo.filter((_, n) => n % 4 === 0), cargo.filter((_, n) => n % 4 !== 0 && n !== cargo.length - 1), cargo.slice(-1)]) {
      bite(state, world, gone);
      renderer.handle([changed(state.terrain, gone)], state);
      const live = shown(state);
      const left = cargo.filter((i) => state.terrain.height[i] > OPEN_GROUND);
      expectDrawn(state, left, [Tile.Metal]);
      expectCargo(state, left);
      expectNoCargo(cargo.filter((i) => !left.includes(i)));
      expect(unlike(before, live)).toEqual(expect.arrayContaining(gone));
      const told = drawn(state, cargo);
      expect(told.map(([cover, house]) => Boolean(cover || house))).toEqual(cargo.map((i) => left.includes(i)));
      renderer.loadMatch(state);
      expect(drawn(state, cargo)).toEqual(told);
      expect(unlike(live, shown(state))).toEqual([]);
      before = live;
    }
  });

  it('a stage has each cell drawn anew once, however much of a house is beside it', () => {
    const duel = createDuel(configOf('warehouse', 1));
    const { state } = duel;
    layHouse(duel, 998, SHIP[2] - 4, SHIP[2] - 1);
    renderer.loadMatch(state);
    strikeShip(duel);
    renderer.loadMatch(state); // with its cargo on the ground
    const redraw = vi.spyOn(view as unknown as { redraw: (...args: [unknown, readonly number[], boolean]) => void }, 'redraw');
    renderer.handle(strikeShip(duel), state);
    const lists = redraw.mock.calls.filter(([, , dug]) => dug).map(([, cells]) => cells);
    expect(lists.some((cells) => cells.includes(cellOf(47, SHIP[2] - 4)))).toBe(true); // the house is told anew
    for (const cells of lists) expect(new Set(cells).size).toBe(cells.length);
  });

  it('where nothing can rise, a crater has nobody look through what was laid', () => {
    const { state } = createDuel(configOf('farm', 1));
    let reads = 0;
    state.objects = new Proxy(state.objects!, { get: (list, key) => (reads++, Reflect.get(list, key)) });
    renderer.loadMatch(state);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    renderer.handle([changed(state.terrain, [cellOf(30, 20)])], state);
    expect(reads).toBe(0);
  });

  it('a crater that narrows a street takes its middle line away, in play as after a repair', () => {
    const { state } = createDuel(configOf('warehouse', 1));
    const middle = Array.from({ length: 3 }, (_, n) => cellOf(28 + n, WAYS.south));
    const side = middle.map((i) => i - MAP_W);
    expect([...middle, ...side].every((i) => state.terrain.kind[i] === Block.Road)).toBe(true);
    const lanes = () => middle.map((i) => (view as unknown as { lane: Uint8Array }).lane[i]);
    renderer.loadMatch(state);
    expect(lanes()).toEqual([1, 1, 1]);
    for (const i of side) [state.terrain.height[i], state.terrain.kind[i], state.terrain.crater[i]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    renderer.handle([changed(state.terrain, side)], state);
    const live = shown(state);
    expect(lanes()).toEqual([0, 0, 0]);
    renderer.loadMatch(state);
    expect(unlike(live, shown(state))).toEqual([]);
  });

  /** A brick house on the quay in these rows, wall to wall with where the ship comes down: the port has nothing there, and the rules want no such thing. */
  function layHouse({ state }: Duel, id: number, z0: number, z1: number): MapObject {
    const cells = Array.from({ length: 4 * (z1 - z0 + 1) }, (_, n) => cellOf(47 + (n % 4), z0 + (n >> 2)));
    const of = <T>(one: T) => cells.map(() => one);
    const beside = [47, 48, 49, 50].flatMap((x) => [cellOf(x, z0 - 1), cellOf(x, z1 + 1)])
      .concat(Array.from({ length: z1 - z0 + 1 }, (_, n) => z0 + n).flatMap((z) => [cellOf(46, z), cellOf(51, z)]));
    const house = { id, kind: 'building', cells, height: of(7), block: of(Block.Brick), ground: of(OPEN_GROUND), beside: beside.map((cell) => [cell, state.terrain.height[cell]] as const) } as const;
    expect([...cells, ...beside].every((cell) => state.terrain.height[cell] === OPEN_GROUND)).toBe(true);
    for (const cell of cells) [state.terrain.height[cell], state.terrain.kind[cell]] = [7, Block.Brick];
    state.objects = [...state.objects!, house];
    return house;
  }

  // In New York the house has a fire escape on its street face, in the port only things on its roof.
  it.each<MapId>(['warehouse', 'downtown'])('a house beside what rises looks the same in play as after a repair at every stage, with the look of %s', (map) => {
    vi.spyOn(MAPS[map], 'make').mockImplementation(port);
    const isOpen = ({ terrain: { height } }: GeneratedMap) => [...height.keys()].every((i) => (
      i % MAP_W < 46 || i % MAP_W > 51 || i < (SHIP[2] - 5) * MAP_W || i >= (CHUNK_D + 6) * MAP_W || height[i] === OPEN_GROUND
    ));
    const duel = createDuel(configOf(map, SEEDS.find((seed) => isOpen(mapOfDuel(configOf(map, seed))))!));
    const { state } = duel;
    // The second one reaches into the next chunk, of which the ship itself has nothing.
    const houses = [layHouse(duel, 998, SHIP[2] - 4, SHIP[2] - 1), layHouse(duel, 999, SHIP[3] + 1, CHUNK_D + 4)].map(({ cells }) => cells);
    renderer.loadMatch(state);
    const stages = houses.map((cells) => [drawn(state, cells)]);
    for (const stage of ['cargo', 'wreck', 'heaps']) {
      const events = strikeShip(duel);
      expect(ofType(events, 'dropStage'), stage).toHaveLength(1);
      renderer.handle(events, state);
      const [live, told] = [shown(state), drawn(state, [...state.terrain.height.keys()])];
      renderer.loadMatch(state);
      expect(drawn(state, [...state.terrain.height.keys()]), stage).toEqual(told);
      expect(unlike(live, shown(state)), stage).toEqual([]);
      houses.forEach((cells, n) => stages[n].push(drawn(state, cells)));
    }
    // It sees the wreck beside it as long as that is there, and only that.
    for (const [whole, cargo, wreck, heaps] of stages) {
      expect(cargo).toEqual(whole);
      expect(wreck).not.toEqual(whole);
      expect(heaps).toEqual(whole);
    }
  });

  it('what craters leave of a paved yard is no barrier, in play or after a repair', () => {
    const { state } = createDuel(configOf('warehouse', 1));
    const around = (i: number) => [-1, 0, 1].flatMap((dz) => [-1, 0, 1].map((dx) => i + dz * MAP_W + dx));
    const left = [...state.terrain.kind.keys()].find((i) => (
      i % MAP_W > 0 && i % MAP_W < MAP_W - 1 && around(i).every((j) => state.terrain.kind[j] === Block.Concrete && state.terrain.height[j] === OPEN_GROUND)
    ))!;
    const dug = around(left).filter((i) => i !== left);
    renderer.loadMatch(state);
    for (const i of dug) [state.terrain.height[i], state.terrain.kind[i], state.terrain.crater[i]] = [OPEN_GROUND - 1, Block.Scorched, 1];
    renderer.handle([changed(state.terrain, dug)], state);
    const live = shown(state);
    renderer.loadMatch(state);
    expect(drawn(state, [left])).toEqual([[false, false]]);
    expect(unlike(live, shown(state))).toEqual([]);
  });

  it.runIf(quality === 'low')('a lower column of a brick house keeps its facade where nobody says what was laid', () => {
    const { state, found } = matchWith('tokyo', (world) => world.buildings.find(({ cells: [first, ...rest] }) => (
      rest.length > 5 && world.terrain.kind[first] === Block.Brick && world.terrain.height[first] > OPEN_GROUND + 3
    ))?.cells);
    state.objects = undefined;
    renderer.loadMatch(state);
    const [cell] = found;
    state.terrain.height[cell]--;
    renderer.handle([changed(state.terrain, [cell])], state);
    shown(state);
    expectDrawn(state, [cell], [Tile.Brownstone, Tile.Deco]); // the plain column is of bricks
  });

  it.runIf(quality === 'low')('the ground under a model shows cracks only where nobody says what was laid', () => {
    const { state } = createDuel(configOf('farm', 1));
    const cell = state.objects!.find(({ kind }) => kind === 'building')!.cells[0];
    renderer.loadMatch(state);
    const colorOf = (cracked: readonly number[], objects?: readonly MapObject[]) => {
      view.load(structuredClone(state.terrain), undefined, cracked, [cell], [], objects);
      return boxesOf(view)[cell].filter(({ mesh }) => mesh === 0).map(({ color }) => color);
    };
    expect(colorOf([cell], state.objects)).toEqual(colorOf([], state.objects));
    expect(colorOf([cell])).not.toEqual(colorOf([]));
  });

  it('a car whose column has become something else of the same height is no car any more', () => {
    const { state, found } = matchWith('highway', (world) => world.buildings.find(({ cells: [first, ...rest] }) => (
      rest.length === 5 && world.terrain.kind[first] === Block.Metal && world.terrain.height[first] === world.ground[first] + 2
    ))?.cells);
    renderer.loadMatch(state);
    expect(drawn(state, found).every(([cover]) => cover)).toBe(true);
    for (const cell of found) state.terrain.kind[cell] = Block.Stone;
    renderer.handle([changed(state.terrain, [...found])], state);
    const live = shown(state);
    expect(drawn(state, found)).toEqual(found.map(() => [false, false]));
    renderer.loadMatch({ ...state, objects: undefined }); // by the ground alone it is stone
    const stone = shown(state);
    expect(unlike(live, stone).filter((i) => found.includes(i))).toEqual([]);
  });

  const away = (cell: number, { x, z }: { x: number; z: number }) => Math.hypot((cell % MAP_W) + 0.5 - x, Math.floor(cell / MAP_W) + 0.5 - z);
  /** Nothing else that stands is in reach of a large crater there. */
  const isAlone = ({ terrain, ground }: GeneratedMap, { cells }: CoverObject, at: { x: number; z: number }) => (
    at.x > 6 && at.z > 6 && at.x < MAP_W - 6 && at.z < MAP_D - 6
      && [...ground.keys()].every((i) => cells.includes(i) || away(i, at) > LARGE_CRATER_RADIUS + 1 || (terrain.height[i] === ground[i] && terrain.kind[i] !== Block.Water))
  );
  /**
   * Has a 1910 shell go off at a place and the renderer told of it. Returns the pieces in the air, and the blocks that these cells have lost over
   * the ground: what is dug out of that does not fall.
   */
  function blast(duel: Duel, { ground }: GeneratedMap, cells: readonly number[], { x, z }: { x: number; z: number }, side: Side = 'player'): { pieces: number; blocks: number } {
    const { state } = duel;
    const over = () => cells.reduce((sum, i) => sum + Math.max(0, state.terrain.height[i] - ground[i]), 0);
    const before = over();
    const events = throwOnto(duel, side, [{ x, y: OPEN_GROUND, z }]);
    expect(ofType(events, 'impact').filter(({ shell }) => shell === 'bomb1910')).toHaveLength(1); // a fuel tank may go off as well
    renderer.handle(events, state);
    renderer.frame(state, FRAME);
    const pieces = falling.live;
    for (let n = 0; falling.live > 0 && n < 600; n++) renderer.frame(state, FRAME);
    return { pieces, blocks: before - over() };
  }
  /** The first match on the farm in which a shot at what `find` takes there does this: how high the rubble is differs. */
  function firstBlast(find: (map: GeneratedMap) => { one: Pick<CoverObject, 'cells'>; at: { x: number; z: number } } | undefined, does: (duel: Duel, map: GeneratedMap, cells: readonly number[], at: { x: number; z: number }) => boolean): void {
    for (const seed of SEEDS) {
      const config: DuelConfig = { ...configOf('farm', seed), playerShell: 'bomb1910', pvp: { computerShell: 'bomb1910' } };
      const map = mapOfDuel(config);
      const found = find(map);
      if (!found) continue;
      const duel = createDuel(config);
      renderer.loadMatch(duel.state);
      if (does(duel, map, found.one.cells, found.at)) return;
    }
    throw new Error('no such shot');
  }
  const onRing = (map: GeneratedMap) => {
    for (const one of map.cover.filter(({ shape }) => shape === 'barrier')) {
      const { x, z } = middle(one.cells);
      const at = [[4.5, 0], [-4.5, 0], [0, 4.5], [0, -4.5]].map(([dx, dz]) => ({ x: x + dx, z: z + dz })).find((spot) => (
        isAlone(map, one, spot) && one.cells.every((i) => away(i, spot) > LARGE_CRATER_RADIUS - 1 && away(i, spot) <= LARGE_CRATER_RADIUS)
      ));
      if (at) return { at, one };
    }
    return undefined;
  };
  const stacked = (map: GeneratedMap) => {
    const one = map.cover.find((piece) => (
      piece.shape === 'crates' && map.terrain.height[piece.cells[0]] === map.ground[piece.cells[0]] + 2 && isAlone(map, piece, middle(piece.cells))
    ));
    return one && { one, at: middle(one.cells) };
  };

  it.each([['a barrier on the shallow outer ring of its crater', onRing], ['stacked crates in the middle of it', stacked]] as const)(
    'a 1910 shell brings %s down in as many pieces as it takes blocks', (_, find) => {
      firstBlast(find, (duel, map, cells, at) => {
        const { pieces, blocks } = blast(duel, map, cells, at);
        expect(cells.every((i) => duel.state.terrain.kind[i] === Block.Rubble && duel.state.terrain.crater[i] === 0)).toBe(true); // no crater yet
        expect(pieces).toBe(blocks);
        return blocks > 0;
      });
    },
  );

  it('the next one digs up what is left of a building, of which only the blocks over the ground go in pieces', () => {
    // Cover leaves flat rubble: only what is wider lies in a heap.
    firstBlast(({ buildings }) => {
      const wide = buildings.find(({ cells }) => cells.length >= 16);
      return wide && { one: wide, at: middle(wide.cells) };
    }, (duel, map, cells, at) => {
      const all = map.buildings.flatMap((one) => one.cells); // others may be in reach
      blast(duel, map, all, at);
      const { pieces, blocks } = blast(duel, map, all, at, 'computer');
      expect(cells.some((i) => duel.state.terrain.crater[i] === 1)).toBe(true);
      expect(pieces).toBe(Math.min(PIECE_CAP[quality], blocks));
      return blocks > 0 && blocks < PIECE_CAP[quality];
    });
  });
});

describe('what rises by turns on the same cells', () => {
  const row = (x0: number, x1: number) => Array.from({ length: x1 - x0 + 1 }, (_, n) => cellOf(x0 + n, 20));
  const riser = (id: number, cells: readonly number[], from: number, to: number): MapObject => {
    const of = <T>(one: T) => cells.map(() => one);
    return { id, kind: 'building', cells, height: of(7), block: of(Block.Brick), ground: of(OPEN_GROUND), beside: [], rises: true, stages: { of: 1, from, to } };
  };
  /** A street of open ground on which these cells stand as either would, and these are rubble. */
  const terrainOf = (stands: readonly number[], rubble: readonly number[]) => {
    const t = { height: new Uint8Array(MAP_W * MAP_D).fill(OPEN_GROUND), kind: new Uint8Array(MAP_W * MAP_D).fill(Block.Road), crater: new Uint8Array(MAP_W * MAP_D) };
    for (const i of stands) [t.height[i], t.kind[i]] = [7, Block.Brick];
    for (const i of rubble) t.kind[i] = Block.Rubble;
    return t;
  };
  /** The first one is there from stage 1 to 2, the second one, as high and of the same kind, from then on, with two cells in common. */
  const [first, second] = [riser(2, row(10, 13), 1, 2), riser(3, row(12, 15), 2, Infinity)];
  /** The second one on a part of the first. */
  const inner = riser(4, row(12, 13), 2, Infinity);

  it.each<[string, readonly MapObject[], readonly number[], readonly number[], MapObject]>([
    ['the first one whole', [first, second], row(10, 13), [], first],
    ['the first one whole, with rubble all around', [first, second], row(10, 13), row(14, 15), first],
    ['of the first one only what they have in common', [first, second], row(12, 13), row(10, 11), first],
    ['the second one whole', [first, second], row(12, 15), row(10, 11), second],
    ['of the second one only what they have in common', [first, second], row(12, 13), [...row(10, 11), ...row(14, 15)], second],
    ['the first one whole, and the other a part of it', [first, inner], row(10, 13), [], first],
    ['the second one, a part of the first', [first, inner], row(12, 13), row(10, 11), inner],
  ])('%s: all that stands is of that one', (_, pair, stands, rubble, one) => {
    const t = terrainOf(stands, rubble);
    for (const list of [pair, [...pair].reverse()]) {
      const { of } = new Layout().load(t, list);
      expect(stands.map((i) => of[i]?.id)).toEqual(stands.map(() => one.id));
      expect([...of.keys()].filter((i) => of[i] !== null)).toEqual(one.cells);
    }
  });

  it('is told anew in play as the one gives way to the other', () => {
    const layout = new Layout().load(terrainOf(row(10, 13), []), [second, first]);
    const then = terrainOf(row(12, 15), row(10, 11));
    expect(layout.follow(then).sort((a, b) => a - b)).toEqual(row(10, 15));
    expect(row(10, 15).map((i) => layout.of[i]?.id)).toEqual([undefined, undefined, 3, 3, 3, 3]);
    expect(layout.follow(then)).toEqual([]);
  });
});

describe('a state that does not say what was laid', () => {
  const flat = () => ({ height: new Uint8Array(MAP_W * MAP_D).fill(OPEN_GROUND), kind: new Uint8Array(MAP_W * MAP_D).fill(Block.Road), crater: new Uint8Array(MAP_W * MAP_D) });

  it('has a container of all its cells, also where one has the mark of a crater, and whatever it is of but rubble', () => {
    const t = flat();
    const cells = Array.from({ length: 8 }, (_, n) => cellOf(20 + (n % 4), 20 + (n >> 2)));
    for (const i of cells) [t.height[i], t.kind[i]] = [OPEN_GROUND + 2, Block.Metal];
    t.crater[cells[0]] = 1;
    const covers = new Covers();
    covers.load(t);
    expect(cells.map((i) => covers.intact(t, i))).toEqual([false, true, true, true, true, true, true, true]);
    [t.kind[cells[2]], t.kind[cells[3]]] = [Block.Stone, Block.Rubble];
    expect(cells.map((i) => covers.intact(t, i))).toEqual([false, true, true, false, true, true, true, true]);
  });
});

describe('in high quality', () => {
  let view: TerrainView;
  let renderer: SceneRenderer;
  beforeEach(() => {
    vi.stubGlobal('location', { search: '?q=high' });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const { load } = TerrainView.prototype;
    vi.spyOn(TerrainView.prototype, 'load').mockImplementation(function (this: TerrainView, ...args) {
      view = this;
      load.apply(this, args);
    });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each<[MapId, number]>([['railway', 2], ['beach', 2], ['dubai', 2], ['hongkong', 2]])('crates of %s, seed %i, are one layer to a block, also beside a drop', (map, seed) => {
    const { terrain, ground, cover } = mapOfDuel(configOf(map, seed));
    renderer.loadMatch(createDuel(configOf(map, seed)).state);
    const faces = facesOf(view);
    const crates = cover.filter(({ shape }) => shape === 'crates').map(({ cells }) => cells);
    const isByDrop = (cells: readonly number[]) => cells.some((i) => [i - 1, i + 1, i - MAP_W, i + MAP_W].some((j) => ground[j] < ground[i]));
    expect(crates.some(isByDrop)).toBe(true);
    for (const i of crates.flat()) {
      // Each layer has a metal bracket at the foot and at the top of its corners; the lowest is darker, as all at the foot of a wall.
      const corner = faces[i].filter(({ x, z, dir }) => (x % 4 === 0 || x % 4 === 3) && (z % 4 === 0 || z % 4 === 3) && dir !== 2 && dir !== 3);
      const channels = (rgba: number) => [0, 8, 16].map((shift) => (rgba >> shift) & 255);
      const metal = channels(corner.find(({ y }) => y === terrain.height[i] * 4 - 1)!.rgba);
      const isMetal = (rgba: number) => [1, 0.7].some((f) => channels(rgba).every((c, n) => c === Math.round(metal[n] * f)));
      const brackets = new Set(corner.filter(({ rgba }) => isMetal(rgba)).map(({ y }) => y));
      const layers = Array.from({ length: terrain.height[i] - ground[i] }, (_, n) => (ground[i] + n) * 4);
      expect([...brackets].sort((a, b) => a - b), `cell ${i}`).toEqual(layers.flatMap((y) => [y, y + 3]));
    }
  });

  it('a stage that lets several things stand looks for the sheds of the map once', () => {
    vi.spyOn(MAPS.downtown, 'make').mockImplementation(port); // in the port all metal is a shed
    const duel = createDuel(configOf('downtown', 1));
    const { state } = duel;
    renderer.loadMatch(state);
    const scan = vi.spyOn(Sculptor.prototype as unknown as { findSheds: () => void }, 'findSheds');
    const events = throwOnto(duel, 'player', [{ x: (SHIP[0] + SHIP[1] + 1) / 2, y: 11.6, z: (SHIP[2] + SHIP[3] + 1) / 2 }]);
    renderer.handle(events, state);
    expect(CARGO.every(([x, z]) => state.terrain.height[cellOf(x, z)] > OPEN_GROUND)).toBe(true);
    expect(scan).toHaveBeenCalledTimes(1);
    const shedsOf = () => [...(view as unknown as { sculptor: { sheds: Set<number> } }).sculptor.sheds];
    const live = shedsOf();
    renderer.loadMatch(state);
    expect(shedsOf()).toEqual(live);
  });
});
