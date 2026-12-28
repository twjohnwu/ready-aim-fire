// More of the decks and of what comes down in stages: a part of a deck that something on it shuts off, rubble beside a dormant building,
// a landing with everything near taken, and which decks hell counts as gone with one shot.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type Fall, type ShellId, type Slab, type VehicleState } from '../src/contract';
import { createDuel, createSim } from '../src/sim';
import { solvePitch } from '../src/sim/ballistics';
import { FALL_DAMAGE } from '../src/sim/deck';
import { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { askRules, enumerate } from './decks-oracle';
import { ofType, throwOnto } from './helpers';
import { cellOf, DECK, ON_DECK, PIECES, pieces, RANGE, range, shortDeck, WATER_STARTS } from './range';

afterEach(() => void vi.restoreAllMocks());

/** Why the game refuses a map with this on it, or null. */
function refusal(more: (b: Builder) => void): string | null {
  range([], WATER_STARTS, [], [], Block.Wood, more);
  try {
    generateMap(RANGE, mulberry32(1));
    return null;
  } catch (e) {
    return String(e);
  } finally {
    vi.restoreAllMocks();
  }
}
/** The same of the rules and of the look at every state, on an empty floor. */
function told(more: (b: Builder) => void): { rules: string | null; oracle: string | null } {
  const b = new Builder(Block.Wood);
  b.world.starts = WATER_STARTS;
  more(b);
  const { why, laid } = askRules(b);
  return { rules: why, oracle: laid && enumerate(laid) };
}

describe('a deck with a bridge that can fall at one end, and a ramp at the other', () => {
  const [Z0, Z1] = [24, 32];
  type Truck = readonly [x0: number, x1: number, z0: number, z1: number];
  const road = (trucks: readonly Truck[], unbreakable = false) => (b: Builder) => {
    for (let step = 0; step <= 4; step++) {
      b.land(12 - step, 12 - step, Z0, Z1, 8 - step, Block.Wood);
      b.land(34 + step, 34 + step, Z0, Z1, 8 - step, Block.Wood);
    }
    b.land(13, 17, Z0, Z1, 2, Block.Water);
    b.span(13, 17, Z0, Z1, { kind: Block.Stone, height: 8, ...(unbreakable && { unbreakable }) });
    const deck = b.slab(18, 33, Z0, Z1, { kind: Block.Road, deck: true });
    for (const area of trucks) b.on(deck, ...area, { kind: Block.Metal, height: 11 });
  };
  const ACROSS: Truck = [25, 26, Z0, Z1];

  it('is refused with a truck across all of it, which leaves who came over the bridge no way off once that is down', () => {
    expect(refusal(road([ACROSS]))).toMatch(/no way off a part of a deck/);
    expect(told(road([ACROSS]))).toEqual({ rules: expect.stringMatching(/a part of a deck/), oracle: expect.stringMatching(/^shut off/) });
  });

  it('is taken with nothing on it, with a truck that one gets past, and with a bridge that nothing breaks', () => {
    for (const [trucks, unbreakable] of [[[]], [[[25, 26, Z0, Z0 + 1]]], [[ACROSS], true]] as [Truck[], boolean?][]) {
      expect([trucks, refusal(road(trucks, unbreakable))]).toEqual([trucks, null]);
      expect([trucks, told(road(trucks, unbreakable))]).toEqual([trucks, { rules: null, oracle: null }]);
    }
  });

  it('is refused with one two cells from the bridge that one gets past, but not from half over the edge of that', () => {
    const near = road([[20, 21, Z0, Z1 - 3]]);
    expect(refusal(near)).toMatch(/no way off a part of a deck/);
    expect(told(near)).toEqual({ rules: expect.stringMatching(/a part of a deck/), oracle: expect.stringMatching(/^shut off/) });
  });
});

describe('a dormant building beside what can come down', () => {
  /** A block under a board, so high, beside a building. */
  const beside = (height: number, built: (b: Builder) => void) => (b: Builder) => {
    built(b);
    const board = b.slab(20, 21, 25, 27, { kind: Block.Metal, bottom: 11, top: 12 });
    b.drop([{ falls: [board], stands: [b.dormant(20, 21, 25, 27, { kind: Block.Metal, height })] }]);
  };
  const wide = (b: Builder) => b.fill(22, 26, 23, 29, 8, Block.Brick);
  const thin = (b: Builder) => b.fill(22, 22, 23, 29, 8, Block.Brick);

  it('is refused where the rubble of a building would lead onto it, 1 block high at its edge and 2 inside or beside the dormant one', () => {
    const refused = (built: (b: Builder) => void) => [5, 6, 7].map((height) => /can be climbed/.test(refusal(beside(height, built)) ?? ''));
    expect([refused(() => {}), refused(thin), refused(wide)]).toEqual([[false, false, false], [true, false, false], [true, true, false]]);
    expect(refused((b) => b.fill(22, 22, 23, 29, 8, Block.Leaf))).toEqual([false, false, false]); // a tree leaves none
  });

  it('is refused so by the look at every state as well', () => {
    // The rules refuse these before the ways are asked for, so that look is at a map that they take, with the height changed.
    const climbs = (height: number, built: (b: Builder) => void) => {
      const b = new Builder(Block.Wood);
      beside(7, built)(b);
      const { why, laid } = askRules(b);
      const buildings = laid!.laid.map((one) => (one.rises ? { ...one, rises: { ...one.rises, height } } : one));
      return [why, enumerate({ world: laid!.world, laid: buildings })?.startsWith('climbed') ?? false];
    };
    expect([climbs(5, thin), climbs(6, thin), climbs(5, wide), climbs(6, wide), climbs(7, wide)]).toEqual([[null, true], [null, false], [null, true], [null, true], [null, false]]);
  });

  it('is refused by the rubble of another one that stands at the same time, and not by that of one that is gone by then', () => {
    const two = (isGone: boolean) => (b: Builder) => {
      const board = b.slab(20, 23, 25, 27, { kind: Block.Metal, bottom: 12, top: 13 });
      const [low, high] = [[20, 21, 5], [22, 23, 9]].map(([x0, x1, height]) => b.dormant(x0, x1, 25, 27, { kind: Block.Metal, height }));
      b.drop(isGone ? [{ stands: [high] }, { falls: [board], clears: [high], stands: [low] }] : [{ falls: [board], stands: [low, high] }]);
    };
    expect([refusal(two(false)), refusal(two(true))]).toEqual([expect.stringMatching(/can be climbed/), null]);
  });
});

describe('who comes down with a deck', () => {
  it('gets to a free place beyond a wall when the only one that it could drive to is taken, and is not lost', () => {
    range([], undefined, [], [], Block.Wood, shortDeck());
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const copy = structuredClone(duel.save());
    copy.lost[1] = 2;
    duel.load(copy);
    const { state } = duel;
    const { terrain } = state;
    // Walls all around the ground under the deck, and an open field far to the east.
    for (let cell = 0; cell < MAP_W * MAP_D; cell++) {
      const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
      if (z >= DECK.z0 && z <= DECK.z1 && x >= 22 && x <= 26) continue;
      terrain.height[cell] = x >= 48 ? 3 : 12;
      terrain.kind[cell] = Block.Wood;
    }
    const spot = { x: 24.5, z: 26.5 };
    delete state.player.deck;
    Object.assign(state.player, spot, { y: 3 });
    Object.assign(state.computer, spot, { deck: 1, y: DECK.top });
    const events = throwOnto(duel, 'player', [{ x: 23.4, z: 24.4, y: DECK.top + 0.6 }]);
    const [{ to }] = ofType(events, 'droppedOff');
    expect([to.x > 48, to.y, ofType(events, 'damage').find(({ cause }) => cause === 'fell')?.amount, duel.state.winner]).toEqual([true, 3, FALL_DAMAGE, 'computer']);
  });
});

describe('hell, on a deck with the player', () => {
  /** From a ramp in the west a long deck, and one behind it that hangs by that alone, or has a ramp of its own. */
  const row = (hasRamp: boolean) => (b: Builder) => {
    for (let step = 0; step <= 4; step++) {
      b.land(9 - step, 9 - step, DECK.z0, DECK.z1, 8 - step, Block.Wood);
      if (hasRamp) b.land(30 + step, 30 + step, DECK.z0, DECK.z1, 8 - step, Block.Wood);
    }
    b.slab(10, 24, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, points: 1 });
    b.slab(25, 29, DECK.z0, DECK.z1, { kind: Block.Road, deck: true, points: 9 });
  };

  it('does not count a deck that falls with that one as a way out for the player, and does one that stays up', () => {
    const fires = (hasRamp: boolean) => {
      range([], WATER_STARTS, [], [], Block.Wood, row(hasRamp));
      const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'trebuchet', playerShell: 'shell', difficulty: 'hell' });
      const tactician = new Tactician('hell', state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3));
      vi.restoreAllMocks();
      const stand = (v: VehicleState, x: number) => {
        Object.assign(v, { x, z: ON_DECK[0].z, deck: 1, y: DECK.top });
        refreshVehicle(v, state.terrain);
      };
      stand(state.computer, 19.5);
      stand(state.player, 24.6);
      state.player.hp = 1500;
      const aim = { yaw: Math.PI / 2, pitch: solvePitch(state.computer, { x: 23.5, y: DECK.top, z: ON_DECK[0].z }, false) };
      return tactician.mayFire('shell', aim);
    };
    expect([fires(false), fires(true)]).toEqual([true, false]);
  });

  it('counts one as gone that hangs by two others which the shot brings down together', () => {
    range([], undefined, [], [], Block.Wood, pieces({ points: 1 }, (b, [, middle]) => void (b.slabs[middle].points = 9)));
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty: 'hell' });
    const tactician = new Tactician('hell', state, mulberry32(1), new Uint8Array(MAP_W * MAP_D).fill(3)) as unknown as {
      decksDownBy(shell: ShellId, isStruck: (over: Fall) => boolean): readonly Slab[];
    };
    const down = (...struck: number[]) => tactician.decksDownBy('shell', ({ deck, on }) => struck.some((i) => deck === i || on.includes(cellOf(PIECES[i - 1][0], DECK.z0))))
      .map(({ cells }) => 1 + PIECES.findIndex(([x0]) => x0 === cells[0] % MAP_W));
    expect([down(1), down(2), down(3), down(1, 3)]).toEqual([[1], [], [3], [1, 2, 3]]);
  });
});
