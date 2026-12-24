import { describe, expect, it } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import { refreshVehicle } from '../src/sim/vehicle';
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
