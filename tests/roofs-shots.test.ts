// What a shot does that only just meets a roof, and in which order what it does there comes: the ways past every edge, the blast
// around one, and the falls of one step.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, GRAVITY, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../src/contract';
import type { MatchConfig, MatchState, ShellId, SimEvent, Terrain, Vec3, VehicleState } from '../src/contract';
import { createDuel, SHELLS, VEHICLES, type Duel } from '../src/sim';
import { direction, launchPoint, solvePitch, traceBeam, traceShot } from '../src/sim/ballistics';
import { partCentre } from '../src/sim/hit';
import { predictBomb, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { firstSlab, isInSlab } from '../src/sim/roof';
import type { Builder } from '../src/sim/maps/builder';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { flyFirst, IDLE, ofType, stepWhile, throwOnto } from './helpers';
import { cellOf, RANGE, range, ROOF, ROOF_CELLS, roof, UNDER } from './range';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const TOP = { ...UNDER, y: ROOF.top + 0.6 };
const FAR = { x: 50.5, z: 8.5 };
/** The box of the slab. */
const BOX = { x: [ROOF.x0, ROOF.x1 + 1], y: [ROOF.bottom, ROOF.top], z: [ROOF.z0, ROOF.z1 + 1] } as const;
const AXES = ['x', 'y', 'z'] as const;

function field(more: (b: Builder) => void = roof(), config: Partial<MatchConfig> = {}, fuel: number[] = []): Duel {
  range([], undefined, fuel, [], Block.Wood, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}
const put = (v: VehicleState, { x, z }: { x: number; z: number }, terrain: Terrain) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, terrain);
};
const lost = (duel: Duel) => duel.save().lost.at(-1);
const harm = (events: SimEvent[]) => ofType(events, 'damage').map((e) => [e.side, e.cause]);
/** Whether a place is inside of the box by more than `margin`, by the box alone. */
const isDeepIn = (p: Vec3, margin: number) => AXES.every((axis) => p[axis] > BOX[axis][0] + margin && p[axis] < BOX[axis][1] - margin);

describe('a shot that grazes a roof', () => {
  /** Places so near an edge or a corner of the box, on either side of it, that a way through one may only cut that off. */
  const GOALS: Vec3[] = [];
  const NEAR = [-0.04, -0.004, 0.004, 0.04];
  for (const [i, along] of AXES.entries()) {
    const [a, b] = [AXES[(i + 1) % 3], AXES[(i + 2) % 3]];
    for (const ea of BOX[a]) {
      for (const eb of BOX[b]) {
        for (const da of NEAR) {
          for (const db of [-0.004, 0.03]) {
            const at = 0.31 + 0.4 * (GOALS.length % 2);
            GOALS.push({ [along]: BOX[along][0] + at * (BOX[along][1] - BOX[along][0]), [a]: ea + da, [b]: eb + db } as unknown as Vec3);
          }
        }
      }
    }
  }
  for (const x of BOX.x) for (const y of BOX.y) for (const z of BOX.z) for (const d of NEAR) GOALS.push({ x: x + d, y: y - d, z: z + d });
  /** From all four sides and from under it, and, lobbed, from so far that it comes down onto it; a beam does that only from high up. */
  const GUNS: { x: number; z: number; isFar?: boolean }[] = [
    { x: 13.5, z: 26.5 }, { x: 34.5, z: 25.2 }, { x: 22.3, z: 16.5 }, { x: 24.4, z: 35.5 }, UNDER, { x: 58.5, z: 27.3, isFar: true },
  ];

  /** When it is first inside of the box by the parabola itself, looked at closely; Infinity when it never is, null when that is too near to tell. */
  function reckoned(from: Vec3, vel: Vec3, fall: number, until: number): number | null {
    let isClose = false;
    for (let t = 0; t < until; t += 1e-4) {
      const p = { x: from.x + vel.x * t, y: from.y + vel.y * t - (fall * t * t) / 2, z: from.z + vel.z * t };
      if (isDeepIn(p, 2e-3)) return t;
      isClose ||= isDeepIn(p, -2e-3);
    }
    return isClose ? null : Infinity;
  }

  it.each(Object.keys(SHELLS) as ShellId[])('a %s comes down where the preview has it, and none beyond a roof that it has come through', (playerShell) => {
    const duel = field(roof({ points: 9 }), { playerVehicle: 'trebuchet', playerShell });
    const { state } = duel;
    put(state.computer, FAR, state.terrain);
    const start = structuredClone(duel.save());
    const seen = { met: 0, passed: 0, top: 0, bottom: 0, side: 0 };
    for (const [n, goal] of GOALS.entries()) {
      for (const [g, gun] of GUNS.entries()) {
        if (playerShell !== 'beam' && !gun.isFar && (n + g) % 2) continue; // half of them will do
        duel.load(structuredClone(start));
        put(state.player, gun, state.terrain);
        if (gun.isFar && playerShell === 'beam') state.player.y = 14;
        const yaw = Math.atan2(goal.x - gun.x, goal.z - gun.z);
        const flat = Math.hypot(goal.x - gun.x, goal.z - gun.z);
        const straight = Math.atan2(goal.y - state.player.y - VEHICLES.trebuchet.pivot[1], flat);
        const pitch = playerShell === 'beam' ? straight : solvePitch(state.player, goal, gun.isFar === true);
        if (pitch < PITCH_MIN || pitch > PITCH_MAX) continue;
        duel.endMove('player');
        duel.setAim('player', yaw, pitch);
        const { landing } = duel.preview('player');
        const from = launchPoint(state.player, state.computer, state.terrain);
        duel.fire('player');
        const say = `${n} from ${g}`;
        const bomb: Vec3[] = [from];
        const flown = playerShell === 'beam' ? { events: duel.step(1 / 60, STILL), place: null } : flyFirst(state, () => {
          const rolls = state.projectiles[0].rolling === true;
          const events = duel.step(1 / 60, STILL);
          const pos = state.projectiles[0]?.pos;
          if (pos && rolls) bomb.push({ ...pos, y: bomb[bomb.length - 1].y }); // off an edge it goes past that, and then straight down
          if (pos) bomb.push({ ...pos });
          return events;
        });
        const end = flown.place ?? ofType(flown.events, 'beam')[0].to;
        if (playerShell === 'bomb1910') {
          for (const axis of AXES) expect(landing![axis], say).toBeCloseTo(end[axis], 9); // it is drawn between two ticks
          for (let i = 1; i < bomb.length; i++) {
            for (let k = 0; k <= 20; k++) {
              const [a, b] = [bomb[i - 1], bomb[i]];
              const p = { x: a.x + ((b.x - a.x) * k) / 20, y: a.y + ((b.y - a.y) * k) / 20, z: a.z + ((b.z - a.z) * k) / 20 };
              if (isDeepIn(p, 0.01)) throw new Error(`${say}: through the roof at ${JSON.stringify(p)}`);
            }
          }
          continue;
        }
        expect(landing, say).toEqual(end);
        const speed = playerShell === 'beam' ? 1 : MUZZLE_SPEED;
        const dir = direction(yaw, pitch);
        const vel = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
        const over = Math.hypot(end.x - from.x, end.z - from.z) / Math.hypot(vel.x, vel.z); // how long it has flown
        const comes = reckoned(from, vel, playerShell === 'beam' ? 0 : GRAVITY, over + 0.01);
        if (comes === null) continue;
        const slab = playerShell === 'beam' ? ofType(flown.events, 'beam')[0].slab : ofType(flown.events, 'impact')[0]?.slab;
        if (comes === Infinity) {
          seen.passed++;
          continue;
        }
        expect(over * speed, `${say}: beyond the roof`).toBeLessThan(comes * speed + 0.01);
        if (slab === undefined) continue; // something else was before it
        seen.met++;
        if (end.y >= ROOF.top) seen.top++;
        else if (end.y < ROOF.bottom) seen.bottom++;
        else seen.side++;
        expect([slab, isInSlab(state.terrain, end)], say).toEqual([Block.Metal, false]);
      }
    }
    if (playerShell !== 'bomb1910') expect(Object.entries(seen).filter(([, count]) => count < 5), JSON.stringify(seen)).toEqual([]);
  }, 60_000);

  it('meets a corner that it cuts off between two places of one step, whatever the step', () => {
    const { terrain, computer } = field().state;
    const [from, to] = [{ x: 17.98, y: 7.96, z: 26.5 }, { x: 18.08, y: 8.06, z: 26.5 }];
    expect([isInSlab(terrain, from), isInSlab(terrain, to)]).toEqual([false, false]);
    expect(firstSlab(terrain, from, { x: 0.1, y: 0.1, z: 0 })).toMatchObject({ share: expect.closeTo(0.2, 9), face: 'side', kind: Block.Metal });
    // The same corner on every one of the ways that ask for it.
    const slope = Math.atan2(1, 1);
    const [dir, gun] = [direction(Math.PI / 2, slope), { x: 15.01, y: 4.99, z: 26.5 }];
    expect(traceBeam(gun, dir, terrain, computer).pos.x).toBeCloseTo(18, 5);
    const vel = { x: 14, y: 14, z: 0 };
    const high = { x: 18 - 14 * 0.2, y: 7.99 - 14 * 0.2 + (GRAVITY * 0.2 * 0.2) / 2, z: 26.5 };
    expect(traceShot(high, vel, terrain, null).pos.x).toBeCloseTo(18, 5);
    expect(traceShot(high, vel, terrain, null, undefined, [{ kind: 'sword', cell: cellOf(60, 3) }]).pos.x).toBeCloseTo(18, 5);
    expect(predictBomb(high, vel, computer, terrain).every((p) => !isInSlab(terrain, p) && p.x <= 18)).toBe(true);
  });

  it('comes to the roof at the same place however finely the time is cut', () => {
    const ends = [1 / 60, 1 / 144, 1 / 37, 0.0101].map((dt) => {
      const { state, shots, events } = shotsOn(field(roof({ points: 9 })));
      const vel = { x: 14, y: 13.9, z: 0 };
      fly(state, shots, [{ x: 15.2, y: 5.29, z: 26.5 }], vel, dt);
      vi.restoreAllMocks();
      return ofType(events, 'impact')[0];
    });
    for (const { pos, slab } of ends) {
      expect(slab).toBe(Block.Metal);
      for (const axis of AXES) expect(pos[axis]).toBeCloseTo(ends[0].pos[axis], 9);
    }
  });

  it('is on neither the top nor the far sides of it, and on the underside', () => {
    const { terrain } = field().state;
    const along = (from: Vec3, speed: Vec3) => firstSlab(terrain, from, speed)?.face ?? null;
    expect([
      along({ x: 20, y: 8, z: 26 }, { x: 3, y: 0, z: 0 }), along({ x: 20, y: 7, z: 26 }, { x: 3, y: 0, z: 0 }),
      along({ x: 28, y: 7.5, z: 25 }, { x: 0, y: 0, z: 2 }), along({ x: 18, y: 7.5, z: 25 }, { x: 0, y: 0, z: 2 }),
      along({ x: 20, y: 8.5, z: 26 }, { x: 0, y: -0.5, z: 0 }), along({ x: 20, y: 8.5, z: 26 }, { x: 0, y: -0.6, z: 0 }), along({ x: 20, y: 6.5, z: 26 }, { x: 0, y: 0.6, z: 0 }),
    ]).toEqual([null, 'side', null, 'side', null, 'top', 'bottom']);
  });
});

describe('a way that is cut up into steps', () => {
  /** In quarters and the like of a block and of a second, so that nothing is rounded. */
  const WHOLE = 168; // it can be halved, and cut into 3, 4, 7 and 8
  const START = 64; // when it comes to the place
  const PARTS = [1, 2, 3, 4, 7, 8];

  type Contact = { time: number; face: string; cell: number; pos: Vec3 };

  /** What it meets first when it goes on in these steps, each from where the one before has ended. */
  function follow(terrain: Terrain, from: Vec3, speed: Vec3, ends: readonly number[], fall = 0): Contact | null {
    const placeAt = (t: number) => ({ x: from.x + speed.x * t, y: from.y + speed.y * t - (fall * t * t) / 2, z: from.z + speed.z * t });
    let begun = 0;
    for (const end of ends) {
      const met = firstSlab(terrain, placeAt(begun), { ...speed, y: speed.y - fall * begun }, end - begun, fall);
      if (met) return { time: begun + met.share * (end - begun), face: met.face, cell: met.cell, pos: met.pos };
      begun = end;
    }
    return null;
  }

  /** Every way of cutting it: into equal parts, at the very place of the contact, right before it, and with a step that goes nowhere. */
  const cuts = (contact: number) => [
    ...PARTS.map((parts) => Array.from({ length: parts }, (_, i) => ((i + 1) * WHOLE) / parts)),
    [contact, WHOLE], [contact, contact, WHOLE], [contact - 1, contact, contact + 1, WHOLE], [contact - 1, WHOLE], [contact + 1, WHOLE],
  ];
  const SPEEDS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => ({ x: x / 64, y: y / 64, z: z / 64 })))).filter(({ x, y, z }) => x || y || z);
  /** The corners of the slab, the middles of its edges, and places on its sides and in it on the lines between cells. */
  const PLACES = [18, 23, 28].flatMap((x) => [7, 7.5, 8].flatMap((y) => [24, 26.5, 27, 29].map((z) => ({ x, y, z }))));

  it('meets the same place, cell and side however it is cut, at every corner and edge, there and back', () => {
    const { terrain } = field().state;
    const seen = { top: 0, bottom: 0, side: 0, none: 0 };
    for (const at of PLACES) {
      for (const speed of SPEEDS) { // the way back is among them
        const from = { x: at.x - speed.x * START, y: at.y - speed.y * START, z: at.z - speed.z * START };
        const [whole, ...others] = cuts(START).map((ends) => follow(terrain, from, speed, ends));
        for (const other of others) expect(other, JSON.stringify({ at, speed })).toEqual(whole);
        seen[(whole?.face ?? 'none') as keyof typeof seen]++;
      }
    }
    expect(Object.values(seen).every((count) => count > 20), JSON.stringify(seen)).toBe(true);
  });

  it('meets the lower corner that it only touches, and not the upper one', () => {
    const { terrain } = field().state;
    const past = (at: Vec3, speed: Vec3) => follow(terrain, { x: at.x - speed.x * 2, y: at.y, z: at.z - speed.z * 2 }, speed, [4]);
    expect(past({ x: 18, y: 7.5, z: 24 }, { x: 1, y: 0, z: -1 })).toMatchObject({ time: 2, face: 'side', cell: cellOf(18, 24) });
    expect(past({ x: 28, y: 7.5, z: 29 }, { x: 1, y: 0, z: -1 })).toBe(null);
    expect(past({ x: 28, y: 7.5, z: 24 }, { x: 1, y: 0, z: 1 })).toBe(null);
  });

  it('tells the side that it came through, also where the step ends on the edge', () => {
    const { terrain } = field().state;
    // Over the height of the underside before it is over the edge, and the other way about.
    const ends = [[2, 4], [4]].map((cut) => [
      follow(terrain, { x: 17, y: 6.75, z: 26.5 }, { x: 0.5, y: 0.25, z: 0 }, cut), follow(terrain, { x: 17.5, y: 6.25, z: 26.5 }, { x: 0.5, y: 0.375, z: 0 }, cut),
    ].map((met) => [met?.time, met?.face]));
    expect(ends).toEqual([[[2, 'side'], [2, 'bottom']], [[2, 'side'], [2, 'bottom']]]);
    // In a step that goes nowhere there is a contact only inside of it, and no share of nothing.
    const stay = (x: number) => firstSlab(terrain, { x, y: 7.5, z: 26.5 }, { x: 1, y: 0, z: 0 }, 0);
    expect([stay(17), stay(28), stay(18)]).toEqual([null, null, expect.objectContaining({ share: 0, face: 'side', cell: cellOf(18, 26) })]);
  });

  it('is no other for a shot that is drawn down', () => {
    const { terrain } = field().state;
    const ways: [Vec3, Vec3, number][] = [ // each with the time of its contact
      [{ x: 20, y: 8, z: 26.5 }, { x: 0.25, y: 1, z: 0 }, 8], // up from the top and down onto it again
      [{ x: 17, y: 1, z: 26.5 }, { x: 0.25, y: 1.75, z: 0 }, 6], // to the height of its underside as it is under it
      [{ x: 26, y: 1, z: 22 }, { x: 0.25, y: 2.125, z: 0.5 }, 4], // and as it comes to the edge
    ];
    for (const [from, speed, contact] of ways) {
      const all = [[16], [8, 16], [4, 8, 12, 16], [contact, 16], [contact, contact, 16], [1, 2, 3, 5, 6, 7, 9, 16]].map((ends) => follow(terrain, from, speed, ends, 0.25));
      expect(all[0]?.time, JSON.stringify(from)).toBeCloseTo(contact, 9);
      for (const met of all) {
        expect(met).toMatchObject({ face: all[0]!.face, cell: all[0]!.cell });
        expect(met!.time, JSON.stringify(from)).toBeCloseTo(all[0]!.time, 9);
      }
    }
  });

  it('asks no cell of it for a step that is over, under or beside all of it', () => {
    const { roof: over } = field().state.terrain;
    const untold = new Proxy(over!.top, { get: () => { throw new Error('looked at'); } });
    const look = (from: Vec3, speed: Vec3, fall = 0) => firstSlab({ roof: { ...over!, top: untold } }, from, speed, 1, fall);
    expect([
      look({ x: 20, y: 9, z: 26 }, { x: 9, y: 4, z: 1 }, 5), look({ x: 20, y: 3, z: 26 }, { x: 9, y: 3.9, z: 1 }, 5),
      look({ x: 10, y: 7.5, z: 26 }, { x: 7, y: 0, z: 0 }), look({ x: 20, y: 7.5, z: 30 }, { x: 5, y: 0, z: 5 }),
    ]).toEqual([null, null, null, null]);
    expect(() => look({ x: 20, y: 9, z: 26 }, { x: 0, y: -2, z: 0 })).toThrow('looked at');
  });
});

/** The rules of the shots alone, on a match of its own. */
function shotsOn(duel: Duel) {
  const world = generateMap(RANGE, mulberry32(1));
  duel.state.terrain = world.terrain;
  const events: SimEvent[] = [];
  const shots = new Projectiles({ state: duel.state, world, rng: () => 0.5, emit: (e) => void events.push(e) }, world.buildings, 1);
  return { shots, events, world, state: duel.state };
}

/** Shells of one throw of the player that go from these places alike, to their end. */
function fly(state: MatchState, shots: Projectiles, from: readonly Vec3[], vel: Vec3, dt = 1 / 60): void {
  from.forEach((pos, i) => state.projectiles.push({ id: i + 1, owner: 'player', shell: 'shell', pos: { ...pos }, vel: { ...vel }, proc: false, fuse: 0, rolling: false, fragment: false }));
  shots.load({ nextId: from.length + 1, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: from.map((_, i) => ({ id: i + 1, damage: 1000, throw: 0 })) });
  stepWhile(() => state.projectiles.length > 0, () => shots.step(dt));
}

describe('a blast beside a roof', () => {
  it('comes around its edge to a vehicle under that, and not through it', () => {
    const at = (x: number, y: number, z = 26.5) => {
      const duel = field(roof({ points: 9 }), { playerShell: 'bomb1910' });
      put(duel.state.computer, { x: 18.1, z: 26.5 }, duel.state.terrain);
      const events = throwOnto(duel, 'player', [{ x, y, z }]);
      vi.restoreAllMocks();
      return harm(events);
    };
    expect(at(16, 8.2)).toEqual([['computer', 'blast']]);
    expect(at(19, 8.2)).toEqual([]);
  });

  it('and to what lies and stands on the ground there', () => {
    const [tank, bush, sword] = [cellOf(18, 25), cellOf(18, 26), cellOf(18, 27)];
    const left = (x: number) => {
      const duel = field((b) => {
        roof({ points: 9, bottom: 5, top: 6 })(b);
        b.scenery.push({ kind: 'bush', cell: bush });
      }, { playerShell: 'bomb1910' }, [tank]);
      const { state } = duel;
      state.obstacles = [{ kind: 'sword', cell: sword }];
      throwOnto(duel, 'player', [{ x, y: 6.2, z: 26.5 }]);
      vi.restoreAllMocks();
      return [state.fuel.length, state.scenery.length, state.obstacles.length, state.terrain.crater[bush]];
    };
    expect([left(17), left(19.5)]).toEqual([[0, 0, 0, 1], [1, 1, 1, 0]]);
  });

  it('fells what stands beside it only when it does not have to go through it', () => {
    const [hedge, tank] = [cellOf(28, 26), cellOf(29, 27)];
    const left = (x: number, y: number) => {
      const duel = field((b) => {
        roof({ points: 9 })(b);
        b.fill(28, 28, 26, 26, 6, Block.Leaf);
        b.bigTree = hedge;
      }, { playerShell: 'bomb1910' }, [tank]);
      throwOnto(duel, 'player', [{ x, y, z: 26.5 }]);
      vi.restoreAllMocks();
      return [duel.state.terrain.kind[hedge] === Block.Leaf, duel.state.fuel];
    };
    expect(left(27.5, 8)).toEqual([true, [tank]]);
    expect([left(27.5, 3.2), left(31.5, 8)]).toEqual([[false, []], [false, []]]); // from under it, and from its other side
  });

  it('digs beside it only what it gets to: not through its side, and a tank that it shields stays whole', () => {
    const tank = cellOf(18, 26);
    const burst = (points: number, y: number) => {
      const duel = field(roof({ points }), { playerShell: 'bomb1910' }, [tank]);
      const { state } = duel;
      throwOnto(duel, 'player', [{ x: 17.99, y, z: 26.5 }]);
      vi.restoreAllMocks();
      const { crater } = state.terrain;
      return [state.fuel, ROOF_CELLS.filter((cell) => crater[cell]).length, crater[cellOf(16, 26)]];
    };
    expect(burst(9, 7.8)).toEqual([[tank], 0, 1]);
    const [fuel, dug] = burst(9, 3.2); // from below it nothing is in the way
    expect([fuel, dug]).toEqual([[], expect.any(Number)]);
    expect(dug).toBeGreaterThan(10);
  });

  it('takes points off the roof, however far the ground is below, and does nothing to that', () => {
    const duel = field((b) => {
      roof({ points: 6 })(b);
      b.fill(16, 16, 26, 26, 4, Block.Metal); // near enough, but for the height
    }, { playerShell: 'bomb1910' });
    const { crater } = duel.state.terrain;
    const events = throwOnto(duel, 'player', [{ x: 17.5, y: 8.2, z: 26.5 }]);
    expect(ofType(events, 'slabHit')).toEqual([{ type: 'slabHit', cells: ROOF_CELLS, left: 3 }]);
    expect(duel.save().lost.filter(Boolean)).toEqual([3]);
    expect(crater.some(Boolean)).toBe(false);
    vi.restoreAllMocks();
    const high = field(roof({ points: 6 }), { playerShell: 'bomb1910' });
    throwOnto(high, 'player', [{ x: 17.5, y: 13.2, z: 26.5 }]);
    expect(lost(high)).toBe(0); // 5.2 over its top
  });
});

describe('a blast that brings a roof down', () => {
  it('reaches the bike that is left of a Kamikaze Tank under it', () => {
    const duel = field(roof({ points: 1 }), { playerShell: 'bomb1910', computerVehicle: 'runner' });
    const { state } = duel;
    put(state.computer, UNDER, state.terrain);
    const events = throwOnto(duel, 'player', [{ ...UNDER, y: 8 }]);
    expect(harm(events)).toEqual([['computer', 'crushed'], ['computer', 'blast']]);
    expect([state.computer.id, state.computer.hp]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp - 500]);
  });

  it('and what stood in the shelter of it, but not under it', () => {
    const bush = cellOf(28, 26);
    const left = (points: number) => {
      const duel = field((b) => {
        roof({ points, bottom: 5, top: 6 })(b);
        b.scenery.push({ kind: 'bush', cell: bush });
      }, { playerShell: 'bomb1910' });
      throwOnto(duel, 'player', [{ x: 26.5, y: 6, z: 26.5 }]);
      vi.restoreAllMocks();
      return duel.state.scenery.length;
    };
    expect([left(9), left(1)]).toEqual([1, 0]);
  });

  it('leaves the bike of a Kamikaze Tank whose raised barrel is struck: the fall takes the tank, and the shell not the bike too', () => {
    for (const playerShell of ['shell', 'boulder'] as const) {
      const duel = field(roof({ points: 1 }), { playerShell, computerVehicle: 'runner' });
      const { state } = duel;
      put(state.computer, UNDER, state.terrain);
      Object.assign(state.computer, { hp: 1200, yaw: 0, pitch: PITCH_MAX }); // the shell alone would do
      const barrel = VEHICLES.runner.parts.find(({ role }) => role === 'barrel')!;
      const muzzle = partCentre(state.computer, { ...barrel, center: [barrel.center[0], barrel.center[1], barrel.center[2] + barrel.size[2] / 2 - 0.05] });
      const events = throwOnto(duel, 'player', [muzzle]);
      expect(ofType(events, 'impact').map(({ on }) => on), `${muzzle.y}`).toEqual(['vehicle']);
      expect(ofType(events, 'slabFell').length).toBe(1);
      expect(harm(events)).toEqual([['computer', 'crushed'], ['computer', 'blast']]);
      expect(ofType(events, 'transform').length).toBe(1);
      expect([state.computer.id, state.computer.hp, state.winner]).toEqual(['runnerBike', VEHICLES.runnerBike.maxHp - 500, null]);
      vi.restoreAllMocks();
    }
  });

  it('is foreseen so: the roof is down where it is asked whom the blast reaches', () => {
    const { shots, state } = shotsOn(field(roof({ points: 1 })));
    state.projectiles.push({ id: 1, owner: 'player', shell: 'shell', pos: { ...TOP }, vel: { x: 0, y: 0, z: 0 }, proc: false, fuse: 0, rolling: false, fragment: false });
    shots.load({ nextId: 2, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [], payloads: [{ id: 1, damage: 1000, throw: 0 }] });
    const { impacts, falls } = shots.forecast(1 / 60);
    expect([falls.length, impacts.map(({ land }) => [land.roof!.slabs.length, land.kind[cellOf(23, 26)]])]).toEqual([1, [[0, Block.Rubble]]]);
  });
});

describe('two roofs that fall in one step', () => {
  const OTHER = { x: 46, z: 8 };
  const both = (b: Builder) => {
    roof({ points: 1 })(b);
    b.slab(44, 47, 6, 9, { kind: Block.Metal, points: 1 });
  };

  it.each([[false], [true]])('take both sides, and the one whose turn it is has won, whichever falls first (%s)', (isTurned) => {
    const duel = field(both, { playerVehicle: 'mangonel' });
    const { state } = duel;
    put(state.computer, UNDER, state.terrain);
    put(state.player, OTHER, state.terrain);
    const spots = [TOP, { ...OTHER, y: TOP.y }];
    const events = throwOnto(duel, 'player', isTurned ? spots.reverse() : spots);
    expect(ofType(events, 'slabFell').length).toBe(2);
    expect(harm(events)).toEqual(isTurned ? [['player', 'crushed'], ['computer', 'crushed']] : [['computer', 'crushed'], ['player', 'crushed']]);
    expect([state.player.hp, state.computer.hp, ofType(events, 'over')]).toEqual([0, 0, [{ type: 'over', winner: 'player' }]]);
  });

  it('a shell that strikes the wreck of that step hurts it no more, and is not dodged by it', () => {
    const duel = field(both, { playerVehicle: 'mangonel', computerVehicle: 'mortar' });
    const { state } = duel;
    put(state.computer, UNDER, state.terrain);
    const hull = { x: UNDER.x, y: 3.8, z: UNDER.z };
    const events = throwOnto(duel, 'player', [{ ...TOP, y: ROOF.top + 1e-3 }, hull]);
    expect(harm(events)).toEqual([['computer', 'crushed']]);
    expect([ofType(events, 'dodged').length, ofType(events, 'over').length, state.winner]).toEqual([0, 1, 'player']);
  });
});

it('a shot against the side of a roof tells what that is of, on every shell', () => {
  for (const shell of ['shell', 'lance', 'molotov'] as const) {
    const duel = field(roof({ points: 9 }), { playerShell: shell });
    const events = throwOnto(duel, 'player', [{ x: 17.5, y: 7.6, z: 26.5, vel: { x: 18, y: 1, z: 0 } }]);
    const [{ pos, slab }] = ofType(events, 'impact');
    expect([pos.x < ROOF.x0, slab], shell).toEqual([true, Block.Metal]);
    vi.restoreAllMocks();
  }
  const open = throwOnto(field(), 'player', [{ ...FAR, y: 5 }]);
  expect(ofType(open, 'impact').every((e) => !('slab' in e))).toBe(true);
});
