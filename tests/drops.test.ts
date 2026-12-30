// What comes down in stages: the ship with its cargo, stage by stage and several at once, what then stands there, its fuel tanks,
// what the map is refused with, and what the computer makes of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED } from '../src/contract';
import type { FallPart, MatchConfig, MatchState, ShellId, Side, SimEvent, Terrain, VehicleId, VehicleState } from '../src/contract';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { direction, launchPoint, scale, solvePitch } from '../src/sim/ballistics';
import { createMatch } from '../src/sim/match';
import { MAPS } from '../src/sim/maps';
import { Builder as BuilderOf, type Builder } from '../src/sim/maps/builder';
import { isHeldDown } from '../src/sim/collapse';
import { isFinal, isUp } from '../src/sim/drops';
import { predictBomb, Projectiles, type Forecast } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { isUnderFall } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import { waysThrough } from '../src/sim/slabplan';
import { generateMap, MAP_IDS, pathExists, standing } from '../src/sim/terrain';
import type { Starts } from '../src/sim/terrain';
import { distanceToCell, drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, land, ofType, runUntil, stepWhile, throwAt, throwOnto } from './helpers';
import {
  CARGO_TOP, cellOf, CRATES, decks, DROPPED, guns, HEAP_TOP, HEAPS, RANGE, range, roof, ROOF_CELLS, SHIP, ship, sign, SIGN_CELLS, swordOnTank, UNDER, UNDER_CARGO, WRECK_TOP,
} from './range';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
/** A little over the ship, in the middle of it. */
const TOP = { ...UNDER, y: SHIP.top + 0.6 };
const FAR = { x: 50.5, z: 8.5 };
const OPEN = { x: 16.4, z: 31.5 };
const CARGO_CELLS = CRATES.flat();
const WIDEST = Math.max(...Object.values(VEHICLES).map(({ radius }) => radius));
/** In the list of the buildings, after the house. */
const [CARRIER, FIRST, SECOND] = [1, 2, 3];

function field(more: (b: Builder) => void = ship(), config: Partial<MatchConfig> = {}, fuel: number[] = [], floor = Block.Wood): Duel {
  range([], undefined, fuel, [], floor, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}
const put = (v: VehicleState, { x, z }: { x: number; z: number }, terrain: Terrain) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, terrain);
};
const under = ({ x, z }: { x: number; z: number }) => cellOf(Math.floor(x), Math.floor(z));
const at = (events: SimEvent[], ...types: SimEvent['type'][]) => events.map(({ type }) => type).filter((type) => types.includes(type));
const harm = (events: SimEvent[]) => ofType(events, 'damage').map((e) => [e.side, e.cause, e.amount]);
/** Of the house, the ship and its two stacks; the two heaps come after those. */
const lost = (duel: Duel) => duel.save().lost.slice(0, 4);
const heights = ({ terrain }: MatchState, cells: readonly number[]) => [...new Set(cells.map((cell) => terrain.height[cell]))];
const stagesOf = (events: SimEvent[]) => ofType(events, 'dropStage').map(({ stage }) => stage);

/** The ship after so many shells, both vehicles away from it; those then stand where they are told. */
function dropped(shells: number, config: Partial<MatchConfig> = {}, places: Partial<Record<Side, { x: number; z: number }>> = {}, more = ship()): Duel {
  const duel = field(more, config);
  const { state } = duel;
  put(state.player, FAR, state.terrain);
  put(state.computer, { x: 8.5, z: 8.5 }, state.terrain);
  const { playerShell } = state;
  state.playerShell = 'shell';
  for (let i = 0; i < shells; i++) {
    duel.state.computerShell = 'shell';
    throwOnto(duel, i % 2 ? 'computer' : 'player', [{ ...TOP, y: i < 2 ? TOP.y : WRECK_TOP + 0.6 }]);
  }
  stepWhile(() => state.phase === 'flight', () => void duel.step(1 / 60, STILL));
  state.playerShell = playerShell;
  for (const side of ['player', 'computer'] as const) if (places[side]) put(state[side], places[side]!, state.terrain);
  return duel;
}

describe('the ship of a map', () => {
  it('is one building with its stages, and its cargo are buildings that are not there yet', () => {
    field();
    const { buildings, terrain } = generateMap(RANGE, mulberry32(1));
    expect(buildings.map(({ cells, points, stage, rises, slabs }) => [cells.length, points, stage, rises?.by, rises?.from, rises?.to, slabs?.length])).toEqual([
      [32, undefined, undefined, undefined, undefined, undefined, undefined], [50, 3, 0, null, 2, 3, 1],
      [4, undefined, undefined, CARRIER, 1, 2, undefined], [4, undefined, undefined, CARRIER, 1, 2, undefined],
      [15, undefined, undefined, CARRIER, 3, Infinity, undefined], [10, undefined, undefined, CARRIER, 3, Infinity, undefined],
    ]);
    expect(buildings[CARRIER].drop!.map(({ harm: of, cells, tanks }) => [of, cells.length, tanks])).toEqual([[1000, 8, DROPPED], [Infinity, 50, []], [0, 25, []]]);
    expect([...ROOF_CELLS, ...DROPPED].every((cell) => terrain.height[cell] === 3 && terrain.kind[cell] === Block.Wood)).toBe(true);
    expect(terrain.roof!.falls.map(({ left, harm: of }) => [left, of])).toEqual([[1, 1000], [2, Infinity], [3, 0]]);
    expect(terrain.roof!.drops).toMatchObject([{ id: CARRIER, stage: 0, stages: 3, model: 'hangingShip', wreck: { top: WRECK_TOP, stands: false } }]);
  });

  it('is not the only thing that comes down in stages: these maps have some, and no other has anything of that', () => {
    const staged = MAP_IDS.filter((map) => {
      const { terrain, buildings } = generateMap(map, mulberry32(3));
      const isStaged = buildings.some(({ drop }) => drop);
      expect([map, (terrain.roof?.drops ?? []).length > 0, buildings.some(({ stage, rises }) => stage !== undefined || rises)]).toEqual([map, isStaged, isStaged]);
      return isStaged;
    });
    expect(staged).toEqual(['downtown', 'warehouse', 'paris', 'shanghai', 'hongkong']);
  });

  it('kills for good, a Runner with its bike, only where a map lets something land beside what hung, as the tower of Shanghai', () => {
    const final = MAP_IDS.filter((map) => generateMap(map, mulberry32(3)).buildings.some(({ drop = [] }) => drop.some(isFinal)));
    expect(final).toEqual(['shanghai']);
  });

  it('comes down in its three stages by three shells, with what each leaves there', () => {
    const duel = field();
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    put(state.computer, { x: 8.5, z: 8.5 }, state.terrain);
    const first = throwOnto(duel, 'player', [TOP]);
    expect([stagesOf(first), ofType(first, 'slabFell').length, ofType(first, 'fuelDropped')]).toEqual([[1], 0, [{ type: 'fuelDropped', cells: DROPPED }]]);
    expect([heights(state, CARGO_CELLS), heights(state, ROOF_CELLS.filter((cell) => !CARGO_CELLS.includes(cell)))]).toEqual([[CARGO_TOP], [3]]);
    expect([state.terrain.roof!.slabs.map(({ left }) => left), state.fuel, lost(duel)]).toEqual([[1], DROPPED, [0, 1, 0, 0]]);

    const second = throwOnto(duel, 'computer', [TOP]);
    expect([stagesOf(second), ofType(second, 'slabFell')]).toEqual([[2], [{ type: 'slabFell', cells: ROOF_CELLS, bottom: 7, top: 11, kind: Block.Metal, stage: 2 }]]);
    expect([heights(state, ROOF_CELLS), state.terrain.roof!.slabs, state.fuel]).toEqual([[WRECK_TOP], [], [DROPPED[0]]]); // the one under it is gone
    expect([lost(duel), duel.save().collapsed]).toEqual([[0, 2, 0, 0], []]);
    expect(at(second, 'terrainChanged', 'slabFell', 'dropStage', 'fuelBroken')).toEqual(['fuelBroken', 'terrainChanged', 'slabFell', 'dropStage']);

    const third = throwOnto(duel, 'player', [{ ...UNDER, y: WRECK_TOP + 0.6 }]);
    expect([stagesOf(third), at(third, 'collapse', 'slabFell'), duel.save().collapsed]).toEqual([[3], [], [CARRIER]]);
    const between = ROOF_CELLS.filter((cell) => !HEAPS.flat().includes(cell));
    expect([heights(state, HEAPS.flat()), heights(state, between), ROOF_CELLS.every((cell) => state.terrain.kind[cell] === Block.Rubble)]).toEqual([[HEAP_TOP], [3], true]);
    // The heaps block the way, and the widest vehicle fits between them.
    const through = (x: number) => pathExists({ ...state.terrain, height: state.terrain.height.map((h, cell) => (cell % MAP_W < 17 || cell % MAP_W > 28 ? 9 : h)) }, cellOf(x, 21), cellOf(x, 31), VEHICLES.trebuchet.radius);
    expect(through(23)).toBe(true);
    state.terrain.height[cellOf(23, 26)] = 9;
    expect(through(23)).toBe(false);
  });

  /** What a throw of each kind takes, and where the ship is after it. */
  it.each<[VehicleId, ShellId, number]>([
    ['howitzer', 'shell', 1], ['howitzer', 'boulder', 1], ['mangonel', 'bomb1910', 2], ['howitzer', 'bomb1910', 3], ['mangonel', 'shell', 1],
    ['howitzer', 'lance', 0], ['howitzer', 'sword', 0], ['howitzer', 'mjolnir', 0], ['howitzer', 'rooster', 0], ['howitzer', 'molotov', 0],
  ])('a throw of a %s with the %s brings it down by %i stages', (playerVehicle, playerShell, stages) => {
    const duel = field(ship(), { playerVehicle, playerShell });
    put(duel.state.player, FAR, duel.state.terrain);
    const y = playerShell === 'bomb1910' ? SHIP.top : TOP.y;
    const events = throwOnto(duel, 'player', Array.from({ length: 6 }, (_, i) => ({ x: 20 + i, y, z: 26.5 })));
    expect([stagesOf(events), lost(duel)[CARRIER]]).toEqual([[1, 2, 3].slice(0, stages), stages]);
    expect(at(events, 'slabHit')).toEqual([]);
  });

  it('nor does the beam, and all of them do where any shot will do', () => {
    const beam = (more: (b: Builder) => void) => {
      const duel = field(more, { playerShell: 'beam' });
      put(duel.state.player, { x: 12.5, z: 26.5 }, duel.state.terrain);
      put(duel.state.computer, { x: 22.5, z: 26.5 }, duel.state.terrain);
      duel.endMove('player');
      duel.setAim('player', Math.PI / 2, Math.atan2(9 - duel.state.player.y - VEHICLES.howitzer.pivot[1], 20 - 12.5));
      duel.fire('player');
      return [lost(duel)[CARRIER], harm(duel.step(1 / 60, STILL))];
    };
    expect([beam(ship()), beam(sign())]).toEqual([[0, []], [1, [['computer', 'fell', 300]]]]);
  });

  it.each<ShellId>(['shell', 'boulder', 'lance', 'sword', 'mjolnir', 'rooster', 'molotov', 'bomb1910'])('a %s brings a sign down that any shot does, once', (playerShell) => {
    const isBomb = playerShell === 'bomb1910'; // of those of a Mangonel the next ones take points off what then stands there
    for (const playerVehicle of ['howitzer', 'mangonel'] as const) {
      const duel = field(sign(), { playerVehicle, playerShell });
      const { state } = duel;
      put(state.player, FAR, state.terrain);
      const events = throwOnto(duel, 'player', Array.from({ length: isBomb ? 1 : 6 }, (_, i) => ({ x: 20.5 + (i % 5), y: isBomb ? 10 : 10.6, z: 26.5 })));
      expect([stagesOf(events), lost(duel)[CARRIER], heights(state, SIGN_CELLS)], playerVehicle).toEqual([[1], 1, [5]]);
      vi.restoreAllMocks();
    }
    const beside = field(sign(), { playerShell });
    put(beside.state.player, FAR, beside.state.terrain);
    const misses = throwOnto(beside, 'player', [{ x: 22.5, y: 14, z: 33.5 }]);
    expect([stagesOf(misses), lost(beside)[CARRIER]]).toEqual([[], 0]);
  });

  it.each<ShellId>(['lance', 'sword', 'mjolnir', 'rooster', 'molotov', 'shell'])('a %s into the ground under a sign takes no point of it unless its blast gets there', (playerShell) => {
    const duel = field(sign(), { playerShell });
    put(duel.state.player, FAR, duel.state.terrain);
    const events = throwOnto(duel, 'player', [{ x: 22.5, y: 3.6, z: 26.5 }]);
    expect([ofType(events, 'impact').length > 0, stagesOf(events), lost(duel)[CARRIER]]).toEqual([true, [], 0]);
  });

  it('nor does the beam into the ground under it', () => {
    const duel = field(sign(), { playerShell: 'beam' });
    const { state } = duel;
    put(state.player, { x: 14.5, z: 26.5 }, state.terrain);
    put(state.computer, FAR, state.terrain);
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, -Math.atan2(VEHICLES.howitzer.pivot[1], 22.5 - 14.5));
    expect(duel.fire('player')).toBe(true);
    const events = duel.step(1 / 60, STILL);
    const [{ to }] = ofType(events, 'beam');
    expect([SIGN_CELLS.includes(cellOf(Math.floor(to.x), Math.floor(to.z))), to.y < 4, stagesOf(events)]).toEqual([true, true, []]);
  });

  it('fireballs and what the map breaks take no point off a sign, and one shot that is not on it none either', () => {
    const duel = field(sign(), { playerShell: 'molotov' });
    put(duel.state.player, FAR, duel.state.terrain);
    throwAt(duel, 'player', [{ x: 22.5, y: 3.6, z: 33.5 }]);
    const { state } = duel;
    const events: SimEvent[] = [];
    stepWhile(() => !state.projectiles.some(({ fragment }) => fragment), () => void events.push(...duel.step(1 / 60, STILL)));
    const copy = structuredClone(duel.save());
    copy.state.projectiles.forEach((p, i) => Object.assign(p, { pos: { x: 20.5 + i, y: 10.4, z: 26.5 }, vel: { x: 0, y: 0, z: 0 } }));
    duel.load(copy);
    const balls = land(duel);
    expect([ofType(balls, 'impact').filter(({ pos }) => pos.y > 9).length > 0, stagesOf([...events, ...balls]), lost(duel)[CARRIER]]).toEqual([true, [], 0]);
  });

  it('is brought on by a salvo as by a throw, a point for all of it', () => {
    range([guns([cellOf(20, 26), cellOf(24, 26)])], undefined, [], [], Block.Wood, ship());
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    put(duel.state.computer, UNDER_CARGO[0], duel.state.terrain);
    const events = [...throwOnto(duel, 'player', []), ...throwOnto(duel, 'computer', [])];
    stepWhile(() => duel.state.turnNumber < 3, () => events.push(...duel.step(1 / 60, STILL)));
    expect([stagesOf(events), lost(duel)[CARRIER], harm(events)]).toEqual([[1], 1, [['computer', 'fell', 1000]]]);
  });
});

describe('who is under it', () => {
  it.each<[string, { x: number; z: number }, number, (string | number)[][]]>([
    ['under the cargo, at the first', UNDER_CARGO[0], 0, [['computer', 'fell', 1000]]],
    ['under the other stack', UNDER_CARGO[1], 0, [['computer', 'fell', 1000]]],
    ['under the ship but not its cargo, at the first', { x: 22.6, z: 26.5 }, 0, []],
    ['beside it, at the first', { x: 17.6, z: 26.5 }, 0, []],
    ['under the ship, at the second', { x: 22.6, z: 26.5 }, 1, [['computer', 'crushed', VEHICLES.howitzer.maxHp]]],
    ['with the hull half under it, at the second', { x: 17.6, z: 26.5 }, 1, []],
    ['beside the wreck, at the third', { x: 16.2, z: 26.5 }, 2, []],
  ])('%s', (_, place, shells, wanted) => {
    const duel = dropped(shells, {}, { computer: place });
    const events = throwOnto(duel, shells % 2 ? 'computer' : 'player', [{ x: 26.6, y: shells < 2 ? TOP.y : WRECK_TOP + 0.6, z: 25.5 }]);
    expect([stagesOf(events), harm(events)]).toEqual([[shells + 1], wanted]);
  });

  it('takes what each stage does when a 1910 brings all of them down, and tells who has won after that', () => {
    const duel = field(ship(), { playerShell: 'bomb1910' });
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    put(state.computer, UNDER_CARGO[0], state.terrain);
    const events = throwOnto(duel, 'player', [{ ...UNDER, y: SHIP.top + 3 }]);
    const { maxHp } = VEHICLES.howitzer;
    expect(harm(events)).toEqual([['computer', 'fell', 1000], ['computer', 'crushed', maxHp - 1000]]);
    expect(at(events, 'dropStage', 'damage', 'over')).toEqual(['dropStage', 'damage', 'dropStage', 'damage', 'dropStage', 'over']);
    expect([state.winner, heights(state, ROOF_CELLS), state.fuel]).toEqual(['player', [HEAP_TOP, 3], [DROPPED[0]]]);
  });

  it('both under it: the opponent first, and the one whose shot it was has won, but only once all is down', () => {
    const duel = field(ship(), { playerShell: 'bomb1910' });
    const { state } = duel;
    put(state.player, { x: 26, z: 25.4 }, state.terrain);
    put(state.computer, { x: 21.6, z: 26.9 }, state.terrain);
    const events = throwOnto(duel, 'player', [{ ...UNDER, y: SHIP.top + 3 }]);
    expect(harm(events).map(([side, cause]) => [side, cause])).toEqual([['computer', 'crushed'], ['player', 'crushed']]);
    expect([at(events, 'dropStage', 'over'), state.winner]).toEqual([['dropStage', 'dropStage', 'dropStage', 'over'], 'player']);
    expect([state.player.hp, state.player.y, under(state.player)]).toEqual([0, HEAP_TOP, HEAPS[1][0] + MAP_W]); // the heap has lifted what is left of it
  });

  it('is told for each piece by its own height: one that hangs low takes nothing off what falls from higher up', () => {
    const more = (b: Builder) => {
      b.land(24, 28, 24, 28, 7, Block.Wood);
      const slabs = [[18, 21, 6], [25, 27, 11]].map(([x0, x1, bottom]) => b.slab(x0, x1, 24, 28, { kind: Block.Metal, bottom }));
      b.drop([{ falls: slabs }]);
    };
    for (const [place, isUnderIt] of [[{ x: 19.5, z: 26.5 }, true], [{ x: 26.5, z: 26.5 }, true], [{ x: 24.4, z: 26.5 }, false]] as const) {
      const duel = field(more);
      put(duel.state.player, FAR, duel.state.terrain);
      put(duel.state.computer, place, duel.state.terrain);
      const { falls } = duel.state.terrain.roof!;
      const events = throwOnto(duel, 'player', [{ x: 20, y: 7.6, z: 24.5 }]);
      expect([stagesOf(events), harm(events).map(([side, cause]) => [side, cause])], `${place.x}`).toEqual([[1], isUnderIt ? [['computer', 'crushed']] : []]);
      expect(falls.map((fall) => isUnderFall(fall, { ...place, y: place.x > 24 ? 7 : 3 }))).toEqual([isUnderIt]);
      vi.restoreAllMocks();
    }
  });

  it('a Kamikaze Tank loses one life for each stage that kills it, and goes on as the bike', () => {
    const second = dropped(1, { computerVehicle: 'runner' }, { computer: { x: 22.6, z: 26.5 } });
    const events = throwOnto(second, 'computer', [{ ...TOP, x: 26.5 }]);
    const { computer } = second.state;
    expect([ofType(events, 'transform').length, harm(events).length, computer.id, computer.hp]).toEqual([1, 1, 'runnerBike', VEHICLES.runnerBike.maxHp]);
    vi.restoreAllMocks();
    // All of it at once: the cargo takes a part, the ship the life, and the hull that breaks up nothing.
    const whole = field(ship(), { computerVehicle: 'runner', playerShell: 'bomb1910' });
    put(whole.state.player, FAR, whole.state.terrain);
    put(whole.state.computer, UNDER_CARGO[1], whole.state.terrain);
    const all = throwOnto(whole, 'player', [{ x: 20, y: SHIP.top + 3, z: 26.5 }]);
    expect([ofType(all, 'transform').length, harm(all).map(([, cause]) => cause)]).toEqual([1, ['fell', 'crushed']]);
    expect([whole.state.computer.id, whole.state.computer.hp]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp]);
  });

  it('is told apart by its middle, on every cell', () => {
    for (let x = 17; x <= 28; x++) {
      const duel = dropped(0, { computerVehicle: 'runner' }, { computer: { x: x + 0.5, z: 24.5 } });
      const events = throwOnto(duel, 'player', [{ ...TOP, x: 22.5, z: 28.5 }]);
      expect(harm(events).length, `${x}`).toBe(Number(CARGO_CELLS.includes(cellOf(x, 24))));
      vi.restoreAllMocks();
    }
  });
});

describe('what then stands there', () => {
  it('is a building like any other: it cracks, is bitten and comes down, and the ship crushes what is left', () => {
    const duel = dropped(1);
    const { state } = duel;
    const spot = { x: 26, y: 3.6, z: 29.4 }; // beside it: a Shell on top of it gets to the ship as well
    const shots = [throwOnto(duel, 'computer', [spot]), throwOnto(duel, 'player', [spot])];
    expect(shots.map((events) => at(events, 'buildingHit', 'buildingBitten', 'collapse', 'dropStage'))).toEqual([['buildingHit'], ['buildingBitten']]);
    expect([lost(duel), state.cracked.length]).toEqual([[0, 1, 0, 2], 2]);
    const last = throwOnto(duel, 'computer', [spot]);
    expect([at(last, 'collapse'), lost(duel), duel.save().collapsed]).toEqual([['collapse'], [0, 1, 0, 3], [SECOND]]);
    throwOnto(duel, 'player', [TOP]);
    expect([heights(state, ROOF_CELLS), lost(duel), duel.save().collapsed, state.cracked.length]).toEqual([[WRECK_TOP], [0, 2, 0, 3], [SECOND], 50]);
    throwOnto(duel, 'computer', [{ ...UNDER, y: WRECK_TOP + 0.6 }]);
    expect([heights(state, ROOF_CELLS), lost(duel), state.cracked]).toEqual([[HEAP_TOP, 3], [0, 3, 0, 3], []]); // no pile is left of the stack
  });

  it('has as many points as the map gives it, from the time that it stands', () => {
    const block = (points: number) => (b: Builder) => {
      const board = b.slab(20, 24, 26, 26, { kind: Block.Wood, bottom: 8, top: 10 });
      b.drop([{ any: true, falls: [board], stands: [b.dormant(20, 24, 26, 26, { kind: Block.Metal, height: 6, points })] }]);
    };
    for (const [points, stands] of [[3, false], [5, true]] as const) {
      const duel = field(block(points));
      put(duel.state.player, FAR, duel.state.terrain);
      throwOnto(duel, 'player', [{ x: 22.5, y: 10.6, z: 26.5 }]);
      expect([points, heights(duel.state, SIGN_CELLS)]).toEqual([points, [6]]);
      for (let i = 0; i < 3; i++) throwOnto(duel, i % 2 ? 'player' : 'computer', [{ x: 22.5, y: 3.6, z: 28.2 }]);
      expect([points, duel.save().lost[SECOND - 1], heights(duel.state, SIGN_CELLS).includes(6)]).toEqual([points, 3, stands]);
      vi.restoreAllMocks();
    }
    for (const points of [0, 10, 1.5]) expect(() => field(block(points))).toThrow(`cannot have ${points} points`);
  });

  it('takes no points before it stands, nor after it is gone', () => {
    const early = field();
    put(early.state.player, FAR, early.state.terrain);
    throwOnto(early, 'player', [{ x: 20, y: 3.6, z: 25 }]);
    expect(lost(early)).toEqual([0, 0, 0, 0]);
    vi.restoreAllMocks();
    const late = dropped(2);
    throwOnto(late, 'player', [{ x: 20, y: WRECK_TOP + 0.6, z: 25 }]);
    throwOnto(late, 'computer', [{ x: 20, y: 3.6, z: 25 }]);
    expect(lost(late)).toEqual([0, 3, 0, 0]);
  });

  it('rises with all of its stage or not at all: when a hull as wide as the widest would be on any cell of one none does, and nobody is moved or lifted', () => {
    const places = [['howitzer', UNDER_CARGO[0], true], ['trebuchet', { x: 21.7, z: 25.2 }, true], ['runner', { x: 25.1, z: 27.2 }, true], ['abrams', { x: 18.2, z: 25 }, true],
      ['mortar', { x: 22.65, z: 25 }, true], ['mortar', { x: 22.75, z: 25 }, false], ['trebuchet', { x: 22.75, z: 25 }, false], ['mortar', { x: 28.65, z: 28 }, true]] as const;
    for (const [id, place, isHeld] of places) {
      const duel = dropped(0, { computerVehicle: id }, { computer: place });
      const { state } = duel;
      const say = `${id} ${place.x}`;
      const was = [state.computer.x, state.computer.y, state.computer.z];
      throwOnto(duel, 'player', [{ ...TOP, x: 23, z: 25.5 }]);
      const off = CRATES.map((cells) => Math.min(...cells.map((cell) => distanceToCell(place.x, place.z, cell % MAP_W, Math.floor(cell / MAP_W)))));
      expect(off.filter((distance) => distance < WIDEST).length, say).toBe(Number(isHeld)); // one of the two stacks at most
      const isFlat = () => CARGO_CELLS.every((cell) => state.terrain.height[cell] === 3 && state.terrain.kind[cell] === Block.Rubble);
      expect([isFlat(), heights(state, CARGO_CELLS)], say).toEqual([isHeld, [isHeld ? 3 : CARGO_TOP]]);
      expect([state.computer.x, state.computer.y, state.computer.z], say).toEqual(was);
      // Nor later on, when it has left.
      put(state.computer, OPEN, state.terrain);
      throwOnto(duel, 'computer', []);
      expect(isFlat(), say).toBe(isHeld);
      vi.restoreAllMocks();
    }
  });

  it('leaves all of the ship flat under a bike that it has made of a Kamikaze Tank, which can drive off, and no heaps come after that', () => {
    const duel = dropped(1, { computerVehicle: 'runner' }, { computer: UNDER });
    const { state } = duel;
    throwOnto(duel, 'computer', [{ ...TOP, x: 26.5 }]);
    expect([state.computer.id, state.computer.y, heights(state, ROOF_CELLS)]).toEqual(['runnerBike', 3, [3]]);
    for (const way of [-1, 1]) {
      const probe = { ...state.computer, energy: 100 };
      for (let i = 0; i < 600; i++) drive(probe, state.player, state.terrain, way, 0, 1 / 60);
      expect(Math.abs(probe.x - UNDER.x)).toBeGreaterThan(6);
    }
    // Nothing is there that a shot could strike for the next stage.
    throwOnto(duel, 'player', [{ x: 26.5, y: 3.6, z: 26.5 }]);
    expect([lost(duel)[CARRIER], heights(state, ROOF_CELLS).includes(HEAP_TOP)]).toEqual([2, false]);
  });

  it('is kept down by either of the two, but not by one that the same stage kills, which is lifted onto it', () => {
    const both = dropped(0, {}, { player: UNDER_CARGO[0], computer: UNDER_CARGO[1] });
    throwOnto(both, 'player', [{ ...TOP, x: 23, z: 25.5 }]);
    expect(CRATES.map((cells) => heights(both.state, cells))).toEqual([[3], [3]]);
    vi.restoreAllMocks();
    const dead = dropped(0, {}, { computer: UNDER_CARGO[0] });
    dead.state.computer.hp = 1000; // of which the cargo leaves nothing
    throwOnto(dead, 'player', [{ ...TOP, x: 26, z: 25.5 }]);
    expect([dead.state.winner, heights(dead.state, CRATES[0]), heights(dead.state, CRATES[1]), dead.state.computer.y]).toEqual(['player', [CARGO_TOP], [CARGO_TOP], CARGO_TOP]);
  });

  it('is replaced by what the next stage lets stand, or by none of that when a hull is over one heap of it', () => {
    const duel = dropped(2, {}, { computer: { x: 29.2, z: 26.5 } }); // the hull over the last cells of the ship, which is broken from afar
    const { state } = duel;
    throwOnto(duel, 'player', [{ x: 19, y: WRECK_TOP + 0.6, z: 26.5 }]);
    expect(HEAPS.map((cells) => heights(state, cells))).toEqual([[3], [3]]);
  });

  it('keeps the cell to the fuel tank that its own hit has let fall there: no sword stands with one', () => {
    for (const isThere of [true, false]) {
      const duel = dropped(1, { playerShell: 'sword', pvp: { computerShell: 'sword' } }, {}, swordOnTank(isThere ? [cellOf(18, 26)] : []));
      duel.state.computerShell = 'sword';
      const events = throwOnto(duel, 'computer', [{ x: 18.5, y: 5.6, z: 26.5 }]);
      const isOn = duel.state.obstacles.some(({ cell }) => cell === cellOf(18, 26));
      expect([stagesOf(events), duel.state.fuel, isOn], `${isThere}`).toEqual([[2], isThere ? [cellOf(18, 26)] : [], !isThere]);
      vi.restoreAllMocks();
    }
  });

  it('goes when a later stage clears it away while the slab still hangs, and what that stage has instead stands on its cells', () => {
    const duel = field((b) => {
      const slab = b.slab(18, 27, 24, 28, { kind: Block.Metal, bottom: 8, top: 11 });
      const [low, high] = [[19, 22, 5], [21, 24, 6]].map(([x0, x1, height]) => b.dormant(x0, x1, 25, 26, { kind: Block.Wood, height }));
      b.drop([{ stands: [low] }, { clears: [low], stands: [high] }, { falls: [slab] }]);
    });
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    put(state.computer, { x: 8.5, z: 8.5 }, state.terrain);
    const row = () => [18, 19, 20, 21, 22, 23, 24, 25].map((x) => state.terrain.height[cellOf(x, 25)]);
    throwOnto(duel, 'player', [TOP]);
    expect(row()).toEqual([3, 5, 5, 5, 5, 3, 3, 3]);
    throwOnto(duel, 'computer', [TOP]);
    expect([row(), state.terrain.kind[cellOf(19, 25)]]).toEqual([[3, 3, 3, 6, 6, 6, 6, 3], Block.Rubble]);
    throwOnto(duel, 'player', [TOP]);
    expect(row()).toEqual([3, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('and what its own hit lets rise is there before the sword that struck: that stands where it still can, and in no column', () => {
    const more = (b: Builder) => { // a wreck of rubble, which any shot breaks up into a block of metal and flat ground
      const wreck = b.dormant(18, 27, 24, 28, { kind: Block.Rubble, height: 5, wreck: true });
      const slab = b.slab(18, 27, 24, 28, { kind: Block.Metal });
      b.drop([{ falls: [slab], stands: [wreck] }, { any: true, clears: [wreck], stands: [b.dormant(18, 21, 24, 28, { kind: Block.Metal, height: 6 })] }]);
    };
    for (const [x, stands] of [[20.5, false], [25.5, true]] as const) {
      const duel = dropped(1, { playerShell: 'sword', pvp: { computerShell: 'sword' } }, {}, more);
      duel.state.computerShell = 'sword';
      const events = throwOnto(duel, 'computer', [{ x, y: 5.6, z: 26.5 }]);
      const swords = duel.state.obstacles.filter(({ kind }) => kind === 'sword').map(({ cell }) => cell); // of all that it splits into
      expect([stagesOf(events), swords.includes(cellOf(Math.floor(x), 26)), swords.filter((cell) => duel.state.terrain.height[cell] !== 3)], `${x}`).toEqual([[2], stands, []]);
      vi.restoreAllMocks();
    }
  });

  it('fills up a crater as it rises, and leaves the others', () => {
    const duel = field();
    put(duel.state.player, FAR, duel.state.terrain);
    throwOnto(duel, 'player', [{ x: 22, y: 3.6, z: 25.5 }]);
    const { crater, height } = duel.state.terrain;
    const dug = [cellOf(20, 25), cellOf(22, 25)];
    expect(dug.map((cell) => crater[cell])).toEqual([1, 1]);
    throwOnto(duel, 'computer', [TOP]);
    expect(dug.map((cell) => [crater[cell], height[cell]])).toEqual([[0, CARGO_TOP], [1, 2]]);
  });
});

describe('its fuel tanks', () => {
  it('lie there from the first stage on, but for one that comes down on a hull, which has it at once', () => {
    const duel = dropped(0, {}, { computer: { x: 16.5, z: 26.5 } });
    expect(duel.state.fuel).toEqual([]);
    const events = throwOnto(duel, 'player', [{ ...TOP, x: 26 }]);
    expect([duel.state.fuel, ofType(events, 'fuelDropped')]).toEqual([[DROPPED[1]], [{ type: 'fuelDropped', cells: DROPPED }]]);
    expect(ofType(events, 'fuelTaken').map(({ side, cell }) => [side, cell])).toEqual([['computer', DROPPED[0]]]);
    put(duel.state.computer, OPEN, duel.state.terrain);
    throwOnto(duel, 'computer', []);
    expect(duel.state.fuel).toEqual([DROPPED[1]]); // nor later
  });

  it.each<[string, (state: MatchState, cell: number) => void, Block?]>([
    ['a bush', (state, cell) => void state.scenery.push({ kind: 'bush', cell })],
    ['a sword', (state, cell) => void state.obstacles.push({ kind: 'sword', cell })],
    ['an animal', (state, cell) => void state.obstacles.push({ kind: 'deer', cell })],
    ['a fire', (state, cell) => void state.burning.push({ cell, until: 9 }), Block.Grass],
    ['another tank', (state, cell) => void state.fuel.push(cell)],
  ])('do not come down on %s, which stays, and do beside it', (what, lay, floor = Block.Wood) => {
    const duel = field(ship(), {}, [], floor);
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    put(state.computer, { x: 8.5, z: 8.5 }, state.terrain);
    lay(state, DROPPED[0]);
    const was = structuredClone([state.scenery, state.obstacles]);
    const events = throwOnto(duel, 'player', [{ ...TOP, x: 26 }]);
    expect([ofType(events, 'fuelDropped'), ofType(events, 'sceneryBroken')]).toEqual([[{ type: 'fuelDropped', cells: [DROPPED[1]] }], []]);
    expect(state.fuel).toEqual(what === 'another tank' ? DROPPED : [DROPPED[1]]);
    expect([state.scenery, state.obstacles]).toEqual(was);
  });

  it('are kept in their order among the others, and picked up as those are', () => {
    const duel = field(ship(), {}, [cellOf(12, 12), cellOf(40, 36)]);
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    put(state.computer, { x: 13.5, z: 26.5 }, state.terrain);
    throwOnto(duel, 'player', [TOP]);
    expect(state.fuel).toEqual([cellOf(12, 12), ...DROPPED, cellOf(40, 36)]);
    stepWhile(() => state.turn !== 'computer' || state.phase !== 'move', () => void duel.step(1 / 60, STILL));
    state.computer.energy = 50;
    const events: SimEvent[] = [];
    for (let i = 0; i < 60; i++) events.push(...duel.step(1 / 60, { player: IDLE, computer: { x: 1, z: 0 } }));
    expect(ofType(events, 'fuelTaken')).toEqual([{ type: 'fuelTaken', side: 'computer', cell: DROPPED[0], energy: 10 }]);
  });

  it('burst by a shot, light the grass, and do not burst by the blast that has let them fall', () => {
    const duel = field(ship(), { playerShell: 'bomb1910', playerVehicle: 'mangonel' }, [], Block.Grass);
    const { state } = duel;
    put(state.player, FAR, state.terrain);
    state.computerShell = 'shell';
    // At the edge of the ship and so low that its blast gets to the cell beside it, by one point less than would break what lies under it.
    const first = field(ship({ points: 1 }, { points: 2 }), { playerShell: 'bomb1910', playerVehicle: 'mangonel' }, [], Block.Grass);
    put(first.state.player, FAR, first.state.terrain);
    const fell = throwOnto(first, 'player', [{ x: 16.9, y: 5, z: 26.5 }]);
    expect([stagesOf(fell), ofType(fell, 'fuelDropped').length, ofType(fell, 'fuelBroken'), first.state.fuel]).toEqual([[1], 1, [], DROPPED]);
    const burst = throwOnto(first, 'computer', [{ x: 16.5, y: 3.6, z: 26.5 }]);
    const broken = ofType(burst, 'fuelBroken'); // the other one by a fireball of this one, if at all
    expect([broken[0], ofType(burst, 'impact').length]).toEqual([{ type: 'fuelBroken', cell: DROPPED[0] }, 1 + 4 * broken.length]);
    expect(ofType(burst, 'groundLit').length).toBeGreaterThan(0);
  });

  it('under the ship are broken by it, whoever has dropped it, with their fireballs', () => {
    const duel = dropped(1);
    const events = throwOnto(duel, 'computer', [TOP]);
    expect(ofType(events, 'fuelBroken')).toEqual([{ type: 'fuelBroken', cell: DROPPED[1] }]);
    expect(ofType(events, 'impact').length).toBe(5);
  });
});

describe('a map is refused', () => {
  const generated = (more: (b: Builder) => void, fuel: number[] = []) => () => {
    range([], undefined, fuel, [], Block.Wood, more);
    try {
      return generateMap(RANGE, mulberry32(1));
    } finally {
      vi.restoreAllMocks();
    }
  };
  const box = (b: Builder, x0: number, x1: number, z0: number, z1: number, bottom = 7) => b.slab(x0, x1, z0, z1, { kind: Block.Metal, bottom });
  const block = (b: Builder, x0: number, x1: number, z0: number, z1: number, more = {}) => b.dormant(x0, x1, z0, z1, { kind: Block.Metal, height: 6, ...more });
  /** A wall across the map with one gate in it, over which something hangs that shuts it as it falls. */
  const gate = (b: Builder, x: number, z0: number, z1: number, isOpen = false) => {
    if (z0 > 0) b.fill(x, x + 1, 0, z0 - 1, 9, Block.Brick);
    if (z1 < MAP_D - 1) b.fill(x, x + 1, z1 + 1, MAP_D - 1, 9, Block.Brick);
    b.drop([{ falls: [box(b, x, x + 1, z0, z1)], ...(!isOpen && { stands: [block(b, x, x + 1, z0, z1)] }) }]);
  };

  it('whose stages can cut the starts off from each other, all alone or two of them together', () => {
    expect(generated((b) => gate(b, 26, 4, 10, true))).not.toThrow();
    expect(generated((b) => gate(b, 26, 4, 10))).toThrow(/cut the starts off/);
    // Two ways around a wall, each with a thing over it: one may come down, but not both.
    const two = (isOneOpen: boolean) => (b: Builder) => {
      b.fill(26, 27, 10, 32, 9, Block.Brick);
      b.drop([{ falls: [box(b, 26, 27, 0, 9)], stands: [block(b, 26, 27, 0, 9)] }]);
      const south = box(b, 26, 27, 33, MAP_D - 1);
      b.drop([{ falls: [south], ...(!isOneOpen && { stands: [block(b, 26, 27, 33, MAP_D - 1)] }) }]);
    };
    expect(generated(two(true))).not.toThrow();
    expect(generated(two(false))).toThrow(/cut the starts off/);
  });

  it('when only a stage in the middle does that, or a gap that is too narrow for the widest vehicle is all that is left', () => {
    const passing = (gap: number, last: boolean) => (b: Builder) => {
      b.fill(26, 27, 0, 23, 9, Block.Brick);
      const slab = box(b, 26, 27, 24, MAP_D - 1);
      b.drop([{ harm: 'kill', falls: [slab], stands: [block(b, 26, 27, 24, MAP_D - 1 - gap, { wreck: true })] }, ...(last ? [{}, {}] : [{}])]);
    };
    expect(generated(passing(0, false))).toThrow(/cut the starts off/);
    expect(generated(passing(2, false))).toThrow(/cut the starts off/);
    expect(generated(passing(6, true))).not.toThrow();
  });

  it.each<[string, RegExp, (b: Builder) => void]>([
    ['a slab over another one', /over another one/, (b) => (ship()(b), box(b, 27, 30, 24, 28, 14))],
    ['a slab over water', /over water/, (b) => void b.drop([{ falls: [box(b, 38, 40, 30, 31)] }])],
    ['a dormant building at a start', /near a start/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 11, 12, 20, 21)] }])],
    ['one on water', /on water/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 40, 40, 30, 30)] }])],
    ['one on a building', /something built/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 30, 30, 18, 18)] }])],
    ['one that is low enough to be driven onto', /too low/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 20, 21, 25, 26, { height: 4 })] }])],
    ['one that is driven onto from higher ground beside it', /can be climbed/, (b) => (
      b.land(22, 23, 25, 26, 4, Block.Wood), void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 20, 21, 25, 26, { height: 5 })] }])
    )],
    ['one that is driven onto over crates', /can be climbed/, (b) => (
      b.fill(30, 30, 25, 25, 4, Block.Wood), b.fill(31, 31, 25, 25, 5, Block.Wood), void b.drop([{ falls: [box(b, 33, 36, 24, 28)], stands: [block(b, 32, 32, 25, 25, { height: 6 })] }])
    )],
    ['one that is driven onto from a deck', /can be climbed/, (b) => {
      decks()(b);
      b.drop([{ falls: [box(b, 20, 29, 30, 33)], stands: [block(b, 22, 23, 29, 29, { height: 9 })] }]);
    }],
    ['one beside another one as high that can stand by then', /can be climbed/, (b) => {
      b.drop([{ falls: [box(b, 18, 21, 24, 28)], stands: [block(b, 20, 21, 25, 26)] }]);
      b.drop([{ falls: [box(b, 22, 25, 24, 28)], stands: [block(b, 22, 23, 25, 26, { height: 5 })] }]);
    }],
    ['one that is too high for a copy', /too high/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 20, 21, 25, 26, { height: 79 })] }])],
    ['one that reaches into what still hangs', /as high as what hangs/, (b) => void b.drop([{ stands: [block(b, 20, 21, 25, 26, { height: 8 })] }, { falls: [box(b, 18, 27, 24, 28)] }])],
    ['one with only a part under what falls later', /only a part/, (b) => void b.drop([{ stands: [block(b, 16, 19, 25, 26)] }, { falls: [box(b, 18, 27, 24, 28)] }])],
    ['one that no stage lets stand', /no stage/, (b) => (ship()(b), void block(b, 14, 14, 30, 30))],
    ['a wreck that nothing breaks', /no stage breaks/, (b) => void b.drop([{ falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 18, 27, 24, 28, { wreck: true })] }])],
    ['a slab that falls twice', /falls twice/, (b) => {
      const slab = box(b, 18, 27, 24, 28);
      b.drop([{ falls: [slab] }, { falls: [slab] }]);
    }],
    ['a table without a slab', /no slab that falls/, (b) => void b.drop([{ stands: [block(b, 20, 21, 25, 26)] }])],
    ['points for a slab that has a table', /drop table says/, (b) => void b.drop([{ falls: [b.slab(18, 27, 24, 28, { kind: Block.Metal, points: 2 })] }])],
    ['two slabs that have a model', /more than one slab that has a model/, (b) => (
      void b.drop([{ falls: [18, 24].map((x) => b.slab(x, x + 3, 24, 28, { kind: Block.Metal, model: 'hangingShip' })) }])
    )],
    ['more points than a building may have', /10 points/, (b) => void b.drop([{ points: 9 }, { falls: [box(b, 18, 27, 24, 28)] }])],
    ['a harm with nothing that falls', /nothing that falls/, (b) => void b.drop([{ harm: 5 }, { falls: [box(b, 18, 27, 24, 28)] }])],
    ['a tank off open ground', /off open ground/, ship({ tanks: [cellOf(31, 19)] })],
    ['a tank in what stands there', /into a dormant/, ship({ tanks: [CRATES[0][0]] })],
    ['a tank at a start', /near a start/, ship({ tanks: [cellOf(11, 20)] })],
    ['two tanks on one cell', /onto another one/, ship({ tanks: [DROPPED[0], DROPPED[0]] })],
    ['a slab in two tables', /in two drop tables/, (b) => {
      const slab = box(b, 18, 27, 24, 28);
      b.drop([{ falls: [slab] }]);
      b.drop([{ falls: [box(b, 30, 33, 24, 28), slab] }]);
    }],
    ['tanks of two tables on one cell', /of another drop table/, (b) => (ship()(b), void b.drop([{ falls: [box(b, 30, 33, 24, 28)], tanks: [DROPPED[0]] }]))],
    ['a tank in what another table lets stand', /dormant building of another drop table/, (b) => (ship({ tanks: [] })(b), void b.drop([{ falls: [box(b, 30, 33, 24, 28)], tanks: [CRATES[0][0]] }]))],
    ['a tank on shallow water', /onto water|off open ground/, ship({ tanks: [cellOf(40, 30)] })],
    ['a tank on deep water', /onto water or a bridge/, (b) => (b.deepWater(30, 33, 30, 33), ship({ tanks: [cellOf(31, 31)] })(b))],
    ['a tank on a bridge', /onto water or a bridge/, (b) => (b.deepWater(30, 33, 30, 33), b.span(30, 33, 31, 32, { kind: Block.Wood }), ship({ tanks: [cellOf(31, 31)] })(b))],
    ['a stage that lets something stand once nothing is left to strike', /nothing left that a shot could strike/, (b) => (
      void b.drop([{ falls: [box(b, 18, 27, 24, 28)] }, { stands: [block(b, 20, 21, 25, 26)] }])
    )],
    ['tanks with a stage for which only a wreck is left', /only a wreck is left/, ship({}, {}, { tanks: [cellOf(22, 26)] })],
    ['a dormant building cleared away before it stands', /no stage before has let stand/, (b) => (
      void b.drop([{ harm: 5, clears: [0], stands: [block(b, 20, 21, 25, 26)] }, { falls: [box(b, 18, 27, 24, 28)] }])
    )],
    ['one that is crushed before it is cleared away', /gone before it is cleared/, (b) => {
      const one = block(b, 20, 21, 25, 26);
      b.drop([{ stands: [one] }, { falls: [box(b, 18, 27, 24, 28)], stands: [block(b, 18, 27, 24, 28, { wreck: true })] }, { clears: [one] }]);
    }],
  ])('with %s', (_, why, more) => {
    expect(generated(more)).toThrow(why);
  });

  it('not with a dormant building beside what nobody gets onto, nor beside one that is gone before it rises', () => {
    expect(generated((b) => {
      b.fill(22, 23, 25, 26, 5, Block.Brick);
      b.drop([{ falls: [box(b, 18, 21, 24, 28)], stands: [block(b, 20, 21, 25, 26, { height: 7 })] }]); // what that building leaves is two blocks lower
    })).not.toThrow();
    expect(generated((b) => {
      const [low, high] = [block(b, 19, 20, 25, 26, { height: 5 }), block(b, 21, 22, 25, 26)];
      b.drop([{ stands: [low] }, { clears: [low], stands: [high] }, { falls: [box(b, 18, 27, 24, 28)] }]);
    })).not.toThrow();
  });

  it('with a tank that falls onto one of its own', () => {
    expect(generated(ship(), [DROPPED[0]])).toThrow(/onto another one/);
  });

  it('with more tanks than can be drawn, when some of them come down', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => cellOf(30 + (i % 20), 2 + Math.floor(i / 20)));
    expect(generated(ship(), many(254))).not.toThrow();
    expect(generated(ship(), many(255))).toThrow(/257 fuel tanks/);
  });

  it('whose stage leaves only a step down of two blocks, from whichever start: no way that is found leads over one', () => {
    // One half is two blocks higher, with one ramp between them.
    const ledge = (z1: number, isWestHigh: boolean) => (b: Builder) => {
      if (isWestHigh) b.land(0, 27, 0, MAP_D - 1, 5, Block.Wood);
      else b.land(29, MAP_W - 1, 0, MAP_D - 1, 5, Block.Wood);
      b.land(28, 28, 14, 30, 4, Block.Wood);
      b.drop([{ falls: [b.slab(33, 36, 34, 37, { kind: Block.Metal, bottom: 9 })], stands: [block(b, 28, 28, 14, z1, { height: 9 })] }]);
    };
    const made = (z1: number, isWestHigh: boolean) => () => {
      const starts: Starts = { first: { x: 6.5, z: 20.5, height: isWestHigh ? 5 : 3 }, second: { x: 57.5, z: 20.5, height: isWestHigh ? 3 : 5 } };
      vi.spyOn(MAPS[RANGE], 'make').mockImplementation(() => {
        const b = new BuilderOf(Block.Wood);
        ledge(z1, isWestHigh)(b);
        b.starts = starts;
        b.fuel = [];
        return b;
      });
      try {
        return generateMap(RANGE, mulberry32(1));
      } finally {
        vi.restoreAllMocks();
      }
    };
    for (const isWestHigh of [true, false]) {
      expect(made(20, isWestHigh), `${isWestHigh}`).not.toThrow();
      expect(made(30, isWestHigh), `${isWestHigh}`).toThrow(/cut the starts off/);
    }
    // Between two cells on which it fits every way leads back.
    const roll = mulberry32(4);
    let [there, none] = [0, 0];
    for (let i = 0; i < 300; i++) {
      const height = new Uint8Array(MAP_W * MAP_D).fill(3);
      for (let n = 0; n < 40; n++) {
        const [x0, z0, w, d, h] = [roll() * MAP_W, roll() * MAP_D, 2 + roll() * 14, 2 + roll() * 14, 3 + roll() * 4].map(Math.floor);
        for (let z = z0; z < Math.min(MAP_D, z0 + d); z++) for (let x = x0; x < Math.min(MAP_W, x0 + w); x++) height[cellOf(x, z)] = h;
      }
      const terrain = { height, kind: new Uint8Array(height.length).fill(Block.Wood), crater: new Uint8Array(height.length) } as Terrain;
      const fits = standing(terrain, VEHICLES.trebuchet.radius);
      const [a, b] = [0, 1].map(() => cellOf(2 + Math.floor(roll() * 60), 2 + Math.floor(roll() * 36)));
      if (![a, b].every((cell) => fits(cell % MAP_W, Math.floor(cell / MAP_W)))) continue;
      const isThere = pathExists(terrain, a, b, VEHICLES.trebuchet.radius);
      expect(pathExists(terrain, b, a, VEHICLES.trebuchet.radius), `${i}`).toBe(isThere);
      if (isThere) there++;
      else none++;
    }
    expect(Math.min(there, none)).toBeGreaterThan(10);
  });

  /** Something that hangs with room for any vehicle under it, and walls that come to stand all around that, up to the slab: each in a stage. */
  const pen = (stages: readonly (readonly number[])[], [x1, z1] = [27, 34]) => (b: Builder) => {
    const slab = box(b, 16, 27, 23, 34, 9);
    const walls = [[16, 17, 23, z1], [x1 - 1, x1, 23, z1], [18, x1 - 2, 23, 24], [18, x1 - 2, z1 - 1, z1]];
    b.drop([...stages.map((of) => ({ stands: of.map((wall) => block(b, walls[wall][0], walls[wall][1], walls[wall][2], walls[wall][3], { height: wall < 2 ? 9 : 7 })) })), { falls: [slab] }]); // two blocks apart where they meet, and the lower ones two over the rubble of the others: nobody gets onto any
  };
  it('whose stage shuts in who is under it, though the starts stay connected, unless its hull would keep that open', () => {
    expect(generated(pen([[0, 1, 2, 3]]))).toThrow(/whose stages can shut in who is on cell/);
    expect(generated(pen([[0, 1], [], [2, 3]]))).toThrow(/shut in/); // the last of the walls, two stages later
    for (const open of [0, 1, 2, 3]) expect(generated(pen([[0, 1, 2, 3].filter((wall) => wall !== open)])), `${open}`).not.toThrow();
    // Four blocks of room are enough for the widest one, on the edge between two cells, to be over none of the walls.
    expect(generated(pen([[0, 1, 2, 3]], [23, 34]))).toThrow(/shut in/);
  });

  /** After the first stage, with a vehicle in the middle of that pen: how high its walls are and what fills it, if anything does. */
  const penned = (more: (b: Builder) => void, computerVehicle: VehicleId, computer: { x: number; z: number }, top = 10) => {
    const duel = field(more, { computerVehicle });
    put(duel.state.player, FAR, duel.state.terrain);
    put(duel.state.computer, computer, duel.state.terrain);
    throwOnto(duel, 'player', [{ x: 25, y: top + 0.6, z: 29 }]);
    vi.restoreAllMocks();
    return heights(duel.state, Array.from({ length: 12 * 12 }, (_, i) => cellOf(16 + (i % 12), 23 + Math.floor(i / 12))));
  };
  it('but not one that whoever is in it keeps flat, all of it: in two blocks of room, or over what fills it', () => {
    const narrow = pen([[0, 1, 2, 3]], [21, 34]);
    expect(generated(narrow)).not.toThrow();
    for (const id of ['trebuchet', 'mortar'] as const) for (const z of [26, 29, 31.5]) expect(penned(narrow, id, { x: 19, z }), `${id} ${z}`).toEqual([3]);
    const filled = (stages: 1 | 2) => (b: Builder) => {
      const slab = b.slab(16, 27, 23, 34, { kind: Block.Metal, bottom: 11, top: 13 });
      const walls = [[16, 17, 23, 34, 9], [26, 27, 23, 34, 9], [18, 25, 23, 24, 11], [18, 25, 33, 34, 11]].map(([x0, x1, z0, z1, height]) => block(b, x0, x1, z0, z1, { height }));
      const inside = block(b, 18, 25, 25, 32, { height: 7 });
      b.drop([...(stages === 1 ? [{ stands: [...walls, inside] }] : [{ stands: [inside] }, { stands: walls }]), { falls: [slab] }]);
    };
    expect(generated(filled(1))).not.toThrow();
    for (const id of ['trebuchet', 'mortar'] as const) expect(penned(filled(1), id, { x: 22, z: 29 }, 13), id).toEqual([3]);
    expect(penned(filled(1), 'mortar', { x: 8.5, z: 8.5 }, 13)).toEqual([9, 11, 7]);
    // With the inside a stage before the walls it is flat for good under who has been there, and the walls rise around that.
    expect(generated(filled(2))).toThrow(/shut in/);
  });

  it('whose stage shuts in only those that are narrower than the widest', () => {
    const alley = (more: (b: Builder) => void) => (b: Builder) => { // three blocks wide, between two buildings and with one at its end
      for (const [x0, x1, z0, z1] of [[14, 15, 24, 33], [19, 20, 24, 33], [16, 18, 32, 33]]) b.fill(x0, x1, z0, z1, 9, Block.Brick);
      more(b);
    };
    expect(generated(alley(() => {}))).not.toThrow();
    const shut = (b: Builder) => b.drop([{ stands: [block(b, 16, 18, 22, 23)] }, { falls: [box(b, 22, 25, 22, 25)] }]);
    expect(generated(alley(shut))).toThrow(/shut in/);
    expect(generated((b) => shut(b))).not.toThrow();
  });

  it('two of which shut it in together', () => {
    const both = (walls: number) => (b: Builder) => {
      const slabs = [box(b, 16, 27, 23, 28, 9), box(b, 16, 27, 29, 34, 9)];
      const north = [block(b, 16, 17, 23, 28, { height: 9 }), block(b, 26, 27, 23, 28, { height: 9 }), block(b, 18, 25, 23, 24, { height: 7 })];
      const south = [[16, 17, 29, 34, 7], [26, 27, 29, 34, 7], [18, 25, 33, 34, 9]].slice(0, walls).map(([x0, x1, z0, z1, height]) => block(b, x0, x1, z0, z1, { height }));
      b.drop([{ stands: north }, { falls: [slabs[0]] }]);
      b.drop([{ stands: south }, { falls: [slabs[1]] }]);
    };
    expect(generated(both(3))).toThrow(/shut in/);
    expect(generated(both(2))).not.toThrow();
  });

  it('as is told by a look at every stage, with the cover that comes to stand on the map meanwhile', () => {
    range([], undefined, [], [], Block.Wood, (b) => {
      ship()(b);
      b.fill(34, 35, 10, 31, 9, Block.Brick); // two ways around a wall, over one of which something hangs
      b.drop([{ falls: [box(b, 34, 35, 0, 9)], stands: [block(b, 34, 35, 0, 9)] }]);
    });
    const { terrain, ground, buildings } = generateMap(RANGE, mulberry32(1));
    const harmOf = waysThrough({ terrain, ground }, buildings);
    const radii = [WIDEST, Math.min(...Object.values(VEHICLES).map(({ radius }) => radius))]; // between those two none has other ways than one of them
    const [start, goal] = [cellOf(8, 20), cellOf(55, 20)];
    const [first, second] = buildings.flatMap((one, i) => (one.drop ? [i] : []));
    const beside = (cell: number) => [cell - 1, cell + 1, cell - MAP_W, cell + MAP_W].filter((next) => Math.abs((next % MAP_W) - (cell % MAP_W)) < 2);
    const cornersOf = (x: number, z: number, size: number) => [[x, z], [x + size, z], [x, z + size], [x + size, z + size]];
    const off = ([x, z]: number[], cell: number) => distanceToCell(x, z, cell % MAP_W, Math.floor(cell / MAP_W));
    const isCovered = (cell: number, by: readonly number[]) => [0, 0.5].every((dx) => [0, 0.5].every((dz) => (
      by.some((one) => cornersOf((cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz, 0.5).every((corner) => off(corner, one) < WIDEST))
    )));
    const placesOf = (cell: number) => [0, 0.5, 1].flatMap((dx) => [0, 0.5, 1].map((dz) => [(cell % MAP_W) + dx, Math.floor(cell / MAP_W) + dz]));
    type Way = { stages: number[]; up: string[]; been: Set<number>[] };
    /** The same, one way after the other: what stands after each stage when that has risen and when it has been kept down, for each radius. */
    const isKept = () => {
      let now: Way[] = [{ stages: [0, 0], up: [], been: radii.map(() => new Set<number>()) }];
      for (let sum = 0; sum <= 4; sum++) {
        const next = new Map<string, Way>();
        for (const { stages, up, been } of now) {
          const list = buildings.map((building, i) => ({ ...building, stage: i === first ? stages[0] : i === second ? stages[1] : building.stage }));
          const risen = (table: number, stage: number) => list.filter(({ rises }, i) => rises?.from === stage && (rises.by ?? i) === [first, second][table]);
          const walls = up.flatMap((of) => risen(Number(of[0]), Number(of[2]))).filter((building) => isUp(list, building)).flatMap(({ cells }) => cells);
          const height = terrain.height.slice();
          for (const cell of walls) height[cell] = 255;
          const there = radii.map((radius) => {
            const fits = standing({ ...terrain, height, roof: undefined }, radius);
            const reached = new Set([start]);
            for (const cell of reached) {
              for (const to of beside(cell)) if (height[to] - height[cell] < 2 && fits(to % MAP_W, Math.floor(to / MAP_W))) reached.add(to);
            }
            return { reached, fits };
          });
          if (!there[0].reached.has(goal)) return false;
          // Who had been somewhere by then gets out from there: over the middles of the cells, or over a place on the half blocks that is clear.
          for (const [i, { reached, fits }] of there.entries()) {
            const isOut = new Set(reached);
            const left = new Set([...been[i]].filter((cell) => !reached.has(cell)));
            const isFit = (cell: number) => fits(cell % MAP_W, Math.floor(cell / MAP_W));
            const near = (cell: number) => walls.filter((wall) => Math.abs((wall % MAP_W) - (cell % MAP_W)) < 4 && Math.abs(wall - cell) < 4 * MAP_W);
            const clear = new Map([...left].map((cell) => {
              const by = near(cell);
              return [cell, placesOf(cell).filter((place) => by.every((wall) => off(place, wall) >= WIDEST)).map(String)];
            }));
            for (let grown = true; grown;) {
              grown = false;
              for (const cell of left) {
                const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => cell + dx + dz * MAP_W)).filter((to) => to !== cell && isOut.has(to));
                if (!around.some((to) => (beside(cell).includes(to) && isFit(cell) && isFit(to)) || placesOf(to).some((place) => clear.get(cell)!.includes(String(place))))) continue;
                isOut.add(cell), left.delete(cell), grown = true;
              }
            }
            if (left.size > 0) return false;
          }
          for (const table of [0, 1]) {
            if (stages[table] === [3, 1][table]) continue;
            const then = stages.map((stage, i) => stage + Number(i === table));
            const rising = risen(table, then[table]).flatMap(({ cells }) => cells);
            for (const has of rising.length > 0 ? [true, false] : [false]) {
              const later = buildings.map((building, i) => ({ ...building, stage: i === first ? then[0] : i === second ? then[1] : building.stage }));
              const ups = (has ? [...up, `${table} ${then[table]}`] : up)
                .filter((of) => later.some((building, i) => building.rises?.from === Number(of[2]) && (building.rises.by ?? i) === [first, second][Number(of[0])] && isUp(later, building)));
              const key = `${then} ${ups}`;
              const known = next.get(key) ?? { stages: then, up: ups, been: radii.map(() => new Set<number>()) };
              next.set(key, known);
              for (const [i, { reached }] of there.entries()) for (const cell of [...been[i], ...reached]) if (!has || !isCovered(cell, rising)) known.been[i].add(cell);
            }
          }
        }
        now = [...next.values()];
      }
      return true;
    };
    delete terrain.roof; // no hull is too high for what hangs here
    const roll = mulberry32(8);
    const seen = [0, 0];
    for (let i = 0; i < 60; i++) {
      const [x, z, w, d] = [14 + Math.floor(roll() * 30), Math.floor(roll() * 34), 1 + Math.floor(roll() * 2), 2 + Math.floor(roll() * 7)];
      const cells = Array.from({ length: w * d }, (_, k) => cellOf(x + (k % w), Math.min(MAP_D - 1, z + Math.floor(k / w)))).filter((cell) => terrain.height[cell] === 3);
      for (const cell of cells) terrain.height[cell] = 9;
      const isOpen = harmOf() === null;
      expect(isOpen, `${i}`).toBe(isKept());
      seen[Number(isOpen)]++;
      if (!isOpen || i % 3) for (const cell of cells) terrain.height[cell] = 3; // most of those that fit go again too
    }
    expect(Math.min(...seen), `${seen}`).toBeGreaterThan(5);
  }, 300_000);

  it('and at once with numbers that make no sense', () => {
    const wrong = (more: (b: Builder) => void) => expect(generated(more));
    wrong((b) => b.drop([])).toThrow(/has to have a stage/);
    for (const points of [0, 1.5, 10]) wrong(ship({ points })).toThrow(/cannot take/);
    for (const of of [-1, NaN, Infinity]) wrong(ship({ harm: of })).toThrow(/cannot do/);
    wrong((b) => void block(b, 70, 71, 0, 1)).toThrow(/on the map/);
    for (const kind of [Block.Water, Block.Leaf, Block.Scorched, Block.Grass]) wrong((b) => void block(b, 20, 21, 25, 26, { kind })).toThrow(/that is built/);
  });

  it('scatters no cover and no tank onto what is kept for later, nor so that a stage shuts the way that is left', () => {
    for (let seed = 1; seed <= 40; seed++) {
      range([], undefined, [], [], Block.Grass, (b) => {
        b.fuel = undefined;
        ship({ tanks: [cellOf(24, 21), cellOf(28, 30)] })(b);
      });
      const { cover, fuel, buildings } = generateMap(RANGE, mulberry32(seed));
      const held = [...ROOF_CELLS, cellOf(24, 21), cellOf(28, 30)];
      expect([...cover.flatMap(({ cells }) => cells), ...fuel].filter((cell) => held.includes(cell)), `${seed}`).toEqual([]);
      expect(buildings.filter(({ drop }) => drop).length).toBe(1);
      expect(buildings.filter(({ rises }) => rises && rises.by !== null).map(({ rises }) => buildings[rises!.by!].drop !== undefined)).toEqual([true, true, true, true]);
      vi.restoreAllMocks();
    }
  });
});

it('is saved, hashed and loaded at every stage as it is, and nothing of it is sent but its points', () => {
  const duels = [0, 1, 2, 3].map((shells) => {
    const duel = dropped(shells);
    const save = structuredClone(duel.save());
    vi.restoreAllMocks();
    return { duel, save, hash: duel.hash() };
  });
  expect(new Set(duels.map(({ hash }) => hash)).size).toBe(4);
  const other = field();
  for (const i of [2, 0, 3, 1, 3, 2, 1, 0]) {
    const { duel, save, hash } = duels[i];
    other.load(structuredClone(save));
    expect([other.hash(), other.save(), other.state.terrain.roof], `${i}`).toEqual([hash, save, duel.state.terrain.roof]);
  }
  const plain = field(roof());
  expect(Object.keys(duels[1].save).sort()).toEqual(Object.keys(plain.save()).sort());
  expect(Object.keys(duels[1].save.state).sort()).toEqual(Object.keys(plain.save().state).sort());
  other.load(structuredClone(duels[1].save));
  const [there, here] = [other, duels[1].duel].map((duel) => stagesOf(throwOnto(duel, 'computer', [TOP])));
  expect([other.hash(), there]).toEqual([duels[1].duel.hash(), here]);
  expect(here).toEqual([2]);
});

describe('what the computer makes of it', () => {
  const SMART = ['hard', 'hell'] as const;
  type Inside = { isThreatened(v: VehicleState): boolean; isUnderWeakRoof(v: VehicleState): boolean };
  const newTactician = (difficulty: (typeof SMART)[number], state: MatchState, seed = 1) => (
    new Tactician(difficulty, state, mulberry32(seed), new Uint8Array(MAP_W * MAP_D).fill(3))
  );
  function thinks(difficulty: (typeof SMART)[number], more = ship(), config: Partial<MatchConfig> = {}) {
    range([], undefined, [], [], Block.Wood, more);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty, ...config });
    return { sim, state: sim.state, tactician: newTactician(difficulty, sim.state) };
  }

  it('hell alone knows for each place which stage would harm it, and whether the player can bring that on next', () => {
    const difficulty = 'hell';
    const { state, tactician } = thinks(difficulty, ship(), { playerShell: 'lance' });
    put(state.player, FAR, state.terrain);
    state.shellChangesLeft = 0;
    const weak = (place: { x: number; z: number }) => {
      put(state.computer, place, state.terrain);
      return (tactician as unknown as Inside).isThreatened(state.computer);
    };
    const all = () => [weak(UNDER_CARGO[0]), weak(UNDER), weak(OPEN)];
    expect(all()).toEqual([false, false, false]); // it takes nothing off a ship
    state.playerShell = 'shell';
    expect(all()).toEqual([true, false, false]); // the first stage is one point away, the second one two
    state.playerShell = 'lance';
    state.salvos = [{ barrage: 'guns', cells: [cellOf(23, 26)], lands: 3, hidden: false }];
    expect(all()).toEqual([true, false, false]); // for that one takes a point by itself
    state.salvos = [];
    state.shellChangesLeft = 1; // for the 1910
    expect(all()).toEqual([true, true, false]);
    state.player.id = 'mangonel'; // whose 1910 takes two
    expect(all()).toEqual([true, true, false]);
    expect(thinks(difficulty, ship({ points: 4 })).state.terrain.roof!.falls.map(({ left }) => left)).toEqual([4, 5, 6]);
    // Hard knows a plain roof, and nothing of what comes down in stages.
    for (const [more, wanted] of [[ship({ points: 1 }), false], [sign('kill'), false], [roof({ points: 1 }), true]] as const) {
      vi.restoreAllMocks();
      const hard = thinks('hard', more);
      put(hard.state.player, FAR, hard.state.terrain);
      put(hard.state.computer, more === undefined ? OPEN : { x: 22.6, z: 26.5 }, hard.state.terrain);
      const { isThreatened, isUnderWeakRoof } = hard.tactician as unknown as Inside;
      expect([isThreatened.call(hard.tactician, hard.state.computer), isUnderWeakRoof.call(hard.tactician, hard.state.computer)]).toEqual([wanted, wanted]);
    }
  });

  it('hell fears where any shot does what the player can still fire, and nothing when that is a beam that cools down', () => {
    const weak = (playerShell: ShellId, cooling = 0, more = sign('kill'), left = 0) => {
      const { state, tactician } = thinks('hell', more, { playerShell });
      put(state.player, FAR, state.terrain);
      put(state.computer, { x: 22.6, z: 26.5 }, state.terrain);
      state.shellChangesLeft = left;
      state.beamCooldown.player = cooling;
      vi.restoreAllMocks();
      return (tactician as unknown as Inside).isThreatened(state.computer);
    };
    expect((['lance', 'sword', 'beam', 'shell'] as const).map((shell) => weak(shell))).toEqual([true, true, true, true]);
    expect([weak('beam', 1), weak('beam', 1, sign('kill'), 1)]).toEqual([false, true]);
    expect([weak('lance', 0, roof({ points: 1 })), weak('lance', 0, roof({ points: 2 }))]).toEqual([true, false]); // a plain roof is as it was
  });

  const endOf = (state: MatchState, plan: { x: number; z: number; distance: number } | null) => {
    const v = { ...state.computer };
    if (plan) for (let left = plan.distance; left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  };

  it('hell leaves it and does not stop under it', () => {
    const difficulty = 'hell';
    for (const place of [UNDER, ...UNDER_CARGO, { x: 16.2, z: 26.5 }, { x: 23, z: 30.4 }]) {
      const { state, tactician } = thinks(difficulty);
      put(state.player, FAR, state.terrain);
      put(state.computer, place, state.terrain);
      const plan = tactician.planDrive();
      if (ROOF_CELLS.includes(under(place))) expect(plan).not.toBe(null);
      expect(ROOF_CELLS.includes(under(endOf(state, plan))), JSON.stringify(place)).toBe(false);
      vi.restoreAllMocks();
    }
  });

  /** Both far from the ship but the player, which is where it is told; what hell throws, and what comes of it when the player stays. */
  function thrown(difficulty: (typeof SMART)[number], player: { x: number; z: number }, computer: { x: number; z: number }, config: Partial<MatchConfig> = {}, points = 0) {
    range([], undefined, [], [], Block.Wood, ship());
    const sim = createMatch({ seed: 3, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty, ...config }, mulberry32(3));
    const { state } = sim;
    vi.spyOn(Tactician.prototype, 'planDrive').mockReturnValue(null);
    vi.spyOn(Tactician.prototype, 'retreat').mockReturnValue(null);
    put(state.player, player, state.terrain);
    put(state.computer, computer, state.terrain);
    for (let i = 0; i < points; i++) state.terrain.roof = { ...state.terrain.roof!, falls: state.terrain.roof!.falls.slice(1) };
    sim.endMove();
    sim.setAim(Math.PI, 0.7);
    sim.fire();
    runUntil(sim, () => state.turn === 'computer');
    const events = runUntil(sim, () => state.phase === 'over' || (state.turn === 'player' && state.phase === 'move'));
    vi.restoreAllMocks();
    return { state, events, shell: state.computerShell };
  }

  it('hell drops the whole ship on a player under it with a 1910, and hard does not think of it', () => {
    for (const spot of [UNDER, UNDER_CARGO[0]]) {
      const hell = thrown('hell', spot, { x: 44.5, z: 26.5 });
      expect([hell.shell, stagesOf(hell.events), hell.state.winner]).toEqual(['bomb1910', [1, 2, 3], 'computer']);
      expect(harm(hell.events).at(-1)!.slice(0, 2)).toEqual(['player', 'crushed']);
    }
    const spy = vi.spyOn(Tactician.prototype as unknown as { aimAtDrop(direct: number): unknown }, 'aimAtDrop');
    thrown('hard', UNDER, { x: 44.5, z: 26.5 });
    expect(spy).not.toHaveBeenCalled();
  });

  it('hell lets the cargo fall for more than its best shot does, and shoots at the player for less', () => {
    const chosen = (more: (b: Builder) => void, player: { x: number; z: number }, config: Partial<MatchConfig> = {}) => {
      const { state, tactician } = thinks('hell', more, { computerVehicle: 'mangonel', ...config });
      put(state.player, player, state.terrain);
      put(state.computer, { x: 44.5, z: 26.5 }, state.terrain);
      state.beamCooldown.computer = 1;
      const shell = tactician.chooseShell();
      const { onArc } = tactician as unknown as { onArc: { shell?: ShellId } | null };
      vi.restoreAllMocks();
      return [shell, onArc?.shell !== undefined];
    };
    const high = (stage: number | 'kill', points = 5) => ship({ harm: stage }, { points });
    expect(chosen(high(9000), UNDER_CARGO[1])).toEqual(['shell', true]);
    expect(chosen(high(50), UNDER_CARGO[1])[1]).toBe(false);
    expect(chosen(high(9000), OPEN)[1]).toBe(false); // it is not under it
    expect(chosen(high(9000), UNDER)[1]).toBe(false); // nor under what the first stage lets fall
  });

  it('hell never lets anything fall on itself, not for the player either: neither as it aims nor by the error of that', () => {
    const difficulty = 'hell';
    let [shots, over] = [0, 0];
    const roll = mulberry32(5);
    for (let seed = 1; seed <= 120; seed++) {
      const more = seed % 2 ? ship() : sign('kill');
      const duel = field(more, { seed, computerVehicle: seed % 3 ? 'howitzer' : 'mangonel' });
      const { state } = duel;
      put(state.player, FAR, state.terrain);
      throwOnto(duel, 'player', []);
      stepWhile(() => state.turn !== 'computer' || state.phase !== 'move', () => void duel.step(1 / 60, STILL));
      const spot = () => (seed % 2 ? { x: 18.5 + roll() * 8.9, z: 24.5 + roll() * 3.9 } : { x: 20.2 + roll() * 4.6, z: 26.2 + roll() * 0.6 });
      const isOut = seed % 5 === 0; // in the open, with only the player under it
      put(state.computer, isOut ? { x: 34.5, z: 26.5 } : spot(), state.terrain);
      put(state.player, isOut || seed % 4 < 2 ? spot() : { x: 30 + roll() * 20, z: 10 + roll() * 6 }, state.terrain);
      vi.restoreAllMocks();
      if (Math.hypot(state.player.x - state.computer.x, state.player.z - state.computer.z) < 3.5) continue;
      state.beamCooldown.computer = seed % 7 ? 1 : 0;
      const tactician = newTactician(difficulty, state, seed);
      const shell = tactician.chooseShell();
      const { yaw, pitch } = tactician.aim(shell);
      state.computerShell = shell;
      duel.endMove('computer');
      duel.setAim('computer', yaw, pitch);
      expect(duel.fire('computer'), `${seed}`).toBe(true);
      const events: SimEvent[] = [];
      stepWhile(() => state.phase === 'flight', () => events.push(...duel.step(1 / 60, STILL)));
      expect(harm(events).filter(([side, cause]) => side === 'computer' && (cause === 'fell' || cause === 'crushed')), `${seed} ${shell}`).toEqual([]);
      shots++;
      over += Number(stagesOf(events).length > 0);
    }
    expect(shots).toBeGreaterThan(60);
    expect(over).toBeGreaterThan(5);
  });

  it('hell never brings down on itself what any shot does, whatever it has left to fire: it fires at nothing then, or passes', () => {
    const more = (b: Builder) => { // low, and so long that both arcs strike it, with a wall from which a 1910 rolls back
      b.fill(29, 29, 22, 33, 9, Block.Brick);
      b.drop([{ any: true, harm: 'kill', falls: [b.slab(16, 28, 24, 28, { kind: Block.Metal, bottom: 6, top: 9 })] }]);
    };
    let [shots, past, fell] = [0, 0, 0];
    for (const computerVehicle of ['howitzer', 'mangonel', 'mortar'] as const) {
      for (let i = 0; i < 24; i++) {
        const { state } = thinks('hell', more, { computerVehicle });
        put(state.player, { x: 55 + (i % 7), z: 25 + (i % 4) }, state.terrain);
        put(state.computer, { x: 17.6 + (i % 6) * 0.4, z: 26 + (i % 3) * 0.5 }, state.terrain);
        state.beamCooldown.computer = i % 2;
        const tactician = newTactician('hell', state, i + 1);
        const away = vi.spyOn(tactician as unknown as { aimAway(shell: ShellId): unknown }, 'aimAway');
        const shell = tactician.chooseShell();
        const aim = tactician.aim(shell);
        expect(tactician.mayFire(shell, aim), `${computerVehicle} ${i}`).toBe(true); // there is always somewhere to fire at here
        past += away.mock.calls.length;
        const events = shotAt(state, shell, aim, more);
        expect(harm(events).filter(([side]) => side === 'computer'), `${computerVehicle} ${i} ${shell}`).toEqual([]);
        fell += Number(stagesOf(events).length > 0);
        shots++;
      }
    }
    expect([shots, past > 5, fell], `${past}`).toEqual([72, true, 0]);
  });

  it('and with no such place at all it passes its turn, and the match goes on', () => {
    vi.spyOn(Tactician.prototype, 'mayFire').mockReturnValue(false);
    const { sim, state } = thinks('hell');
    put(state.player, FAR, state.terrain);
    sim.endMove();
    sim.setAim(Math.PI, 0.7);
    sim.fire();
    const events = runUntil(sim, () => state.turnNumber > 1 && state.turn === 'player' && state.phase === 'move');
    expect([ofType(events, 'passed'), ofType(events, 'fired').map(({ side }) => side), state.computer.hp]).toEqual([[{ type: 'passed', side: 'computer' }], ['player'], state.computer.maxHp]);
  });

  type Aimed = { yaw: number; pitch: number };
  /** What comes of a shot of the computer at just these angles, in a match of its own that is as this one. */
  function shotAt(state: MatchState, shell: ShellId, { yaw, pitch }: Aimed, more: (b: Builder) => void): SimEvent[] {
    const { player, computer } = state;
    const duel = field(more, { playerVehicle: player.id, computerVehicle: computer.id });
    for (const side of ['player', 'computer'] as const) put(duel.state[side], FAR, duel.state.terrain);
    throwOnto(duel, 'player', []);
    stepWhile(() => duel.state.turn !== 'computer' || duel.state.phase !== 'move', () => void duel.step(1 / 60, STILL));
    put(duel.state.player, player, duel.state.terrain);
    put(duel.state.computer, computer, duel.state.terrain);
    duel.state.computerShell = shell;
    duel.endMove('computer');
    duel.setAim('computer', yaw, pitch);
    expect(duel.fire('computer')).toBe(true);
    const events: SimEvent[] = [];
    stepWhile(() => duel.state.phase === 'flight', () => events.push(...duel.step(1 / 60, STILL)));
    vi.restoreAllMocks();
    return events;
  }

  /** Two slabs of one table that hang apart: the first one falls and harms nobody, the second one kills. `wreck`: the first is left standing where it was. */
  const apart = (wreck = false) => (b: Builder) => {
    b.fill(12, 21, 21, 22, 9, Block.Brick); // from which a 1910 rolls back under the first one
    const [one, two] = [[16, 19], [26, 28]].map(([x0, x1]) => b.slab(x0, x1, 24, 28, { kind: Block.Metal, bottom: 7, top: 9 }));
    const left = wreck ? [b.dormant(16, 19, 24, 28, { kind: Block.Metal, height: 6, wreck: true })] : [];
    b.drop([{ falls: [one], harm: 0, stands: left }, { falls: [two], clears: left }]);
  };
  type Striking = { dropsOwnRoof(shell: ShellId, aim: Aimed): boolean; dropsOnPlayer(shell: ShellId, aim: Aimed): boolean };

  it('hell knows that a hit on one slab brings on the stages of the next one: over itself as over the player', () => {
    for (const [mine, theirs] of [[{ x: 27.4, z: 26.5 }, OPEN], [{ x: 17.5, z: 35.5 }, { x: 27, z: 26.5 }]] as const) {
      const isOwn = theirs === OPEN;
      const seen = [0, 0];
      for (let i = 0; i < 48; i++) {
        const { state, tactician } = thinks('hell', apart());
        put(state.player, theirs, state.terrain);
        put(state.computer, mine, state.terrain);
        vi.restoreAllMocks();
        const goal = { x: 6 + i * 0.5, y: 5, z: 23 };
        const aim = isOwn ? { yaw: -Math.PI / 2, pitch: 0.1 + i * 0.025 } // out from under it, or past or at either
          : { yaw: Math.atan2(goal.x - mine.x, goal.z - mine.z), pitch: solvePitch(state.computer, goal, false) };
        const inside = tactician as unknown as Striking;
        const told = isOwn ? inside.dropsOwnRoof('bomb1910', aim) : inside.dropsOnPlayer('bomb1910', aim);
        const events = shotAt(state, 'bomb1910', aim, apart());
        expect(told, `${isOwn} ${i}`).toBe(stagesOf(events).length === 2);
        const [hit] = ofType(events, 'impact'); // none when it has flown off the map
        const isFirstAlone = told && hit.pos.x < 22; // out of reach of the slab that kills
        seen[Number(told)] += told ? Number(isFirstAlone) : 1;
      }
      expect(Math.min(...seen), `${isOwn}`).toBeGreaterThan(1);
    }
  });

  it('and so does one on what is left of the first, where that stands', () => {
    const { state, tactician } = thinks('hell', apart(true), { computerVehicle: 'mangonel' });
    const duel = field(apart(true));
    for (const side of ['player', 'computer'] as const) put(duel.state[side], FAR, duel.state.terrain);
    throwOnto(duel, 'player', [{ x: 18, y: 9.6, z: 26.5 }]);
    throwOnto(duel, 'computer', []);
    expect(duel.state.terrain.roof!.falls.map(({ left, columns, on }) => [left, columns.length, on.length])).toEqual([[1, 20, 15]]);
    state.terrain = duel.state.terrain;
    const inside = tactician as unknown as Striking & { chooseShell(): ShellId; ownRoofFor(shell: ShellId): unknown };
    put(state.player, OPEN, state.terrain);
    put(state.computer, { x: 27.4, z: 26.5 }, state.terrain);
    const at = (x: number, y = 4.5) => ({ yaw: -Math.PI / 2, pitch: solvePitch(state.computer, { x, y, z: 26.5 }, false) });
    expect([inside.dropsOwnRoof('shell', at(19.9)), inside.dropsOwnRoof('shell', at(23.5, 3)), inside.dropsOwnRoof('lance', at(19.9))]).toEqual([true, false, false]);
    put(state.player, { x: 27, z: 26.5 }, state.terrain);
    put(state.computer, { x: 34.5, z: 30.5 }, state.terrain);
    const onto = { yaw: Math.atan2(18 - 34.5, 26.5 - 30.5), pitch: solvePitch(state.computer, { x: 18, y: 6, z: 26.5 }, true) };
    expect(inside.dropsOnPlayer('shell', onto)).toBe(true);
    // The match has it so.
    put(duel.state.computer, { x: 27.4, z: 26.5 }, duel.state.terrain);
    expect(harm(throwOnto(duel, 'player', [{ x: 18, y: 6.6, z: 26.5 }]))).toEqual([['computer', 'crushed', VEHICLES.howitzer.maxHp]]);
  });

  it('hell gets the stage that it has chosen, whatever the error of its aim does', () => {
    type Chosen = { onArc: { drops?: true } | null; error: Aimed };
    let kept = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const roll = mulberry32(seed);
      const { state } = thinks('hell', ship({ harm: 9000 }), { computerVehicle: seed % 2 ? 'howitzer' : 'mortar' });
      put(state.player, roll() < 0.5 ? UNDER_CARGO[1] : UNDER, state.terrain);
      put(state.computer, { x: 36 + roll() * 18, z: 12 + roll() * 22 }, state.terrain);
      state.beamCooldown.computer = 1;
      const tactician = newTactician('hell', state, seed);
      const inside = tactician as unknown as Chosen;
      const shell = tactician.chooseShell();
      const isMeant = inside.onArc?.drops;
      inside.error = { yaw: (roll() - 0.5) * 0.2, pitch: (roll() - 0.5) * 0.1 };
      const aim = tactician.aim(shell);
      vi.restoreAllMocks();
      if (!isMeant) continue;
      kept++;
      expect(stagesOf(shotAt(state, shell, aim, ship({ harm: 9000 }))).at(0), `${seed}`).toBe(1); // and not only by its own reckoning
    }
    expect(kept).toBeGreaterThan(40);
  });

  /** A shot of the player at the ship, with the computer of this level in this place; what each forecast that it asked for said of the end. */
  function foreseen(place: { x: number; z: number }, id: VehicleId, playerShell: ShellId, isStill: boolean, at: number | ((state: MatchState) => Aimed) = 23, more = ship()) {
    const asked: { held?: ReadonlySet<number>; shot: Forecast }[] = [];
    const { evasion } = Tactician.prototype;
    let dodged: unknown = null;
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, usual, forecast) {
      const telling = (held?: ReadonlySet<number>) => {
        const shot = forecast(held);
        asked.push({ held, shot });
        return shot;
      };
      if (isStill) return telling(), null;
      return (dodged = evasion.call(this, usual, telling)) as ReturnType<typeof evasion>;
    });
    range([], undefined, [], [], Block.Wood, more);
    const sim = createMatch({ playerVehicle: 'trebuchet', computerVehicle: id, playerShell, seed: 4, map: RANGE, difficulty: 'hell' }, mulberry32(4));
    const { state } = sim;
    put(state.player, { x: 50.5, z: 26.5 }, state.terrain);
    put(state.computer, place, state.terrain);
    sim.endMove();
    const { yaw, pitch } = typeof at === 'number' ? { yaw: -Math.PI / 2, pitch: solvePitch(state.player, { x: at, y: SHIP.top, z: 26.5 }, false) } : at(state);
    sim.setAim(yaw, pitch);
    sim.fire();
    const events: SimEvent[] = [];
    stepWhile(() => state.projectiles.length > 0, () => void events.push(...sim.step(1 / 60, IDLE)));
    vi.restoreAllMocks();
    return { asked, dodged, state, events };
  }
  const isSame = ({ height, kind }: Terrain, { state: { terrain } }: { state: MatchState }) => (
    height.every((h, cell) => h === terrain.height[cell] && kind[cell] === terrain.kind[cell])
  );

  it('foresees whether each of what comes to stand does so, by who is there then', () => {
    let kept = 0;
    for (const id of ['howitzer', 'abrams', 'runner'] as const) {
      for (const place of [FAR, UNDER, UNDER_CARGO[1], { x: 17.5, z: 25 }, { x: 28.6, z: 26.5 }, { x: 22.2, z: 25 }, { x: 24, z: 28 }]) {
        for (const playerShell of ['shell', 'bomb1910'] as const) {
          const one = foreseen(place, id, playerShell, true);
          expect(isSame(one.asked[0].shot.after, one), `${id} ${JSON.stringify(place)} ${playerShell}`).toBe(true);
          kept += Number(one.asked[0].shot.rises.some(({ held }) => held));
        }
      }
    }
    expect(kept).toBeGreaterThan(5);
  });

  it('foresees the same of a bike that the ship makes of a Kamikaze Tank as of that itself: what one keeps down the other one does', () => {
    /** A 1910 that rolls under the ship, past who is there. */
    const rolling = ({ player, computer, terrain }: MatchState): Aimed => {
      const yaw = Math.atan2(23 - player.x, 28.3 - player.z);
      const pitch = Array.from({ length: 300 }, (_, i) => i * 0.003 - 0.2).find((of) => {
        const from = launchPoint({ ...player, yaw, pitch: of }, computer, terrain);
        const end = predictBomb(from, scale(direction(yaw, of), MUZZLE_SPEED), computer, terrain).at(-1)!;
        return Math.hypot(end.x - 23, end.z - 28.3) < 1.5 && end.y < 5;
      })!;
      return { yaw, pitch };
    };
    const place = { x: 22.25, z: 24.8 }; // 1.25 from the first heap: as wide as the tank is, and not the bike
    const one = foreseen(place, 'runner', 'bomb1910', true, rolling);
    const { computer } = one.state;
    expect([computer.id, stagesOf(one.events), computer.x, Math.max(...heights(one.state, ROOF_CELLS))]).toEqual(['runnerBike', [1, 2, 3], place.x, 3]); // but for the crater
    const { shot } = one.asked[0];
    expect([isSame(shot.after, one), shot.rises.map(({ held }) => held)]).toEqual([true, [true, true, true]]);
    for (const { cells } of shot.rises) expect([computer, { ...computer, id: 'runner' as const }].map((v) => isHeldDown([v], { cells }))).toEqual([true, true]);
  });

  it('hell reckons a place to dodge to with what its hull then keeps down there', () => {
    let changed = 0;
    const middle = Array.from({ length: 2 }, (_, i) => cellOf(22 + i, 26)); // of what falls, so that who gets out is well away from it
    const more = (b: Builder) => {
      const slab = b.slab(18, 27, 24, 28, { kind: Block.Metal, bottom: 7, top: 11 });
      b.drop([{ falls: [slab], stands: [b.dormant(22, 23, 26, 26, { kind: Block.Metal, height: WRECK_TOP })] }]);
    };
    for (let seed = 1; seed <= 60; seed++) {
      const roll = mulberry32(seed);
      const one = foreseen({ x: 21.5 + roll() * 3, z: 25.6 + roll() * 1.8 }, roll() < 0.5 ? 'howitzer' : 'abrams', 'shell', false, 20 + roll() * 6, more);
      if (!one.dodged || stagesOf(one.events).length === 0) continue;
      expect([one.asked[0].shot.rises.map(({ held }) => held), heights(one.state, middle)], `${seed}`).toEqual([[true], [WRECK_TOP]]);
      expect(one.asked.some(({ shot }) => isSame(shot.after, one)), `${seed}`).toBe(true);
      expect(harm(one.events).filter(([, cause]) => cause === 'fell' || cause === 'crushed'), `${seed}`).toEqual([]);
      changed += Number(!isSame(one.asked[0].shot.after, one));
    }
    expect(changed).toBeGreaterThan(10);
  });

  it('foresees what the match then does: when each stage comes, what it does there, and where the shots come down', () => {
    const forecasts: Forecast[] = [];
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation((_usual, forecast) => {
      forecasts.push(forecast());
      return null;
    });
    let falls = 0;
    for (const more of [ship(), sign()]) {
      for (const playerShell of ['shell', 'boulder', 'lance', 'rooster', 'mjolnir', 'sword', 'bomb1910'] as const) {
        for (const playerVehicle of ['trebuchet', 'mangonel'] as const) {
          for (const y of [8.5, 9.5, 11]) {
            range([], undefined, [], [], Block.Wood, more);
            const sim = createMatch({ playerVehicle, computerVehicle: 'ballista', playerShell, seed: 4, map: RANGE, difficulty: 'hell' }, mulberry32(4));
            const { state } = sim;
            put(state.player, { x: 34.5, z: 26.5 }, state.terrain);
            put(state.computer, FAR, state.terrain);
            sim.endMove();
            sim.setAim(-Math.PI / 2, solvePitch(state.player, { x: 24.5, y, z: 26.5 }, false));
            sim.fire();
            const fell: { step: number; parts: readonly FallPart[]; harm?: number; staged: true }[] = [];
            const events: SimEvent[] = [];
            const { x, z, y: level } = state.computer;
            for (let step = 0; state.projectiles.length > 0; step++) {
              const now = sim.step(1 / 60, IDLE);
              events.push(...now);
              for (const { parts, harm: of } of ofType(now, 'dropStage')) if (of > 0) fell.push({ step, parts, ...(of < Infinity && { harm: of }), staged: true });
            }
            const say = `${playerVehicle} ${playerShell} ${y}`;
            const ahead = forecasts.at(-1)!;
            const own = ofType(events, 'impact').filter(({ shell }) => shell === playerShell);
            expect([ahead.falls.map(({ land: _, ...fall }) => fall), ahead.impacts.map(({ pos }) => pos)], say).toEqual([fell, own.map(({ pos }) => pos)]);
            expect([...ahead.after.height], say).toEqual([...state.terrain.height]);
            expect(ahead.after.roof!.falls, say).toEqual(state.terrain.roof!.falls);
            expect([state.computer.x, state.computer.y, state.computer.z]).toEqual([x, level, z]);
            falls += fell.length;
          }
        }
      }
    }
    expect(falls).toBeGreaterThan(20);
  });

  it('foresees the player as its own bombs have left it, one after the other, before the one that brings a stage on', () => {
    type Inside = { vehicles(): readonly VehicleState[]; dropStage(roofs: unknown): number[] };
    const inside = Projectiles.prototype as unknown as Inside;
    const { dropStage } = inside;
    const block = [26, 27, 28].map((x) => cellOf(x, 26));
    const [beside, onto] = [{ x: 24.8, y: 3.4, z: 26.5 }, { x: 17.5, y: 8.2, z: 26.5 }]; // it is hurt by the one, and in its crater; the other one reaches what hangs
    for (const [hp, spots, wanted] of [
      [1, [beside, onto], [0, 2, true]], [5000, [beside, onto], [4875, 2, false]], [1, [onto, beside], [1, 3, false]],
    ] as const) {
      const duel = field((b) => {
        const slab = b.slab(16, 18, 24, 28, { kind: Block.Metal, bottom: 7 });
        b.drop([{ falls: [slab], harm: 0, stands: [b.dormant(26, 28, 26, 26, { kind: Block.Metal, height: 6 })] }]);
      }, { playerVehicle: 'mangonel', playerShell: 'bomb1910' });
      const { state } = duel;
      put(state.player, { x: 26.5, z: 26.5 }, state.terrain);
      put(state.computer, FAR, state.terrain);
      state.player.hp = hp;
      const met: number[][] = [];
      vi.spyOn(inside, 'dropStage').mockImplementation(function (this: Inside, roofs) {
        const [v] = this.vehicles();
        met.push([v.hp, v.y]);
        return dropStage.call(this, roofs);
      });
      let ahead: Forecast | null = null;
      const { step } = Projectiles.prototype;
      vi.spyOn(Projectiles.prototype, 'step').mockImplementation(function (this: Projectiles, dt) {
        if (!ahead && state.projectiles.length > 0) (ahead = {} as Forecast, ahead = this.forecast(dt));
        step.call(this, dt);
      });
      throwOnto(duel, 'player', spots);
      expect(met, `${hp}`).toEqual([wanted.slice(0, 2), wanted.slice(0, 2)]);
      expect([block.every((cell) => state.terrain.height[cell] === 6), [...ahead!.after.height]], `${hp}`).toEqual([wanted[2], [...state.terrain.height]]);
      vi.restoreAllMocks();
    }
  });

  it('hell gets out from under the cargo, and from under the ship, before the shot in the air brings that down', () => {
    let out = 0;
    for (const [playerShell, place] of [['shell', UNDER_CARGO[1]], ['shell', { x: 25.5, z: 27.5 }], ['bomb1910', { x: 19.5, z: 27.5 }], ['bomb1910', { x: 26.5, z: 25.5 }]] as const) {
      const { sim, state } = thinks('hell', ship(), { playerShell, computerVehicle: 'abrams', playerVehicle: 'trebuchet' });
      put(state.computer, place, state.terrain);
      put(state.player, { x: 55.5, z: 26.5 }, state.terrain);
      sim.endMove();
      sim.setAim(-Math.PI / 2, solvePitch(state.player, { x: playerShell === 'shell' ? 23 : 26, y: SHIP.top, z: 26.5 }, playerShell === 'shell')); // so that a bomb does not roll off
      sim.fire();
      const events = runUntil(sim, () => state.phase !== 'flight' || state.projectiles.length === 0);
      expect(stagesOf(events).length, playerShell).toBeGreaterThan(0);
      expect(harm(events).filter(([, cause]) => cause === 'fell' || cause === 'crushed'), `${playerShell} ${place.x}`).toEqual([]);
      out++;
      vi.restoreAllMocks();
    }
    expect(out).toBe(4);
  });
});
