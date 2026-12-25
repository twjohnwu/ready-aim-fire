import { describe, expect, it } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { VehicleId } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { refreshVehicle, wheelZone } from '../src/sim/vehicle';
import { IDLE, rig } from './helpers';

const EAST = { x: 1, z: 0 };

describe('driving', () => {
  it('covers speed blocks per second at 1 energy per block, facing the way it goes', () => {
    const { sim } = rig('ballista', 'abrams');
    const { player } = sim.state;
    sim.step(1, EAST);
    expect(player.x).toBeCloseTo(18, 5);
    expect(player.energy).toBeCloseTo(92, 5);
    sim.step(0.5, { x: 0, z: 1 });
    expect(player.heading).toBeCloseTo(0, 5);
  });

  it('scales with the stick and clamps it to 1', () => {
    const { sim } = rig('ballista', 'abrams');
    sim.step(1, { x: 0.5, z: 0 });
    expect(sim.state.player.x).toBeCloseTo(14, 5);
    sim.step(1, { x: 5, z: 0 });
    expect(sim.state.player.x).toBeCloseTo(22, 5);
  });

  it('stops for good at zero energy', () => {
    const { sim } = rig('ballista', 'abrams');
    const { player } = sim.state;
    player.energy = 2.5;
    sim.step(2, EAST);
    expect(player.x).toBeCloseTo(12.5, 5);
    expect(player.energy).toBe(0);
    sim.step(1, EAST);
    expect(player.x).toBeCloseTo(12.5, 5);
  });

  it('climbs one block but not two, and not into water', () => {
    const wall = (height: number, kind: Block) => {
      const { sim } = rig('ballista', 'abrams');
      const { terrain, player } = sim.state;
      for (let z = 0; z < 40; z++) {
        for (let x = 15; x < 25; x++) {
          terrain.height[z * MAP_W + x] = height;
          terrain.kind[z * MAP_W + x] = kind;
        }
      }
      sim.step(1, EAST);
      return player;
    };
    const step = wall(4, Block.Stone);
    expect(step.x).toBeCloseTo(18, 5);
    expect(step.y).toBe(4);
    expect(wall(5, Block.Stone).x).toBeLessThan(15);
    expect(wall(9, Block.Brick).x).toBeLessThanOrEqual(15 - 1.3 + 1e-9);
    expect(wall(2, Block.Water).x).toBeLessThanOrEqual(15 - 1.3 + 1e-9);
  });

  it('cannot drive through the other vehicle or off the map', () => {
    const { sim } = rig('ballista', 'abrams');
    const { player, computer } = sim.state;
    computer.x = 16;
    sim.step(1, EAST);
    expect(player.x).toBeLessThanOrEqual(16 - 2.9 + 1e-9);
    sim.step(5, { x: -1, z: 0 });
    expect(player.x).toBeGreaterThanOrEqual(1.3);
  });

  it('wheel hits and craters slow it, craters do not stack, the floor is 1', () => {
    const { sim } = rig('quarryback', 'abrams');
    const { player, terrain } = sim.state;
    expect(player.speed).toBe(4);
    terrain.crater.fill(1);
    refreshVehicle(player, terrain);
    expect(player.speed).toBe(2);
    player.wheelsHit = [true, true, true, true];
    refreshVehicle(player, terrain);
    expect(player.speed).toBe(1);
    terrain.crater.fill(0);
    player.wheelsHit = [true, false, false, false];
    refreshVehicle(player, terrain);
    expect(player.speed).toBe(3);
  });

  it('is refused while aiming', () => {
    const { sim } = rig('ballista', 'abrams');
    expect(sim.endMove()).toBe(true);
    expect(sim.endMove()).toBe(false);
    sim.step(1, EAST);
    expect(sim.state.player.x).toBe(10);
    sim.step(0, IDLE);
  });
});

describe('damaged wheel and track zones', () => {
  const TURN = (12 * Math.PI) / 180;
  const SOUTH = { x: 0, z: 1 };

  /** The player's vehicle at (10, 20) facing +x, with the given zones knocked out. */
  function damaged(id: VehicleId, ...zones: number[]) {
    const { sim } = rig(id, 'abrams');
    const { player, terrain } = sim.state;
    for (const zone of zones) player.wheelsHit[zone] = true;
    refreshVehicle(player, terrain);
    return { sim, player };
  }

  it('takes side and end from where the zone sits: +x is the left', () => {
    expect([0, 1].map((i) => wheelZone('ballista', i))).toEqual([
      { side: 'right', end: null }, { side: 'left', end: null },
    ]);
    expect([0, 1].map((i) => wheelZone('runnerBike', i))).toEqual([
      { side: null, end: 'front' }, { side: null, end: 'rear' },
    ]);
    expect(wheelZone('quarryback', 1)).toEqual({ side: 'left', end: 'front' });
    expect(wheelZone('trebuchet', 2)).toEqual({ side: 'right', end: 'rear' });
    expect([0, 1, 2, 3].map((i) => wheelZone('mangonel', i))).toEqual([
      { side: 'right', end: 'front' }, { side: 'left', end: 'front' },
      { side: 'right', end: 'rear' }, { side: 'left', end: 'rear' },
    ]);
  });

  it('veers 12 degrees to the damaged side, hull and all', () => {
    // Facing +x with y up, the driver's left is -z (right = (-cos yaw, 0, sin yaw)).
    const left = damaged('ballista', 1);
    left.sim.step(1, EAST);
    expect(left.player.x).toBeCloseTo(10 + 7 * Math.cos(TURN), 5);
    expect(left.player.z).toBeCloseTo(20 - 7 * Math.sin(TURN), 5);
    expect(left.player.heading).toBeCloseTo(Math.PI / 2 + TURN, 5);

    const right = damaged('ballista', 0);
    right.sim.step(1, EAST);
    expect(right.player.z).toBeCloseTo(20 + 7 * Math.sin(TURN), 5);
  });

  it('adds up to 24 degrees for two zones of one side', () => {
    const { sim, player } = damaged('quarryback', 1, 3);
    sim.step(1, EAST);
    expect(Math.atan2(20 - player.z, player.x - 10)).toBeCloseTo(2 * TURN, 5);
  });

  it('drives straight when left and right are equally damaged', () => {
    const one = damaged('quarryback', 1);
    one.sim.step(1, EAST);
    expect(one.player.z).toBeLessThan(20);
    const both = damaged('quarryback', 0, 1);
    both.sim.step(1, EAST);
    expect(both.player.z).toBe(20);
    expect(both.player.heading).toBe(Math.PI / 2);
  });

  it('turns the hull at 0.6 of the rate per damaged front zone', () => {
    const turned = (id: VehicleId, ...zones: number[]) => {
      const { sim, player } = damaged(id, ...zones);
      sim.step(0.05, SOUTH);
      return Math.PI / 2 - player.heading;
    };
    expect(turned('runnerBike')).toBeCloseTo(0.4, 5);
    expect(turned('runnerBike', 0)).toBeCloseTo(0.4 * 0.6, 5);
    expect(turned('trebuchet', 0, 1)).toBeCloseTo(0.4 * 0.36, 5);
  });

  it('charges 1.25 times the energy per block per damaged rear zone', () => {
    const spent = (id: VehicleId, ...zones: number[]) => {
      const { sim, player } = damaged(id, ...zones);
      sim.step(1, EAST);
      return (100 - player.energy) / (player.x - 10);
    };
    expect(spent('runnerBike', 1)).toBeCloseTo(1.25, 5);
    expect(spent('trebuchet', 2, 3)).toBeCloseTo(1.5625, 5);

    const { sim, player } = damaged('runnerBike', 1);
    player.energy = 5;
    sim.step(2, EAST);
    expect(player.x).toBeCloseTo(14, 5);
    expect(player.energy).toBe(0);
  });

  it('gives a two-zone side vehicle no front or rear effect', () => {
    const { sim, player } = damaged('ballista', 1);
    sim.step(0.05, SOUTH);
    // Full turn rate towards the veered direction, and one energy per block.
    expect(player.heading).toBeCloseTo(Math.PI / 2 - 0.4, 5);
    expect(player.energy).toBeCloseTo(100 - 7 * 0.05, 5);
    expect(player.x - 10).toBeCloseTo(7 * 0.05 * Math.sin(TURN), 5);
  });

  it('names the effect in the toast, with tracks for the tracked vehicles', () => {
    const toastFor = (id: VehicleId, wheel: number) => {
      const shown: string[] = [];
      createAnnouncer((text) => shown.push(text), () => id).announce([{ type: 'wheelHit', side: 'player', wheel }]);
      return shown[0];
    };
    expect(toastFor('tiger2', 1)).toBe('我方左側履帶受損：行進會向左偏');
    expect(toastFor('ballista', 0)).toBe('我方右側輪子受損：行進會向右偏');
    expect(toastFor('runnerBike', 0)).toBe('我方前輪受損：轉向變慢');
    expect(toastFor('runnerBike', 1)).toBe('我方後輪受損：移動更耗能量');
    expect(toastFor('quarryback', 2)).toBe('我方右後履帶受損：行進會向右偏、移動更耗能量');
    expect(toastFor('trebuchet', 1)).toBe('我方左前輪受損：行進會向左偏、轉向變慢');
  });
});
