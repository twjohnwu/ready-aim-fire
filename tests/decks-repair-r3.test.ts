// What a device takes of the other one's match after a throw with several boulders, and after a bridge over deep water has gone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type ShellId, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import type { Builder } from '../src/sim/maps/builder';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, stepWhile, type Spot, throwAt } from './helpers';
import { ON_SPAN, RANGE, range, SIGN_CELLS, strip } from './range';
import { at, copyOf, put } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;

/** One throw of the player, both where they are put and unable to drive, and what the other device makes of the match after it. */
function thrown([vehicle, shell]: [VehicleId, ShellId], more: (b: Builder) => void, where: { player: object; computer: object }, spots: readonly Spot[]) {
  range([], undefined, [], [], Block.Wood, more);
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 0, player: { vehicle, shell }, computer: { vehicle: 'howitzer', shell: 'shell' },
  };
  const duel: Duel = createDuel(duelOf(setup));
  for (const side of ['player', 'computer'] as const) {
    Object.assign(duel.state[side], where[side], { energy: 0 });
    refreshVehicle(duel.state[side], duel.state.terrain);
  }
  throwAt(duel, 'player', spots);
  const before = copyOf(duel);
  let ticks = 0;
  stepWhile(() => duel.state.projectiles.length > 0, () => (ticks++, void duel.step(1 / 60, { player: IDLE, computer: IDLE })));
  const world = mapOf(setup);
  const takes = (change?: (s: Snapshot) => void): boolean => {
    const s = copyOf(duel);
    change?.(s);
    const guest = new Lockstep('guest', 1, setup, () => {});
    const still = new Map(Array.from({ length: ticks + 1 }, (_, i) => [i, { drive: [0, 0] }]));
    Object.assign(guest, { tick: ticks, agreed: { tick: 0, match: before }, inputs: { player: still, computer: new Map(still) }, repairDue: true });
    const isTaken = isRead(s) && isCopyOf(s, setup, RANGE, world, before);
    if (isTaken && !change) expect(guest.receive({ t: 'snap', m: 1, n: ticks, e: 1, s: structuredClone(s) }), 'as it is reckoned again').toBe(true);
    return isTaken;
  };
  return { duel, before, world, takes };
}

describe('a repair after a throw of several boulders', () => {
  /** A sign of one point, and the block of one point that stands there once it is down. */
  const weakSign = (b: Builder) => {
    const board = b.slab(20, 24, 26, 26, { kind: Block.Wood, bottom: 8, top: 10 });
    b.drop([{ falls: [board], stands: [b.dormant(20, 24, 26, 26, { kind: Block.Wood, height: 5, points: 1 })] }]);
  };
  const AWAY = { player: { x: 6.5, z: 8.5 }, computer: { x: 57.5, z: 34.5 } };
  const [BOARD, BLOCK] = [1, 2]; // after the house of the range

  it('is taken when one of them let a block rise and the next one broke that, and refused with the block never risen', () => {
    const { duel, takes, world } = thrown(['mangonel', 'boulder'], weakSign, AWAY, [{ x: 22.5, y: 11, z: 26.5 }, { x: 22.5, y: 24, z: 26.5 }]);
    const { lost, collapsed } = duel.save();
    expect([world.buildings[BLOCK].rises?.by, lost[BOARD], lost[BLOCK], collapsed]).toEqual([BOARD, 1, 1, [BOARD, BLOCK]]);
    expect(takes()).toBe(true);
    const flat = (s: Snapshot) => {
      put(s, 'height', SIGN_CELLS, 3);
      put(s, 'kind', SIGN_CELLS, Block.Rubble);
      s.lost[BLOCK] = 0;
      s.collapsed = [BOARD];
    };
    expect(takes(flat)).toBe(false);
  });

  it('is refused with a block flat that nobody kept down and nothing broke', () => {
    const { duel, takes } = thrown(['mangonel', 'boulder'], weakSign, AWAY, [{ x: 22.5, y: 11, z: 26.5 }]);
    const { lost } = duel.save();
    expect([lost[BOARD], lost[BLOCK], at(copyOf(duel), 'height', SIGN_CELLS[0]), takes()]).toEqual([1, 0, 5, true]);
    expect(takes((s) => (put(s, 'height', SIGN_CELLS, 3), put(s, 'kind', SIGN_CELLS, Block.Rubble)))).toBe(false);
  });
});

describe('a repair after a bridge has gone from under one that could not drive', () => {
  const ASHORE = { x: 52.5, z: 10.5, y: 3 };
  const fallen = (deep: boolean) => thrown(['howitzer', 'shell'], strip({ deep, points: 1 }), { player: { x: 6.5, z: 8.5 }, computer: ON_SPAN }, [{ x: 43.6, y: 3.6, z: 8.6 }]);

  it('is refused with that one ashore from deep water, whatever it has left', () => {
    const { duel, before, takes } = fallen(true);
    expect([duel.state.spans![0].lost, duel.state.computer.hp, duel.state.winner, takes()]).toEqual([1, 0, 'player', true]);
    for (const hp of [before.state.computer.hp, before.state.computer.hp - 2000, 1]) {
      expect([hp, takes((s) => {
        Object.assign(s.state.computer, ASHORE, { hp });
        Object.assign(s.state, { phase: 'flight', winner: null });
      })]).toEqual([hp, false]);
    }
  });

  it('is taken with that one ashore and unhurt from water that is not', () => {
    const { duel, before, takes } = fallen(false);
    const { computer } = duel.state;
    expect([computer.hp === before.state.computer.hp, computer.x !== ON_SPAN.x, takes()]).toEqual([true, true, true]);
  });
});
