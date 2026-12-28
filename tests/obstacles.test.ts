import { describe, expect, it } from 'vitest';
import { MAP_D, MAP_W } from '../src/contract';
import { PITCH_MAX, PITCH_MIN } from '../src/contract';
import type { Obstacle, SimEvent, Terrain, Vec3, VehicleId } from '../src/contract';
import { VEHICLES } from '../src/sim';
import type { Arena } from '../src/sim/damage';
import { hitPart } from '../src/sim/hit';
import { breakMet, firstMet, OBSTACLE_SHAPE, obstaclesNear } from '../src/sim/obstacles';
import { mulberry32 } from '../src/sim/rng';
import { createVehicle } from '../src/sim/vehicle';

const GROUND = 3;
const cellOf = (x: number, z: number) => z * MAP_W + x;
const at = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** Flat ground with swords on these cells, given by their corner. */
function field(...swords: [x: number, z: number][]) {
  const terrain = { height: new Uint8Array(MAP_W * MAP_D).fill(GROUND) } as unknown as Terrain;
  const obstacles = swords.map(([x, z]): Obstacle => ({ kind: 'sword', cell: cellOf(x, z) })).sort((a, b) => a.cell - b.cell);
  return { terrain, obstacles };
}
const post = field([20, 20]);

describe('the first standing sword on a straight way', () => {
  it('is met where the way enters its cell', () => {
    const met = firstMet(post, at(19, 4, 20.25), at(21, 4, 20.75))!;
    expect(met.obstacle).toBe(post.obstacles[0]);
    expect(met.share).toBeCloseTo(0.5, 12);
    expect(met.pos).toEqual(at(20, 4, 20.5));
  });

  it('is met at a corner that the way only grazes, and not beside it', () => {
    // It cuts off 0.02 of the corner at x = 20, z = 21; then it passes 0.01 beside it.
    const met = firstMet(post, at(19.9, 4, 20.88), at(20.1, 4, 21.08))!;
    expect(met.pos.x).toBeCloseTo(20, 12);
    expect(met.pos.z).toBeCloseTo(20.98, 12);
    expect(firstMet(post, at(19.9, 4, 20.91), at(20.1, 4, 21.11))).toBeNull();
  });

  it('is met along a face, but not next to it', () => {
    expect(firstMet(post, at(18, 4, 20), at(22, 4, 20))!.pos).toEqual(at(20, 4, 20));
    expect(firstMet(post, at(18, 4, 19.999), at(22, 4, 19.999))).toBeNull();
    expect(firstMet(post, at(18, 4, 21), at(22, 4, 21))).not.toBeNull();
    expect(firstMet(post, at(18, 4, 21.001), at(22, 4, 21.001))).toBeNull();
  });

  it('is met at once from the inside', () => {
    const from = at(20.3, 4, 20.6);
    expect(firstMet(post, from, at(25, 4, 20.6))).toMatchObject({ share: 0, pos: from });
  });

  it('is met by a way without any length only where it is', () => {
    const inside = at(20.3, 4, 20.6);
    expect(firstMet(post, inside, inside)).toMatchObject({ share: 0, pos: inside });
    for (const outside of [at(19.9, 4, 20.6), at(20.3, 5.1, 20.6), at(20.3, 2.9, 20.6)]) {
      expect(firstMet(post, outside, outside)).toBeNull();
    }
  });

  it('is met from above at its top, 2 blocks over the ground, and from below at the ground', () => {
    expect(firstMet(post, at(20.5, 6, 20.5), at(20.5, 2, 20.5))).toMatchObject({ share: 0.25, pos: at(20.5, 5, 20.5) });
    expect(firstMet(post, at(20.5, 2, 20.5), at(20.5, 6, 20.5))).toMatchObject({ share: 0.25, pos: at(20.5, 3, 20.5) });
    expect(firstMet(post, at(20.5, 6, 20.5), at(20.5, 5.01, 20.5))).toBeNull();
  });

  it('stands as high as the ground of its own cell', () => {
    const hill = field([20, 20]);
    hill.terrain.height[cellOf(20, 20)] = 6;
    expect(firstMet(hill, at(18, 4, 20.5), at(22, 4, 20.5))).toBeNull();
    expect(firstMet(hill, at(18, 7.5, 20.5), at(22, 7.5, 20.5))!.pos.x).toBe(20);
  });

  it('is the nearest of several, whichever way it goes', () => {
    const three = field([20, 20], [23, 21], [26, 22]);
    const [west, east] = [at(18, 4, 19.7), at(29, 4, 23.3)];
    expect(firstMet(three, west, east)!.obstacle.cell).toBe(cellOf(20, 20));
    expect(firstMet(three, east, west)!.obstacle.cell).toBe(cellOf(26, 22));
  });

  it('is met within the margin on every axis', () => {
    expect(firstMet(post, at(20.5, 3.3, 18), at(20.5, 3.3, 19.8), 0.3)!.pos.z).toBeCloseTo(19.7, 12);
    expect(firstMet(post, at(20.5, 3.3, 18), at(20.5, 3.3, 19.6), 0.3)).toBeNull();
    expect(firstMet(post, at(18, 5.2, 20.5), at(22, 5.2, 20.5), 0.3)!.pos.x).toBeCloseTo(19.7, 12);
  });

  it('is not met on a way that has no end, no start or no width', () => {
    const [from, to] = [at(18, 4, 20.5), at(22, 4, 20.5)];
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(firstMet(post, from, { ...to, [axis]: bad }), `to ${axis} ${bad}`).toBeNull();
        expect(firstMet(post, { ...from, [axis]: bad }, to), `from ${axis} ${bad}`).toBeNull();
      }
      expect(firstMet(post, from, to, bad), `margin ${bad}`).toBeNull();
    }
  });

  it('is not looked for off the map', () => {
    const edge = field([0, 0], [MAP_W - 1, MAP_D - 1]);
    expect(firstMet(edge, at(-5, 4, 0.5), at(3, 4, 0.5))!.pos.x).toBeCloseTo(0, 12);
    expect(firstMet(edge, at(-90, 4, -90), at(-80, 4, 90))).toBeNull();
    expect(firstMet(edge, at(90, 4, MAP_D - 0.5), at(60, 4, MAP_D - 0.5))!.pos.x).toBeCloseTo(MAP_W, 12);
  });

  it('is the one that a close look all along the way finds, for ways of any length and direction', () => {
    const rng = mulberry32(5);
    const crowd = field(...Array.from({ length: 60 }, (_, i): [number, number] => [15 + ((i * 7) % 13), 15 + i % 11]));
    crowd.obstacles = crowd.obstacles.filter(({ cell }, i, all) => cell !== all[i - 1]?.cell);
    let hits = 0;
    for (let i = 0; i < 2000; i++) {
      const place = () => at(13 + rng() * 17, 2 + rng() * 5, 13 + rng() * 15);
      const from = place();
      const to = i % 2 ? place() : at(from.x + rng() - 0.5, from.y + rng() - 0.5, from.z + rng() - 0.5);
      const met = firstMet(crowd, from, to);
      const spot = (share: number) => at(
        from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, from.z + (to.z - from.z) * share,
      );
      const inside = (p: Vec3) => p.y >= GROUND && p.y <= GROUND + 2
        && crowd.obstacles.find(({ cell }) => cell === cellOf(Math.floor(p.x), Math.floor(p.z)));
      let seen: Obstacle | undefined | false;
      let share = 0;
      for (; share <= 1 && !seen; share += 0.001) seen = inside(spot(share));
      if (met) hits++;
      // The close look may step over a corner, but never finds one that is not there, or an earlier one.
      if (seen) expect(met && met.share <= share, `way ${i}`).toBe(true);
      if (met) expect(inside(spot(met.share + 1e-9)) || met.share > 1 - 1e-6, `way ${i}`).toBe(met.obstacle);
    }
    expect(hits).toBeGreaterThan(300);
  });
});

describe('the cells looked at', () => {
  it('are only those along the way, however many swords stand on the field', () => {
    const full = field(...Array.from({ length: MAP_W * MAP_D }, (_, i): [number, number] => [i % MAP_W, Math.floor(i / MAP_W)]));
    const seen = new Set<unknown>();
    const height = new Proxy(full.terrain.height, { get: (cells, key) => (seen.add(key), Reflect.get(cells, key)) });
    // Above all of them, so that none is met and the whole way is looked at.
    expect(firstMet({ ...full, terrain: { ...full.terrain, height } }, at(10.5, 9, 10.2), at(40.5, 9, 20.4))).toBeNull();
    expect(seen.size).toBeGreaterThanOrEqual(40); // 31 columns, and a second row in each of ten
    expect(seen.size).toBeLessThanOrEqual(43);
  });
});

describe('those near a vehicle', () => {
  it.each(Object.keys(VEHICLES) as VehicleId[])('are all that it can be against, wherever it and its gun point: a %s', (id) => {
    const REACH = 6; // as far as hitPart() looks
    const { half, height } = OBSTACLE_SHAPE.deer;
    const crowd = field(...Array.from({ length: 13 * 13 }, (_, i): [number, number] => [14 + (i % 13), 14 + Math.floor(i / 13)]));
    const v = createVehicle('player', id, { ...crowd.terrain, crater: new Uint8Array(MAP_W * MAP_D) });
    const dice = mulberry32(9);
    let farthest = 0;
    const PITCHES = 9;
    for (let turn = 0; turn < 180; turn++) {
      for (let k = 0; k < PITCHES; k++) {
        const yaw = (turn * Math.PI) / 90;
        Object.assign(v, {
          x: 20 + dice(), z: 20 + dice(), heading: yaw, yaw: yaw + (k % 3), pitch: PITCH_MIN + ((PITCH_MAX - PITCH_MIN) * k) / (PITCHES - 1),
        });
        const near = new Set(obstaclesNear(crowd, v));
        for (const one of crowd.obstacles) {
          const [x, z] = [(one.cell % MAP_W) + 0.5, Math.floor(one.cell / MAP_W) + 0.5];
          const away = Math.max(Math.abs(x - v.x), Math.abs(z - v.z));
          if (away > REACH || away < 1) continue;
          // On ground of any height.
          for (let y = -2; y <= 4 + height; y += 0.25) {
            if (!hitPart(v, { x, y: v.y + y, z }, half)) continue;
            farthest = Math.max(farthest, away);
            if (!near.has(one)) throw new Error(`left out at ${away.toFixed(3)} blocks, heading ${yaw}, pitch ${v.pitch}`);
            break;
          }
        }
      }
    }
    expect(farthest).toBeGreaterThan(1.3);
    expect(obstaclesNear(crowd, v).length).toBeLessThan(crowd.obstacles.length);
  });
});

describe('breaking all that is met on a way', () => {
  it('goes in the order in which they are met, and leaves the others', () => {
    for (const back of [false, true]) {
      const { terrain, obstacles } = field([20, 20], [20, 24], [21, 20], [24, 21]);
      const events: SimEvent[] = [];
      const arena = { state: { terrain, obstacles }, emit: (e: SimEvent) => events.push(e) } as unknown as Arena;
      const ends = [at(18, 4, 20.1), at(26, 4, 21.7)];
      const [from, to] = back ? ends.reverse() : ends;
      breakMet(arena, from, to, 'beam');
      const cells = [cellOf(20, 20), cellOf(21, 20), cellOf(24, 21)];
      expect(events).toEqual((back ? cells.reverse() : cells).map((cell) => ({ type: 'swordBroken', cell, cause: 'beam' })));
      expect(obstacles.map((o) => o.cell)).toEqual([cellOf(20, 24)]);
    }
  });
});
