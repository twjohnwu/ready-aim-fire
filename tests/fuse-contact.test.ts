// What a 1910 shell comes against, and when: on the way itself, so that the match, the way foretold for one and the copy of a whole throw agree.
import { describe, expect, it } from 'vitest';
import { GRAVITY, MUZZLE_SPEED, PITCH_MIN } from '../src/contract';
import type { MatchState, Vec3, VehicleState } from '../src/contract';
import { TANK } from '../src/render/hazards';
import { hydrantModel } from '../src/render/hydrants';
import { direction, flightAt, launchPoint, scale, TICK } from '../src/sim/ballistics';
import { lightersOf } from '../src/sim/contact';
import { FUEL_SHAPE } from '../src/sim/fuel';
import { hitPart } from '../src/sim/hit';
import { HYDRANT_SHAPE } from '../src/sim/hydrants';
import { VEHICLES } from '../src/sim/data';
import { BOMB_FUSE, isFuseLit, landBomb } from '../src/sim/projectile';
import { refreshVehicle } from '../src/sim/vehicle';
import { bombs, follow } from './bombs';
import { ofType, stepWhile } from './helpers';
import { cellOf, HOUSE } from './range';

const FLOOR = 3;
const FAST = { x: 20, y: 0, z: 0 };
const gone = (v: VehicleState): VehicleState => ({ ...v, x: -1000 });
/** Seconds until a lone shot from here is first touched by something, with all that is in this match but the computer. */
const touchOf = (state: MatchState, from: Vec3, vel: Vec3, target = gone(state.computer)) => (
  landBomb(from, vel, target, state.terrain, state.obstacles, undefined, lightersOf(state)).time - BOMB_FUSE
);

describe('a hydrant that is whole and a fuel tank', () => {
  const POST = cellOf(45, 8);
  const [MIDDLE, LANE] = [45.5, 8.5];
  const LAID: Record<'hydrant' | 'fuel tank', { shape: typeof HYDRANT_SHAPE | typeof FUEL_SHAPE; set: (state: MatchState) => void }> = {
    hydrant: { shape: HYDRANT_SHAPE, set: (state) => void (state.hydrants = { whole: [POST], jets: [] }) },
    'fuel tank': { shape: FUEL_SHAPE, set: (state) => void (state.fuel = [POST]) },
  };
  /** With the vehicle that has thrown it out of its way. */
  const beside = (kind: keyof typeof LAID) => (state: MatchState) => {
    LAID[kind].set(state);
    state.player.z = 14.5;
  };

  it('take up as much as they are drawn with', () => {
    const round = (n: number) => Number(n.toFixed(6));
    const hydrant = hydrantModel(true).parts;
    const tank = TANK.map(([, [x, y, z], [w, h, d]]) => ({ x0: x - w / 2, x1: x + w / 2, y1: y + h / 2, z0: z - d / 2, z1: z + d / 2 }));
    for (const [parts, { x, z, high }] of [[hydrant, HYDRANT_SHAPE], [tank, FUEL_SHAPE]] as const) {
      const least = (key: 'x0' | 'z0') => round(Math.min(...parts.map((part) => part[key])));
      const most = (key: 'x1' | 'y1' | 'z1') => round(Math.max(...parts.map((part) => part[key])));
      expect([least('x0'), most('x1'), least('z0'), most('z1'), most('y1')]).toEqual([...x, ...z, high]);
    }
  });

  it.each(['hydrant', 'fuel tank'] as const)('a %s lights the shell that flies through it, which it stops as little as any shot, and no other', (kind) => {
    const [{ shape }, set] = [LAID[kind], beside(kind)];
    const shot = (y: number, z = LANE) => ({ x: 43, y: FLOOR + y, z, vel: FAST });
    const through = follow(bombs([shot(shape.high / 2 + 0.05)], set));
    const at = through.way[through.first];
    expect([at.rolling, at.vel.x, at.pos.x < 46]).toEqual([false, 20, true]);
    const time = (MIDDLE + shape.x[0] - 43) / 20;
    expect(touchOf(bombs([], set).state, shot(shape.high / 2 + 0.05), FAST)).toBeCloseTo(time, 6);
    expect(through.first).toBe(Math.ceil(time / TICK - 1e-9) - 1);
    for (const past of [shot(shape.high + 0.1), shot(shape.high / 2 + 0.05, LANE + shape.z[1] + 0.05)]) {
      const { way, first } = follow(bombs([past], set));
      expect([way[first].rolling, way[first].pos.x > 46]).toEqual([true, true]);
    }
  });

  it('that has burst takes the shell in its jet, and lights nothing', () => {
    const { shots, state, events } = bombs([{ x: 43, y: FLOOR + 0.4, z: LANE, vel: FAST }], (s) => {
      s.hydrants = { whole: [], jets: [{ cell: POST, until: 9 }] };
      s.terrain.jets = [POST];
    });
    const seen = new Set<number>();
    stepWhile(() => state.projectiles.length > 0, () => {
      shots.step(TICK);
      for (const { fuse } of state.projectiles) seen.add(fuse);
    });
    expect([[...seen], ofType(events, 'shotLost').length, ofType(events, 'impact').length]).toEqual([[BOMB_FUSE], 1, 0]);
  });
});

describe('a hull', () => {
  it('is touched by a shell that only cuts off a corner of it between two steps, at the moment at which it does', () => {
    const { state } = bombs([]);
    const { computer } = state;
    const vel = { x: 20 * Math.SQRT1_2, y: 0, z: 20 * Math.SQRT1_2 };
    // Past the front corner of the vehicle, by ways side by side: those that are in it for less than a collision step.
    let clips = 0;
    for (let off = 0; off < 4; off += 0.02) {
      const from = { x: computer.x - 3 + off, y: computer.y + 0.7, z: computer.z - 3 - off };
      const within: number[] = [];
      for (let time = 0; time < 0.6; time += 1e-4) if (hitPart(computer, flightAt(from, vel, time))) within.push(time);
      const cut = within.length > 0 ? 20 * (within.at(-1)! - within[0]) : 0;
      if (cut < 0.02 || cut > 0.1) continue;
      for (let late = 0; late < 0.007; late += 0.001) { // wherever the steps of the shot begin
        const start = flightAt(from, vel, late);
        const speed = { ...vel, y: -GRAVITY * late };
        clips++;
        expect(Math.abs(touchOf(state, start, speed, computer) - (within[0] - late)), `${off} ${late}`).toBeLessThan(2e-4);
      }
    }
    expect(clips).toBeGreaterThan(5);
  });

  it('of its own lights a shell that begins in the barrel and comes against the body, before that reaches the lip of the ground in front', () => {
    const { state } = bombs([]);
    const { terrain, computer } = state;
    for (let x = 42; x < 49; x++) terrain.height[cellOf(x, 22)] = FLOOR + 3;
    const { parts } = VEHICLES.abrams;
    let cases = 0;
    for (let z = 20.26; z < 20.33; z += 0.005) { // the barrel is shortened by the lip, and ends just over the front of the body
      const own: VehicleState = { ...state.player, id: 'abrams', x: 45.5, y: FLOOR, z, heading: 0, yaw: 0, pitch: PITCH_MIN, deck: undefined };
      const inBody = (p: Vec3) => parts.some(({ role, center, size }) => (
        role === 'body' && [p.x - own.x, p.y - own.y, p.z - own.z].every((d, axis) => Math.abs(d - center[axis]) <= size[axis] / 2)
      ));
      const from = launchPoint(own, gone(computer), terrain);
      const vel = scale(direction(own.yaw, own.pitch), MUZZLE_SPEED);
      let time = 0;
      while (!inBody(flightAt(from, vel, time)) && flightAt(from, vel, time).z < 22) time += 1e-5;
      if (time === 0 || !inBody(flightAt(from, vel, time))) continue;
      cases++;
      expect(landBomb(from, vel, gone(computer), terrain, [], undefined, { own }).time - BOMB_FUSE, `${z}`).toBeCloseTo(time, 4);
    }
    expect(cases).toBeGreaterThan(5);
  });

  it('throws a shell back from where that has met it, and nothing beside its way there lights it sooner', () => {
    const { state } = bombs([]);
    const { computer, terrain } = state;
    state.obstacles = [43, 44, 45].map((x) => ({ kind: 'sword', cell: cellOf(x, 19) })); // it flies past them, by a hair
    Object.assign(computer, { id: 'abrams', z: 21.2, heading: Math.PI / 2, yaw: Math.PI / 2 });
    let met = 0;
    for (let x = 46; x < 48; x += 0.25) {
      Object.assign(computer, { x });
      refreshVehicle(computer, terrain);
      for (let late = 0; late < 0.15; late += 0.02) {
        const from = { x: 41 + late, y: FLOOR + 0.9, z: 20.0005 };
        let time = 0;
        while (time < 0.4 && !hitPart(computer, flightAt(from, FAST, time))) time += 1e-4;
        if (time >= 0.4) continue;
        met++;
        expect(landBomb(from, FAST, computer, terrain, state.obstacles).time - BOMB_FUSE, `${x} ${late}`).toBeGreaterThan(time - 2e-4);
      }
    }
    expect(met).toBeGreaterThan(20);
  });
});

describe('a building', () => {
  const TOP = 8;
  const LANE = HOUSE.z0 + 2.5;

  it('is met on its side by a shell that has come below the roof beside it, also when it is over that as the step begins', () => {
    // It is level with the roof after 0.001 s, and at the wall after 0.004.
    const start = { x: HOUSE.x0 - 0.02, y: TOP + 0.02, z: LANE, vel: { x: 5, y: -19, z: 0 } };
    const game = bombs([start]);
    expect(touchOf(game.state, start, start.vel)).toBeCloseTo(0.004, 6);
    const { way } = follow(game);
    expect([way[0].rolling, way[0].vel.x]).toEqual([false, 5 * -0.25]);
    expect(Math.max(...way.map(({ pos }) => pos.x))).toBeLessThan(HOUSE.x0);
    expect(way.at(-1)!.pos.y).toBe(FLOOR);
  });

  it('and on its roof by one that is still over that at the wall', () => {
    const start = { x: HOUSE.x0 - 0.02, y: TOP + 0.1, z: LANE, vel: { x: 5, y: -19, z: 0 } };
    const game = bombs([start]);
    expect(touchOf(game.state, start, start.vel)).toBeCloseTo((-19 + Math.sqrt(19 ** 2 + 2 * GRAVITY * 0.1)) / GRAVITY, 6);
    const { way } = follow(game);
    expect([way[0].rolling, way[0].pos.y]).toEqual([true, TOP]);
  });

  it('and at a corner that is only cut off between two steps', () => {
    const { state } = bombs([]);
    const vel = { x: 20 * Math.SQRT1_2, y: 0, z: 20 * Math.SQRT1_2 };
    for (let late = 0; late < 0.1; late += 0.013) {
      // Past the corner in the south-west, for 0.04 blocks of its way in the building.
      const from = { x: HOUSE.x0 - 1 + late, y: 6, z: HOUSE.z0 + 4 - 1 - 0.028 + late };
      expect(touchOf(state, from, vel), `${late}`).toBeCloseTo((1 - late) / vel.x, 4);
    }
  });
});

describe('the time that a jet leaves a 1910 shell', () => {
  const JET = cellOf(45, 8);
  const wet = () => {
    const { state } = bombs([]);
    state.terrain.jets = [JET];
    return state;
  };
  const endOf = (from: Vec3, vel: Vec3) => {
    const state = wet();
    return landBomb(from, vel, gone(state.computer), state.terrain);
  };

  it('is none for one that begins in it, and else until it comes into that', () => {
    expect(endOf({ x: 45.4, y: 5, z: 8.5 }, FAST)).toMatchObject({ time: 0, by: 'jet', isDud: true });
    for (const x of [43, 43.03, 43.06, 43.1]) expect(endOf({ x, y: 5, z: 8.5 }, FAST).time).toBeCloseTo((45 - x) / 20, 6);
  });

  it('also for one that rolls there', () => {
    for (const far of [0.5, 0.53, 0.56, 0.6]) {
      const { time, by, pos } = endOf({ x: 45 - far, y: FLOOR, z: 8.5 }, { x: 20, y: 0, z: 0 }); // it lands at once, and keeps 7 blocks a second
      expect([by, pos.x]).toEqual(['jet', 45]);
      expect(Math.abs(time - (7 - Math.sqrt(49 - 2 * 3 * far)) / 3), `${far}`).toBeLessThan(1e-3);
    }
  });
});

describe('the cue of the fuse', () => {
  it('begins when what is shown of the shell has touched something, not when its body has, which is ahead of that', () => {
    const start = { x: 45, y: 6.53, z: 8.5, vel: { x: 3, y: 0, z: 0 } };
    const lands = Math.sqrt((2 * (start.y - FLOOR)) / GRAVITY);
    for (const early of [1e-4, 1e-3, 5e-3]) {
      const { state, shots } = bombs([start]);
      const [shot] = state.projectiles;
      shots.step(lands - early);
      expect([isFuseLit(shot), shot.pos.y > FLOOR], `${early} s before`).toEqual([false, true]);
      shots.step(early + 1e-4);
      expect(isFuseLit(shot), 'after').toBe(true);
    }
  });
});

describe('a throw at a vehicle that stays where it is', () => {
  const place = (step: number, { x, y, z }: Vec3) => [step, ...[x, y, z].map((n) => Number(n.toFixed(6)))];
  /** Over the computer: one that falls onto it, one that passes just beside it, and one far off. */
  const over = (at: { x: number; z: number }) => [
    { x: at.x + 0.3, y: 9, z: at.z + 0.2 }, { x: at.x + 6, y: FLOOR + 1.2, z: at.z + 2.75, vel: { x: -14, y: 2, z: 0 } }, { x: 45, y: 9, z: 12.5 },
  ];
  const run = (game: ReturnType<typeof bombs>) => {
    const { state, shots, events } = game;
    const live: number[][] = [];
    for (let step = 0; state.projectiles.length > 0; step++) {
      const seen = ofType(events, 'impact').length;
      shots.step(TICK);
      for (const { pos } of ofType(events, 'impact').slice(seen)) live.push(place(step, pos));
    }
    return live;
  };

  it('is foretold with that in the way: the one that it throws back, the one that misses it, and what they dig', () => {
    const game = bombs(over({ x: 50.5, z: 34.5 }));
    const told = game.shots.forecast(TICK);
    const passed = game.shots.forecast(TICK, undefined, undefined, null);
    const live = run(game);
    expect(told.impacts.map(({ step, pos }) => place(step, pos))).toEqual(live);
    expect([...told.after.height]).toEqual([...game.state.terrain.height]);
    expect([told.bounced !== undefined, passed.bounced]).toEqual([true, undefined]);
    // Without it the one goes off elsewhere, and the two others as they do.
    const differs = passed.impacts.filter(({ step, pos }) => !live.some((one) => String(one) === String(place(step, pos))));
    expect([passed.impacts.length, differs.length]).toEqual([3, 1]);
  });

  it('and with that wherever it might have gone', () => {
    const there = { x: 45.5, z: 30.5 };
    const game = bombs(over(there));
    const { computer, terrain } = game.state;
    const moved = { ...computer, ...there };
    refreshVehicle(moved, terrain);
    const told = game.shots.forecast(TICK, undefined, undefined, moved);
    expect(game.shots.forecast(TICK).bounced).toBeUndefined();
    expect(told.bounced).toBeDefined();
    Object.assign(computer, moved);
    expect(told.impacts.map(({ step, pos }) => place(step, pos))).toEqual(run(game));
  });
});
