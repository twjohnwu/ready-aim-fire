import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type Sim, type SimEvent, type UiHandlers } from '../src/contract';
import { startGame } from '../src/game/game';
import { HOLD_LIMIT } from '../src/game/hold';
import { createRenderer, type SceneRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { type FallFx, Falling, LARGE_COLLAPSE, PIECE_CAP } from '../src/render/collapse';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import type { TerrainView } from '../src/render/terrain';
import { VoxelTerrain } from '../src/render/voxels';
import { createDuel } from '../src/sim';
import { BUILDING_POINTS, rubbleRng } from '../src/sim/collapse';
import { mulberry32 } from '../src/sim/rng';
import { MEDIUM_CRATER_RADIUS } from '../src/sim/terrain';
import { throwAt, throwOnto } from './helpers';
import { oldFarm } from './oldfield';
import { HOUSE, RANGE, range } from './range';
import { blastBuildings, townOf } from './town';

const seen = vi.hoisted(() => ({ handlers: null as unknown, sounds: [] as string[][] }));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: (events: { type: string }[]) => void seen.sounds.push(events.map((e) => e.type)),
    effect: () => {}, muted: () => false, setMuted: () => {},
  }),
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
vi.mock('../src/ui', () => ({
  createUi: (_root: unknown, handlers: unknown) => {
    seen.handlers = handlers;
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, updateHud: nothing, toast: nothing, hitBanner: nothing, showResult: nothing,
      showError: nothing, setMuted: nothing, awardNotice: nothing, showMap: nothing, stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1 / 60;

/** A tower of 10 by 10 cells and 12 high on flat ground, brought down by one blast. */
function tower() {
  const world = townOf([[28, 16, 10, 10, 12]]);
  return { world, blast: () => blastBuildings(world, world.buildings, { x: 33, y: 3, z: 21 }, [], rubbleRng(2, 1)) };
}

describe('a building that comes down, with later bombs of the same tick on its rubble', () => {
  it('farm, seed 36: holds the match and shakes', () => {
    onTestFinished(oldFarm()); // its shots were aimed at these buildings
    const duel = createDuel({
      seed: 36, map: 'farm', playerVehicle: 'mangonel', playerShell: 'bomb1910', computerVehicle: 'howitzer', pvp: { computerShell: 'shell' },
    });
    const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
    const { state } = duel;
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const show = (events: SimEvent[]) => {
      renderer.handle(events, state);
      renderer.frame(state, FRAME);
    };
    const shoot = (yaw: number, pitch: number) => {
      const { turn } = state;
      duel.endMove(turn);
      duel.setAim(turn, yaw, pitch);
      duel.fire(turn);
    };
    let fall: SimEvent[] = [];
    const told = structuredClone(state.terrain);
    for (const [yaw, pitch] of [[2.141273145552259, 0.25293176386505367], [Math.PI / 2, 1], [2.141273145552259, 0.25293176386505367]]) {
      shoot(yaw, pitch);
      const { turnNumber } = state;
      let isAlike = false;
      for (let i = 0; i < 2000 && state.turnNumber === turnNumber && fall.length === 0; i++) {
        if (!isAlike && state.projectiles.length > 0 && state.projectiles.every(({ rolling }) => rolling)) {
          isAlike = true; // each has a fuse of its own: here they are to go off together
          const copy = structuredClone(duel.save());
          for (const p of copy.state.projectiles) p.fuse = 1;
          for (const { track } of copy.shots.payloads) Object.assign(track!, { ahead: 0 }).body.fuse = 1;
          duel.load(copy);
        }
        const events = duel.step(FRAME, still);
        for (const e of events) {
          if (e.type === 'terrainChanged') e.cells.forEach((c, k) => [told.height[c], told.kind[c], told.crater[c]] = [e.height[k], e.kind[k], e.crater[k]]);
        }
        if (events.some((e) => e.type === 'collapse')) fall = events;
        else show(events);
      }
    }
    const cells = fall.flatMap((e) => (e.type === 'collapse' ? e.cells : []));
    const later = fall.slice(fall.findIndex((e) => e.type === 'collapse')).filter((e) => e.type === 'impact');
    expect(later.length).toBeGreaterThan(0); // a bomb after the one that took it
    expect(cells.filter((c) => state.terrain.crater[c]).length).toBeGreaterThan(0);
    expect(told).toEqual(state.terrain); // the events tell all that comes to pass, one after the other
    const at = fall.findIndex((e) => e.type === 'collapse') - 1;
    const before = fall[at];
    expect(before.type === 'terrainChanged' && cells.every((c) => before.crater[before.cells.indexOf(c)] === 0)).toBe(true);
    renderer.handle(fall, state);
    expect(renderer.collapsing()).toBe(true);
    renderer.dispose();
  });
});

describe('the crater of a later bomb of the same tick', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('is whole, in the rubble as beside it', () => {
    range([]);
    const duel = createDuel({
      seed: 1, map: RANGE, playerVehicle: 'mangonel', playerShell: 'bomb1910', computerVehicle: 'howitzer', pvp: { computerShell: 'shell' },
    });
    const house = { x: HOUSE.x0 - 1.5, y: 3, z: HOUSE.z0 + 2 };
    const later = { x: HOUSE.x0 + 7.5, y: 3, z: HOUSE.z0 + 2.5 }; // at its end: half on it, half on open ground
    let fall: SimEvent[] = [];
    for (let i = 0; !fall.some(({ type }) => type === 'collapse'); i++) {
      if (i > 5) throw new Error('it stands');
      const isLast = duel.save().lost[0] === BUILDING_POINTS - 1;
      throwAt(duel, 'player', isLast ? [{ ...house, x: HOUSE.x0 + 4, z: HOUSE.z0 - 1.5 }, later] : [house]);
      while (duel.state.projectiles.length > 0) {
        const events = duel.step(FRAME, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
        if (events.some(({ type }) => type === 'impact')) fall = events;
      }
      if (!isLast) throwOnto(duel, 'computer', []);
    }
    const at = fall.findIndex(({ type }) => type === 'collapse');
    const second = fall.slice(at).flatMap((e) => (e.type === 'impact' && e.pos.x > 0 ? [[e.pos.x, e.pos.z]] : [])); // the rest of the throw is off the map
    expect(second).toEqual([[later.x, later.z]]);
    const rubble = fall.flatMap((e) => (e.type === 'collapse' ? e.cells : []));
    const { terrain } = duel.state;
    const footprint = Array.from(terrain.crater, (_, c) => c).flatMap((c) => (Math.hypot((c % MAP_W) + 0.5 - later.x, Math.floor(c / MAP_W) + 0.5 - later.z) <= MEDIUM_CRATER_RADIUS ? [c] : []));
    const left = fall[at - 1]; // the rubble as it has come down, before that bomb
    if (left.type !== 'terrainChanged') throw new Error('nothing has fallen');
    const heaps = footprint.filter((c) => left.height[left.cells.indexOf(c)] > 3); // which only a larger bomb digs
    const open = footprint.filter((c) => !heaps.includes(c));
    expect([open.length > 8, footprint.some((c) => rubble.includes(c))]).toEqual([true, true]);
    for (const c of open) expect([terrain.crater[c], terrain.kind[c]], `cell ${c}`).toEqual([1, Block.Scorched]);
    for (const c of heaps) expect([terrain.crater[c], terrain.kind[c]], `cell ${c}`).toEqual([0, Block.Rubble]);
    const dug = fall.slice(at).flatMap((e) => (e.type === 'terrainChanged' ? e.cells.filter((_, k) => e.crater[k]) : []));
    expect([open.filter((c) => !dug.includes(c)), dug.filter((c) => !footprint.includes(c))]).toEqual([[], []]);
  });
});

describe.each(['high', 'low'] as Quality[])('Falling, %s quality', (quality) => {
  function stage() {
    const { world, blast } = tower();
    const fx = { haze: vi.fn(), jolt: vi.fn() };
    const falling = new Falling(new Res(), fx as unknown as FallFx, quality);
    falling.load(world.terrain);
    const { crater, fallen } = blast();
    expect(fallen).toHaveLength(1);
    return {
      fx, falling, world, crater, fallen,
      dig: () => falling.dug(world.terrain, [...crater, ...fallen[0]]),
      drop: () => falling.collapse(world.terrain, fallen[0]),
    };
  }
  /** Plays to the end; seconds taken and most pieces seen. `each` looks at every frame. */
  function play(falling: Falling, each: () => void = () => {}): { seconds: number; most: number } {
    let seconds = 0;
    let most = 0;
    do {
      falling.update(FRAME);
      seconds += FRAME;
      each();
      most = Math.max(most, falling.live);
    } while (falling.live > 0 && seconds < 5);
    return { seconds, most };
  }

  it('a large collapse holds the match, stays within the cap, shakes, raises dust and is gone after it', () => {
    const { fx, falling, dig, drop } = stage();
    dig();
    expect(falling.collapsing).toBe(false);
    drop();
    expect(falling.collapsing).toBe(true); // before the first frame of it
    const { seconds, most } = play(falling);
    expect(most).toBe(PIECE_CAP[quality]);
    expect(seconds).toBeGreaterThan(1.2);
    expect(seconds).toBeLessThan(2);
    expect([falling.live, falling.collapsing]).toEqual([0, false]);
    expect(fx.jolt.mock.calls.length).toBeGreaterThan(3);
    expect(fx.haze.mock.calls.length).toBeGreaterThan(10);
    falling.update(1);
    expect(falling.live).toBe(0);
  });

  it('pieces only go down, and end on the new surface', () => {
    const { falling, world, dig, drop } = stage();
    dig();
    drop();
    const mesh = falling.root.children[0] as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    const heights = () => Array.from({ length: mesh.count }, (_, i) => (mesh.getMatrixAt(i, m), m.elements[13]));
    falling.update(0);
    let last = heights();
    for (let t = 0; t < 1.55; t += FRAME) {
      falling.update(FRAME);
      const now = heights();
      now.forEach((y, i) => expect(y).toBeLessThanOrEqual(last[i] + 0.35));
      last = now;
    }
    falling.update(FRAME * 4);
    for (const y of heights()) expect(y).toBeLessThan(Math.max(...world.ground) + 3.5); // a lump on the highest rubble
  });

  it('the columns of a crater alone fall without a hold', () => {
    const { fx, falling, world, fallen } = stage();
    for (const c of fallen[0]) {
      world.terrain.height[c] = 1;
      world.terrain.crater[c] = 1;
    }
    falling.dug(world.terrain, fallen[0]);
    expect(play(falling).most).toBeGreaterThan(0);
    expect(falling.collapsing).toBe(false);
    expect(fx.jolt).not.toHaveBeenCalled();
  });

  it('a part that a building loses falls without a hold, however large', () => {
    const { falling, world, fallen } = stage();
    const free = () => expect(falling.collapsing).toBe(false);
    falling.bite(world.terrain, fallen[0]);
    free(); // before the first frame of it
    expect(play(falling, free).most).toBe(PIECE_CAP[quality]);
    falling.bite(world.terrain, fallen[0]); // it is gone already
    expect([play(falling).most, falling.collapsing]).toEqual([0, false]);
  });

  it('a small collapse does not hold', () => {
    const { falling, world } = stage();
    falling.load(world.terrain);
    const cells = [100, 101, 102, 103];
    for (const c of cells) world.terrain.height[c] = 5;
    falling.load(world.terrain);
    for (const c of cells) world.terrain.height[c] = 3;
    falling.collapse(world.terrain, cells);
    expect(2 * cells.length).toBeLessThan(LARGE_COLLAPSE);
    expect(falling.collapsing).toBe(false);
    expect(play(falling).most).toBe(8);
  });

  it('is empty at once when it is cancelled or a match is loaded, before and during the fall', () => {
    for (const stop of ['cancel', 'load'] as const) {
      for (const frames of [0, 1, 30]) {
        const { falling, world, dig, drop } = stage();
        dig();
        drop();
        for (let i = 0; i < frames; i++) falling.update(FRAME);
        if (stop === 'cancel') falling.cancel();
        else falling.load(world.terrain);
        expect([falling.live, falling.collapsing]).toEqual([0, false]);
        falling.update(FRAME);
        expect(falling.live).toBe(0);
      }
    }
  });

  it('no facade, roof prop or cover shape is left on the rubble', () => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    const { world, blast } = tower();
    const view: TerrainView = quality === 'high' ? new VoxelTerrain(new Res()) : new BoxTerrain(new Res());
    view.load(world.terrain);
    const { crater, fallen } = blast();
    const cells = [...crater, ...fallen[0]];
    view.update(world.terrain, cells);
    for (let i = 0; i < 20; i++) view.animate(world.terrain, 0.1);
    for (const c of fallen[0]) {
      expect(world.terrain.kind[c]).toBe(Block.Rubble);
      expect(view.buildings.intact(world.terrain, c)).toBe(false);
      const top = view.surface(world.terrain, (c % MAP_W) + 0.5, Math.floor(c / MAP_W) + 0.5);
      expect(Math.abs(top - world.terrain.height[c])).toBeLessThanOrEqual(0.75);
    }
    vi.unstubAllGlobals();
  });
});

describe('Falling, what a break throws and breaks in flight together', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** Flat ground at 3 with a falling part of the low quality, whose limit is 40 pieces. */
  function flat() {
    const size = MAP_W * MAP_D;
    const terrain = {
      height: new Uint8Array(size).fill(3), kind: new Uint8Array(size).fill(Block.Road), crater: new Uint8Array(size),
    };
    const falling = new Falling(new Res(), { haze: vi.fn(), jolt: vi.fn() } as unknown as FallFx, 'low');
    const mesh = falling.root.children[0] as THREE.InstancedMesh;
    /** Shows these columns as `from` high, and then lowers them to `to`. */
    const lower = (cells: number[], from: number, to: number, how: 'bite' | 'collapse' | 'dug' = 'bite') => {
      for (const c of cells) terrain.height[c] = from;
      falling.rose(terrain, cells);
      for (const c of cells) {
        terrain.height[c] = to;
        terrain.crater[c] = how === 'dug' ? 1 : 0;
      }
      falling[how](terrain, cells);
    };
    /** x, y, z and size of every piece in the picture, each to three places. */
    const pieces = () => Array.from({ length: mesh.count }, (_, i) => {
      const m = mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16);
      return [m[12], m[13], m[14], Math.hypot(m[0], m[1], m[2])].map((v) => Math.round(v * 1000) / 1000);
    });
    const run = (seconds: number) => { for (let t = 0; t < seconds - 1e-9; t += 0.025) falling.update(0.025); };
    return { falling, mesh, lower, pieces, run };
  }
  const row = (z: number, n: number) => Array.from({ length: n }, (_, x) => z * MAP_W + x);

  it('a change of one level gives the pieces of that level only', () => {
    const { falling, lower, pieces } = flat();
    lower(row(2, 3), 3, 2);
    falling.update(0);
    expect(pieces().map(([x, y, z]) => [x, y, z])).toEqual([[0.5, 2.5, 2.5], [1.5, 2.5, 2.5], [2.5, 2.5, 2.5]]);
  });

  it('a single break of two levels: its pieces, where they are on the way and when they are gone', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { falling, lower, pieces } = flat();
    lower(row(2, 2), 3, 1);
    falling.update(0);
    expect(pieces()).toEqual([[0.5, 1.5, 2.5, 0.925], [0.5, 2.5, 2.5, 0.925], [1.5, 1.5, 2.5, 0.925], [1.5, 2.5, 2.5, 0.925]]);
    falling.update(0.3);
    expect(pieces()).toEqual([[0.5, 1.324, 2.5, 0.925], [0.5, 2.105, 2.5, 0.925], [1.5, 1.324, 2.5, 0.925], [1.5, 2.105, 2.5, 0.925]]);
    falling.update(0.67);
    expect(falling.live).toBe(4);
    falling.update(0.01);
    expect(falling.live).toBe(0);
  });

  it('a cut of the ground alone gives no debris; a cut through a taller column gives debris for its full depth', () => {
    const { falling, lower } = flat(); // the ground is at 3
    lower(row(2, 2), 3, 1, 'dug');
    falling.update(0);
    expect(falling.live).toBe(0);
    lower(row(4, 2), 6, 1, 'dug'); // five blocks in each of two columns, the lowest two of them ground
    falling.update(0);
    expect(falling.live).toBe(10);
  });

  it('a second break 0.1 s after the first adds its pieces, and each runs to its own end', () => {
    const { falling, lower, pieces, run } = flat();
    lower(row(2, 2), 8, 3); // 10 pieces, which fall for 0.9 s and are gone at 1.2 s
    run(0.1);
    const first = pieces().map(([x, , z]) => [x, z]);
    lower(row(4, 2), 8, 3);
    falling.update(0);
    expect(falling.live).toBe(20);
    expect(pieces().slice(0, 10).map(([x, , z]) => [x, z]).every(([, z], i) => Math.abs(z - first[i][1]) < 1e-6)).toBe(true);
    run(1.05);
    expect(falling.live).toBe(20);
    run(0.075);
    expect([falling.live, pieces().every(([, , z]) => z > 3.5)]).toEqual([10, true]);
    run(0.1);
    expect(falling.live).toBe(0);
  });

  it('pieces in the air land on ground that a later blast has dug out under them', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { lower, pieces, run } = flat();
    lower(row(2, 2), 8, 3); // 10 pieces
    run(0.1);
    lower(row(2, 2), 3, 1, 'dug');
    run(0.95);
    expect(pieces().map(([, y]) => y)).toEqual(Array(10).fill(1.324));
  });

  it('what lies on ground that is then dug away falls again, with its colour and place; what lies beside it ends on time', () => {
    vi.spyOn(Math, 'random').mockImplementation(mulberry32(7));
    const { falling, mesh, lower, pieces, run } = flat();
    lower(row(2, 2), 8, 3); // slots 0 to 4 and 5 to 9, which are gone at 1.2 s
    run(0.7); // the lower three of each column lie at 3
    const colours = mesh.instanceColor!.array.slice(15, 30);
    const lying = pieces().slice(0, 8).filter((_, i) => i % 5 < 3);
    lower([2 * MAP_W + 1], 3, 1, 'dug');
    lower([2 * MAP_W + 1], 1, 0, 'dug');
    falling.update(0);
    expect(pieces().slice(0, 8).filter((_, i) => i % 5 < 3)).toEqual(lying);
    run(0.425);
    const places = () => pieces().map(([x, , z]) => [x, z]);
    const early = places().slice(5);
    run(0.05);
    const late = places().slice(5);
    run(0.05); // past the end of the first column: the second moves up to its slots
    expect(falling.live).toBe(5);
    expect(mesh.instanceColor!.array.slice(0, 15)).toEqual(colours);
    places().forEach((place, i) => place.forEach((v, k) => expect(v, `piece ${i}`).toBeCloseTo(2 * late[i][k] - early[i][k], 2)));
    run(0.2); // the two that were in the air have ended; the three that lay are down again
    expect(pieces().map(([, y]) => y < 0.4)).toEqual([true, true, true]);
    run(0.3);
    expect(falling.live).toBe(0);
  });

  it('a piece whose ground is dug out late falls all the way, past the end of its set, and lies there for a while', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { falling, lower, pieces, run } = flat();
    lower([500], 13, 12); // one piece, which is gone at 0.9 s
    run(0.1);
    for (let h = 12; h > 2; h -= 2) lower([500], h, h - 2, 'dug'); // two at a time, which gives no debris
    run(1.75);
    expect(falling.live).toBe(1);
    expect(pieces()[0][1]).toBeGreaterThan(2.4);
    run(0.1); // it came down at 1.91 s
    expect([pieces()[0][1], pieces()[0][3]]).toEqual([2.324, 0.925]);
    run(0.2);
    expect(falling.live).toBe(1);
    run(0.1);
    expect(falling.live).toBe(0);
  });

  describe('pieces that drift into the next cell', () => {
    const home = 20 * MAP_W + 20;
    const next = home + MAP_W + 1;
    /** Ten pieces out of one column that all drift the same way; the two from the top reach the next cell. */
    function drift(cell = home) {
      vi.spyOn(Math, 'random').mockReturnValue(0.999);
      const stage = flat();
      stage.lower([cell], 13, 3);
      stage.run(1.3);
      return stage;
    }
    const over = ([x, , z]: number[]) => x > 21 && z > 21;

    it('stay where they lie when the cell they came from is dug', () => {
      const { falling, lower, pieces, run } = drift();
      const beside = pieces().filter(over);
      expect(beside.map(([, y]) => y)).toEqual([3.385, 3.385]);
      lower([home], 3, 1, 'dug');
      run(0.05);
      expect(pieces().filter(over)).toEqual(beside);
      expect(falling.live).toBe(10);
      expect(pieces().filter((p) => !over(p)).every(([, y]) => y < 3.385)).toBe(true);
    });

    it('fall again when the cell they lie on is dug', () => {
      const { lower, pieces, run } = drift();
      lower([next], 3, 1, 'dug');
      run(0.6);
      expect(pieces().map(([, y]) => y)).toEqual([1.385, 1.385]);
    });

    it('stop at a taller column, and at the edge of the map lie on its last cell', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.999);
      const wall = flat();
      wall.lower([next], 11, 10);
      wall.run(1);
      wall.lower([home], 13, 3);
      wall.run(1.3);
      expect(wall.pieces().every(([x, y, z]) => x <= 21 && z <= 21 && y === 3.385)).toBe(true);
      const corner = drift(MAP_W * MAP_D - 1);
      corner.lower([MAP_W * MAP_D - 1], 3, 1, 'dug');
      corner.run(0.6);
      expect(corner.pieces().map(([, y]) => y)).toEqual(Array(10).fill(1.385));
    });
  });

  it.each([
    ['meets a wall', 3, 4],
    ['goes over an edge', 5, 3],
  ])('one long frame ends like short ones where a piece %s', (_, floor, beside) => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999); // all drift the same way, into the cell at the corner
    const home = 20 * MAP_W + 20;
    const [long, short] = [[0.5], Array<number>(30).fill(FRAME)].map((frames) => {
      const { falling, lower, pieces } = flat();
      lower([home + MAP_W + 1], beside, beside); // raises it, or leaves it: no debris
      lower([home], 13, floor);
      for (let i = 0; i < 45; i++) falling.update(FRAME);
      for (const dt of frames) falling.update(dt);
      return pieces();
    });
    expect(long).toHaveLength(short.length);
    long.forEach((piece, i) => piece.forEach((v, k) => expect(v, `piece ${i}`).toBeCloseTo(short[i][k], 1)));
  });

  it('a piece that the ground rises over is gone at once; what lies beside it stays', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { falling, lower, pieces, run } = flat();
    lower(row(2, 2), 8, 3); // two columns of 5, all down by 0.9 s and gone at 1.2 s
    run(1);
    expect(falling.live).toBe(10);
    lower([2 * MAP_W + 1], 5, 5); // raised: no debris
    falling.update(0);
    expect(pieces().map(([x]) => x)).toEqual(Array(5).fill(0.5));
  });

  it('sets that have lost all their pieces to later ones are not kept', () => {
    const { falling, lower } = flat();
    for (let i = 0; i < 100; i++) {
      lower(row(2, 2), 3, 1); // 4 pieces, so that 10 sets fill the limit
      falling.update(0);
    }
    expect(falling.live).toBe(40);
    expect((falling as unknown as { falls: unknown[] }).falls).toHaveLength(10);
  });

  it('pieces that end in the frame of a new break leave it their room', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { falling, lower, pieces, run } = flat();
    lower(row(2, 6), 8, 3); // 30 pieces, gone at 1.2 s
    run(0.1);
    lower(row(4, 10), 4, 3); // 10 pieces, gone at 1 s: the limit
    run(0.85);
    lower(row(6, 10), 4, 3);
    falling.update(0.075);
    expect([2.5, 4.5, 6.5].map((z) => pieces().filter((p) => p[2] === z).length)).toEqual([30, 0, 10]);
  });

  it('the colours go with their pieces when an earlier set ends', () => {
    const { falling, mesh, lower, run } = flat();
    lower(row(2, 2), 8, 3);
    run(0.1);
    lower(row(4, 2), 8, 3);
    falling.update(0);
    const later = mesh.instanceColor!.array.slice(30, 60);
    run(1.125);
    expect(falling.live).toBe(10);
    expect(mesh.instanceColor!.array.slice(0, 30)).toEqual(later);
  });

  it('at the limit the oldest pieces end first', () => {
    const { falling, lower, pieces, run } = flat();
    lower(row(2, 6), 8, 3); // 30 pieces
    run(0.1);
    lower(row(4, 6), 8, 3);
    falling.update(0);
    expect(falling.live).toBe(40);
    expect(pieces().map(([, , z]) => (z < 3.5 ? 'old' : 'new'))).toEqual([...Array(10).fill('old'), ...Array(30).fill('new')]);
    lower(row(6, 10), 8, 3); // 50 blocks: the whole limit for itself
    falling.update(0);
    expect([falling.live, pieces().every(([, , z]) => z > 5.5)]).toEqual([40, true]);
  });

  it('a large collapse holds for its own time, whatever breaks after it or takes its pieces', () => {
    const { falling, lower, run } = flat();
    lower(row(2, 6), 8, 3, 'collapse'); // 30 blocks, gone at 1.2 s
    run(0.5);
    lower(row(4, 10), 8, 3); // no hold, and every piece of the limit
    run(0.6);
    expect([falling.collapsing, falling.live]).toEqual([true, 40]);
    run(0.15);
    expect([falling.collapsing, falling.live]).toEqual([false, 40]);
    run(0.5);
    expect(falling.live).toBe(0);
  });
});

describe.each(['high', 'low'])('the game during a collapse, %s quality', (quality) => {
  let nextFrame: (time: number) => void;
  let now: number;
  const frames = (n: number, ms = 1000 / 60) => { for (let i = 0; i < n; i++) nextFrame((now += ms)); };

  beforeEach(() => {
    now = 0;
    seen.sounds = [];
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A real shot that brings a tower down, up to the frame of the collapse. */
  function bringDown() {
    const search = `?vehicle=abrams&enemy=abrams&shell=bomb1910&map=downtown&seed=19&q=${quality}`;
    const page = Object.assign(new EventTarget(), { location: { search } });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
    const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
    frames(5);
    sim.endMove();
    sim.setAim(1.72, 0.3); // at the bus, at its curb
    sim.fire();
    for (let i = 0; i < 900 && !renderer.collapsing(); i++) frames(1);
    expect(renderer.collapsing()).toBe(true);
    return { sim, renderer, handlers: seen.handlers as UiHandlers, step: vi.spyOn(sim, 'step') };
  }

  it('holds the rules until the pieces are down, then goes on; the rumble is heard once', () => {
    const { sim, renderer, step } = bringDown();
    const before = JSON.stringify(sim.state);
    let n = 0;
    while (renderer.collapsing() && n < 600) {
      frames(1);
      n++;
    }
    expect(n / 60).toBeGreaterThan(0.6);
    expect(n / 60).toBeLessThan(2);
    expect(step).not.toHaveBeenCalled();
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(seen.sounds.filter((types) => types.includes('collapse'))).toHaveLength(1);
    frames(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('goes on at the limit when the fall takes longer', () => {
    const { step } = bringDown();
    // On a slow device the fall takes longer than the limit allows.
    frames(HOLD_LIMIT * 5 - 1, 200);
    expect(step).not.toHaveBeenCalled();
    frames(3, 200);
    expect(step).toHaveBeenCalled();
  });

  it('ends at once on the way back to the title and for a new match', () => {
    for (const leave of ['quit', 'new'] as const) {
      const { renderer, handlers } = bringDown();
      frames(10);
      if (leave === 'quit') handlers.onQuit();
      else handlers.onStart('abrams', 'shell');
      expect(renderer.collapsing()).toBe(false);
      frames(2);
      expect(renderer.collapsing()).toBe(false);
    }
  });
});
