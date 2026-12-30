// The small things that are driven through: what breaks one, what none of them does, where they are laid out, and the same
// on two devices. With them what else a map can declare: named buildings, a big tree, and a start on a hill.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import type { DriveInput, MatchConfig, Scenery, ShellId, Side, SimEvent, VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { createDuel, createSim, landmarkStage, VEHICLES, type Duel, type Snapshot } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { MAPS } from '../src/sim/maps';
import type { Builder, Strewn } from '../src/sim/maps/builder';
import { Projectiles, traceThrow } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { SCENERY } from '../src/sim/scenery';
import { Tactician } from '../src/sim/tactics';
import { generateMap, MAP_IDS, pathExists, startsConnected } from '../src/sim/terrain';
import { isOnTrack, type Track } from '../src/sim/train';
import { aimAt, IDLE, land, ofType, repeatTick, stepWhile, throwAt, throwOnto, type Spot } from './helpers';
import { cellOf, guns, HOUSE, line, RANGE, range, TREE } from './range';
import { copyOf, SCENERY_TAMPERS } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing
const SPOT = cellOf(20, 30); // far from everybody and everything
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const { x: X, z: Z } = middle(SPOT);
const { radius: HULL } = VEHICLES.abrams;
const WIDEST = Math.max(...Object.values(VEHICLES).map(({ radius }) => radius));
const umbrellas = (cells: readonly number[]): Scenery[] => cells.map((cell) => ({ kind: 'umbrella', cell }));

interface Declared {
  floor?: Block; fuel?: number[]; barrages?: Barrage[]; tracks?: Track[]; more?: (b: Builder) => void;
}

/** Two humans on the range, on which these cells have an umbrella each. */
function duelWith(cells: readonly number[], config: Partial<MatchConfig> = {}, { floor, fuel, barrages = [], tracks, more = () => {} }: Declared = {}): Duel {
  range(barrages, undefined, fuel, tracks, floor, (b) => {
    b.scenery.push(...umbrellas(cells));
    more(b);
  });
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...config,
  });
}

const broken = (events: SimEvent[]) => ofType(events, 'sceneryBroken').map(({ cell, cause }) => [cell, cause]);
const left = ({ state }: Duel) => state.scenery.map(({ cell }) => cell);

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

describe('what breaks a piece of scenery', () => {
  /** A throw of the player that comes down here, and all until nothing is in the air. */
  function hit(shell: ShellId, x: number, { y = 3.01, cells = [SPOT], ...declared }: Declared & { y?: number; cells?: number[] } = {}) {
    const duel = duelWith(cells, { playerShell: shell }, declared);
    return { duel, events: throwOnto(duel, 'player', [{ x, y, z: Z }]) };
  }

  it.each<Side>(['player', 'computer'])('the hull of the %s that comes over the middle of its cell, in a move and in a dodge', (side) => {
    for (const [aside, isMet] of [[HULL - 0.02, true], [HULL + 0.02, false]] as const) {
      const duel = duelWith([SPOT]);
      if (side === 'computer') {
        duel.endMove('player');
        duel.setAim('player', AWAY, 1.2);
        duel.fire('player');
      }
      const v = duel.state[side];
      Object.assign(v, { x: X - 4, z: Z - aside });
      const events: SimEvent[] = [];
      stepWhile(() => v.x < X + 1, () => events.push(...duel.step(1 / 60, { ...STILL, [side]: { x: 1, z: 0 } })), 'it does not get there', 200);
      expect([duel.state.phase, broken(events), left(duel)]).toEqual([side === 'player' ? 'move' : 'flight', isMet ? [[SPOT, 'vehicle']] : [], isMet ? [] : [SPOT]]);
    }
  });

  /** Hits the computer from the west in the cell of SPOT, whose middle is outside of its hull. */
  function struck(shell: ShellId, fuel: number[] = []) {
    const duel = duelWith([SPOT, SPOT + 1, SPOT - 1], { playerShell: shell, computerVehicle: 'tiger2' }, { fuel });
    const { player, computer } = duel.state;
    const events: SimEvent[] = [];
    const reach = VEHICLES.tiger2.parts.find(({ role }) => role === 'body')!.size[0] / 2;
    Object.assign(computer, { x: X + 0.2 + reach, z: Z, heading: 0, yaw: 0, brokenDown: false });
    if (shell === 'beam') {
      Object.assign(player, { x: X - 6, z: Z });
      duel.endMove('player');
      duel.setAim('player', Math.PI / 2, -0.05);
      duel.fire('player');
      events.push(...duel.step(0, STILL));
      const [{ to, result }] = ofType(events, 'beam');
      expect([result, cellOf(Math.floor(to.x), Math.floor(to.z))]).toEqual(['vehicle', SPOT]);
    } else {
      events.push(...throwOnto(duel, 'player', [{ x: X - 2, y: 4.2, z: Z, vel: { x: 30, y: 0, z: 0 } }]));
      const [{ pos, on, radius }] = ofType(events, 'impact');
      expect([on, radius, cellOf(Math.floor(pos.x), Math.floor(pos.z))]).toEqual(['vehicle', 0, SPOT]);
    }
    return { duel, events };
  }

  it.each<ShellId>(['lance', 'rooster', 'mjolnir', 'beam'])('a %s, which has no blast, that hits a vehicle over its cell', (shell) => {
    const { duel, events } = struck(shell);
    expect(broken(events)).toEqual([[SPOT, shell === 'beam' ? 'beam' : 'shot']]);
    expect(left(duel)).toEqual([SPOT - 1, SPOT + 1]);
  });

  it('as does a fuel tank there, which throws what it has', () => {
    const { duel, events } = struck('lance', [SPOT, SPOT + 1]);
    expect(ofType(events, 'fuelBroken').map(({ cell }) => cell)[0]).toBe(SPOT);
    expect(ofType(events, 'impact').filter((e) => e.shell === 'molotov').length).toBeGreaterThanOrEqual(4);
    expect(duel.state.fuel).not.toContain(SPOT);
  });

  it('as soon as the hull is there, not when its middle is; and with the event tells what it was', () => {
    const duel = duelWith([]);
    duel.state.scenery = [{ kind: 'umbrella', cell: SPOT }];
    const { player } = duel.state;
    Object.assign(player, { x: X - 4, z: Z });
    duel.step(0, STILL); // the turn has begun
    const events: SimEvent[] = [];
    stepWhile(() => events.length === 0, () => events.push(...duel.step(1 / 60, { ...STILL, player: { x: 1, z: 0 } })), 'nothing breaks', 200);
    expect(events).toEqual([{ type: 'sceneryBroken', side: 'player', cell: SPOT, kind: 'umbrella', cause: 'vehicle' }]);
    expect(X - player.x).toBeLessThanOrEqual(HULL);
    expect(X - player.x).toBeGreaterThan(HULL - 0.2);
  });

  it('not a vehicle that stands over it', () => {
    const duel = duelWith([SPOT]);
    Object.assign(duel.state.player, { x: X, z: Z });
    for (let i = 0; i < 30; i++) duel.step(1 / 60, STILL);
    expect(left(duel)).toEqual([SPOT]);
  });

  it('a vehicle that a train pushes, all the way there, beside the track too; the train the rest of its track', () => {
    const [passed, beyond, far] = [cellOf(15, 36), cellOf(22, 36), cellOf(50, 34)]; // the first is out of reach of where it ends up
    const duel = duelWith([passed, beyond, far], {}, { tracks: [line()] });
    until(duel, 4);
    duel.state.trains[0].direction = 1;
    const { player } = duel.state;
    Object.assign(player, { x: 14.5, z: 35.5 });
    const events = until(duel, 5);
    expect([player.x, player.z]).toEqual([17.5, 35.5]);
    expect(broken(events)).toEqual([[passed, 'vehicle'], [far, 'train']]);
    expect(left(duel)).toEqual([beyond]);
  });

  it.each<[ShellId, number]>([['shell', 2], ['boulder', 2], ['bomb1910', 5]])('the blast of a %s, which reaches %d blocks', (shell, radius) => {
    expect(broken(hit(shell, X + radius - 0.1).events)).toEqual([[SPOT, 'blast']]);
    expect(broken(hit(shell, X + radius + 0.1).events)).toEqual([]);
  });

  it('a crater that is dug where the blast does not reach', () => {
    // It goes off so high that the edge of its crater is out of its reach.
    expect(broken(hit('bomb1910', X + 4.8, { y: 5.5 }).events)).toEqual([[SPOT, 'crater']]);
  });

  it('a blast near its foot under a tree, and none that only reaches the top of the tree', () => {
    const { x, z } = middle(TREE);
    const at = (shell: ShellId, spot: Spot) => broken(throwOnto(duelWith([TREE], { playerShell: shell }), 'player', [spot]));
    expect(at('shell', { x: x + 1.9, y: 3.01, z })).toEqual([[TREE, 'blast']]);
    expect(at('bomb1910', { x: x + 4, y: 8.5, z })).toEqual([]);
  });

  it('a shell of a salvo', () => {
    const duel = duelWith([SPOT, SPOT + 4], {}, { barrages: [guns([SPOT + 1])] });
    expect(broken(until(duel, 3))).toEqual([[SPOT, 'blast']]);
  });

  it('the blast of a shell that hits a vehicle beside it', () => {
    const duel = duelWith([SPOT], { playerShell: 'shell', computerVehicle: 'tiger2' });
    Object.assign(duel.state.computer, { x: X + 3, z: Z });
    const events = throwOnto(duel, 'player', [{ x: X + 0.5, y: 4, z: Z, vel: { x: 30, y: 0, z: 0 } }]);
    expect(ofType(events, 'impact')[0].on).toBe('vehicle');
    expect(broken(events)).toEqual([[SPOT, 'blast']]);
  });

  it.each<ShellId>(['lance', 'rooster', 'sword', 'molotov', 'mjolnir'])('a %s that comes down on its cell, and not on the next one', (shell) => {
    expect(broken(hit(shell, X + 0.45).events)).toEqual([[SPOT, 'shot']]);
    if (shell !== 'molotov') expect(broken(hit(shell, X + (shell === 'sword' ? 1.5 : 0.55)).events)).toEqual([]);
  });

  it('a beam that ends on its cell, and none that it passes over', () => {
    const duel = duelWith([cellOf(12, 20), cellOf(14, 20), cellOf(16, 20), cellOf(20, 20)], { playerShell: 'beam' });
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, -0.25);
    duel.fire('player');
    const events = duel.step(1 / 60, STILL);
    const [{ to }] = ofType(events, 'beam');
    const at = cellOf(Math.floor(to.x), Math.floor(to.z));
    expect(at % MAP_W).toBeGreaterThan(14);
    duel.state.scenery = umbrellas([at - 2, at - 1, at, at + 1]);
    duel.state.beamCooldown.player = 0;
    until(duel, 3);
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, -0.25);
    duel.state.beamCooldown.player = 0;
    duel.fire('player');
    expect(broken(duel.step(1 / 60, STILL))).toEqual([[at, 'beam']]);
  });

  it('a fuel tank that breaks: on its own cell, and where its fireballs come down', () => {
    const field = [...Array(400).keys()].map((i) => cellOf(12 + (i % 16), 22 + Math.floor(i / 16))).filter((cell) => cell < MAP_W * MAP_D);
    const duel = duelWith(field, { playerShell: 'lance' }, { fuel: [SPOT] });
    throwAt(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    const events: SimEvent[] = [];
    stepWhile(() => ofType(events, 'fuelBroken').length === 0, () => events.push(...duel.step(1 / 60, STILL)));
    expect(broken(events)).toEqual([[SPOT, 'shot']]);
    const balls = land(duel);
    const places = ofType(balls, 'impact').map(({ pos }) => pos);
    expect(places.length).toBe(4);
    const near = (cell: number) => places.some(({ x, y, z }) => Math.hypot(x - middle(cell).x, y - 3, z - middle(cell).z) <= 1.5);
    const gone = field.filter((cell) => cell !== SPOT && !left(duel).includes(cell));
    expect(gone).toEqual(field.filter((cell) => cell !== SPOT && near(cell)));
    expect(new Set(broken(balls).map(([, cause]) => cause))).toEqual(new Set(['blast']));
  });

  it('a tank under a beam that passes high above both', () => {
    const cell = cellOf(26, 20);
    const duel = duelWith([cell, cellOf(27, 20)], { playerShell: 'beam' }, { fuel: [cell] });
    Object.assign(duel.state.computer, { x: 60, z: 35 });
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, 0.3);
    duel.fire('player');
    expect(broken(duel.step(1 / 60, STILL))).toEqual([[cell, 'blast']]);
  });

  it('the fire that lights its ground', () => {
    const told = [Block.Grass, Block.Sand].map((floor) => {
      const duel = duelWith([SPOT], { playerShell: 'molotov' }, { floor });
      throwAt(duel, 'player', [{ x: X, y: 3.5, z: Z }]);
      const copy = copyOf(duel);
      copy.state.projectiles[0].fragment = true; // one fireball
      duel.load(copy);
      return broken(land(duel));
    });
    expect(told).toEqual([[[SPOT, 'fire']], [[SPOT, 'blast']]]);
  });

  it('the rubble of a building, and what falls off one that is bitten', () => {
    for (const lost of [1, 2]) {
      const cells = [cellOf(HOUSE.x0, HOUSE.z0), cellOf(HOUSE.x0 + 7, HOUSE.z0 + 3)];
      const duel = duelWith(cells, { playerShell: 'boulder' });
      duel.load({ ...copyOf(duel), lost: [lost], lostBefore: [lost] });
      const events = throwOnto(duel, 'player', [{ x: HOUSE.x0 - 0.5, y: 3.01, z: HOUSE.z0 + 0.5 }]);
      expect(ofType(events, lost === 2 ? 'collapse' : 'buildingBitten').length).toBe(1);
      expect(broken(events)).toEqual((lost === 2 ? cells : cells.slice(0, 1)).map((cell) => [cell, 'rubble']));
    }
  });
});

describe('what it does not do', () => {
  const ALL = [...Array(MAP_W * MAP_D).keys()];

  it('slow a vehicle or cost it energy', () => {
    const [bare, full] = [[], ALL].map((cells) => {
      const duel = duelWith(cells);
      for (let i = 0; i < 120; i++) duel.step(1 / 60, { ...STILL, player: { x: Math.sin(i / 20), z: Math.cos(i / 20) } });
      return duel;
    });
    expect(full.state.player).toEqual(bare.state.player);
    expect(bare.state.player.energy).toBeLessThan(90);
    expect(left(full).length).toBeLessThan(ALL.length - 20);
  });

  it.each<ShellId>(['lance', 'boulder', 'shell', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'])('stop a %s, turn it aside, or take any of its harm', (playerShell) => {
    const [bare, full] = [[], ALL].map((cells) => {
      const duel = duelWith(cells, { playerShell, playerVehicle: 'trebuchet' });
      Object.assign(duel.state.computer, { x: 30.5, z: 30.5 });
      duel.endMove('player');
      duel.setAim('player', Math.atan2(20.5, 10.5), 0.35);
      const marked = duel.preview('player');
      duel.fire('player');
      const path: unknown[] = [];
      const events: SimEvent[] = [];
      for (let i = 0; i < 600; i++) {
        events.push(...duel.step(1 / 60, STILL));
        path.push(duel.state.projectiles.map(({ pos }) => ({ ...pos })));
      }
      return { marked, path, events: events.filter((e) => e.type !== 'sceneryBroken'), hp: duel.state.computer.hp };
    });
    expect(full).toEqual(bare);
  });

  it('cover anybody: a place is worth as much to the computer', () => {
    const worth = (cells: readonly number[]) => {
      range([], undefined, [], [], undefined, (b) => void b.scenery.push(...umbrellas(cells)));
      const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
      const brain = new Tactician('hell', state, () => 0.5, new Uint8Array(MAP_W * MAP_D).fill(3)) as unknown as {
        inSight(v: object): boolean; worth(v: object, wasHit: boolean): number;
      };
      return [35, 40, 45, 50].flatMap((x) => [15, 20, 30].map((z) => {
        const v = { ...state.computer, x, z };
        return [brain.inSight(v), brain.worth(v, true)];
      }));
    };
    const bare = worth([]);
    expect(worth(ALL)).toEqual(bare);
    expect(new Set(bare.map(([sees]) => sees)).size).toBe(2); // the house does
  });

  it.each(['easy', 'hard', 'hell'] as const)('matter to the %s computer, or to anything in a whole match, but to the fuse of a 1910 shell', (difficulty) => {
    const isBomb = (e: SimEvent) => e.type === 'fired' && e.shell === 'bomb1910';
    const untilBomb = (events: SimEvent[]) => (events.some(isBomb) ? events.slice(0, events.findIndex(isBomb)) : events);
    let whole = 0;
    let gone = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const [bare, full] = [[], ALL].map((cells) => {
        range([guns([cellOf(12, 21), cellOf(50, 21)], { rounds: [1, 3] })], undefined, [cellOf(20, 20), cellOf(44, 20)], [line({ rounds: [2, 3] })], Block.Grass);
        const sim = createSim({ seed, map: RANGE, playerVehicle: 'mangonel', computerVehicle: 'abrams', playerShell: seed % 2 ? 'molotov' : 'shell', difficulty });
        const { state } = sim;
        state.scenery = umbrellas(cells); // not declared, which would keep the random cover off
        const events: SimEvent[] = [];
        for (let i = 0; i < 9000 && state.phase !== 'over'; i++) {
          if (state.turn === 'player' && state.phase === 'move' && i % 40 === 0) {
            sim.endMove();
            aimAt(sim);
            sim.fire();
          }
          events.push(...sim.step(1 / 60, { x: Math.sin(i / 50), z: Math.cos(i / 50) }));
        }
        return { events, end: { ...structuredClone(state), scenery: [] } };
      });
      gone += ofType(full.events, 'sceneryBroken').length;
      expect(untilBomb(full.events).filter((e) => e.type !== 'sceneryBroken'), `seed ${seed}`).toEqual(untilBomb(bare.events));
      if (full.events.some(isBomb)) continue;
      whole++;
      expect(full.end, `seed ${seed}`).toEqual(bare.end);
    }
    expect(whole).toBeGreaterThan(0);
    expect(gone).toBeGreaterThan(100);
  }, 60_000);
});

describe('where it is laid out', () => {
  const world = (more: (b: Builder) => void, seed = 1, tracks: Track[] = []) => {
    range([], undefined, undefined, tracks, undefined, more);
    const rng = mulberry32(seed);
    return { ...generateMap(RANGE, rng), rolls: rng.state };
  };

  it('only the maps listed here have any, or a name, or a big tree', () => {
    // A map that comes to have one of them has to be added here on purpose.
    const HAVE: Partial<Record<(typeof MAP_IDS)[number], { scenery?: string[]; landmarks?: string[]; bigTree?: true }>> = {
      battlefield: { landmarks: ['bell', 'windmill'] },
      beach: { scenery: ['bush', 'umbrella'] },
      farm: { scenery: ['cow', 'fence', 'merino', 'sheep'], landmarks: ['windmill'] },
      forest: { scenery: ['bush', 'deer', 'rabbit'] },
      hongkong: { scenery: ['umbrella'] },
      paris: { scenery: ['cafeTable', 'parasol'] },
      dubai: { scenery: ['camel'] },
      tokyo: { bigTree: true },
      warehouse: { scenery: ['fence', 'forklift'] },
    };
    for (const map of MAP_IDS) {
      const { scenery, landmarks, bigTree } = generateMap(map, mulberry32(1));
      expect({
        ...(scenery && { scenery: [...new Set(scenery.map(({ kind }) => kind))].sort() }),
        ...(landmarks && { landmarks: Object.keys(landmarks).sort() }),
        ...(bigTree !== undefined && { bigTree: true }),
      }, map).toEqual(HAVE[map] ?? {});
    }
  });

  it('what a map declares is there in the order of the cells, one to a cell, for no roll', () => {
    const { scenery, rolls } = world((b) => b.scenery.push({ kind: 'bush', cell: 90 }, { kind: 'umbrella', cell: 7 }, { kind: 'umbrella', cell: 90 }));
    expect(scenery).toEqual([{ kind: 'umbrella', cell: 7 }, { kind: 'bush', cell: 90 }]);
    expect(rolls).toBe(world(() => {}).rolls);
  });

  it('two barrages or two tracks of one id are refused as the map is made, for no copy could tell them apart', () => {
    const made = (more: (b: Builder) => void) => () => world(more);
    expect(made((b) => b.barrages.push(guns([90]), guns([700])))).toThrow('two barrages');
    expect(made((b) => b.tracks.push(line(), line({ along: 'z', lanes: [50, 52] })))).toThrow('two tracks');
    expect(made((b) => (b.barrages.push(guns([90])), b.tracks.push(line({ id: 'guns' }))))).not.toThrow();
  });

  it('what it strews is on free ground, off the tracks, tanks and starts, for 20 seeds', () => {
    const area: Strewn['area'] = [0, MAP_W - 1, 0, MAP_D - 1];
    const { make } = MAPS.farm; // with fences and animals of its own, buildings and random cover
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const tracks = [line({ lanes: [30, 32] }), line({ id: 'branch', along: 'z', lanes: [50, 51] })];
      const mock = vi.spyOn(MAPS.farm, 'make').mockImplementation((rng) => {
        const b = make(rng);
        b.tracks.push(...tracks);
        b.scenery.push({ kind: 'bush', cell: cellOf(20, 20) });
        b.strewn.push({ kind: 'umbrella', count: 700, area }, { kind: 'bush', count: 5, area: [10, 19, 18, 22] });
        return b;
      });
      const { terrain, ground, scenery = [], fuel, buildings } = generateMap('farm', mulberry32(seed));
      mock.mockRestore();
      const say = `seed ${seed}`;
      const all = scenery.map(({ cell }) => cell);
      expect(all, say).toEqual([...new Set(all)].sort((a, b) => a - b));
      // What the farm declares of its own is not held to the track: only what is strewn keeps off one.
      const cells = scenery.filter(({ kind }) => kind === 'umbrella' || kind === 'bush').map(({ cell }) => cell);
      expect(scenery.filter(({ kind }) => kind === 'umbrella').length, say).toBe(700);
      const strewn = scenery.filter(({ kind, cell }) => kind === 'bush' && cell !== cellOf(20, 20)).map(({ cell }) => middle(cell));
      expect(strewn.length, say).toBe(5);
      expect(strewn.every(({ x, z }) => x > 10 && x < 20 && z > 18 && z < 23), say).toBe(true);
      const built = new Set(buildings.flatMap((of) => of.cells));
      expect(cells.filter((cell) => terrain.kind[cell] === Block.Water || built.has(cell) || terrain.height[cell] > ground[cell]), say).toEqual([]);
      expect(cells.filter((cell) => fuel.includes(cell) || tracks.some((track) => isOnTrack(track, middle(cell)))), say).toEqual([]);
      expect(cells.filter((cell) => [10, 54].some((x) => Math.hypot(middle(cell).x - x, middle(cell).z - 20) <= 2)), say).toEqual([]);
      layouts.add(cells.join());
    }
    expect(layouts.size).toBe(20);
  });

  it('as many as there is room for, and the rest of the world is the same as without', () => {
    const area: Strewn['area'] = [30, 38, 17, 21]; // the house and a row and a column beside it
    const { scenery = [], rolls: _, ...rest } = world((b) => b.strewn.push({ kind: 'bush', count: 99, area }));
    expect(scenery.map(({ cell }) => cell)).toEqual([...[...Array(9).keys()].map((i) => cellOf(30 + i, 17)), ...[18, 19, 20, 21].map((z) => cellOf(38, z))]);
    const { rolls: __, ...bare } = world(() => {});
    expect(rest).toEqual(bare);
  });

  it('every kind is a row of the table', () => {
    for (const [kind, { name }] of Object.entries(SCENERY)) expect([kind, name.length > 0]).toEqual([kind, true]);
    expect(Object.keys(SCENERY)).toEqual(['umbrella', 'bush', 'fence', 'sheep', 'cow', 'rabbit', 'forklift', 'camel', 'parasol', 'cafeTable', 'merino', 'deer']);
  });

  it('random tanks and tracks: none lies on a track that the map has declared', () => {
    const lanes = [line({ lanes: [18, 21] }), line({ id: 'branch', along: 'z', lanes: [30, 33] })];
    const count = (tracks: Track[]) => {
      let [on, all] = [0, 0];
      for (let seed = 1; seed <= 40; seed++) {
        const { fuel } = world((b) => void (b.fuel = undefined), seed, tracks);
        all += fuel.length;
        on += fuel.filter((cell) => lanes.some((track) => isOnTrack(track, middle(cell)))).length;
      }
      return { on, all };
    };
    expect(count([]).on).toBeGreaterThan(10);
    expect(count(lanes)).toEqual({ on: 0, all: 120 });
  });
});

describe('a building with a name', () => {
  const name = (b: Builder) => void Object.assign(b.landmarks, { bell: cellOf(HOUSE.x0 + 3, HOUSE.z0 + 1), windmill: SPOT });

  it('is known by all its cells; a name for no building is left out', () => {
    const { state } = duelWith([], {}, { more: name });
    expect(Object.keys(state.landmarks!)).toEqual(['bell']);
    expect([...state.landmarks!.bell].sort((a, b) => a - b)).toEqual([...Array(32).keys()].map((i) => cellOf(HOUSE.x0 + (i % 8), HOUSE.z0 + Math.floor(i / 8))));
    expect(['bell', 'windmill', 'toString'].map((of) => landmarkStage(state, of))).toEqual(['whole', null, null]);
    expect(landmarkStage(duelWith([]).state, 'bell')).toBeNull();
  });

  it('is whole, cracked, bitten and fallen as it loses its points, and stays so when the rubble is dug up; also in a copy', () => {
    const duel = duelWith([], { playerShell: 'boulder', pvp: { computerShell: 'boulder' } }, { more: name });
    const { state } = duel;
    const stages = [landmarkStage(state, 'bell')];
    for (let i = 0; i < 5; i++) {
      throwOnto(duel, i % 2 ? 'computer' : 'player', [{ x: HOUSE.x0 + (i < 2 ? -0.5 : 8.5), y: 3.01, z: HOUSE.z0 + 1.5 }]);
      stages.push(landmarkStage(state, 'bell'));
      const other = duelWith([], { playerShell: 'boulder', pvp: { computerShell: 'boulder' } }, { more: name });
      other.load(copyOf(duel));
      expect(landmarkStage(other.state, 'bell')).toBe(stages.at(-1));
    }
    expect(stages).toEqual(['whole', 'cracked', 'bitten', 'fallen', 'fallen', 'fallen']);
  });

  it('is fallen after a 1910 has dug up its rubble', () => {
    const duel = duelWith([], { playerShell: 'bomb1910', pvp: { computerShell: 'bomb1910' } }, { more: name });
    const at = { x: HOUSE.x0 + 4, y: 8, z: HOUSE.z0 - 0.5 };
    throwOnto(duel, 'player', [{ ...at, y: 3.01 }]);
    expect(landmarkStage(duel.state, 'bell')).toBe('fallen');
    throwOnto(duel, 'computer', [{ ...at, y: 3.01 }]);
    expect(duel.state.landmarks!.bell.some((cell) => duel.state.terrain.crater[cell])).toBe(true);
    expect(landmarkStage(duel.state, 'bell')).toBe('fallen');
  });

  it('is not sent, and changes nothing: the hash is the same', () => {
    const [named, bare] = [duelWith([], {}, { more: name }), duelWith([])];
    expect(named.hash()).toBe(bare.hash());
    expect(Object.keys(named.save().state)).not.toContain('landmarks');
  });
});

describe('the big tree', () => {
  const { x: TX, z: TZ } = middle(TREE);
  const [ON, BESIDE, CORNER, OFF] = [TREE, TREE + 1, TREE + MAP_W + 1, TREE + 3];
  const TANKS = [ON, BESIDE, CORNER, OFF].sort((a, b) => a - b);
  const big = (b: Builder) => void (b.bigTree = TREE);
  const gone = (events: SimEvent[]) => ofType(events, 'fuelBroken').map(({ cell }) => cell).sort((a, b) => a - b);

  /** The match until the throw has come down, before any fireball has. */
  function felled(playerShell: ShellId, more?: (b: Builder) => void, fuel = TANKS): { duel: Duel; events: SimEvent[] } {
    const duel = duelWith([], { playerShell }, { fuel, more });
    throwAt(duel, 'player', [{ x: TX - 0.8, y: 5, z: TZ, vel: { x: 12, y: 0, z: 0 } }]);
    const events: SimEvent[] = [];
    stepWhile(() => ofType(events, 'terrainChanged').length === 0, () => events.push(...duel.step(1 / 60, STILL)));
    return { duel, events };
  }

  it('breaks the tanks on its cell and beside it as it is felled, which throw their fireballs', () => {
    const { duel, events } = felled('lance', big);
    expect(duel.state.terrain.kind[TREE]).not.toBe(Block.Leaf);
    expect(gone(events)).toEqual([ON, BESIDE, CORNER]);
    expect(duel.state.projectiles.filter((p) => p.fragment).length).toBe(12);
    expect(duel.state.fuel).toEqual([OFF]);
  });

  it('no other tree does, and not while it stands', () => {
    expect(gone(felled('lance', undefined, [BESIDE, CORNER]).events)).toEqual([]);
    const duel = duelWith([], {}, { fuel: TANKS, more: big });
    expect(gone(throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]))).toEqual([]);
    expect(duel.state.fuel).toEqual(TANKS);
  });

  it('whatever fells it: the beam, a salvo, a train and the crater of a 1910', () => {
    const beam = duelWith([], { playerShell: 'beam' }, { fuel: TANKS, more: big });
    Object.assign(beam.state.player, { x: 12.5, z: TZ });
    Object.assign(beam.state.computer, { x: 60, z: 35 });
    beam.endMove('player');
    beam.setAim('player', Math.PI / 2, 0.05);
    beam.fire('player');
    expect(gone(beam.step(1 / 60, STILL))).toEqual([ON, BESIDE, CORNER]);
    const [near, far] = [TREE - 2, [CORNER]];
    const salvo = duelWith([], {}, { fuel: far, more: big, barrages: [guns([near])] });
    expect(gone(until(salvo, 3))).toEqual([CORNER]);
    const train = duelWith([], {}, { fuel: far, more: big, tracks: [line({ lanes: [9, 10] })] });
    expect(gone(until(train, 5))).toEqual([CORNER]);
    const bomb = duelWith([], { playerShell: 'bomb1910' }, { fuel: far, more: big });
    expect(gone(throwOnto(bomb, 'player', [{ x: TX - 4.3, y: 3.01, z: TZ - 1 }]))).toEqual([CORNER]);
  });

  it('is refused in a copy in which it is down and a tank still lies there', () => {
    const { duel } = felled('lance', big);
    const setup: MatchSetup = { seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' } };
    const s = copyOf(duel);
    expect(isCopyOf(s, setup, RANGE)).toBe(true);
    s.state.fuel = [CORNER, OFF].sort((a, b) => a - b);
    s.shots.fuel = s.shots.fuel.filter(({ cell }) => cell !== CORNER);
    expect(isCopyOf(s, setup, RANGE)).toBe(false);
  });
});

describe('a start on a hill', () => {
  /** A hill at one end with a ramp of one block a step, and none at the other. */
  const hill = (b: Builder) => {
    b.land(0, 17, 0, MAP_D - 1, 7, Block.Wood); // on which no random cover comes in the way
    for (let i = 1; i <= 3; i++) b.land(15 + 3 * i, 17 + 3 * i, 16, 24, 7 - i, Block.Wood);
    b.fill(8, 9, 18, 19, 12, Block.Brick); // in the way, so that the start clears it
  };
  const [HIGH, LOW] = [{ x: 10.5, z: 20.5, height: 7 }, { x: 54.5, z: 20.5 }];

  it.each([[{ first: HIGH, second: LOW }], [{ first: LOW, second: HIGH }]])('is level at its height, and both can be driven between: %j', (starts) => {
    range([], starts, undefined, [], undefined, hill);
    const world = generateMap(RANGE, mulberry32(1));
    const { terrain, ground } = world;
    let checked = 0;
    for (let cell = 0; cell < terrain.height.length; cell++) {
      for (const [{ x, z }, height] of [[HIGH, 7], [LOW, 3]] as const) {
        if (Math.hypot(middle(cell).x - x, middle(cell).z - z) > 5) continue;
        checked++;
        expect([terrain.height[cell], ground[cell]]).toEqual([height, height]);
      }
    }
    expect(checked).toBeGreaterThan(140);
    expect(startsConnected(world)).toBe(true);
    const [a, b] = [HIGH, LOW].map(({ x, z }) => cellOf(Math.floor(x), Math.floor(z)));
    expect([pathExists(terrain, a, b, WIDEST), pathExists(terrain, b, a, WIDEST)]).toEqual([true, true]);
  });

  it('a vehicle stands on it, drives down, and up again', () => {
    range([], { first: HIGH, second: LOW }, [], [], undefined, hill);
    const { state, step } = createDuel({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const { player, computer } = state;
    expect([player.y, computer.y]).toEqual([7, 3]);
    const go = (x: number, done: () => boolean) => stepWhile(() => !done(), () => void step(1 / 60, { ...STILL, player: { x, z: 0 } }), 'it does not get there', 600);
    go(1, () => player.x > 28);
    expect(player.y).toBe(3);
    go(-1, () => player.x < 12);
    expect(player.y).toBe(7);
  });
});

describe('two devices', () => {
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'molotov' }, computer: { vehicle: 'abrams', shell: 'shell' },
  };
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: structuredClone(s) }) !== null;
  const beachOf = (floor: Block) => range(
    [guns([cellOf(16, 21), cellOf(44, 21)], { rounds: [1, 2] })], undefined, [cellOf(23, 11), cellOf(16, 20), cellOf(44, 22)], [line({ rounds: [1, 2] })], floor,
    (b) => {
      b.strewn.push({ kind: 'umbrella', count: 150, area: [2, 61, 2, 37] }, { kind: 'cow', count: 150, area: [2, 61, 2, 37] });
      b.scenery.push(...umbrellas([cellOf(12, 34), cellOf(40, 34)])); // on the track
      b.bigTree = TREE;
      b.landmarks.bell = cellOf(HOUSE.x0, HOUSE.z0);
    },
  );

  /** Both drive about and shoot at each other; `each` is told of every moment and of all that was done. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Record<Side, Map<number, TickInput>>) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const dice = mulberry32(match.seed + 77);
    const events: SimEvent[] = [];
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    let ways: Record<Side, DriveInput> = STILL;
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 9;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 25 === 0) ways = { player: { x: dice() * 2 - 1, z: dice() * 2 - 1 }, computer: { x: dice() * 2 - 1, z: dice() * 2 - 1 } };
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.02) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = (['molotov', 'shell', 'bomb1910', 'lance'] as const)[Math.floor(dice() * 4)];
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

  it('play the same match, also one that gets it in the middle', () => {
    beachOf(Block.Grass);
    const causes = new Set<string>();
    for (let seed = 1; seed <= 8; seed++) {
      const match = { ...setup, seed };
      const hashes: number[] = [];
      let other: Duel | null = null;
      const told: SimEvent[] = [];
      const events = fight(match, (duel, tick, inputs) => {
        hashes.push(duel.hash());
        if (other) {
          told.push(...repeatTick(other, inputs, tick - 1));
          if (other.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        }
        if (other || duel.state.scenery.length > 270) return;
        const copy = copyOf(duel);
        expect(isTaken(copy) && isCopyOf(copy, match, RANGE), `seed ${seed}, tick ${tick}`).toBe(true);
        other = createDuel(duelOf(match));
        other.load(copy);
        expect(other.hash()).toBe(duel.hash());
        const [mine, theirs] = [other, duel].map(({ state }) => JSON.parse(JSON.stringify(state)) as unknown);
        expect(mine).toEqual(theirs); // what is sent knows no -0
      });
      // From there on it was told what the original was, under the same inputs.
      expect(ofType(told, 'sceneryBroken').length, `seed ${seed}`).toBeGreaterThan(0);
      expect(told).toEqual(events.slice(events.length - told.length));
      for (const { cause } of ofType(events, 'sceneryBroken')) causes.add(cause);
      let tick = 0;
      const again = fight(match, (duel) => {
        if (duel.hash() !== hashes[tick++]) throw new Error(`seed ${seed}, tick ${tick}`);
      });
      expect(again).toEqual(events);
    }
    for (const cause of ['vehicle', 'blast', 'train', 'fire']) expect(causes).toContain(cause);
  }, 60_000);

  it('a guest that has the match from a copy goes on with the host, link and all', () => {
    beachOf(Block.Sand);
    const waiting: [to: number, m: Parameters<Lockstep['receive']>[0]][] = [];
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => void waiting.push([1 - i, structuredClone(m)])));
    const run = (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        host.step(1 / 60, { x: 1, z: 0.3 });
        guest.step(1 / 60, IDLE);
        for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      }
    };
    run(90);
    guest.rules.state.scenery = guest.rules.state.scenery.slice(5); // it has gone wrong there
    expect(guest.rules.hash()).not.toBe(host.rules.hash());
    run(200);
    expect(guest.repairs).toBe(1);
    expect(guest.rules.state.scenery).toEqual(host.rules.state.scenery);
    expect(host.rules.state.scenery.length).toBeLessThan(300);
  });

  it('take a copy after every step, and none that was tampered with', () => {
    const tampered: Record<string, { all: number; undone: number }> = {};
    for (let seed = 1; seed <= 8; seed++) {
      beachOf(seed % 2 ? Block.Grass : Block.Sand);
      const match: MatchSetup = { ...setup, seed };
      const world = mapOf(match);
      const luck = mulberry32(seed + 900);
      const known: { tick: number; match: Snapshot }[] = [{ tick: 0, match: structuredClone(createDuel(duelOf(match)).save()) }];
      fight(match, (duel, tick, inputs) => {
        const s = duel.save();
        if (tick % 60 === 0) known.unshift({ tick, match: structuredClone(s) });
        const then = known[tick % Math.min(5, known.length)];
        if (!isTaken(s) || !isCopyOf(s, match, RANGE, world, tick % 10 ? then.match : undefined)) {
          throw new Error(`refused, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (luck() > 0.004) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(SCENERY_TAMPERS)) {
          const t = JSON.parse(honest) as Snapshot;
          tamper(t, world, luck);
          if (JSON.stringify(t) === honest) continue;
          const tally = (tampered[kind] ??= { all: 0, undone: 0 });
          tally.all++;
          if (isTaken(t) && isCopyOf(t, match, RANGE, world, s)) tally.undone++;
          if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${tick}`);
        }
        if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${tick}`);
      });
    }
    for (const kind of Object.keys(SCENERY_TAMPERS)) {
      expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
      // One that is gone may have been driven over: only the inputs tell. The rest is impossible by itself.
      if (kind !== 'a piece gone without a cause') expect(tampered[kind].undone, kind).toBe(0);
    }
  }, 180_000);

  it.each<[string, (s: Snapshot) => void]>([
    ['a kind that there is not', ({ state }) => Object.assign(state.scenery[0], { kind: 'unicorn' })],
    ['a kind that is a word of the language', ({ state }) => Object.assign(state.scenery[0], { kind: 'toString' })],
    ['one off the map', ({ state }) => state.scenery.push({ kind: 'bush', cell: MAP_W * MAP_D })],
    ['a cell twice', ({ state }) => state.scenery.push(state.scenery.at(-1)!)],
    ['them in another order', ({ state }) => state.scenery.reverse()],
    ['something else about one', ({ state }) => Object.assign(state.scenery[0], { more: 1 })],
    ['none at all of the list', ({ state }) => delete (state as Partial<typeof state>).scenery],
  ])('do not even read a copy with %s', (_name, change) => {
    beachOf(Block.Sand);
    const s = copyOf(createDuel(duelOf(setup)));
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  it('take one with a piece on every cell of the field', () => {
    const all = [...Array(MAP_W * MAP_D).keys()];
    range([], undefined, [], [], undefined, (b) => void b.scenery.push(...umbrellas(all)));
    const duel = createDuel(duelOf(setup));
    const near = (cell: number) => [10, 54].some((x) => Math.hypot(middle(cell).x - x, middle(cell).z - 20) <= 2);
    expect(left(duel)).toEqual(all.filter((cell) => !near(cell))); // the starts are clear
    const s = copyOf(duel);
    expect([isTaken(s), isCopyOf(s, setup, RANGE)]).toEqual([true, true]);
    s.state.scenery = [...umbrellas(all), { kind: 'bush', cell: all[0] }];
    expect(isTaken(s)).toBe(false);
  });

  it('take an honest one after every step, whatever else a map declares twice', () => {
    const { x0, z0 } = HOUSE;
    const match: MatchSetup = { ...setup, player: { vehicle: 'runner', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'shell' } };
    range([
      guns([90, 90, cellOf(20, 34)], { rounds: [1, 1] }), guns([90, cellOf(20, 34)], { id: 'same', rounds: [1, 1] }),
    ], undefined, [90, SPOT, 90, SPOT], [
      line(), line({ id: 'over it', lanes: [34, 36] }), line({ id: 'across', along: 'z', lanes: [19, 21] }),
    ], Block.Grass, (b) => {
      b.scenery.push(...umbrellas([90, 90, SPOT]));
      b.landmarks.bell = cellOf(x0, z0);
      b.landmarks.tower = cellOf(x0 + 1, z0); // of one building
    });
    const duel = createDuel(duelOf(match));
    expect(duel.state.fuel).toEqual([90, SPOT]);
    let copies = 0;
    stepWhile(() => duel.state.turnNumber < 14 && duel.state.phase !== 'over', () => {
      const { state } = duel;
      if (state.phase === 'move') {
        const { turn } = state;
        duel.endMove(turn);
        duel.setAim(turn, AWAY, 0.3);
        duel.fire(turn);
      }
      const events = duel.step(1 / 60, STILL);
      if (events.length === 0) return;
      const s = copyOf(duel);
      expect(isTaken(s) && isCopyOf(s, match, RANGE), `turn ${state.turnNumber}`).toBe(true);
      copies++;
    }, 'no end', 20_000);
    expect(copies).toBeGreaterThan(20);
  });

  it('take one of a map that has both start at one place', () => {
    range([], { first: { x: 14, z: 20 }, second: { x: 14, z: 20 } });
    const s = copyOf(createDuel(duelOf(setup)));
    expect([s.state.player.x === s.state.computer.x, isTaken(s) && isCopyOf(s, setup, RANGE)]).toEqual([true, true]);
  });

  it('refuse one that is still there on ground that has been dug up or buried', () => {
    range([], undefined, [], [], Block.Grass, (b) => void b.scenery.push(...umbrellas([SPOT, cellOf(HOUSE.x0, HOUSE.z0)])));
    const duel = createDuel(duelOf({ ...setup, player: { vehicle: 'abrams', shell: 'bomb1910' } }));
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'bomb1910' } };
    const fits = (scenery: Scenery[]) => isCopyOf({ ...copyOf(duel), state: { ...copyOf(duel).state, scenery } }, match, RANGE);
    const both = [...duel.state.scenery];
    expect(fits(both)).toBe(true);
    throwOnto(duel, 'player', [{ x: X + 9, y: 3.01, z: Z - 7.5 }]);
    expect([duel.save().lost[0], left(duel)]).toEqual([3, [SPOT]]);
    expect([fits(both), fits(umbrellas([SPOT]))]).toEqual([false, true]);
    until(duel, 3);
    throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    expect([left(duel), fits([]), fits(umbrellas([SPOT]))]).toEqual([[], true, false]);
  });

  it('refuse one that is still there in a crater that has been dug deeper', () => {
    range([], undefined, [], [], Block.Grass, (b) => {
      const { terrain } = b.world; // as deep as a small one
      terrain.height[SPOT] = 2;
      terrain.kind[SPOT] = Block.Scorched;
      terrain.crater[SPOT] = 1;
      b.scenery.push(...umbrellas([SPOT]));
    });
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'bomb1910' } };
    const duel = createDuel(duelOf(match));
    const before = copyOf(duel);
    expect([before.state.scenery, isCopyOf(before, match, RANGE)]).toEqual([umbrellas([SPOT]), true]);
    throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    const s = copyOf(duel);
    expect([duel.state.terrain.height[SPOT], s.state.scenery, isCopyOf(s, match, RANGE)]).toEqual([1, [], true]);
    s.state.scenery = umbrellas([SPOT]);
    expect([isCopyOf(s, match, RANGE), isCopyOf(s, match, RANGE, undefined, before)]).toEqual([false, false]);
  });

  it('refuse one that is still there on burning ground', () => {
    range([], undefined, [], [], Block.Grass, (b) => void b.scenery.push(...umbrellas([...Array(MAP_W * MAP_D).keys()])));
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'molotov' } };
    const duel = createDuel(duelOf(match));
    throwOnto(duel, 'player', [{ x: X, y: 3.01, z: Z }]);
    const s = copyOf(duel);
    const lit = s.state.burning.map(({ cell }) => cell);
    expect(lit.length).toBeGreaterThan(0);
    expect([left(duel).filter((cell) => lit.includes(cell)), isCopyOf(s, match, RANGE)]).toEqual([[], true]);
    s.state.scenery = [...s.state.scenery, ...umbrellas([lit[0]])].sort((a, b) => a.cell - b.cell);
    expect(isCopyOf(s, match, RANGE)).toBe(false);
  });
});

describe('a look ahead', () => {
  const ground = new Uint8Array(MAP_W * MAP_D).fill(3);

  it('leaves the scenery of the match alone, though the shot breaks it in there', () => {
    for (const shell of ['shell', 'lance', 'bomb1910'] as const) {
      const { state } = duelWith([SPOT]);
      const list = state.scenery;
      state.phase = 'flight';
      const flight = new Projectiles({ state, world: { terrain: state.terrain, ground }, rng: () => { throw new Error('a roll'); }, emit: () => { throw new Error('an event'); } }, [], 1);
      const [pos, vel] = [{ x: X, y: shell === 'bomb1910' ? 3 : 5, z: Z }, { x: 0, y: 0, z: 0 }];
      state.projectiles.push({ id: 1, owner: 'player', shell, pos, vel, proc: false, fuse: shell === 'bomb1910' ? 0.05 : 0, rolling: false, fragment: false });
      const track = shell === 'bomb1910' ? { track: { body: { pos: { ...pos }, vel: { ...vel }, fuse: 0.05, rolling: false, lit: true as const }, from: { ...pos }, ahead: 0 } } : {};
      flight.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0, ...track }] });
      expect(flight.forecast(1 / 60).impacts).toHaveLength(1);
      expect([state.scenery === list, list]).toEqual([true, umbrellas([SPOT])]);
    }
  });

  it('of a thrown sword and of a drive too, and every one has a list of its own', () => {
    range([], undefined, [], [], undefined, (b) => void b.scenery.push(...umbrellas([...Array(MAP_W * MAP_D).keys()])));
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'trebuchet', computerVehicle: 'abrams', playerShell: 'sword', difficulty: 'hell' });
    const { state } = sim;
    state.obstacles = [...Array(49).keys()].map((i) => cellOf(48 + 2 * (i % 7), 14 + 2 * Math.floor(i / 7))).map((cell) => ({ kind: 'sword', cell }));
    state.terrain.crater[cellOf(54, 20)] = 1; // it wants to leave
    const before = JSON.stringify(state.scenery);
    traceThrow('trebuchet', { x: 12, y: 5, z: 20 }, { x: 14, y: 14, z: 0 }, state.computer, state, ground);
    const brain = new Tactician('hell', state, () => 0.5, ground);
    brain.retreat();
    brain.planDrive();
    brain.aim(brain.chooseShell());
    expect(JSON.stringify(state.scenery)).toBe(before);
  });

  it.each(['hard', 'hell'] as const)('of a drive among swords copies none of the lists that it does not read, on %s', (mode) => {
    range([], undefined, [], [], undefined, (b) => void b.scenery.push(...umbrellas([...Array(300).keys()])));
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: mode });
    state.obstacles = [...Array(100).keys()].map((i) => cellOf(44 + 2 * (i % 10), 10 + 2 * Math.floor(i / 10))).map((cell) => ({ kind: 'sword', cell }));
    state.terrain.crater[cellOf(54, 20)] = 1; // it wants to leave
    const copied = { salvos: 0, trains: 0, fuel: 0, burning: 0, scenery: 0, obstacles: 0 };
    for (const name of Object.keys(copied) as (keyof typeof copied)[]) {
      Object.defineProperty(state[name], Symbol.iterator, {
        value(this: unknown[]) {
          copied[name]++;
          return Array.prototype.values.call(this);
        },
      });
      Object.defineProperty(state[name], 'filter', {
        value(this: unknown[], keep: (one: unknown) => boolean) {
          copied[name]++;
          return Array.prototype.filter.call(this, keep);
        },
      });
    }
    const look = vi.spyOn(Tactician.prototype as unknown as { wheelCost(): number }, 'wheelCost');
    new Tactician(mode, state, () => 0.5, ground).planDrive();
    expect(look).toHaveBeenCalled(); // it did look at the swords on its way, and took no more of them than are near
    expect(copied).toEqual({ salvos: 0, trains: 0, fuel: 0, burning: 0, scenery: 0, obstacles: 0 });
  });

  it('during a whole match against hell: nothing goes but by an event', () => {
    range([], undefined, [], [], undefined, (b) => void b.scenery.push(...umbrellas([...Array(MAP_W * MAP_D).keys()])));
    const sim = createSim({ seed: 2, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
    const { state } = sim;
    const forecast = vi.spyOn(Projectiles.prototype, 'forecast');
    let gone = 0;
    for (let i = 0; i < 4000 && state.phase !== 'over'; i++) {
      const before = state.scenery.length;
      let events: SimEvent[] = [];
      if (state.turn === 'player' && state.phase === 'move') {
        sim.endMove();
        aimAt(sim);
        sim.fire(); // the look ahead is here
        expect(state.scenery.length).toBe(before);
      }
      events = sim.step(1 / 60, IDLE);
      expect(before - state.scenery.length).toBe(broken(events).length);
      gone += broken(events).length;
    }
    expect(forecast.mock.calls.length).toBeGreaterThan(2);
    expect(gone).toBeGreaterThan(10);
  });
});
