// Two devices over a Mangonel with its gun nearly straight up: a repair is taken while one of its pellets has come down behind it and the others fly.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MUZZLE_SPEED } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { createDuel, type Snapshot } from '../src/sim';
import { direction, scale, TICK } from '../src/sim/ballistics';
import type { Builder } from '../src/sim/maps/builder';
import { PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD } from '../src/sim/projectile';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, stepWhile } from './helpers';
import { RANGE, range } from './range';
import { copyOf } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const DEG = Math.PI / 180;
const STILL = { player: IDLE, computer: IDLE };
const setup: MatchSetup = {
  seed: 1, map: RANGE, host: 'player', delay: 0, player: { vehicle: 'mangonel', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' },
};
/** A post of one cell, the building after the house of the range, and a block behind the gun on which a pellet comes down before the others do. */
const POST = { x: 20, z: 29 };
const BLOCK = { x0: 18, x1: 20, z0: 31, z1: 33, height: 5 };
const field = (b: Builder): void => {
  b.fill(POST.x, POST.x, POST.z, POST.z, 8, Block.Brick);
  b.land(BLOCK.x0, BLOCK.x1, BLOCK.z0, BLOCK.z1, BLOCK.height, Block.Wood);
};

describe('a repair in the middle of a steep throw', () => {
  /** Throws eastwards from here with the first pellet as far back and to the side as one can be, until that has come down. */
  function thrown(degrees: number, at: { x: number; z: number }) {
    range([], undefined, [], [], Block.Wood, field);
    const duel = createDuel(duelOf(setup));
    const { state } = duel;
    Object.assign(state.player, at);
    refreshVehicle(state.player, state.terrain);
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, degrees * DEG);
    duel.fire('player');
    const start = copyOf(duel);
    const [yaw, pitch] = [Math.PI / 2 - PELLET_YAW_SPREAD, degrees * DEG + PELLET_PITCH_SPREAD * 0.9999]; // no roll gets to all of it
    start.state.projectiles[0].vel = scale(direction(yaw, pitch), MUZZLE_SPEED);
    duel.load(structuredClone(start));
    let down: { x: number; z: number } | undefined;
    let tick = 0;
    stepWhile(() => !down, () => {
      down = ofType(duel.step(TICK, STILL), 'impact').at(0)?.pos;
      tick += 1;
    });
    return { duel, start, tick, down: down! };
  }

  it.each([89, 89.25, 89.5, 90])('at %f degrees is taken when a pellet behind the gun has just grazed a building', (degrees) => {
    // Where it comes down, from the gun; and then the gun so that the middle of the post is as far off that as the blast gets, straight to the side of its way.
    const from = { x: BLOCK.x0 + 1.5 - MUZZLE_SPEED * Math.cos((degrees + 2) * DEG) * 7.9, z: BLOCK.z0 + 1.5 };
    const { down } = thrown(degrees, from);
    const [reach, sin, cos] = [2 - 5e-4, Math.sin(PELLET_YAW_SPREAD), Math.cos(PELLET_YAW_SPREAD)];
    const at = { x: from.x - down.x + POST.x + 0.5 - reach * sin, z: from.z - down.z + POST.z + 0.5 + reach * cos };
    const { duel, start, tick } = thrown(degrees, at);
    expect(duel.state.projectiles.length).toBe(start.state.projectiles.length - 1);
    const s = copyOf(duel);
    expect([start.lost[1], s.lost[1]]).toEqual([0, 1]);

    const isRead = readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
    expect([isRead, isCopyOf(s, setup, RANGE, mapOf(setup)), isCopyOf(s, setup, RANGE, mapOf(setup), start)]).toEqual([true, true, true]);
    const none = () => new Map<number, TickInput>(Array.from({ length: tick }, (_, i) => [i, { drive: [0, 0] }]));
    const guestAt = () => Object.assign(new Lockstep('guest', 1, setup, () => {}), { tick, agreed: { tick: 0, match: start }, inputs: { player: none(), computer: none() }, repairDue: true });
    const takes = (copy: Snapshot) => {
      const guest = guestAt() as Lockstep;
      return guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(copy) }) && guest.rules.hash() === duel.hash();
    };
    expect(takes(s)).toBe(true);
    const more = structuredClone(s);
    more.lost[0] = 1; // the house, far off
    more.shots.struck[0].unshift(0);
    expect(isCopyOf(more, setup, RANGE, mapOf(setup), start)).toBe(false);
  });
});
