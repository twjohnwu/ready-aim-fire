// The boats that pass under an open drawbridge: where they are, what sinks one, what the third one does, and who shoots at them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { MatchConfig, ShellId, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createDuel, type Duel } from '../src/sim';
import { OPEN_TURNS } from '../src/sim/bridgeplan';
import type { Builder } from '../src/sim/maps/builder';
import { Tactician } from '../src/sim/tactics';
import { exactAim, reaches } from '../src/sim/computer';
import { IDLE, ofType, stepWhile, throwOnto, type Spot } from './helpers';
import { BOAT_ROWS, cellOf, drawbridge, HOUSE, RANGE, range, ROOF, roof, UNDER } from './range';

const STILL = { player: IDLE, computer: IDLE };
const OPENS = 9; // see drawbridge.test.ts

afterEach(() => void vi.restoreAllMocks());

function field(config: Partial<MatchConfig> = {}, laid: Parameters<typeof drawbridge>[0] = {}, more: (b: Builder) => void = () => {}): Duel {
  range([], undefined, [], [], Block.Wood, (b) => (drawbridge(laid)(b), more(b)));
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  for (let i = 0; state.turnNumber < turn && state.phase !== 'over'; i++) {
    if (i > 60_000) throw new Error('no such turn');
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, Math.PI, 0.3);
      if (!duel.fire(state.turn)) duel.passTurn(state.turn);
    }
    events.push(...duel.step(1 / 60, STILL));
  }
  return events;
}
const place = (n: number): number[] => {
  const [first, last] = BOAT_ROWS[n];
  return Array.from({ length: last - first + 1 }, (_, i) => [cellOf(45, first + i), cellOf(46, first + i)]).flat();
};
const above = (n: number, y = 5): Spot => ({ x: 46, y, z: BOAT_ROWS[n][0] + 3.5 });
const put = (v: VehicleState, at: { x: number; z: number }) => void Object.assign(v, at);

describe('a boat', () => {
  it('goes on by as many cells in every turn of an opening, along its lane, and is gone when the bridge closes', () => {
    const duel = field();
    const { state } = duel;
    expect(state.passage!.boat).toBe(null);
    const events: SimEvent[] = [];
    for (let n = 0; n < OPEN_TURNS; n++) {
      events.push(...until(duel, OPENS + n));
      expect(state.passage!.boat).toEqual({ cells: place(n), lost: 0 });
      const high = [...state.terrain.height.keys()].filter((cell) => state.terrain.kind[cell] === Block.Metal && state.terrain.height[cell] === 4);
      expect(high).toEqual(place(n));
    }
    expect(ofType(events, 'bridgeOpened')).toEqual([{ type: 'bridgeOpened', boat: place(0) }]);
    expect(ofType(events, 'boatMoved')).toEqual([1, 2, 3].map((n) => ({ type: 'boatMoved', from: place(n - 1), to: place(n) })));
    until(duel, OPENS + OPEN_TURNS);
    expect(state.passage!.boat).toBe(null);
    expect(place(3).every((cell) => state.terrain.kind[cell] === Block.Water && state.terrain.height[cell] === 2)).toBe(true);
  });

  it('stops a shot that comes low over the water, as low cover does', () => {
    const fly = (turn: number) => {
      const duel = field({ playerShell: 'lance' });
      until(duel, turn);
      const { state } = duel;
      put(state.player, { x: 41, z: 4.5 });
      put(state.computer, { x: 54.5, z: 30 });
      duel.endMove('player');
      duel.setAim('player', Math.PI / 2, -0.1);
      duel.fire('player');
      const events: SimEvent[] = [];
      while (state.projectiles.length > 0) events.push(...duel.step(1 / 60, STILL));
      return ofType(events, 'impact')[0].pos.x;
    };
    expect(fly(OPENS)).toBeLessThan(45.1);
    vi.restoreAllMocks();
    expect(fly(OPENS - 2)).toBeGreaterThan(45.1);
  });

  it.each<[VehicleId, ShellId]>([
    ['howitzer', 'shell'], ['howitzer', 'boulder'], ['howitzer', 'bomb1910'], ['mangonel', 'bomb1910'], ['mangonel', 'shell'],
    ['howitzer', 'lance'], ['howitzer', 'rooster'], ['howitzer', 'molotov'], ['howitzer', 'mjolnir'], ['howitzer', 'sword'],
  ])('one throw takes as many points off it as off a building: %s, %s', (playerVehicle, playerShell) => {
    const spots = (p: Spot) => [0, 0.2, 0.4].map((d) => ({ ...p, x: p.x + d - 0.2 }));
    const duel = field({ playerVehicle, playerShell });
    until(duel, OPENS);
    throwOnto(duel, 'player', spots(above(0)));
    const other = field({ playerVehicle, playerShell });
    throwOnto(other, 'player', spots({ x: HOUSE.x0 + 4, y: 8.6, z: HOUSE.z0 + 2 }));
    expect(duel.state.passage!.boat!.lost).toBe(other.save().lost[0]);
  });

  it('keeps what it has lost as it goes on, and sinks with its last point', () => {
    const duel = field();
    const { state } = duel;
    until(duel, OPENS);
    const events: SimEvent[] = [];
    (['player', 'computer', 'player'] as const).forEach((side, n) => {
      events.push(...throwOnto(duel, side, [above(n)]));
      expect(state.passage!.boat).toEqual({ cells: place(n), lost: n + 1 });
    });
    expect(ofType(events, 'boatHit')).toEqual([{ type: 'boatHit', cells: place(0), left: 2 }, { type: 'boatHit', cells: place(1), left: 1 }]);
    expect(ofType(events, 'boatSunk')).toEqual([{ type: 'boatSunk', cells: place(2), sunk: 1 }]);
    expect(place(2).every((cell) => state.terrain.kind[cell] === Block.Water && state.terrain.height[cell] === 2)).toBe(true);
    expect(ofType(events, 'damage')).toEqual([]);
    const later = until(duel, OPENS + 3);
    expect([ofType(later, 'boatMoved'), state.passage!.boat]).toEqual([[], { cells: place(2), lost: 3 }]);
    throwOnto(duel, 'computer', [above(2)]);
    expect(state.passage!.sunk).toBe(1);
  });

  it('is not hurt by a shell that comes down in the water beside it', () => {
    const duel = field();
    until(duel, OPENS);
    throwOnto(duel, 'player', [{ x: 44.5, y: 4, z: 5.5 }]);
    expect(duel.state.passage!.boat!.lost).toBe(0);
  });
});

describe('the third boat that sinks', () => {
  const ONE = { boat: { lane: [45, 46], from: 2, to: 36, points: 1 } } as const;

  it('is the last: the bridge closes when it would have, and opens no more', () => {
    const duel = field({}, ONE);
    const { state } = duel;
    const sunk: number[] = [];
    for (const n of [0, 1, 2]) {
      until(duel, OPENS + 8 * n);
      expect(state.passage!.openings.length).toBe(1);
      sunk.push(...ofType(throwOnto(duel, 'player', [above(0)]), 'boatSunk').map((e) => e.sunk));
    }
    expect([sunk, state.passage!.sunk, duel.save().nextOpening]).toEqual([[1, 2, 3], 3, null]);
    expect(ofType(until(duel, OPENS + 16 + 3), 'bridgeClosed')).toEqual([]);
    expect(ofType(until(duel, OPENS + 16 + 4), 'bridgeClosed').length).toBe(1);
    state.quietTurns = 0;
    const rest = until(duel, OPENS + 16 + 24);
    expect(rest.filter(({ type }) => type.startsWith('bridge'))).toEqual([]);
    expect(state.turnNumber).toBe(OPENS + 40);
  });

  it('takes back an opening that has been told of', () => {
    const duel = field({}, { ...ONE, rounds: [2, 2] }); // told of again as the last one is half over
    const { state } = duel;
    until(duel, 5);
    state.passage!.sunk = 2;
    until(duel, 7);
    expect(state.passage!.openings.map(({ opens }) => opens)).toEqual([5, 9]);
    throwOnto(duel, 'player', [above(2)]);
    expect(state.passage).toMatchObject({ openings: [{ opens: 5 }], sunk: 3 });
    const events = until(duel, 14);
    expect(events.map(({ type }) => type).filter((type) => type.startsWith('bridge'))).toEqual(['bridgeClosed']);
  });

  it('is counted over the match, and nothing else comes of it', () => {
    const duel = field({}, ONE);
    until(duel, OPENS);
    const { player, computer } = structuredClone(duel.state);
    throwOnto(duel, 'player', [above(0)]);
    expect([duel.state.player.hp, duel.state.computer.hp, duel.state.winner]).toEqual([player.hp, computer.hp, null]);
  });
});

describe('the computer', () => {
  /** Behind a wall that no shot at the player gets over, with a boat in the open, or not. */
  function mind(level: 'hard' | 'hell', isWalled: boolean, turn = OPENS + 1) {
    const duel = field();
    until(duel, turn);
    const { state } = duel;
    put(state.computer, { x: 54, z: 7.5 });
    put(state.player, { x: 8.5, z: 13.5 });
    if (isWalled) for (let z = 0; z < 40; z++) for (let x = 3; x <= 14; x++) if (Math.abs(x - 8.5) > 2.5 || Math.abs(z - 13) > 2.5) state.terrain.height[cellOf(x, z)] = 70;
    return { duel, state, tactician: new Tactician(level, state, () => 0.5) };
  }

  /** Fires what it has chosen as it has laid it: its random source has no error in it. */
  function shootAs({ duel, state, tactician }: Pick<ReturnType<typeof mind>, 'duel' | 'state' | 'tactician'>): { shell: ShellId; events: SimEvent[] } {
    const shell = tactician.chooseShell();
    const { yaw, pitch } = tactician.aim(shell);
    duel.changeShell('computer', shell);
    duel.endMove('computer');
    duel.setAim('computer', yaw, pitch);
    expect(duel.fire('computer')).toBe(true);
    const events: SimEvent[] = [];
    stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, STILL)));
    return { shell, events };
  }

  it.each(['hard', 'hell'] as const)('on %s shoots at a boat when no shot can hit the player', (level) => {
    const it = mind(level, true);
    const { shell, events } = shootAs(it);
    expect(shell).toBe('shell');
    expect(ofType(events, 'boatHit')).toEqual([{ type: 'boatHit', cells: place(1), left: 2 }]);
    expect(it.state.passage!.boat!.lost).toBe(1);
  });

  /** The player on a deck of its own, walled in but for the end of that; `lost` points are off it. */
  function onDeck(level: 'hard' | 'hell', lost: number) {
    const duel = field({}, {}, (b) => {
      b.deepWater(16, 23, 24, 38);
      b.span(16, 23, 29, 33, { kind: Block.Stone });
    });
    until(duel, OPENS + 1);
    const { state } = duel;
    put(state.computer, { x: 32.5, z: 33.5 });
    put(state.player, { x: 17.5, z: 31.5 });
    state.spans![2].lost = lost;
    for (let z = 26; z <= 36; z++) for (const x of [13, 14, 15, 20]) state.terrain.height[cellOf(x, z)] = 70;
    for (let x = 13; x <= 20; x++) for (const z of [27, 28, 34, 35]) state.terrain.height[cellOf(x, z)] = 70;
    state.beamCooldown.computer = 1;
    return { duel, state, tactician: new Tactician(level, state, () => 0.5) };
  }

  it.each([['hard', 0], ['hell', 0], ['hard', 2], ['hell', 2]] as const)('on %s it rather brings down the deck under the player, with %i points off that', (level, lost) => {
    const { state, ...rest } = onDeck(level, lost);
    const { shell, events } = shootAs({ state, ...rest });
    expect(shell).toBe(lost === 0 ? 'bomb1910' : 'shell');
    expect(ofType(events, 'damage').map(({ side, cause }) => [side, cause])).toContainEqual(['player', 'drowned']);
    expect(state.winner).toBe('computer');
  });

  it.each(['hard', 'hell'] as const)('on %s it shoots at the boat when no shell breaks that deck', (level) => {
    const { state, ...rest } = onDeck(level, 0);
    Object.assign(state.spans![2], { points: 9 });
    expect(ofType(shootAs({ state, ...rest }).events, 'boatHit').length).toBe(1);
  });

  it.each(['hard', 'hell'] as const)('on %s it brings its own deck down with that, which wins as well, but never its own alone', (level) => {
    /**
     * Side by side on two decks, or both on one of 12 columns, the computer farther east, a wall on this column between them; the
     * player has broken down, or is free to drive off.
     */
    const played = (last: number, first: number, wall: number, brokenDown = true) => {
      const duel = field({}, {}, (b) => {
        b.deepWater(16, 27, 24, 38);
        b.span(16, last, 29, 33, { kind: Block.Stone });
        if (first <= 27) b.span(first, 27, 29, 33, { kind: Block.Stone });
      });
      until(duel, OPENS + 1);
      const { state } = duel;
      put(state.computer, { x: 26, z: 31.5 });
      put(state.player, { x: 17.5, z: 31.5 });
      Object.assign(state.player, { brokenDown });
      for (let z = 24; z <= 38; z++) state.terrain.height[cellOf(wall, z)] = 70;
      state.beamCooldown.computer = 1;
      const tactician = new Tactician(level, state, () => 0.5);
      const under = (tactician as unknown as { aimAtSpan(): { shell: ShellId } | null }).aimAtSpan();
      const { events } = shootAs({ duel, state, tactician });
      vi.restoreAllMocks();
      return [under?.shell, state.winner, ofType(events, 'damage').filter(({ cause }) => cause === 'drowned').map(({ side }) => side)];
    };
    expect(played(21, 22, 21)).toEqual(['bomb1910', 'computer', ['player', 'computer']]);
    expect(played(18, 20, 23)).toEqual([undefined, null, []]); // farther than the bomb reaches from this side of the wall
    expect(played(27, 28, 21)).toEqual(['bomb1910', 'computer', ['player', 'computer']]);
    // The bomb takes six seconds to go off: a player that can drive is on the bank by then, and the computer would drown alone.
    expect([played(21, 22, 21, false)[0], played(27, 28, 21, false)[0]]).toEqual([undefined, undefined]);
  });

  it.each(['hard', 'hell'] as const)('on %s it rather shoots at the part of the player that sticks out from behind a pillar', (level) => {
    // Under a roof, or else a high arc would come down on the middle of it.
    const duel = field({}, {}, (b) => {
      roof({ points: 9 })(b); // which no shot of its own brings down on it
      b.land(26, 26, 26, 26, ROOF.bottom - 1, Block.Stone);
    });
    until(duel, OPENS + 1);
    const { state } = duel;
    put(state.player, { x: UNDER.x, z: 26 });
    put(state.computer, { x: 39.5, z: 26.5 });
    const tactician = new Tactician(level, state, () => 0.5);
    const { aimAtBoat } = tactician as unknown as { aimAtBoat(): object | null };
    expect(aimAtBoat.call(tactician)).not.toBe(null);
    const middle = exactAim(state.computer, state.player, 'shell', state.terrain);
    expect(reaches(state.computer, middle, state.player, state.terrain, [])).toBe(false);
    const { events } = shootAs({ duel, state, tactician });
    expect(ofType(events, 'impact').map(({ on }) => on)).toContain('vehicle');
    expect(ofType(events, 'boatHit')).toEqual([]);
  });

  it('looks at so many places at most on a long deck that it cannot get at, each once for a shell and a boulder', () => {
    const duel = field({}, {}, (b) => {
      b.deepWater(12, 27, 24, 38);
      b.span(12, 27, 28, 36, { kind: Block.Stone });
    });
    const { state } = duel;
    put(state.computer, { x: 44.5, z: 8.5 });
    put(state.player, { x: 20.5, z: 32.5 });
    state.spans![2].lost = 2; // so that every shell breaks it
    const deck = new Set(state.spans![2].cells);
    expect(deck.size).toBe(144);
    for (let cell = 0; cell < state.terrain.height.length; cell++) {
      const [x, z] = [(cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5];
      if (!deck.has(cell) && Math.hypot(x - state.computer.x, z - state.computer.z) > 5) state.terrain.height[cell] = 70;
    }
    const tactician = new Tactician('hell', state, () => 0.5) as unknown as Record<'aimAtSpan' | 'shellAt' | 'bombAt', () => unknown>;
    const [shells, bombs] = [vi.spyOn(tactician, 'shellAt'), vi.spyOn(tactician, 'bombAt')];
    expect(tactician.aimAtSpan()).toBe(null);
    expect([shells.mock.calls.length > 20, shells.mock.calls.length <= 2 * 56, bombs.mock.calls.length > 20, bombs.mock.calls.length <= 2 * 56 + 1]).toEqual([true, true, true, true]);
  });

  it.each(['hard', 'hell'] as const)('on %s it does not when one can, nor when there is none', (level) => {
    const open = mind(level, false);
    const shell = open.tactician.chooseShell();
    const { yaw } = exactAim(open.state.computer, open.state.player, 'shell', open.state.terrain);
    expect(Math.abs(open.tactician.aim(shell).yaw - yaw)).toBeLessThan(0.1);
    vi.restoreAllMocks();
    expect(mind(level, true, OPENS - 1).tactician.chooseShell()).toBe('bomb1910');
  });
});
