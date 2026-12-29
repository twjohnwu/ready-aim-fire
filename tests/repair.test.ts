// What a guest takes for the host's match when the two have come to differ: only what the rules make of the last moment
// both had alike and of the inputs since.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type DriveInput, type ShellId, type Side, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, VEHICLES, type Snapshot } from '../src/sim';
import { isBite, takenAt } from '../src/sim/bite';
import { isBurning } from '../src/sim/burning';
import { exactAim } from '../src/sim/computer';
import { MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS, type Starts } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';
import { stepWhile } from './helpers';
import { cellOf, guns, HOUSE, line, RANGE, range, TREE } from './range';
import { copyOf, flatten, goneOf, put, rebuild } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { x: 0, z: 0 };
const NONE = { player: STILL, computer: STILL };
const AWAY = Math.PI; // off the map, at no building

const setupOf = (seed: number, map: MatchSetup['map'], player: [VehicleId, ShellId], computer: [VehicleId, ShellId]): MatchSetup => ({
  seed, map, host: 'player', delay: 6,
  player: { vehicle: player[0], shell: player[1] }, computer: { vehicle: computer[0], shell: computer[1] },
});

/** Both devices of one match, each told at once what the other one sends. */
function pairOf(setup: MatchSetup) {
  const waiting: [to: number, m: SyncMessage][] = [];
  const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => void waiting.push([1 - i, m])));
  const both = (steer: DriveInput = STILL) => {
    host.step(1 / 60, steer);
    guest.step(1 / 60, STILL);
    for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(structuredClone(m));
  };
  const until = (done: () => boolean, most = 3000) => {
    for (let i = 0; !done(); i++) {
      if (i > most) throw new Error('never comes');
      both();
    }
  };
  const shot = (match: Lockstep, yaw: number, pitch: number) => {
    until(() => match.state.turn === 'player' && match.state.phase === 'move');
    match.endMove();
    match.setAim(yaw, pitch);
    match.fire();
  };
  const copy = () => copyOf(host.rules);
  /** Whether the guest takes this for the host's match, once it has heard that the two differ. */
  const takes = (s: Snapshot) => {
    guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: guest.repairs });
    const message = readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: host.ticks, e: guest.repairs + 1, s: structuredClone(s) });
    return message !== null && guest.receive(message as SyncMessage);
  };
  return { setup, host, guest, both, until, shot, copy, takes };
}

const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
/** Whether nothing in it is wrong by itself. */
const isPossible = (s: Snapshot, setup: MatchSetup) => isRead(s) && isCopyOf(s, setup, setup.map!);

describe('a repair of a tower that has been bitten', () => {
  const TOWER = 5;
  const setup = setupOf(1, 'downtown', ['mangonel', 'shell'], ['howitzer', 'shell']);
  const world = mapOf(setup);
  const { cells } = world.buildings[TOWER];
  const standing = (gone: number[]) => cells.filter((c) => !gone.includes(c));

  /** Shoots so that the tower has lost this many points, and maybe only a small part. */
  function hit({ host, guest, until, shot, copy }: ReturnType<typeof pairOf>, side: Side, points: number): void {
    const match = side === 'player' ? host : guest;
    until(() => match.state.turn === 'player' && match.state.phase === 'move');
    const from = copy();
    for (const pitch of [0.1, 0.3, 0.5, 0.7]) {
      for (let turned = -0.5; turned <= 0.5; turned += 0.1) {
        const yaw = (side === 'player' ? Math.PI / 2 : -Math.PI / 2) + turned;
        const duel = createDuel(duelOf(setup));
        duel.load(structuredClone(from));
        duel.endMove(side);
        duel.setAim(side, yaw, pitch);
        duel.fire(side);
        stepWhile(() => duel.state.projectiles.length > 0, () => duel.step(1 / 60, NONE));
        if (duel.save().lost[TOWER] !== points) continue;
        shot(match, yaw, pitch);
        until(() => copy().lost[TOWER] === points);
        return;
      }
    }
    throw new Error('no such shot');
  }

  /** Cracked by the host, with the turn passed on. */
  function cracked() {
    const pair = pairOf(setup);
    hit(pair, 'player', 1);
    pair.until(() => pair.host.rules.state.turnNumber === 2);
    return pair;
  }

  /** And bitten by a shell of the guest's Howitzer. */
  function bitten() {
    const pair = cracked();
    hit(pair, 'computer', 2);
    return pair;
  }

  it('is refused when it moves the bite to the other side', () => {
    const { host, guest, until, copy, takes } = bitten();
    until(() => host.rules.state.turnNumber === 3);
    until(() => host.ticks % 60 === 30);
    const honest = copy();
    const gone = goneOf(honest, world, cells);
    const [x, z] = [gone[0] % MAP_W, Math.floor(gone[0] / MAP_W)];
    const far = [...cells].sort((a, b) => Math.hypot((b % MAP_W) - x, Math.floor(b / MAP_W) - z) - Math.hypot((a % MAP_W) - x, Math.floor(a / MAP_W) - z))[0];
    const moved = takenAt([(far % MAP_W) + 0.5, Math.floor(far / MAP_W) + 0.5], SMALL_CRATER_RADIUS, cells);
    expect(moved.filter((c) => gone.includes(c))).toEqual([]);
    const forged = structuredClone(honest);
    rebuild(forged, world, gone);
    flatten(forged, world, moved);
    expect(isPossible(forged, setup)).toBe(true); // it could have been bitten there
    expect([takes(forged), guest.repairs]).toEqual([false, 0]);
    expect(isCopyOf(forged, setup, 'downtown', world, honest)).toBe(false);
    expect([takes(honest), guest.repairs]).toEqual([true, 1]);
  });

  it('is refused with a bite of radius 3 by a shell, though a Mangonel plays too', () => {
    const { copy, takes } = bitten();
    const honest = copy();
    expect([honest.lostBefore[TOWER], honest.lost[TOWER], honest.state.turn]).toEqual([1, 2, 'computer']);
    const gone = goneOf(honest, world, cells);
    const wide = cells.map((c) => takenAt([(c % MAP_W) + 0.5, Math.floor(c / MAP_W) + 0.5], MEDIUM_CRATER_RADIUS, cells))
      .find((some) => gone.every((c) => some.includes(c)) && !isBite(some, standing(some), [SMALL_CRATER_RADIUS]))!;
    const forged = structuredClone(honest);
    flatten(forged, world, wide);
    expect(isBite(wide, standing(wide), [MEDIUM_CRATER_RADIUS])).toBe(true);
    expect(isPossible(forged, setup)).toBe(false);
    expect(takes(forged)).toBe(false);
    // In a later turn, too, for one who knows that it had cracked by then.
    const late = (s: Snapshot, turnNumber: number) => {
      const t = structuredClone(s);
      Object.assign(t.state, { turnNumber, phase: 'move', turn: 'player' });
      t.lostBefore = [...t.lost];
      return t;
    };
    const before = structuredClone(cracked().copy());
    expect(isCopyOf(late(forged, 7), setup, 'downtown', world)).toBe(true); // it may have been a 1910
    expect(isCopyOf(late(forged, 7), setup, 'downtown', world, before)).toBe(false);
    expect(isCopyOf(late(honest, 7), setup, 'downtown', world, before)).toBe(true);
    expect(isCopyOf(late(forged, 2), setup, 'downtown', world)).toBe(false); // two points off in the first turn, or none
    expect(takes(honest)).toBe(true);
  });

  it('is refused with anything filled up, grown again or dug where nothing can be', () => {
    const { copy } = bitten();
    const honest = copy();
    const { terrain, ground } = world;
    const open = terrain.height.findIndex((h, c) => h === ground[c] && !honest.terrain.crater.startsWith('1', c) && !honest.terrain.crater.startsWith('1', c + 1) && h === terrain.height[c + 1] && ground[c + 1] === h);
    const then = structuredClone(honest);
    const crater = (s: Snapshot, cell: number, depth: number) => {
      put(s, 'height', [cell], ground[cell] - depth);
      put(s, 'kind', [cell], 12);
      put(s, 'crater', [cell], 1);
    };
    crater(then, open, 2);
    const since = (change: (s: Snapshot) => void, from = then) => {
      const s = structuredClone(from);
      change(s);
      return isCopyOf(s, setup, 'downtown', world, from);
    };
    expect(since(() => {})).toBe(true);
    expect(since((s) => crater(s, open, 1))).toBe(false); // raised
    expect(since((s) => rebuild(s, world, [open]))).toBe(false); // filled up
    expect(since((s) => rebuild(s, world, goneOf(s, world, cells).slice(0, 1)))).toBe(false); // a column rebuilt
    expect(since((s) => crater(s, open + 1, 1))).toBe(true);
    expect(since((s) => put(s, 'kind', [open + 1], terrain.kind[open + 1] + 1))).toBe(false); // other ground
    expect(since((s) => put(s, 'height', [open + 1], ground[open + 1] + 1))).toBe(false);
  });

  it('is refused with leaves on the ground, or a tree that stands again', () => {
    range([]);
    const field = setupOf(1, RANGE, ['mangonel', 'shell'], ['howitzer', 'shell']);
    const [pair, wood] = [pairOf(field), mapOf(field)];
    const { ground } = wood;
    pair.shot(pair.host, AWAY, 0.3);
    pair.until(() => pair.host.rules.state.projectiles.length > 0);
    const then = pair.copy();
    const since = (change: (s: Snapshot) => void) => {
      const s = structuredClone(then);
      change(s);
      return isCopyOf(s, field, RANGE, wood, then);
    };
    expect([wood.terrain.kind[TREE], since(() => {})]).toEqual([Block.Leaf, true]);
    const fell = (s: Snapshot) => (put(s, 'height', [TREE], ground[TREE]), put(s, 'kind', [TREE], Block.Dirt));
    expect(since(fell)).toBe(true);
    expect(since((s) => put(s, 'height', [TREE], ground[TREE]))).toBe(false);
    fell(then);
    expect(since((s) => rebuild(s, wood, [TREE]))).toBe(false);
  });

  it('is refused with a sword that nobody can have thrown, or on a cell that holds none', () => {
    const honest = bitten().copy();
    const since = (cell: number, from = honest, change: (s: Snapshot) => void = () => {}) => {
      const s = structuredClone(from);
      s.state.obstacles = [{ kind: 'sword', cell }];
      change(s);
      return isCopyOf(s, setup, 'downtown', world, from);
    };
    const open = 20 * MAP_W + 3;
    expect(since(open)).toBe(false);
    expect(since(open, { ...honest, state: { ...honest.state, obstacles: [{ kind: 'sword', cell: open }] } })).toBe(true);
    const later = (s: Snapshot) => void Object.assign(s, { state: { ...s.state, turnNumber: 9 }, lostBefore: s.lost });
    expect(since(open, honest, later)).toBe(true); // both may have changed shells twice
    expect(since(cells.find((c) => !goneOf(honest, world, cells).includes(c))!, honest, later)).toBe(false);
  });
});

describe('a repair with a Molotov in the air', () => {
  const setup = setupOf(4, 'battlefield', ['mangonel', 'molotov'], ['runner', 'shell']);
  const { runnerBike } = VEHICLES;
  const bike = { id: 'runnerBike', hp: runnerBike.maxHp, maxHp: runnerBike.maxHp, wheelsHit: new Array<boolean>(runnerBike.wheels).fill(false), speed: runnerBike.speed } as const;

  it('is refused with a Runner lit by it that had split before', () => {
    const { host, guest, both, until, shot, copy, takes } = pairOf(setup);
    // The Runner has split on both devices, and they have compared their matches since.
    for (const { rules } of [host, guest]) Object.assign(rules.state.computer, structuredClone(bike));
    for (let i = 0; i < 90; i++) both();
    shot(host, AWAY, 0.3);
    shot(guest, AWAY, 0.3);
    shot(host, Math.PI / 2, 0.8);
    until(() => host.rules.state.projectiles.length > 0);
    const honest = copy();
    expect([honest.state.turnNumber, honest.state.computer.id, honest.shots.throws, honest.hpLost]).toEqual([3, 'runnerBike', [[]], false]);
    const forged = structuredClone(honest);
    forged.shots.throws = [['computer']];
    expect(isRead(forged)).toBe(false);
    expect(takes(forged)).toBe(false);
    forged.hpLost = true; // as if by a fire of an earlier turn
    expect(isRead(forged)).toBe(false); // every bottle is still in the air
    expect([takes(forged), takes(honest)]).toEqual([false, true]);
  });

  /** A copy with a Runner that this very throw has lit and then split, and one from before the shot. */
  function putOut() {
    for (let seed = 1; seed < 60; seed++) {
      const mine = { ...setup, seed };
      const duel = createDuel(duelOf(mine));
      const { player, computer, terrain } = duel.state;
      terrain.height.fill(3);
      player.y = computer.y = 3;
      computer.hp = 200;
      const world = mapOf(mine);
      for (const layer of ['height', 'kind', 'crater'] as const) world.terrain[layer].set(terrain[layer]);
      const { yaw, pitch } = exactAim(player, computer, 'molotov', terrain);
      duel.endMove('player');
      duel.setAim('player', yaw, pitch);
      const before = copyOf(duel);
      duel.fire('player');
      for (let i = 0; duel.state.phase === 'flight'; i++) {
        if (i > 2400) throw new Error('a shot does not come down');
        duel.step(1 / 60, NONE);
        const s = copyOf(duel);
        if (s.state.computer.id === 'runnerBike' && s.state.computer.burnStacks === 0 && s.shots.throws[0]?.includes('computer')) return { s, before, mine, world };
      }
    }
    throw new Error('no such throw');
  }

  it('is taken with one that it has lit and then split, and only with what that takes', () => {
    const { s, before, mine, world } = putOut();
    const fits = (t: Snapshot, then: Snapshot) => isRead(t) && isCopyOf(t, mine, 'battlefield', world, then);
    expect([fits(s, before), fits(s, s)]).toEqual([true, true]);
    const changed = (change: (t: Snapshot) => void) => {
      const t = structuredClone(s);
      change(t);
      return isRead(t);
    };
    expect(changed((t) => (t.hpLost = false))).toBe(false);
    expect(changed((t) => Object.assign(t.state.computer, { burnStacks: 1, burnTurnsLeft: 2 }))).toBe(false); // an older fire is out too
    // It was a bike before the shot, or has not been lit by it although it was one in the middle of it.
    const split = structuredClone(before);
    Object.assign(split.state.computer, structuredClone(bike));
    expect(fits(s, split)).toBe(false);
    expect(fits({ ...s, state: { ...s.state, turnNumber: 3 }, lostBefore: s.lost }, s)).toBe(false);
    // Nor does a bike become a Runner again.
    expect(fits(before, split)).toBe(false);
  });
});

/** Every single value of a copy, by its way there, with one or more others in place of it. */
function* alterations(of: unknown, way: (string | number)[] = []): Generator<[way: (string | number)[], value: unknown]> {
  if (typeof of === 'number') yield* [of + 1, of - 1, of + 1e-9].filter((n) => n !== of).map((n): [typeof way, unknown] => [way, n]);
  else if (typeof of === 'boolean') yield [way, !of];
  else if (of === null) yield* ['player', 'immune', 0].map((n): [typeof way, unknown] => [way, n]);
  else if (typeof of === 'string') {
    if (of.length > 100) yield* [0, 700, of.length - 1].map((i): [typeof way, unknown] => [way, of.slice(0, i) + String.fromCharCode(of.charCodeAt(i) ^ 1) + of.slice(i + 1)]);
    else yield* ['player', 'computer', 'shell', 'lance', 'move', 'aim', 'flight', 'over', 'runner', 'downtown', 'hard', 'immune'].filter((other) => other !== of).map((other): [typeof way, unknown] => [way, other]);
  } else {
    if (Array.isArray(of)) {
      if (of.length > 0) yield [way, of.slice(1)];
      yield* [0, 'player', of.at(-1) ?? 1].map((more): [typeof way, unknown] => [way, [...of, more]]);
    }
    for (const [key, value] of Object.entries(of as object)) yield* alterations(value, [...way, key]);
  }
}

const changedAt = (s: Snapshot, way: (string | number)[], value: unknown): Snapshot => {
  const t = structuredClone(s);
  const last = way.at(-1)!;
  (way.slice(0, -1).reduce<unknown>((at, key) => (at as Record<string | number, unknown>)[key], t) as Record<string | number, unknown>)[last] = value;
  return t;
};

describe('every record of a match', () => {
  const setup = setupOf(1, 'downtown', ['mangonel', 'shell'], ['runner', 'molotov']);

  /** On the range, with one battery at the house and another somewhere. */
  function underFire(): MatchSetup {
    range([
      guns([cellOf(HOUSE.x0, HOUSE.z0), cellOf(HOUSE.x0 + 2, HOUSE.z0)]),
      guns([], { id: 'coast', area: { rect: [20, 45, 4, 35] }, shells: 3, rounds: [1, 1], modes: { pvp: 'hidden' } }),
    ]);
    return setupOf(1, RANGE, ['abrams', 'lance'], ['abrams', 'lance']);
  }

  function onTheLine(tracks: Track[], starts?: Starts): MatchSetup {
    range([], starts, [], tracks);
    return setupOf(1, RANGE, ['abrams', 'lance'], ['abrams', 'lance']);
  }

  it.each<[string, () => ReturnType<typeof pairOf>]>([
    ['while a side drives', () => {
      const pair = pairOf(setup);
      for (let i = 0; i < 70; i++) pair.both();
      return pair;
    }],
    ['in the middle of a throw of shells', () => {
      const pair = pairOf(setup);
      pair.shot(pair.host, 1, 0.2);
      pair.until(() => pair.copy().shots.struck.flat().length > 0);
      return pair;
    }],
    ['with a 1910 on its way', () => {
      const pair = pairOf(setupOf(3, 'battlefield', ['ballista', 'bomb1910'], ['mortar', 'mjolnir']));
      pair.shot(pair.host, Math.PI / 2, 0.4);
      pair.until(() => pair.host.rules.state.projectiles.length > 0);
      for (let i = 0; i < 80; i++) pair.both();
      return pair;
    }],
    ['with a hammer on its way', () => {
      const pair = pairOf(setupOf(3, 'battlefield', ['ballista', 'mjolnir'], ['mortar', 'mjolnir']));
      pair.shot(pair.host, Math.PI / 2, 0.4);
      pair.until(() => pair.host.rules.state.projectiles.length > 0);
      return pair;
    }],
    ['after a beam', () => {
      const pair = pairOf(setupOf(3, 'battlefield', ['ballista', 'beam'], ['mangonel', 'sword']));
      pair.shot(pair.host, AWAY, 0.4);
      pair.until(() => pair.host.rules.state.phase === 'flight');
      return pair;
    }],
    ['with salvos of the map on their way', () => {
      const pair = pairOf(underFire());
      for (let i = 0; i < 70; i++) pair.both();
      expect(pair.copy().state.salvos.length).toBe(2);
      return pair;
    }],
    ['after a salvo has struck a building, compared last before it did', () => {
      const pair = pairOf(underFire());
      for (const seat of [pair.host, pair.guest]) pair.shot(seat, AWAY, 0.3);
      pair.until(() => pair.host.rules.state.turnNumber === 3);
      expect(pair.copy().lost).toEqual([1]);
      return pair;
    }],
    ['with fireballs of a Molotov and of a fuel tank in the air', () => {
      range([], undefined, [...Array(60).keys()].map((i) => cellOf(42 + (i % 10) * 2, 15 + 2 * Math.floor(i / 10))));
      const pair = pairOf(setupOf(1, RANGE, ['mangonel', 'molotov'], ['abrams', 'lance']));
      const { player, computer, terrain } = pair.host.rules.state;
      const { yaw, pitch } = exactAim(player, computer, 'molotov', terrain);
      pair.shot(pair.host, yaw, pitch);
      pair.until(() => {
        const { shots } = pair.copy();
        return shots.fuel.length > 0 && shots.throws.length > 0;
      });
      return pair;
    }],
    ['with fireballs of a fuel tank that a salvo broke, while a side drives', () => {
      range([guns([cellOf(24, 30)])], undefined, [cellOf(24, 29), cellOf(5, 5)]);
      const pair = pairOf(setupOf(2, RANGE, ['abrams', 'lance'], ['abrams', 'lance']));
      for (const seat of [pair.host, pair.guest]) pair.shot(seat, AWAY, 0.3);
      pair.until(() => pair.copy().shots.fuel.length > 0);
      for (let i = 0; i < 5; i++) pair.both();
      expect(pair.copy().state.phase).toBe('move');
      return pair;
    }],
    ['with ground alight since the turn before, and more fireballs in the air', () => {
      range([], undefined, [cellOf(38, 6), cellOf(38, 34)], [], Block.Grass);
      const pair = pairOf(setupOf(2, RANGE, ['mangonel', 'molotov'], ['abrams', 'molotov']));
      pair.shot(pair.host, Math.PI / 2, 0.2);
      pair.until(() => pair.host.rules.state.turnNumber === 2);
      pair.shot(pair.guest, -Math.PI / 2, 0.2);
      pair.until(() => pair.copy().state.projectiles.some((p) => p.fragment));
      expect(pair.copy().state.burning.length).toBeGreaterThan(3);
      return pair;
    }],
    ['after a side has stopped on burning ground', () => {
      const tank = cellOf(16, 20);
      range([guns([tank])], undefined, [tank], [], Block.Grass);
      const pair = pairOf(setupOf(2, RANGE, ['abrams', 'lance'], ['abrams', 'lance']));
      for (const seat of [pair.host, pair.guest]) pair.shot(seat, AWAY, 0.3);
      const { state } = pair.host.rules;
      pair.until(() => state.turnNumber === 3 && state.projectiles.length === 0);
      const { player } = state;
      const far = (cell: number) => ({ x: (cell % MAP_W) + 0.5 - player.x, z: Math.floor(cell / MAP_W) + 0.5 - player.z });
      const goal = state.burning.map(({ cell }) => cell).sort((a, b) => Math.hypot(far(a).x, far(a).z) - Math.hypot(far(b).x, far(b).z))[0];
      for (let i = 0; Math.hypot(far(goal).x, far(goal).z) > 0.2; i++) {
        if (i > 1200) throw new Error('it does not get there');
        const { x, z } = far(goal);
        pair.both({ x: x / 4, z: z / 4 }); // slower as it comes nearer
      }
      pair.host.endMove();
      pair.until(() => state.phase === 'aim');
      expect([pair.copy().shots.groundLit, isBurning(state, player)]).toEqual([['player'], true]);
      return pair;
    }],
    ['while a side drives through scenery, a big tree and a tank beside it', () => {
      range([], undefined, [cellOf(25, 11)], [], Block.Wood, (b) => {
        for (let x = 11; x < 20; x++) b.scenery.push({ kind: x % 2 ? 'umbrella' : 'bush', cell: cellOf(x, 20) });
        b.bigTree = cellOf(24, 10);
        b.landmarks.bell = cellOf(HOUSE.x0, HOUSE.z0);
      });
      const pair = pairOf(setupOf(1, RANGE, ['abrams', 'lance'], ['abrams', 'lance']));
      for (let i = 0; i < 70; i++) pair.both(i < 40 ? { x: 1, z: 0 } : STILL);
      expect(pair.copy().state.scenery.length).toBeGreaterThan(1);
      expect(pair.copy().state.scenery.length).toBeLessThan(8);
      return pair;
    }],
    ['with water rising from a hydrant beside whole ones, and what it stops in the air', () => {
      const post = cellOf(20, 20);
      range([], undefined, [cellOf(5, 5)], [], Block.Grass, (b) => void b.hydrants.push(post, cellOf(5, 30), cellOf(50, 35)));
      const pair = pairOf(setupOf(1, RANGE, ['abrams', 'shell'], ['mangonel', 'lance']));
      pair.shot(pair.host, Math.PI / 2, -0.13);
      pair.until(() => pair.host.rules.state.turnNumber === 2);
      expect(pair.copy().state.hydrants!.jets).toEqual([{ cell: post, until: 4 }]);
      pair.shot(pair.guest, -Math.PI / 2, 0.1);
      pair.until(() => pair.copy().state.projectiles.length > 0);
      return pair;
    }],
    ['with a train on its way to one of two tracks', () => {
      const pair = pairOf(onTheLine([line(), line({ id: 'branch', along: 'z', lanes: [50, 52], rounds: [1, 3] })]));
      for (const seat of [pair.host, pair.guest]) pair.shot(seat, AWAY, 0.3);
      pair.until(() => pair.host.rules.state.turnNumber === 3);
      for (let i = 0; i < 5; i++) pair.both();
      expect(pair.copy().state.trains.length).toBe(1);
      return pair;
    }],
    ['after a train has pushed both vehicles', () => {
      const pair = pairOf(onTheLine([line()], { first: { x: 20, z: 34.5 }, second: { x: 44, z: 34.5 } }));
      for (let i = 0; i < 2; i++) for (const seat of [pair.host, pair.guest]) pair.shot(seat, AWAY, 0.3);
      pair.until(() => pair.host.rules.state.turnNumber === 5);
      for (let i = 0; i < 5; i++) pair.both();
      const { player, computer } = pair.copy().state;
      expect([player.pushed, computer.pushed, pair.guest.ticks % 60 > 5]).toEqual([true, true, true]);
      return pair;
    }],
  ])('is checked: no other value of any is taken in a repair, %s', (_name, make) => {
    const { guest, copy, takes } = make();
    const honest = copy();
    const taken: string[] = [];
    let [all, possible] = [0, 0];
    for (const [way, value] of alterations(honest)) {
      const s = changedAt(honest, way, value);
      all++;
      if (isRead(s)) possible++;
      if (takes(s)) taken.push(`${way.join('.')}: ${JSON.stringify(value).slice(0, 40)}`);
      if (taken.length > 0) break;
    }
    expect(taken).toEqual([]);
    expect(all).toBeGreaterThan(200);
    expect(possible).toBeGreaterThan(30); // that many are nothing wrong by themselves
    expect([guest.repairs, takes(honest), guest.repairs]).toEqual([0, true, 1]);
  }, 60_000);

  it('is in the list in the README', () => {
    const [text] = Object.values(import.meta.glob<string>('../src/net/README.md', { query: '?raw', import: 'default', eager: true }));
    range([guns([1])], undefined, [], [line()]);
    const duel = createDuel(duelOf({ ...setup, map: RANGE }));
    duel.endMove('player');
    duel.fire('player');
    duel.state.trains = [{ track: 'line', direction: 1, arrives: 5, hidden: false }];
    duel.state.burning = [{ cell: 1, until: 3, by: 'player' }];
    duel.state.scenery = [{ kind: 'bush', cell: 2 }];
    duel.state.hydrants = { whole: [3], jets: [{ cell: 4, until: 3 }] };
    const s = duel.save();
    const optional = ['by', 'missed', 'whole', 'track', 'cell', 'lit'];
    const keys = [s, s.terrain, s.state, s.state.player, s.state.projectiles[0], s.state.salvos[0], s.state.trains[0], s.state.burning[0], s.state.scenery[0], s.state.hydrants!, s.state.hydrants!.jets[0], s.state.harmed, s.state.beamCooldown, s.shots, s.shots.payloads[0]].flatMap((of) => Object.keys(of));
    for (const key of [...keys, ...optional]) expect(text, key).toContain(`\`${key}\``);
  });
});

describe('a repair and the inputs', () => {
  const setup = setupOf(1, 'downtown', ['mangonel', 'shell'], ['howitzer', 'shell']);

  it('is refused when it is of a tick for which not all inputs are there', () => {
    const { host, guest, both } = pairOf(setup);
    for (let i = 0; i < 100; i++) both();
    const s = copyOf(host.rules);
    guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: 0 });
    const at = (n: number) => guest.receive({ t: 'snap', m: 1, n, e: 1, s: structuredClone(s) });
    expect([at(host.ticks + 30), at(host.ticks + setup.delay + 2)]).toEqual([false, false]);
    expect(at(host.ticks)).toBe(true);
  });

  it('is refused with what another input would have come to', () => {
    const { host, both, copy, takes } = pairOf(setup);
    for (let i = 0; i < 70; i++) both();
    const other = createDuel(duelOf(setup));
    for (let i = 0; i < host.ticks; i++) other.step(1 / 60, { player: { x: 0, z: i < 5 ? 1 : 0 }, computer: STILL });
    const moved = copyOf(other);
    expect(isPossible(moved, setup)).toBe(true);
    expect([takes(moved), takes(copy())]).toEqual([false, true]);
  });

  it('is refused with another fuse on a 1910 shell under roofs, though nothing in the copy is wrong by itself', () => {
    const bomb = setupOf(1, 'downtown', ['howitzer', 'bomb1910'], ['howitzer', 'shell']);
    const { host, both, until, shot, copy, takes } = pairOf(bomb);
    shot(host, 1.3, 0.2);
    until(() => host.rules.state.projectiles.some(({ rolling }) => rolling));
    let possible = 0;
    while (host.rules.state.projectiles.length > 0) {
      const forged = copy();
      const [{ track }] = forged.shots.payloads;
      if (track && track.body.fuse > 0.5) {
        track.body.fuse -= 0.25;
        forged.state.projectiles[0].fuse -= 0.25;
        if (isRead(forged) && isPossible(forged, bomb)) {
          possible++;
          expect(takes(forged)).toBe(false);
          if (possible === 3) break;
        }
      }
      both();
    }
    expect([possible, takes(copy())]).toEqual([3, true]);
  });

  it.each<[string, 'dark' | 'lit', (body: { fuse: number; lit?: true }) => void]>([
    ['one that burns on a shell that has touched nothing', 'dark', (body) => Object.assign(body, { lit: true, fuse: body.fuse - 0.25 })],
    ['one that is said to burn and is whole', 'dark', (body) => Object.assign(body, { lit: true })],
    ['less of it on a shell that scenery has lit', 'lit', (body) => (body.fuse -= 0.25)],
    ['more of it on that', 'lit', (body) => (body.fuse += 0.02)],
  ])('is refused with another fuse on a 1910 shell in the air, which nothing in the copy tells: %s', (_, when, change) => {
    const bomb = setupOf(1, 'farm', ['howitzer', 'bomb1910'], ['howitzer', 'shell']);
    const { host, until, shot, copy, takes } = pairOf(bomb);
    const { player, scenery } = host.rules.state;
    // Flat over the nearest piece of scenery that it gets to in the open, for its fuse to burn in the air.
    const [near] = scenery.map(({ cell }) => ({ dx: (cell % 64) + 0.5 - player.x, dz: Math.floor(cell / 64) + 0.5 - player.z }))
      .sort((a, b) => Math.hypot(a.dx, a.dz) - Math.hypot(b.dx, b.dz));
    shot(host, Math.atan2(near.dx, near.dz), 0);
    const isAt = () => host.rules.state.projectiles.some(({ rolling, fuse }) => !rolling && (when === 'dark' ? fuse === 3 : fuse < 2.98));
    until(isAt);
    const forged = copy();
    const [{ track }] = forged.shots.payloads;
    change(track!.body);
    forged.state.projectiles[0].fuse = Math.min(3, track!.body.fuse + track!.ahead);
    expect([isRead(forged), isPossible(forged, bomb), takes(forged)]).toEqual([true, true, false]);
    expect(takes(copy())).toBe(true);
  });
});
