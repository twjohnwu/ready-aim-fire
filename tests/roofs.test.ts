// The roofs over the ground of a map: what is under one and what is on it, what a shot does to either, how one falls and whom
// that takes, and what the computer makes of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED } from '../src/contract';
import type { MatchConfig, MatchState, ShellId, Side, SimEvent, Terrain, Vec3, VehicleId, VehicleState } from '../src/contract';
import { createDuel, createSim, SHELLS, VEHICLES, type Duel } from '../src/sim';
import { direction, landingOf, launchPoint, scale, solvePitch, traceShot } from '../src/sim/ballistics';
import { BUILDING_POINTS, fallOnto, reachesSlab } from '../src/sim/collapse';
import { SHOCK_RADIUS } from '../src/sim/damage';
import { createMatch } from '../src/sim/match';
import { BOMB_FUSE, type Forecast, predictBomb, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches, HEADROOM } from '../src/sim/roof';
import type { Builder } from '../src/sim/maps/builder';
import { CELL_MAX } from '../src/sim/snapshot';
import { Tactician } from '../src/sim/tactics';
import { generateMap, isSolid, MAP_IDS, pathExists, standing } from '../src/sim/terrain';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { changed, flyFirst, IDLE, ofType, runUntil, stepWhile, throwAt, throwOnto, type Spot } from './helpers';
import { cellOf, guns, HOUSE, line, RANGE, range, ROOF, ROOF_CELLS, roof, UNDER } from './range';
import { SELECTABLE } from './script';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const EAST = Math.PI / 2;
const TOP = { ...UNDER, y: ROOF.top + 0.6 };
const FLOOR = { ...UNDER, y: 3.6 };
const FAR = { x: 50.5, z: 8.5 };
const BESIDE = { x: UNDER.x, z: ROOF.z0 - 1.5 };

function field(more: (b: Builder) => void = roof(), config: Partial<MatchConfig> = {}, fuel: number[] = []): Duel {
  range([], undefined, fuel, [], Block.Wood, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}

const under = ({ x, z }: { x: number; z: number }) => cellOf(Math.floor(x), Math.floor(z));
const put = (v: VehicleState, { x, z }: { x: number; z: number }, terrain?: Terrain) => {
  Object.assign(v, { x, z });
  if (terrain) refreshVehicle(v, terrain);
};
const lost = (duel: Duel) => duel.save().lost.at(-1);
const isUp = ({ terrain }: MatchState) => terrain.roof!.slabs.length === 1;
const at = (events: SimEvent[], ...types: SimEvent['type'][]) => events.map(({ type }) => type).filter((type) => types.includes(type));
const harm = (events: SimEvent[]) => ofType(events, 'damage').map((e) => [e.side, e.cause]);
const layers = ({ height, kind, crater }: Terrain, cells: readonly number[]) => cells.map((cell) => [height[cell], kind[cell], crater[cell]]);
const FRESH = ROOF_CELLS.map(() => [3, Block.Wood, 0]);

/** Turns the match over to this side, whose shot goes off the map. */
function toTurn(duel: Duel, side: Side): Duel {
  const { state } = duel;
  if (state.turn === side) return duel;
  duel.endMove(state.turn);
  duel.setAim(state.turn, Math.PI, 0.3);
  duel.fire(state.turn);
  stepWhile(() => state.turn !== side, () => void duel.step(1 / 60, STILL));
  return duel;
}

/** The rules of the shots alone, on a match of its own. */
function shotsOn(duel: Duel, rng = () => 0.5) {
  const world = generateMap(RANGE, mulberry32(1));
  duel.state.terrain = world.terrain;
  const events: SimEvent[] = [];
  const shots = new Projectiles({ state: duel.state, world, rng, emit: (e) => void events.push(e) }, world.buildings, 1);
  return { shots, events, world, state: duel.state };
}

describe('a roof of a map', () => {
  it('is a building of its own, the last one, with as many points as any unless the map says otherwise', () => {
    field();
    const { buildings, terrain, ground } = generateMap(RANGE, mulberry32(1));
    expect(buildings.map(({ cells }) => cells.length)).toEqual([32, 0]);
    expect(buildings[1]).toEqual({
      cells: [], collapsed: false, points: BUILDING_POINTS, slabs: [{ cells: ROOF_CELLS, bottom: 7, top: 8, kind: Block.Metal }],
    });
    expect(ROOF_CELLS.every((cell) => terrain.height[cell] === 3 && ground[cell] === 3)).toBe(true);
    vi.restoreAllMocks();
    field(roof({ points: 6 }));
    expect(generateMap(RANGE, mulberry32(1)).terrain.roof!.slabs).toMatchObject([{ points: 6, left: 6 }]);
  });

  it('is on these maps, and on no other is there anything of one', () => {
    const roofed = MAP_IDS.filter((map) => {
      const { terrain, buildings } = generateMap(map, mulberry32(3));
      const isRoofed = buildings.some(({ slabs }) => slabs);
      // A building without a slab declares no points, but for a stall: 1.
      expect([map, 'roof' in terrain, buildings.some(({ slabs, points = 1 }) => points !== 1 && !slabs)]).toEqual([map, isRoofed, false]);
      return isRoofed;
    });
    expect(roofed).toEqual(['downtown', 'highway', 'warehouse', 'airport', 'paris', 'shanghai', 'hongkong']);
  });

  it('is solid from its underside to its top, and nowhere else', () => {
    const { terrain } = field().state;
    const solid = [2.9, 3, 6.99, 7, 7.99, 8].map((y) => isSolid(terrain, UNDER.x, y, UNDER.z));
    expect(solid).toEqual([true, false, false, true, true, false]);
    expect(isSolid(terrain, UNDER.x, 7.5, ROOF.z0 - 0.01)).toBe(false);
    expect(isSolid(terrain, -1, 7.5, 5)).toBe(false);
  });

  it.each<[string, (b: Builder) => void]>([
    ['over water', (b) => (b.land(20, 20, 25, 25, 2, Block.Water), roof()(b))],
    ['over a tree or something built', (b) => (b.fill(20, 20, 25, 25, 5, Block.Leaf), roof()(b))],
    ['over another one', (b) => (roof()(b), b.slab(27, 30, 28, 30, { kind: Block.Metal }))],
    ['near a start', (b) => b.slab(8, 12, 22, 24, { kind: Block.Metal })],
    ['no higher than the ground', roof({ bottom: 3 })],
    ['cannot lie from 7 up to 7', roof({ top: 7 })],
    ['cannot lie from 255 up to 256', roof({ bottom: 255 })],
    ['cannot have 0 points', roof({ points: 0 })],
    ['cannot have 10 points', roof({ points: 10 })],
    ['cannot have 1.5 points', roof({ points: 1.5 })],
    ['has to be on the map', (b) => b.slab(70, 75, 5, 6, { kind: Block.Metal })],
  ])('is refused %s', (why, more) => {
    expect(() => field(more)).toThrow(why);
  });

  it('has no cover under it', () => {
    range([], undefined, [], [], Block.Grass, roof());
    for (let seed = 1; seed < 30; seed++) {
      const { cover } = generateMap(RANGE, mulberry32(seed));
      expect(cover.flatMap(({ cells }) => cells).filter((cell) => ROOF_CELLS.includes(cell))).toEqual([]);
    }
  });
});

describe('a vehicle and a roof', () => {
  const ALL = Object.keys(VEHICLES) as VehicleId[];

  it('the tallest needs less room than there is under a usual one, and no other needs more', () => {
    expect(HEADROOM).toBeCloseTo(3.05, 6);
    expect(HEADROOM).toBeLessThan(ROOF.bottom - 3);
  });

  it.each(ALL)('%s drives through under one, at the height of the ground, and not under one that is too low for the tallest', (id) => {
    for (const [bottom, goes] of [[7, true], [6, false]] as const) {
      const { state } = field(roof({ bottom, top: 9 }));
      const v = { ...state.player, id, speed: VEHICLES[id].speed, energy: 100 };
      put(v, { x: 14.5, z: 26.5 }, state.terrain);
      const { radius } = VEHICLES[id];
      for (let i = 0; i < 300; i++) {
        drive(v, state.computer, state.terrain, 1, 0, 1 / 60);
        v.energy = 100;
        expect(v.y).toBe(3);
      }
      if (goes) expect(v.x).toBeGreaterThan(ROOF.x1 + 2);
      else expect(v.x).toBeLessThanOrEqual(ROOF.x0 - radius + 1e-6);
      const [from, to] = [cellOf(14, 26), cellOf(23, 26)];
      expect([pathExists(state.terrain, from, to, radius), standing(state.terrain, radius)(23, 26)]).toEqual([goes, goes]);
      vi.restoreAllMocks();
    }
  });

  it('one that has the edge of a roof over its hull climbs out from there only when it had too little room before', () => {
    const climbs = (bottom: number) => {
      const { state } = field((b) => {
        b.land(14, 16, 24, 28, 4, Block.Wood);
        roof({ bottom, top: 9 })(b);
      });
      const v = { ...state.player, energy: 100 };
      put(v, { x: 17.1, z: 26.5 }, state.terrain);
      expect([v.y, VEHICLES[v.id].radius > ROOF.x0 - v.x]).toEqual([3, true]);
      for (let i = 0; i < 20; i++) drive(v, state.computer, state.terrain, -1, 0, 1 / 60);
      vi.restoreAllMocks();
      return v.y;
    };
    // At 7 there is room on the ground and none a block higher, at 8 on both, and at 6 on neither: it must not be shut in there.
    expect([climbs(7), climbs(8), climbs(6)]).toEqual([3, 4, 4]);
  });
});

describe('what strikes a roof does nothing to what is under it', () => {
  const TANK = cellOf(22, 26);
  const BUSH = cellOf(23, 26);
  const furnished = (style = {}) => (b: Builder) => {
    roof(style)(b);
    b.scenery.push({ kind: 'bush', cell: BUSH });
  };

  it.each<ShellId>(['shell', 'boulder'])('a %s takes a point off it, and digs no crater under it', (playerShell) => {
    const duel = field(furnished(), { playerShell }, [TANK]);
    const events = throwOnto(duel, 'player', [TOP]);
    expect(ofType(events, 'impact').map(({ pos, on }) => [on, pos.y >= ROOF.top])).toEqual([['ground', true]]);
    expect([lost(duel), layers(duel.state.terrain, ROOF_CELLS)]).toEqual([1, FRESH]);
    expect(ofType(events, 'slabHit')).toEqual([{ type: 'slabHit', cells: ROOF_CELLS, left: 2 }]);
    expect([duel.state.fuel, duel.state.scenery.length]).toEqual([[TANK], 1]);
    expect(at(events, 'terrainChanged', 'buildingHit', 'fuelBroken', 'sceneryBroken')).toEqual([]);
    expect(isUp(duel.state)).toBe(true);
  });

  it('nor does a 1910 bomb that goes off on it, or in the air over it, and one on the ground digs under it', () => {
    for (const y of [ROOF.top, ROOF.top + 3]) {
      const duel = field(furnished({ points: 6 }), { playerShell: 'bomb1910' }, [TANK]);
      const events = throwOnto(duel, 'player', [{ ...UNDER, y }]);
      expect([lost(duel), layers(duel.state.terrain, ROOF_CELLS)], `${y}`).toEqual([3, FRESH]);
      expect([duel.state.fuel, duel.state.scenery.length]).toEqual([[TANK], 1]);
      expect(at(events, 'fuelBroken', 'sceneryBroken')).toEqual([]);
      vi.restoreAllMocks();
    }
    const below = field(furnished({ points: 6 }), { playerShell: 'bomb1910' }, [TANK]);
    throwOnto(below, 'player', [{ ...UNDER, y: 3 }]);
    expect([lost(below), below.state.terrain.crater[TANK], below.state.fuel]).toEqual([3, 1, []]);
  });

  it('nor does the big tree of the map that is felled beside it to the tanks under it, but to those in the open', () => {
    const [tree, open, edge, far] = [cellOf(17, 26), cellOf(16, 25), cellOf(18, 26), cellOf(19, 27)];
    const felled = (tanks: number[], more: (b: Builder) => void = () => {}) => {
      const duel = field((b) => {
        more(b);
        b.fill(17, 17, 26, 26, 12, Block.Leaf);
        b.bigTree = tree;
      }, {}, tanks);
      const events = throwOnto(duel, 'player', [{ x: 16.5, y: 7, z: 26.5, vel: { x: 15, y: 0, z: 0 } }]); // too high up for its blast to get to a tank
      vi.restoreAllMocks();
      expect(duel.state.terrain.kind[tree]).not.toBe(Block.Leaf);
      return [duel.state.fuel, lost(duel), ofType(events, 'fuelBroken').map(({ cell }) => cell).sort((a, b) => a - b)];
    };
    const high = roof({ bottom: 9, top: 10 });
    expect([felled([edge, far], high), felled([open], high)]).toEqual([[[edge, far], 0, []], [[], 0, [open]]]);
    expect(felled([open, edge, far])).toEqual([[], 0, [open, edge, far]]);
  });

  it('nor beside it, where a crater from on top of it would reach the ground', () => {
    const duel = field(roof({ points: 6, bottom: 5, top: 6 }), { playerShell: 'bomb1910' });
    throwOnto(duel, 'player', [{ x: UNDER.x, y: 6, z: ROOF.z0 + 0.5 }]);
    expect([...duel.state.terrain.crater].filter(Boolean)).toEqual([]);
  });

  it('nor one that goes off so near over a low one that it would reach the ground: right over the tank, or in the air beside it', () => {
    const low = furnished({ points: 6, bottom: 5, top: 6 });
    const above = field(low, { playerShell: 'bomb1910' }, [TANK]);
    throwOnto(above, 'player', [{ x: 23, y: 6, z: 26.5 }]);
    expect([above.state.fuel, above.state.scenery.length]).toEqual([[TANK], 1]);
    vi.restoreAllMocks();
    const { shots, state } = shotsOn(field(low, { playerShell: 'bomb1910' }, [TANK]));
    const body = { pos: { x: UNDER.x, y: 6.05, z: ROOF.z0 - 0.5 }, vel: { x: 0, y: 0, z: 0 }, fuse: 0.05, rolling: false, lit: true as const }; // it goes off in the air
    state.projectiles.push({ id: 1, owner: 'player', shell: 'bomb1910', ...structuredClone(body), proc: false, fragment: false });
    shots.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0, track: { body, from: { ...body.pos }, ahead: 0 } }] });
    stepWhile(() => state.projectiles.length > 0, () => shots.step(1 / 60));
    const { crater } = state.terrain;
    // In the air beside it, it gets in under the edge, as far as to the first row, and no farther.
    expect([ROOF_CELLS.filter((cell) => crater[cell]), crater[cellOf(23, ROOF.z0 - 1)]]).toEqual([ROOF_CELLS.slice(0, 10), 1]);
    expect(state.fuel).toEqual([TANK]);
  });

  it('a sword does not stand on it nor under it, but does when it comes in under it', () => {
    const duel = field(furnished(), { playerShell: 'sword' }, [TANK]);
    const events = throwOnto(duel, 'player', [{ ...TOP, x: 22.5 }]);
    expect(ofType(events, 'impact').some(({ pos }) => pos.y >= ROOF.top)).toBe(true);
    expect([duel.state.obstacles.filter(({ cell }) => ROOF_CELLS.includes(cell)), duel.state.fuel]).toEqual([[], [TANK]]);
    vi.restoreAllMocks();
    const inside = field(roof(), { playerShell: 'sword' });
    throwOnto(inside, 'player', [{ ...FLOOR, y: 3.2 }]);
    expect(inside.state.obstacles.filter(({ cell }) => ROOF_CELLS.includes(cell)).length).toBeGreaterThan(0);
  });

  it('a sword stands under one that leaves it its height, and under no lower one; nor may the map put a hazard there', () => {
    const stands = (bottom: number) => {
      const duel = field(roof({ bottom, top: bottom + 1 }), { playerShell: 'sword' });
      throwOnto(duel, 'player', [{ ...FLOOR, y: 3.2 }]);
      vi.restoreAllMocks();
      return duel.state.obstacles.some(({ cell }) => ROOF_CELLS.includes(cell));
    };
    expect([stands(4), stands(5)]).toEqual([false, true]);
    const deer = (bottom: number) => () => field((b) => {
      roof({ bottom, top: bottom + 1 })(b);
      b.scenery.push({ kind: 'deer', cell: cellOf(18, 26) });
    });
    expect(deer(4)).toThrow(/out of reach/); // no vehicle fits beside it
    expect(deer(7)).not.toThrow();
    const strewn = (bottom: number) => field((b) => {
      roof({ bottom, top: bottom + 1 })(b);
      b.strewn.push({ kind: 'merino', count: 5, area: [ROOF.x0, ROOF.x1, ROOF.z0, ROOF.z1] });
    }).state.obstacles.length;
    expect([strewn(4), strewn(7) > 0]).toEqual([0, true]);
  });

  it.each<ShellId>(['lance', 'rooster', 'mjolnir'])('a %s breaks no tank and no bush through it, and takes no point', (playerShell) => {
    for (const x of [22.5, 23.5]) {
      const duel = field(furnished(), { playerShell }, [TANK]);
      const events = throwOnto(duel, 'player', [{ ...TOP, x }]);
      expect([at(events, 'fuelBroken', 'sceneryBroken'), duel.state.fuel, lost(duel)]).toEqual([[], [TANK], 0]);
      vi.restoreAllMocks();
    }
    const open = field(furnished(), { playerShell }, [TANK]);
    expect(at(throwOnto(open, 'player', [{ ...FLOOR, x: 22.5 }]), 'fuelBroken')).toEqual(['fuelBroken']);
  });

  /** The beam of a gun at this height over the ground, eastwards along the row of the tank. */
  function beam(y: number, pitch = 0) {
    const duel = field(furnished(), { playerShell: 'beam' }, [TANK]);
    const { player, computer } = duel.state;
    put(computer, { x: 50.5, z: 8.5 });
    Object.assign(player, { x: 15.5, z: 26.5, y: y - VEHICLES.howitzer.pivot[1] });
    duel.endMove('player');
    duel.setAim('player', EAST, pitch);
    duel.fire('player');
    return { duel, events: duel.step(1 / 60, STILL) };
  }

  it('the beam breaks a tank that it passes under it, and none that it passes over it or whose roof it strikes', () => {
    const [low, high, into] = [beam(5), beam(9), beam(8.3, -0.08)];
    expect([low, high, into].map(({ duel }) => duel.state.fuel)).toEqual([[], [TANK], [TANK]]);
    const [end] = ofType(into.events, 'beam');
    expect([end.result, under(end.to) >= cellOf(18, 26), end.to.y > 7.8]).toEqual(['terrain', true, true]);
    expect([low, high, into].map(({ duel }) => duel.state.scenery.length)).toEqual([1, 1, 1]);
  });

  it('nor the one that strikes it over the very cell of the tank or the bush', () => {
    for (const cell of [TANK, BUSH]) {
      const x = (cell % MAP_W) + 0.5;
      const drop = 9 - (ROOF.top - 0.05);
      const { duel, events } = beam(9, -Math.atan(drop / (x - 15.5)));
      expect(under(ofType(events, 'beam')[0].to)).toBe(cell);
      expect([duel.state.fuel, duel.state.scenery.length, lost(duel)]).toEqual([[TANK], 1, 0]);
      vi.restoreAllMocks();
    }
  });

  it('a Molotov and its fireballs light no grass and break nothing under it, and the fireballs come down on it', () => {
    const duel = field((b) => {
      furnished()(b);
      b.land(ROOF.x0, ROOF.x1, ROOF.z0, ROOF.z1, 3, Block.Grass);
    }, { playerShell: 'molotov' }, [TANK]);
    put(duel.state.computer, UNDER);
    const events = throwOnto(duel, 'player', [TOP]);
    const onTop = ofType(events, 'impact').filter(({ pos }) => ROOF_CELLS.includes(under(pos)));
    expect(onTop.length).toBeGreaterThan(2);
    expect(onTop.every(({ pos }) => pos.y >= ROOF.top)).toBe(true);
    expect([duel.state.fuel, duel.state.scenery.length, ofType(events, 'burn')]).toEqual([[TANK], 1, []]);
    expect(ofType(events, 'groundLit').flatMap(({ cells }) => cells).filter((cell) => ROOF_CELLS.includes(cell))).toEqual([]);
  });

  it('what it throws around it is aimed at the roof, and from under it at the ground', () => {
    for (const [spot, level] of [[TOP, ROOF.top], [FLOOR, 3]] as const) {
      const duel = field(roof(), { playerShell: 'molotov' });
      const { state } = duel;
      const { terrain } = state;
      terrain.roof!.bottom.fill(7), terrain.roof!.top.fill(8); // everywhere, so that none comes down beside it
      for (let i = 0; i < terrain.height.length; i++) terrain.height[i] = 3;
      const events = throwOnto(duel, 'player', [spot]);
      const balls = ofType(events, 'impact').slice(1);
      expect(balls.length).toBe(4);
      expect(balls.every(({ pos }) => pos.y >= level && pos.y < level + 0.4), `${level} ${balls.map(({ pos }) => pos.y)}`).toBe(true);
      vi.restoreAllMocks();
    }
  });

  it('and goes as far from there as on open ground', () => {
    const scatter = (more: (b: Builder) => void, y: number) => {
      const events = throwOnto(field(more, { playerShell: 'molotov' }), 'player', [{ x: 30.5, y, z: 28.5 }]);
      vi.restoreAllMocks();
      return ofType(events, 'impact').slice(1).map(({ pos }) => pos).sort((a, b) => a.x - b.x);
    };
    const wide = (b: Builder) => b.slab(23, 38, 22, 35, { kind: Block.Metal });
    const [high, low] = [scatter(wide, 8.2), scatter(() => {}, 3.2)];
    expect(high.length).toBe(4);
    high.forEach(({ x, z }, i) => expect(Math.hypot(x - low[i].x, z - low[i].z), `${i}`).toBeLessThan(0.2));
  });

  it('the swords of one that splits over it come down two blocks around the middle one', () => {
    const duel = field((b) => b.slab(16, 34, 24, 34, { kind: Block.Metal }), { playerShell: 'sword' });
    const events = throwOnto(duel, 'player', [{ x: 23.5, y: 14, z: 29.5 }]);
    const [middle, ...others] = ofType(events, 'impact').map(({ pos }) => pos);
    expect(others.length).toBe(4);
    for (const { x, z } of others) expect(Math.hypot(x - middle.x, z - middle.z)).toBeCloseTo(2, 0);
    expect(Math.abs(Math.hypot(others[0].x - middle.x, others[0].z - middle.z) - 2)).toBeLessThan(0.1);
  });

  it('a shell of the map goes off on it: it takes a point, and hurts and digs nothing under it', () => {
    const { shots, events, world, state } = shotsOn(field(furnished(), {}, [TANK]));
    put(state.computer, UNDER);
    shots.land({ barrage: 'guns', cells: [under(UNDER), TANK], lands: 1, hidden: false });
    expect(ofType(events, 'impact').map(({ pos }) => pos.y)).toEqual([ROOF.top, ROOF.top]);
    expect([world.buildings[1].lost, layers(world.terrain, ROOF_CELLS), state.fuel, harm(events)]).toEqual([1, FRESH, [TANK], []]);
  });

  it('a shell takes a point off what stands beside it only when that is as near by its height, and the roof none from the ground', () => {
    const lossOf = (y: number, height: number, spot = { x: UNDER.x, z: ROOF.z0 + 0.5 }) => {
      const duel = field((b) => {
        roof()(b);
        b.fill(22, 23, ROOF.z0 - 1, ROOF.z0 - 1, height, Block.Metal);
      });
      throwOnto(duel, 'player', [{ ...spot, y }]);
      vi.restoreAllMocks();
      return duel.save().lost;
    };
    const both = [lossOf(8.6, 8), lossOf(8.6, 5), lossOf(3.6, 5)].map((of) => [of.at(-1), Math.max(...of.slice(0, -1))]);
    expect(both).toEqual([[1, 1], [1, 0], [0, 1]]);
  });

  it('a 1910 bomb under it reaches it from there', () => {
    const duel = field(roof({ points: 4 }), { playerShell: 'bomb1910' });
    throwOnto(duel, 'player', [{ ...UNDER, y: 3 }]);
    expect(lost(duel)).toBe(3);
  });
});

describe('a roof and a blast', () => {
  const inTheMiddle = (config: Partial<MatchConfig>, spot: Spot) => {
    const duel = field(roof({ points: 9 }), config);
    put(duel.state.computer, UNDER);
    return harm(throwOnto(duel, 'player', [spot]));
  };

  it('keeps one on top of it from who is under it, and one under it does not get weaker', () => {
    expect(inTheMiddle({ playerShell: 'bomb1910' }, { ...UNDER, y: 8 })).toEqual([]);
    expect(inTheMiddle({ playerShell: 'bomb1910' }, { x: UNDER.x + 2.5, y: 3, z: UNDER.z })).toEqual([['computer', 'blast']]);
    expect(inTheMiddle({ playerShell: 'bomb1910' }, { x: UNDER.x, y: 3, z: ROOF.z0 - 1.5 })).toEqual([['computer', 'blast']]);
  });

  it('keeps one under it from who is over it', () => {
    const { terrain, computer } = field().state;
    const v = (y: number) => ({ ...computer, ...UNDER, y });
    const reaches = (y: number, blast: number) => blastReaches(terrain, v(y), { ...UNDER, x: UNDER.x + 1, y: blast }, 6);
    expect([reaches(3, 3), reaches(3, 6.9), reaches(3, 8)]).toEqual([true, true, false]);
    expect([reaches(8, 8), reaches(8, 6.9), reaches(8, 3)]).toEqual([true, false, false]);
  });

  it('goes by the straight way to the middle of the hull, not by what is over that', () => {
    const beside = (z: number, y: number) => {
      const duel = field(roof({ points: 9 }), { playerShell: 'bomb1910' });
      put(duel.state.computer, { x: UNDER.x, z: ROOF.z0 - 0.3 });
      const events = throwOnto(duel, 'player', [{ x: UNDER.x, y, z }]);
      vi.restoreAllMocks();
      return harm(events);
    };
    expect(beside(ROOF.z0 - 0.5, 8)).toEqual([['computer', 'blast']]); // beside the roof, as it is
    expect(beside(ROOF.z0 + 0.5, 8)).toEqual([]); // from on top of it, down through its edge
  });

  it('keeps the shock of Mjölnir from who is under it', () => {
    const shocked = (more: (b: Builder) => void, y: number) => {
      const { shots, events, state } = shotsOn(field(more, { playerShell: 'mjolnir' }), () => 0);
      put(state.computer, UNDER);
      state.projectiles.push({ id: 1, owner: 'player', shell: 'mjolnir', pos: { x: UNDER.x + 1.9, y, z: UNDER.z + 1.5 }, vel: { x: 0, y: -1, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false });
      shots.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0 }] });
      stepWhile(() => state.projectiles.length > 0, () => shots.step(1 / 60));
      vi.restoreAllMocks();
      return ofType(events, 'paralysed').map(({ side }) => side);
    };
    expect([shocked(roof(), 8.3), shocked(roof(), 5.5)]).toEqual([[], ['computer']]);
    expect(ROOF.top - 3 - 2).toBeLessThan(SHOCK_RADIUS); // so far it would reach
  });
});

describe('a 1910 bomb and a roof', () => {
  /** Where it is at every step until it goes off. */
  function roll(from: Vec3, vel: Vec3): Vec3[] {
    const { shots, state } = shotsOn(field(roof({ points: 9 }), { playerShell: 'bomb1910' }));
    const way: Vec3[] = [];
    state.projectiles.push({ id: 1, owner: 'player', shell: 'bomb1910', pos: { ...from }, vel: { ...vel }, proc: false, fuse: BOMB_FUSE, rolling: false, fragment: false });
    shots.load({
      nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [],
      payloads: [{ id: 1, damage: 1000, throw: 0, track: { body: { pos: { ...from }, vel: { ...vel }, fuse: BOMB_FUSE, rolling: false }, from: { ...from }, ahead: 0 } }],
    });
    const [bomb] = state.projectiles;
    stepWhile(() => state.projectiles.length > 0, () => {
      shots.step(1 / 60);
      way.push({ ...bomb.pos });
    });
    return way;
  }
  const isInside = ({ x, y, z }: Vec3) => ROOF_CELLS.includes(cellOf(Math.floor(x), Math.floor(z))) && y > ROOF.bottom + 1e-9 && y < ROOF.top - 1e-9;

  it('lies on top of it, rolls there, and drops off its edge', () => {
    expect(roll(TOP, { x: 0, y: 0, z: 0 }).at(-1)).toEqual({ ...UNDER, y: ROOF.top });
    const way = roll({ x: 26.3, y: 8.2, z: 26.5 }, { x: 5, y: 0, z: 0 });
    expect(way.some(({ x, y }) => x < 28 && y === ROOF.top)).toBe(true);
    expect([way.at(-1)!.x > 28, way.at(-1)!.y]).toEqual([true, 3]);
  });

  it('stays under it, and comes down again when it flies against its underside', () => {
    const under = roll({ x: 16, y: 3.2, z: 26.5 }, { x: 14, y: 0, z: 0 });
    expect(under.some(({ x }) => x > 18.5)).toBe(true);
    expect(Math.max(...under.map(({ y }) => y))).toBeLessThan(3.3);
    const up = roll({ x: 20, y: 4, z: 26.5 }, { x: 4, y: 14, z: 0 });
    expect(Math.max(...up.map(({ y }) => y))).toBeGreaterThan(6.7);
    expect([up.at(-1)!.y, up.some(isInside)]).toEqual([3, false]);
    expect(up.at(-1)!.x).toBeGreaterThan(21); // it goes on as it did
  });

  it('comes back from its side, in the air and rolling on a floor as high', () => {
    const way = roll({ x: 16, y: 7.6, z: 26.5 }, { x: 20, y: 1, z: 0 });
    expect([way.some(isInside), way.at(-1)!.x < 18]).toEqual([false, true]);
  });
});

/** From where a gun lobs a shot onto the middle of the roof, and how. */
const LOB = { from: { x: 60.5, z: 26.5 }, yaw: -EAST, pitch: solvePitch({ id: 'trebuchet', x: 60.5, y: 3, z: 26.5 } as VehicleState, { ...UNDER, y: ROOF.top }, true) };

describe('a shot at a roof', () => {
  const ALL = Object.keys(SHELLS) as ShellId[];
  const WAYS = {
    'along under it': { from: { x: 14.5, z: 26.5 }, yaw: EAST, pitch: 0 },
    'onto it': LOB,
    'out from under it': { from: UNDER, yaw: EAST, pitch: 0.12 },
    'up against it': { from: UNDER, yaw: EAST, pitch: 1.2 },
    'at its edge': { from: { x: 14.5, z: 26.5 }, yaw: EAST, pitch: 0.75 },
  } as const;

  it.each(ALL.flatMap((shell) => (Object.keys(WAYS) as (keyof typeof WAYS)[]).map((way) => [shell, way] as const)))('%s %s: lands where the marker is', (playerShell, way) => {
    const duel = field(roof({ points: 9 }), { playerVehicle: 'trebuchet', playerShell });
    const { state } = duel;
    put(state.computer, FAR, state.terrain);
    const { from, yaw, pitch } = WAYS[way];
    put(state.player, from, state.terrain);
    duel.endMove('player');
    duel.setAim('player', yaw, pitch);
    const { landing } = duel.preview('player');
    duel.fire('player');
    const { events, place } = playerShell === 'beam' ? { events: duel.step(1 / 60, STILL), place: null } : flyFirst(state, () => duel.step(1 / 60, STILL));
    const end = place ?? ofType(events, 'beam')[0].to;
    if (playerShell !== 'bomb1910') expect(landing).toEqual(end);
    else for (const axis of ['x', 'y', 'z'] as const) expect(landing![axis]).toBeCloseTo(end[axis], 9); // it is drawn between two ticks
    const [x, z] = [landing!.x, landing!.z];
    const isThere = ROOF_CELLS.includes(under({ x, z }));
    if (way === 'up against it' && playerShell !== 'bomb1910') expect([isThere, landing!.y < 7.1]).toEqual([true, true]);
    if (way === 'onto it' && playerShell !== 'beam' && playerShell !== 'bomb1910') expect([isThere, landing!.y >= ROOF.top], `${x} ${landing!.y} ${z}`).toEqual([true, true]);
    if (way === 'out from under it') expect(playerShell === 'bomb1910' || !isThere).toBe(true);
    expect(state.terrain.roof!.slabs.length).toBe(1);
  });
});

describe('a roof that falls', () => {
  const last = (more = {}, config: Partial<MatchConfig> = {}, fuel: number[] = []) => field(roof({ points: 1, ...more }), config, fuel);

  it('does so with the third shell, as rubble on what was under it, and nothing hangs there any more', () => {
    const duel = field();
    const { state } = duel;
    const events: SimEvent[] = [];
    const seen = [];
    for (const side of ['player', 'computer', 'player'] as const) {
      const before = state.terrain.roof;
      events.push(...throwOnto(duel, side, [TOP]));
      seen.push(state.terrain.roof!.slabs.map(({ left }) => left));
      expect(state.terrain.roof).not.toBe(before);
    }
    expect(seen).toEqual([[2], [1], []]);
    expect(ofType(events, 'slabHit').map(({ left }) => left)).toEqual([2, 1]);
    expect(ofType(events, 'slabFell')).toEqual([{ type: 'slabFell', cells: ROOF_CELLS, bottom: 7, top: 8, kind: Block.Metal }]);
    expect(at(events, 'terrainChanged', 'slabFell')).toEqual(['terrainChanged', 'slabFell']);
    expect(ofType(events, 'terrainChanged')).toEqual([changed(state.terrain, ROOF_CELLS)]);
    expect(ROOF_CELLS.every((cell) => state.terrain.kind[cell] === Block.Rubble && state.terrain.height[cell] === 3)).toBe(true);
    expect([isSolid(state.terrain, UNDER.x, 7.5, UNDER.z), duel.save().collapsed]).toEqual([false, [1]]);
    throwOnto(duel, 'computer', [{ ...TOP, y: 6 }]);
    expect(lost(duel)).toBe(3);
  });

  it('with one throw of a 1910 shell, and with two of a Mangonel', () => {
    const one = field(undefined, { playerShell: 'bomb1910' });
    throwOnto(one, 'player', [{ ...UNDER, y: 8 }]);
    expect(isUp(one.state)).toBe(false);
    vi.restoreAllMocks();
    const two = field(undefined, { playerVehicle: 'mangonel', playerShell: 'bomb1910' });
    const spots = Array.from({ length: 6 }, () => ({ ...UNDER, y: 8 }));
    throwOnto(two, 'player', spots);
    expect([lost(two), isUp(two.state)]).toEqual([2, true]);
  });

  it('kills who is under it and spares who is beside it, however near', () => {
    for (const [spot, dies] of [[UNDER, true], [{ x: UNDER.x, z: ROOF.z0 + 0.05 }, true], [{ x: UNDER.x, z: ROOF.z0 - 0.05 }, false], [BESIDE, false]] as const) {
      const duel = last();
      put(duel.state.computer, spot);
      const events = throwOnto(duel, 'player', [{ x: UNDER.x, y: 8.6, z: ROOF.z1 + 0.5 }]);
      expect(harm(events), `${spot.z}`).toEqual(dies ? [['computer', 'crushed']] : []);
      expect([duel.state.computer.hp, duel.state.winner]).toEqual(dies ? [0, 'player'] : [VEHICLES.howitzer.maxHp, null]);
      if (dies) expect([ofType(events, 'damage')[0].amount, at(events, 'terrainChanged', 'slabFell', 'damage', 'over')]).toEqual([VEHICLES.howitzer.maxHp, ['terrainChanged', 'slabFell', 'damage', 'over']]);
      vi.restoreAllMocks();
    }
  });

  it('takes both under it, and the side whose turn it is has won', () => {
    for (const side of ['player', 'computer'] as const) {
      const duel = toTurn(last(), side);
      put(duel.state.player, { x: 20.5, z: 26.5 });
      put(duel.state.computer, { x: 25.5, z: 26.5 });
      const events = throwOnto(duel, side, [TOP]);
      expect(harm(events)).toEqual([[side === 'player' ? 'computer' : 'player', 'crushed'], [side, 'crushed']]);
      expect([duel.state.player.hp, duel.state.computer.hp, duel.state.winner, ofType(events, 'over').length]).toEqual([0, 0, side, 1]);
      vi.restoreAllMocks();
    }
  });

  it('does so before the blast that broke it hurts anybody', () => {
    const duel = last({}, { playerShell: 'bomb1910' });
    const { player, computer } = duel.state;
    put(computer, UNDER);
    put(player, { x: UNDER.x, z: ROOF.z0 - 1.5 });
    const events = throwOnto(duel, 'player', [{ ...UNDER, z: ROOF.z0 + 1.5, y: 8 }]);
    expect(harm(events)).toEqual([['computer', 'crushed'], ['player', 'blast']]);
    expect(at(events, 'damage', 'slabFell', 'over')).toEqual(['slabFell', 'damage', 'damage', 'over']);
  });

  it('leaves the Kamikaze Tank its motorbike, on the ground, and the match goes on', () => {
    const duel = last({}, { computerVehicle: 'runner' });
    const { state } = duel;
    put(state.computer, UNDER);
    const events = throwOnto(duel, 'player', [{ ...TOP, x: 19.5 }]);
    expect(harm(events)).toEqual([['computer', 'crushed']]);
    expect(ofType(events, 'transform')).toEqual([{ type: 'transform', side: 'computer', to: 'runnerBike' }]);
    expect([state.computer.id, state.computer.hp, state.computer.y, state.winner]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp, 3, null]);
    toTurn(duel, 'computer');
    expect(pathExists(state.terrain, under(state.computer), under(state.player), VEHICLES.runnerBike.radius)).toBe(true);
    const { x } = state.computer;
    for (let i = 0; i < 40; i++) duel.step(1 / 60, { player: IDLE, computer: { x: -1, z: 0 } });
    expect(state.computer.x).not.toBe(x);
  });

  it('breaks what lies and stands under it, and the fuel tanks burst', () => {
    const tank = cellOf(20, 25);
    const duel = field((b) => {
      roof({ points: 1 })(b);
      b.scenery.push({ kind: 'bush', cell: cellOf(21, 25) });
    }, {}, [tank]);
    const { state } = duel;
    state.obstacles = [{ kind: 'sword', cell: cellOf(25, 25) }];
    const events = throwOnto(duel, 'player', [TOP]);
    expect([state.fuel, state.scenery, state.obstacles]).toEqual([[], [], []]);
    expect(ofType(events, 'sceneryBroken').map(({ cause }) => cause)).toEqual(['rubble']);
    expect(at(events, 'sceneryBroken', 'swordBroken', 'fuelBroken', 'slabFell')).toEqual(['sceneryBroken', 'swordBroken', 'fuelBroken', 'slabFell']);
    expect(ofType(events, 'impact').length).toBe(5); // with the fireballs
  });

  it('leaves the craters under it as they are, and the ways that were open', () => {
    const duel = field(roof({ points: 2 }));
    const { state } = duel;
    throwOnto(duel, 'player', [FLOOR]);
    const dug = ROOF_CELLS.filter((cell) => state.terrain.crater[cell]);
    expect(dug.length).toBeGreaterThan(8);
    const were = layers(state.terrain, dug);
    throwOnto(duel, 'computer', [TOP]);
    const events = throwOnto(duel, 'player', [TOP]);
    expect(isUp(state)).toBe(false);
    expect(layers(state.terrain, dug)).toEqual(were);
    expect(ofType(events, 'terrainChanged')[0].cells).toEqual(ROOF_CELLS.filter((cell) => !dug.includes(cell)));
    for (let seed = 1; seed < 20; seed++) {
      vi.restoreAllMocks();
      const { state: walled } = field((b) => { // the only way is through under it
        roof()(b);
        for (const [z0, z1] of [[0, ROOF.z0 - 1], [ROOF.z1 + 1, MAP_D - 1]]) b.fill(22, 23, z0, z1, 8, Block.Metal);
      }, { seed });
      const own = createDuel({ seed, map: RANGE, playerVehicle: 'trebuchet', computerVehicle: 'trebuchet', playerShell: 'bomb1910', pvp: { computerShell: 'shell' } });
      throwOnto(own, 'player', [{ ...UNDER, x: 25.5, y: 8 }]);
      expect([walled.terrain.roof !== undefined, isUp(own.state)]).toEqual([true, false]);
      expect(pathExists(own.state.terrain, cellOf(10, 20), cellOf(54, 20), VEHICLES.trebuchet.radius), `${seed}`).toBe(true);
    }
  });

  /** A room with both vehicles in it, and the only way out of it, so many rows wide, under a roof. */
  const room = (rows: number) => (b: Builder) => {
    b.fill(17, 28, 28, 38, 8, Block.Metal);
    b.fill(28, 36, 28, 38, 8, Block.Metal);
    b.land(18, 27, 29, 37, 3, Block.Wood);
    b.land(28, 36, 32, 31 + rows, 3, Block.Wood);
    b.slab(29, 35, 32, 31 + rows, { kind: Block.Metal, points: 1 });
  };

  it.each<[VehicleId, number, number]>([
    ['howitzer', 5, VEHICLES.howitzer.radius], ['trebuchet', 5, VEHICLES.trebuchet.radius], ['runner', 3, VEHICLES.runnerBike.radius],
  ])('leaves the way out of a room to both in it: %s, %i wide', (id, rows, radius) => {
    for (let seed = 1; seed <= 25; seed++) {
      const duel = field(room(rows), { seed, playerVehicle: id, computerVehicle: id });
      const { state } = duel;
      put(state.player, { x: 20.5, z: 33.5 }, state.terrain);
      put(state.computer, { x: 24.5, z: 33.5 }, state.terrain);
      const isOut = () => pathExists(state.terrain, cellOf(24, 33), cellOf(45, 33), radius);
      expect(isOut()).toBe(true);
      throwOnto(duel, 'player', [{ x: 32.5, y: 8.6, z: 33.5 }]);
      expect([isUp(state), isOut()], `${seed}`).toEqual([false, true]);
      vi.restoreAllMocks();
    }
  });

  /** A closed room with two lanes out of it, both under one roof, and a room behind each: the case in which piled rubble shut one of them. */
  const rooms = (b: Builder) => {
    b.fill(15, 40, 24, 38, 9, Block.Metal);
    for (const [x0, x1, z0, z1] of [[16, 22, 25, 37], [23, 28, 25, 28], [23, 28, 34, 37], [29, 33, 25, 28], [29, 39, 34, 37]]) b.land(x0, x1, z0, z1, 3, Block.Wood);
    b.slab(23, 28, 25, 28, { kind: Block.Metal, points: 1 });
    const { cells } = b.slabs[0];
    b.slabs[0] = { ...b.slabs[0], cells: [...cells, ...cells.map((cell) => cell + 9 * MAP_W)] };
  };

  it('leaves every room behind it open, to both vehicles', () => {
    const ALL_CELLS = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell);
    let before: number[][] | undefined; // the range is the same for every seed, and so are the two places
    for (let seed = 1; seed <= 25; seed++) {
      const duel = field(rooms, { seed, playerVehicle: 'mangonel', computerVehicle: 'mangonel' });
      const { state } = duel;
      const { player, computer, terrain } = state;
      put(player, { x: 20.23, z: 28.45 }, terrain);
      put(computer, { x: 19.62, z: 32.47 }, terrain);
      const open = () => [player, computer].map((v) => ALL_CELLS.filter((cell) => pathExists(terrain, under(v), cell, VEHICLES.mangonel.radius)));
      const were = before ??= open();
      expect([cellOf(31, 26), cellOf(37, 36)].map((cell) => were.every((cells) => cells.includes(cell)))).toEqual([true, true]);
      throwOnto(duel, 'player', [{ x: 25.5, y: 8.6, z: 26.5 }]);
      expect(isUp(state), `${seed}`).toBe(false);
      expect(open(), `${seed}`).toEqual(were);
      const probe = { ...player, x: 21.5, z: 27, energy: 1000 };
      for (let i = 0; i < 600; i++) drive(probe, computer, terrain, 1, 0, 1 / 60);
      expect(probe.x, `${seed}`).toBeGreaterThan(31);
      vi.restoreAllMocks();
    }
  }, 180_000);

  it('changes no height, whatever the match, and lifts and moves nobody, under it or half under it', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const duel = field(roof({ points: 2 }), { seed, computerVehicle: 'runner' });
      const { state } = duel;
      const { terrain } = state;
      put(state.player, { x: UNDER.x, z: ROOF.z0 - 0.3 }, terrain); // its hull reaches in under the edge
      put(state.computer, { x: 25.5, z: 26.5 }, terrain);
      const dug = seed % 2 ? [cellOf(19, 26), cellOf(20, 26)] : [];
      for (const cell of dug) [terrain.height[cell], terrain.kind[cell], terrain.crater[cell]] = [2, Block.Scorched, 1];
      throwOnto(duel, 'player', [TOP]);
      const height = terrain.height.slice();
      const places = () => [state.player, state.computer].map(({ x, y, z }) => [x, y, z]);
      const were = places();
      const events = throwOnto(duel, 'computer', [TOP]);
      expect([ofType(events, 'slabFell').length, state.computer.id], `${seed}`).toEqual([1, 'runnerBike']);
      expect(terrain.height, `${seed}`).toEqual(height);
      expect(ROOF_CELLS.filter((cell) => terrain.kind[cell] !== (dug.includes(cell) ? Block.Scorched : Block.Rubble)), `${seed}`).toEqual([]);
      expect(places(), `${seed}`).toEqual(were);
      vi.restoreAllMocks();
    }
  });

  it('looks for no way over the ground, which it leaves as it was: a forecast may do it as often as it likes', () => {
    field();
    const { terrain } = generateMap(RANGE, mulberry32(1));
    const { slabs } = terrain.roof!;
    const { kind, crater } = terrain;
    const unread = { kind, crater, get height(): Uint8Array { throw new Error('it has looked at the heights'); } };
    expect(fallOnto({ terrain: unread }, slabs)).toEqual(ROOF_CELLS);
    expect(ROOF_CELLS.every((cell) => kind[cell] === Block.Rubble)).toBe(true);
  });

  it('may hang over ground as high as a copy of the match can tell of', () => {
    const duel = field((b) => {
      b.land(ROOF.x0 - 2, ROOF.x1 + 2, ROOF.z0 - 2, ROOF.z1 + 2, CELL_MAX, Block.Wood);
      roof({ bottom: CELL_MAX + 4, top: CELL_MAX + 5, points: 1 })(b);
    });
    throwOnto(duel, 'player', [{ ...UNDER, y: CELL_MAX + 5.6 }]);
    expect([isUp(duel.state), Math.max(...duel.state.terrain.height)]).toEqual([false, CELL_MAX]);
    expect(() => duel.save()).not.toThrow();
  });

  it('is saved, hashed and loaded as it is, and the roof is made anew', () => {
    const duel = field();
    throwOnto(duel, 'player', [TOP]);
    const [once, other] = [structuredClone(duel.save()), field()];
    const hash = duel.hash();
    expect(other.hash()).not.toBe(duel.hash());
    other.load(structuredClone(once));
    expect([other.hash(), other.state.terrain.roof]).toEqual([duel.hash(), duel.state.terrain.roof]);
    for (const side of ['computer', 'player'] as const) for (const one of [duel, other]) throwOnto(one, side, [TOP]);
    expect([other.hash(), isUp(other.state)]).toEqual([duel.hash(), false]);
    const down = structuredClone(duel.save());
    const third = field();
    third.load(structuredClone(down));
    expect([third.hash(), isUp(third.state), third.save()]).toEqual([duel.hash(), false, down]);
    third.load(structuredClone(once)); // and back again
    expect([isUp(third.state), third.state.terrain.roof!.slabs[0].left, third.hash()]).toEqual([true, 2, hash]);
    expect('roof' in once.terrain || 'roof' in once.state).toBe(false); // nothing of it is sent
  });

  it('by a salvo is nobody\'s doing, and takes who is under it all the same', () => {
    const { shots, events, state } = shotsOn(last());
    put(state.computer, UNDER);
    shots.land({ barrage: 'guns', cells: [cellOf(19, 25)], lands: 1, hidden: false });
    expect([harm(events), isUp(state)]).toEqual([[['computer', 'crushed']], false]);
  });
});

describe('what the computer makes of a roof', () => {
  const SMART = ['hard', 'hell'] as const;
  function thinks(difficulty: (typeof SMART)[number], style = {}, config: Partial<MatchConfig> = {}) {
    range([], undefined, [], [], Block.Wood, roof(style));
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty, ...config });
    const tactician = new Tactician(difficulty, state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3));
    return { state, tactician };
  }
  /** A weak roof within walls, so that there is no way out from under it. */
  const hall = (points: number) => (b: Builder) => {
    b.fill(19, 38, 22, 22, 9, Block.Brick);
    for (const x of [19, 38]) b.fill(x, x, 22, MAP_D - 1, 9, Block.Brick);
    b.slab(20, 37, 23, MAP_D - 1, { kind: Block.Metal, points });
  };
  const isUnderIt = (v: { x: number; z: number }) => ROOF_CELLS.includes(under(v));
  /** Or so near that it might be, where the match goes by the steps of a slower picture. */
  const isByIt = ({ x, z }: { x: number; z: number }) => [-0.045, 0.045].some((dx) => [-0.045, 0.045].some((dz) => isUnderIt({ x: x + dx, z: z + dz })));
  const endOf = (state: MatchState, plan: { x: number; z: number; distance: number } | null) => {
    const v = { ...state.computer };
    if (plan) for (let left = plan.distance; left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  };

  it('foresees what the match then does: where each shell comes down, and when the roof falls', () => {
    const forecasts: Forecast[] = [];
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation((_usual, forecast) => {
      forecasts.push(forecast());
      return null;
    });
    let falls = 0;
    for (const [i, playerShell] of (['shell', 'boulder', 'lance', 'rooster', 'mjolnir', 'sword', 'bomb1910'] as const).entries()) {
      for (const playerVehicle of ['trebuchet', 'mangonel'] as const) {
        for (const pitch of [0, 0.75, LOB.pitch]) {
          range([], undefined, [], [], Block.Wood, roof({ points: 1 }));
          const sim = createMatch({ playerVehicle, computerVehicle: 'ballista', playerShell, seed: 1 + i, map: RANGE, difficulty: 'hell' }, mulberry32(1 + i));
          const { state } = sim;
          put(state.player, pitch === LOB.pitch ? LOB.from : { x: 14.5, z: 26.5 }, state.terrain);
          put(state.computer, FAR, state.terrain);
          sim.endMove();
          sim.setAim(pitch === LOB.pitch ? LOB.yaw : EAST, pitch);
          sim.fire();
          const fell: number[] = [];
          const events: SimEvent[] = [];
          for (let step = 0; state.projectiles.length > 0; step++) {
            const now = sim.step(1 / 60, IDLE);
            events.push(...now);
            fell.push(...ofType(now, 'slabFell').map(() => step));
          }
          const say = `${playerVehicle} ${playerShell} ${pitch}`;
          const ahead = forecasts.at(-1)!;
          expect(ahead.impacts.map(({ pos }) => pos), say).toEqual(ofType(events, 'impact').map(({ pos }) => pos));
          expect(ahead.falls.map(({ step, parts }) => ({ step, parts })), say).toEqual(fell.map((step) => ({ step, parts: [{ cells: ROOF_CELLS, bottom: ROOF.bottom }] })));
          expect(state.terrain.roof!.slabs.length, say).toBe(1 - fell.length);
          falls += fell.length;
        }
      }
    }
    expect(falls).toBeGreaterThan(4);
  });

  it('a forecast leaves the roof of the match alone, and takes nobody under it', () => {
    const { shots, events, state } = shotsOn(field(roof({ points: 1 })));
    put(state.computer, UNDER);
    for (const cell of ROOF_CELLS) state.terrain.crater[cell] = 1; // so that its fall changes nothing of the ground
    for (const [i, pos] of [TOP, { ...FAR, y: 20 }].entries()) { // the second one comes down long after
      state.projectiles.push({ id: i + 1, owner: 'player', shell: 'shell', pos: { ...pos }, vel: { x: 0, y: 0, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false });
    }
    shots.load({ nextId: 3, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [1, 2].map((id) => ({ id, damage: 1000, throw: 0 })) });
    const { roof: before } = state.terrain;
    const { falls, lands } = shots.forecast(1 / 60);
    expect([falls.length, state.terrain.roof === before, events, isUp(state)]).toEqual([1, true, [], true]);
    expect(lands[0].roof!.slabs.length).toBe(1); // as it was at that moment
    expect(lands.at(-1)!.roof!.slabs.length).toBe(0);
  });

  it('hell gets out from under one that the shot in the air will bring down, and does not go under it', () => {
    for (const x of [19.5, 21, 26.5]) {
      range([], undefined, [], [], Block.Wood, roof({ points: 1 }));
      const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'trebuchet', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
      const { state } = sim;
      put(state.computer, { x, z: 25.5 }, state.terrain);
      put(state.player, LOB.from, state.terrain);
      sim.endMove();
      sim.setAim(LOB.yaw, LOB.pitch);
      sim.fire();
      const events = runUntil(sim, () => state.phase !== 'flight' || state.projectiles.length === 0);
      expect([ofType(events, 'slabFell').length, harm(events), isUnderIt(state.computer)], `${x}`).toEqual([1, [], false]);
      vi.restoreAllMocks();
    }
  });

  it('hard does not dodge under one that the player can bring down, with this shot or a later one, and does under one that it cannot', () => {
    const dodged = (points: number, side: number, playerShell: ShellId = 'bomb1910') => {
      const rolls: number[] = [];
      range([], undefined, [], [], Block.Wood, roof({ points }));
      const sim = createMatch({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell, difficulty: 'hard' }, () => rolls.shift() ?? 0.5);
      const { state } = sim;
      put(state.computer, { x: 16.3, z: 26.5 }, state.terrain);
      put(state.player, { x: 16.3, z: 36.5 }, state.terrain);
      state.computer.hp = state.computer.maxHp / 2;
      sim.endMove();
      sim.setAim(Math.PI, 0.05);
      rolls.push(0.1, side); // it dodges, to this side
      sim.fire();
      const seen: boolean[] = [];
      for (let i = 0; i < 90 && state.projectiles.length > 0; i++) {
        sim.step(1 / 60, IDLE);
        seen.push(isUnderIt(state.computer));
      }
      vi.restoreAllMocks();
      return seen.includes(true);
    };
    expect([0.1, 0.9].map((side) => dodged(9, side))).toContain(true);
    expect([0.1, 0.9].map((side) => dodged(3, side))).toEqual([false, false]);
    expect([0.1, 0.9].map((side) => dodged(9, side, 'shell'))).toContain(true);
    expect([0.1, 0.9].map((side) => dodged(3, side, 'shell'))).toEqual([false, false]); // the next one may be a 1910
  });

  it.each(SMART)('%s leaves one that the player can bring down, and does not stop under one', (difficulty) => {
    const { state, tactician } = thinks(difficulty);
    put(state.computer, UNDER, state.terrain);
    put(state.player, { x: 50.5, z: 26.5 }, state.terrain);
    const plan = tactician.planDrive();
    expect(plan).not.toBe(null);
    expect(isUnderIt(endOf(state, plan))).toBe(false);
  });

  /** Where the computer has stopped with its middle inside the roof when it went by the end of the coarse steps of its plan. */
  it.each<[VehicleId, VehicleId, ShellId, points: number, walls: string, from: [number, number], player: [number, number]]>([
    ['quarryback', 'mangonel', 'bomb1910', 1, 'north south', [22.449844972230494, 27.78598921559751], [32.52053278312087, 33.95495553081855]],
    ['mangonel', 'mortar', 'shell', 1, 'south', [20.834820824675262, 26.759293475188315], [24.680186415091157, 24.642540261149406]],
    ['howitzer', 'tiger2', 'shell', 1, 'north south', [25.576606054790318, 26.29942399263382], [19.350830317940563, 25.010437502525747]],
    ['mortar', 'abrams', 'lance', 2, 'south', [23.81555418483913, 28.49374938197434], [29.868633991107345, 25.915188137441874]],
    ['quarryback', 'abrams', 'bomb1910', 2, 'north south', [20.597411730326712, 27.827844134531915], [35.197650853544474, 22.957099124789238]],
    ['mangonel', 'abrams', 'shell', 3, 'north', [23.10318360524252, 26.92292503453791], [26.499197248369455, 28.204949499107897]], // a block apart, along the other vehicle
  ])('%s stops clear of the edge of a weak one, though the match drives it in smaller steps', (computerVehicle, playerVehicle, playerShell, points, walls, [x, z], [px, pz]) => {
    for (const difficulty of SMART) {
      range([], undefined, [], [], Block.Wood, (b) => {
        roof({ points })(b);
        if (walls.includes('north')) b.fill(18, 27, 22, 23, 7, Block.Brick);
        if (walls.includes('south')) b.fill(18, 27, 29, 30, 7, Block.Brick);
      });
      const { state } = createSim({ seed: 1, map: RANGE, playerVehicle, computerVehicle, playerShell, difficulty });
      put(state.computer, { x, z }, state.terrain);
      put(state.player, { x: px, z: pz }, state.terrain);
      state.shellChangesLeft = 1;
      for (const cooldown of [0, 1]) {
        state.beamCooldown.computer = cooldown;
        const plan = new Tactician(difficulty, state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)).planDrive();
        expect([plan !== null, isByIt(endOf(state, plan))], `${difficulty} ${cooldown}`).toEqual([true, false]);
      }
      vi.restoreAllMocks();
    }
  });

  it.each<[VehicleId, VehicleId, points: number, x: number, z: number, px: number, pz: number]>([
    ['mangonel', 'quarryback', 2, 25.526786937844008, 25.121160495094955, 26.896493026055396, 28.37538692355156],
    ['trebuchet', 'ballista', 1, 21.89019581861794, 25.617272777482867, 17.357760954648256, 26.501121560111642],
  ])('hell, a %s, gets clear of the edge of one too as it keeps away from the player', (computerVehicle, playerVehicle, points, x, z, px, pz) => {
    range([], undefined, [], [], Block.Wood, (b) => {
      roof({ points })(b);
      b.fill(18, 27, 22, 23, 7, Block.Brick);
    });
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle, computerVehicle, playerShell: 'shell', difficulty: 'hell' });
    put(state.computer, { x, z }, state.terrain);
    put(state.player, { x: px, z: pz }, state.terrain);
    const plan = new Tactician('hell', state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)).retreat();
    expect([plan !== null, isByIt(endOf(state, plan))]).toEqual([true, false]);
  });

  /** Cells of a salvo from which only the roof itself is a shelter. */
  const AROUND = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell).filter((cell) => {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    return ROOF_CELLS.includes(cell) || x < ROOF.x0 - 2 || x > ROOF.x1 + 2 || z < ROOF.z0 - 2 || z > ROOF.z1 + 2;
  });

  it.each(SMART)('%s takes shelter from a salvo under a strong one, never under a weak one', (difficulty) => {
    let [strong, weak] = [0, 0];
    for (let x = 14; x <= 32; x += 1.5) {
      for (let z = 22; z <= 31; z += 1.5) {
        const ends = [9, 1].map((points) => {
          const { state, tactician } = thinks(difficulty, { points });
          put(state.player, { x: 56.5, z: 26.5 }, state.terrain);
          state.salvos = [{ barrage: 'guns', cells: AROUND, lands: 3, hidden: false }];
          put(state.computer, { x, z }, state.terrain);
          const plan = tactician.planDrive();
          vi.restoreAllMocks();
          return plan !== null && isUnderIt(endOf(state, plan));
        });
        if (ends[0]) strong++;
        if (ends[1]) weak++;
      }
    }
    expect(strong).toBeGreaterThan(0);
    expect(weak).toBe(0);
  }, 180_000);

  it.each(SMART)('%s does not take a weak roof for shelter from a train, and passes under it to a place beyond', (difficulty) => {
    let [strong, weak, through] = [0, 0, 0];
    // With both of them, a salvo and low walls before its mouths, there is no other place near; with one there is, across the roof.
    for (const tracks of [['line', 'other'], ['line']]) for (let x = 19; x <= 27; x += 2) {
      const isShutIn = tracks.length > 1;
      if (isShutIn && x !== 25) continue;
      for (let z = 22; z <= 31; z += 1.5) {
        for (const points of [9, 1]) {
          range([], undefined, [], [line({ lanes: [29, 37] }), line({ id: 'other', lanes: [11, 23] })], Block.Wood, (b) => {
            roof({ points })(b);
            if (isShutIn) for (const [x0, x1] of [[15, 17], [28, 37]]) b.fill(x0, x1, 24, 28, 5, Block.Brick);
          });
          const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty });
          state.trains = tracks.map((track) => ({ track, direction: 1, arrives: state.turnNumber + 1, hidden: false }));
          if (isShutIn) state.salvos = [{ barrage: 'guns', cells: AROUND, lands: 3, hidden: false }];
          put(state.player, { x: 56.5, z: 26.5 }, state.terrain);
          put(state.computer, { x, z }, state.terrain);
          const { ground, tracks: laid } = generateMap(RANGE, mulberry32(1));
          const plan = new Tactician(difficulty, state, mulberry32(1), ground, laid).planDrive();
          vi.restoreAllMocks();
          if (!plan) continue;
          const end = endOf(state, plan);
          if (isUnderIt(end)) points === 9 ? strong++ : weak++;
          else if (points === 1 && [0.25, 0.5, 0.75].some((part) => isUnderIt({ x: x + (end.x - x) * part, z: z + (end.z - z) * part })) && !isUnderIt({ x, z })) through++;
        }
      }
    }
    expect(strong).toBeGreaterThan(0);
    expect(weak).toBe(0);
    expect(through).toBeGreaterThan(0);
  });

  it.each(SMART)('%s goes where it is the best under a weak roof that it cannot get out from under', (difficulty) => {
    range([], undefined, [], [], Block.Wood, hall(1));
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty });
    put(state.player, { x: 56.5, z: 26.5 }, state.terrain);
    put(state.computer, { x: 28.5, z: 31.5 }, state.terrain);
    const cells = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell).filter((cell) => Math.hypot((cell % MAP_W) - 28, Math.floor(cell / MAP_W) - 31) < 3);
    for (const cell of cells) state.burning.push({ cell, until: 99 });
    const plan = new Tactician(difficulty, state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)).planDrive();
    const end = endOf(state, plan);
    expect(state.terrain.roof!.top[under(end)]).toBe(8);
    expect(cells).not.toContain(under(end)); // out of the fire at least
  });

  it('hell keeps away from the player past a weak roof or up to it, and not under it', () => {
    range([], undefined, [], [], Block.Wood, (b) => {
      for (const x of [21, 25]) b.fill(x, x, 18, MAP_D - 1, 9, Block.Brick); // a narrow lane, with the player at its end
      b.slab(22, 24, 24, 28, { kind: Block.Metal, points: 1 });
    });
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty: 'hell' });
    for (const z of [30.2, 31, 32]) {
      put(state.player, { x: 23.5, z: z + 3.8 }, state.terrain);
      put(state.computer, { x: 23.5, z }, state.terrain);
      const plan = new Tactician('hell', state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)).retreat();
      expect(plan, `${z}`).not.toBe(null);
      expect(state.terrain.roof!.top[under(endOf(state, plan))], `${z}`).toBe(0);
    }
  });

  it('hell gets out from under a weak one past the player, when the only way out leads nearer to it', () => {
    range([], undefined, [], [], Block.Wood, (b) => {
      for (const x of [21, 25]) b.fill(x, x, 22, MAP_D - 1, 9, Block.Brick);
      b.slab(22, 24, 23, MAP_D - 1, { kind: Block.Metal, points: 1 });
    });
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty: 'hell' });
    const plans = [[25, 19.5], [25.5, 20]].map(([z, playerZ]) => {
      put(state.player, { x: 23.5, z: playerZ }, state.terrain);
      put(state.computer, { x: 23.5, z }, state.terrain);
      const tactician = new Tactician('hell', state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3));
      const [away, plan] = [tactician.retreat(), tactician.planDrive()];
      const end = endOf(state, plan);
      return [away, plan !== null, state.terrain.roof!.top[under(end)], Math.abs(end.z - playerZ) < z - playerZ];
    });
    expect(plans).toEqual([[null, true, 0, true], [null, true, 0, true]]);
  });

  it.each(SMART)('%s throws no 1910 that brings down the roof that it is under, however far that goes off, nor a Shell', (difficulty) => {
    const chosen = (points: number, computerVehicle: VehicleId = 'howitzer') => {
      range([], undefined, [], [], Block.Wood, (b) => {
        b.fill(17, 18, 0, MAP_D - 1, 30, Block.Brick); // nothing gets over it
        b.slab(19, 38, 24, 28, { kind: Block.Metal, points });
      });
      const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle, playerShell: 'shell', difficulty });
      put(state.player, { x: 8.5, z: 26.5 }, state.terrain);
      put(state.computer, { x: 36.5, z: 26.5 }, state.terrain);
      const shell = new Tactician(difficulty, state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)).chooseShell();
      vi.restoreAllMocks();
      return shell;
    };
    expect([chosen(9), chosen(4), chosen(3), chosen(1)]).toEqual(['bomb1910', 'bomb1910', 'shell', 'lance']);
  });

  it.each(SMART)('%s counts every marked salvo that reaches a roof once, before it takes that for shelter', (difficulty) => {
    const { state, tactician } = thinks(difficulty, { points: 3 });
    state.shellChangesLeft = 0; // a throw takes one point
    put(state.computer, UNDER, state.terrain);
    put(state.player, { x: 56.5, z: 26.5 }, state.terrain);
    const guns = (cells: number[], hidden = false) => ({ barrage: 'guns', cells, lands: 3, hidden });
    const on = guns([under(UNDER), under({ x: 20, z: 25 }), under({ x: 26, z: 27 })]);
    const threatened = (...salvos: MatchState['salvos']) => {
      state.salvos = salvos;
      return (tactician as unknown as { isThreatened(v: VehicleState): boolean }).isThreatened(state.computer);
    };
    expect([threatened(), threatened(on), threatened(on, guns([under(FAR)])), threatened(on, guns([under(UNDER)], true))]).toEqual([false, false, false, false]);
    expect([threatened(on, on), threatened(on, guns([under({ x: 27, z: 28 })]))]).toEqual([true, true]);
    state.salvos = [on, on];
    const plan = tactician.planDrive();
    expect([plan !== null, isUnderIt(endOf(state, plan))]).toEqual([true, false]);
  });

  it('hell counts them where they come down once the shot in the air has: through a roof that this has dropped', () => {
    const { state, tactician } = thinks('hell', { bottom: 4, top: 5, points: 2 });
    state.shellChangesLeft = 0;
    put(state.computer, UNDER, state.terrain);
    const { slabs } = state.terrain.roof!;
    const high = { ...slabs[0], cells: ROOF_CELLS.map((cell) => cell + 10), bottom: 14, top: 15 }; // right beside it
    const land = (...all: typeof slabs) => {
      const [bottom, top] = [new Uint8Array(MAP_W * MAP_D), new Uint8Array(MAP_W * MAP_D)];
      for (const slab of all) for (const cell of slab.cells) [bottom[cell], top[cell]] = [slab.bottom, slab.top];
      const isFallen = (cell: number) => all.length === 1 && high.cells.includes(cell);
      return { ...state.terrain, kind: state.terrain.kind.map((kind, cell) => (isFallen(cell) ? Block.Rubble : kind)), roof: { ...state.terrain.roof!, bottom, top, slabs: all } };
    };
    state.terrain = land(slabs[0], high);
    state.salvos = [{ barrage: 'guns', cells: [cellOf(28, 26)], lands: 3, hidden: false }];
    const { isUnderWeakRoof } = tactician as unknown as { isUnderWeakRoof(v: VehicleState, terrain?: Terrain): boolean };
    const isWeak = (terrain?: Terrain) => isUnderWeakRoof.call(tactician, state.computer, terrain);
    expect([isWeak(), isWeak(land(slabs[0]))]).toEqual([false, true]);
  });

  it.each(SMART)('%s does not bring down the roof over itself by the error of its aim either', (difficulty) => {
    let shots = 0;
    for (const [at, x] of [[19.5, 36.5], [21.5, 36.5], [23.5, 36.5], [26.5, 30.5]]) {
      for (let seed = 1; seed <= 25; seed++) {
        range([], undefined, [], [], Block.Wood, roof({ points: 1 }));
        const { state } = createSim({ seed, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'trebuchet', playerShell: 'shell', difficulty });
        vi.restoreAllMocks();
        const tactician = new Tactician(difficulty, state, mulberry32(seed), new Uint8Array(MAP_W * MAP_D).fill(3));
        put(state.computer, { x: at, z: 26.5 }, state.terrain);
        put(state.player, { x, z: 21.5 }, state.terrain); // the house is right behind it
        state.beamCooldown.computer = 3;
        const shell = tactician.chooseShell();
        const { yaw, pitch } = tactician.aim(shell);
        if (shell !== 'bomb1910' && shell !== 'boulder') continue; // the others take no points
        shots++;
        const { player, terrain, obstacles } = state;
        const from = launchPoint({ ...state.computer, yaw, pitch }, player, terrain, obstacles);
        const vel = scale(direction(yaw, pitch), MUZZLE_SPEED);
        const end = shell === 'bomb1910' ? predictBomb(from, vel, player, terrain, obstacles).at(-1)! : landingOf(traceShot(from, vel, terrain, player, undefined, obstacles));
        expect(reachesSlab(terrain.roof!.slabs[0], end, shell === 'bomb1910' ? 5 : 2), `from ${at} to ${x}, seed ${seed}, ${shell}`).toBe(false);
      }
    }
    expect(shots).toBeGreaterThan(20);
  });

  it('asks once for what is bad about a place, whatever that is worth', () => {
    const { state, tactician } = thinks('hell', { points: 9 });
    put(state.player, { x: 50.5, z: 26.5 }, state.terrain);
    put(state.computer, BESIDE, state.terrain);
    state.salvos = [{ barrage: 'guns', cells: [under(BESIDE)], lands: 3, hidden: false }];
    const inside = tactician as unknown as { worth(v: VehicleState, wasHit: boolean): number; inMarkedBlast(v: VehicleState): boolean; hasArc(v: VehicleState): boolean };
    const [marked, arc] = [vi.spyOn(inside, 'inMarkedBlast'), vi.spyOn(inside, 'hasArc')];
    expect(inside.worth(state.computer, false)).toBeLessThan(6);
    expect([arc.mock.calls.length, marked.mock.calls.length]).toEqual([1, 1]);
  });

  it('hell does not dodge to a place under one that is weak once the shot is down, unless there is no other', () => {
    const dodges = (points: number, from: { x: number; z: number }, isShutIn = false) => {
      range([], undefined, [], [], Block.Wood, isShutIn ? hall(points) : roof({ points }));
      const duel = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
      const { state } = duel;
      put(state.computer, from, state.terrain);
      const aside = from.z + (from.z > UNDER.z ? 0.4 : -0.4); // so that the way to the roof is the shorter one
      put(state.player, { x: isShutIn ? 21.5 : 52.5, z: aside }, state.terrain);
      duel.endMove();
      duel.setAim(isShutIn ? EAST : -EAST, solvePitch(state.player, { x: from.x, y: 4, z: aside }, false));
      duel.fire();
      const { hp } = state.computer;
      runUntil(duel, () => state.phase !== 'flight' || state.projectiles.length === 0);
      const end = { ...state.computer };
      const isOver = state.terrain.roof!.top[under(end)] > 0;
      vi.restoreAllMocks();
      return { isOver, isHit: end.hp < hp, moved: Math.hypot(end.x - from.x, end.z - from.z) };
    };
    const spots = Array.from({ length: 12 }, (_, i) => ({ x: 19 + (i % 6) * 1.6, z: i < 6 ? 29.3 : 23.7 }));
    const over = (points: number) => spots.filter((spot) => dodges(points, spot).isOver).length;
    expect(over(9)).toBeGreaterThan(0);
    expect(over(3)).toBe(0); // the player can still change to a 1910
    const only = dodges(3, { x: 35, z: 30.5 }, true);
    expect([only.isOver, only.isHit, only.moved > 0.5]).toEqual([true, false, true]);
  });

  it('a forecast tells what points the roof has left once the shots are down', () => {
    const { shots, state } = shotsOn(field(roof({ points: 5 })));
    state.projectiles.push({ id: 1, owner: 'player', shell: 'shell', pos: { ...TOP }, vel: { x: 0, y: 0, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false });
    shots.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0 }] });
    expect([shots.forecast(1 / 60).after.roof!.slabs[0].left, state.terrain.roof!.slabs[0].left]).toEqual([4, 5]);
  });

  it.each(SMART)('%s knows by the shell of the player, and the swaps that it has left, which one is weak', (difficulty) => {
    const { state, tactician } = thinks(difficulty, { points: 6 }, { playerShell: 'lance' });
    state.shellChangesLeft = 0;
    put(state.computer, UNDER);
    put(state.player, { x: 50.5, z: 26.5 });
    const threatened = () => (tactician as unknown as { isThreatened(v: VehicleState): boolean }).isThreatened(state.computer);
    const left = (points: number) => {
      const { roof: over } = state.terrain;
      state.terrain.roof = { ...over!, falls: over!.falls.map((fall) => ({ ...fall, left: points })) };
      return threatened();
    };
    expect([left(6), left(3), left(1)]).toEqual([false, false, true]);
    state.shellChangesLeft = 1; // for the 1910 shell
    expect([left(6), left(3)]).toEqual([false, true]);
    put(state.computer, BESIDE);
    expect(left(1)).toBe(false);
  });

  it.each(SMART)('%s knows that a salvo that is marked over a roof does not hurt it under that, and in the open it does', (difficulty) => {
    const { state, tactician } = thinks(difficulty, { points: 9 });
    state.salvos = [{ barrage: 'guns', cells: [under(UNDER), under(BESIDE)], lands: 3, hidden: false }];
    const marked = (spot: { x: number; z: number }) => {
      put(state.computer, spot, state.terrain);
      return (tactician as unknown as { inMarkedBlast(v: VehicleState): boolean }).inMarkedBlast(state.computer);
    };
    expect([marked({ x: UNDER.x, z: 27.5 }), marked(BESIDE)]).toEqual([false, true]);
  });
});

it('a whole match on a map with roofs is the same twice, salvos and all', () => {
  const play = () => {
    range([guns([cellOf(20, 26), cellOf(24, 25), cellOf(HOUSE.x0, HOUSE.z0)])], undefined, [cellOf(21, 27)], [], Block.Grass, roof());
    const sim = createSim({ seed: 5, map: RANGE, playerVehicle: 'mangonel', computerVehicle: 'runner', playerShell: 'boulder', difficulty: 'hell' });
    const events: SimEvent[] = [];
    for (let turn = 0; turn < 12 && sim.state.phase !== 'over'; turn++) {
      sim.endMove();
      sim.setAim(EAST + (turn % 3) * 0.1, 0.4);
      sim.fire();
      events.push(...runUntil(sim, () => sim.state.phase === 'over' || (sim.state.turn === 'player' && sim.state.phase === 'move')));
    }
    vi.restoreAllMocks();
    return { events, terrain: sim.state.terrain };
  };
  const [a, b] = [play(), play()];
  expect(b).toEqual(a);
  expect(ofType(a.events, 'slabHit').length + ofType(a.events, 'slabFell').length).toBeGreaterThan(0);
});

it('nothing that falls is left waiting: its tanks burst, their fireballs land, and the turn goes on', () => {
  const tank = cellOf(20, 25);
  const duel = field(roof({ points: 1 }), {}, [tank]);
  const { state } = duel;
  put(state.player, FAR);
  throwAt(duel, 'player', [TOP]);
  const events: SimEvent[] = [];
  stepWhile(() => isUp(state), () => events.push(...duel.step(1 / 60, STILL)));
  expect(state.projectiles.map(({ fragment, fuel }) => [fragment, fuel])).toEqual(Array.from({ length: 4 }, () => [true, tank]));
  expect([state.phase, state.turnNumber, duel.save().collapsed]).toEqual(['flight', 1, [1]]);
  const after: SimEvent[] = [];
  stepWhile(() => state.turnNumber === 1, () => after.push(...duel.step(1 / 60, STILL)));
  expect([ofType(after, 'impact').length, at(after, 'slabFell', 'slabHit', 'fuelBroken')]).toEqual([4, []]);
  expect([state.turn, state.phase, state.projectiles, duel.save().shots.payloads]).toEqual(['computer', 'move', [], []]);
});
