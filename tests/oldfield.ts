// The first Battlefield, Forest and Farm, frozen for the rule tests: their scripted shots and their stages must not depend
// on the layout of a map in the game. Each stands in for the generator of the real one, so the page and the match still call
// it 'battlefield', 'forest' or 'farm'.
import { vi } from 'vitest';
import { Block, MAP_D, MAP_W } from '../src/contract';
import { MAPS } from '../src/sim/maps';
import { Builder, strew } from '../src/sim/maps/builder';
import { randInt, type Rng } from '../src/sim/rng';
import { COMPUTER_SPAWN_X, digCrater, OPEN_GROUND, PLAYER_SPAWN_X, SPAWN_Z } from '../src/sim/terrain';
import * as trig from '../src/sim/trig';

/** It declares no starts, fuel tanks, barrage or landmarks: the usual ones and none. Do not change it. */
function field(rng: Rng): Builder {
  const b = new Builder(Block.Dirt);
  for (let i = 0; i < MAP_W * MAP_D; i++) {
    if (rng() < 0.45) b.world.terrain.kind[i] = Block.Grass;
  }
  for (const x of [22, 40]) {
    for (let z = 3; z <= 36; z++) {
      const bend = Math.floor(z / 6) % 2;
      b.land(x + bend, x + bend + 1, z, z, OPEN_GROUND - 1, Block.Dirt);
    }
  }
  for (let i = 0; i < 5; i++) {
    digCrater(b.world, randInt(rng, 18, 46), randInt(rng, 4, 36), false);
  }
  return b;
}

/** Until the mocks are restored. */
export function oldField(): void {
  vi.spyOn(MAPS.battlefield, 'make').mockImplementation(field);
}

/** The first Forest: 40 tall trees on grass and nothing else. Do not change it. */
function woods(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  const trees: [number, number][] = [];
  for (let tries = 0; trees.length < 40 && tries < 4000; tries++) {
    const x = randInt(rng, 2, MAP_W - 3);
    const z = randInt(rng, 2, MAP_D - 3);
    // Wide enough between trunks for the widest vehicle.
    if (trees.some(([tx, tz]) => trig.hypot(tx - x, tz - z) < 5)) continue;
    if ([PLAYER_SPAWN_X, COMPUTER_SPAWN_X].some((start) => trig.hypot(x + 0.5 - start, z + 0.5 - SPAWN_Z) <= 6)) continue;
    trees.push([x, z]);
    b.fill(x, x, z, z, randInt(rng, 7, 10), Block.Leaf);
  }
  return b;
}

const CROPS = [Block.Sand, Block.Grass, Block.Dirt]; // ripe wheat, greens, a ploughed field

/** The first Farm: strips of crops on both sides of a dirt track; the farmyard on one side, a pond on the other. Do not change it. */
export function farmField(rng: Rng): Builder {
  const b = new Builder(Block.Grass);
  for (const [z0, z1] of [[0, 15], [24, 39]]) {
    let crop = randInt(rng, 0, 2);
    for (let x = 0; x < MAP_W;) {
      const end = Math.min(MAP_W - 1, x + randInt(rng, 6, 9));
      b.land(x, end, z0, z1, OPEN_GROUND, CROPS[crop]);
      // A hedge between two fields, with a gate wide enough for any vehicle.
      if (x > 0 && x < MAP_W - 1 && Math.abs(x - 32) < 17) {
        const gate = randInt(rng, z0 + 1, z1 - 6);
        const top = OPEN_GROUND + randInt(rng, 1, 2);
        b.fill(x, x, z0 + 1, gate - 1, top, Block.Leaf);
        b.fill(x, x, gate + 5, z1 - 1, top, Block.Leaf);
      }
      crop = (crop + randInt(rng, 1, 2)) % 3;
      x = end + 1;
    }
  }
  b.land(0, MAP_W - 1, 19, 21, OPEN_GROUND, Block.Dirt);
  for (const z of [17, 23]) {
    for (const x of [18, 27, 36]) if (rng() < 0.6) b.fill(x, x + randInt(rng, 5, 7), z, z, OPEN_GROUND + 1, Block.Wood);
  }

  const north = rng() < 0.5;
  /** Rows counted from the far side of the yard or pond towards the track. */
  const rows = (from: number, to: number, there: boolean): [number, number] => (there ? [from, to] : [39 - to, 39 - from]);
  b.land(23, 43, ...rows(1, 15, north), OPEN_GROUND, Block.Dirt);
  b.fill(25, 29, ...rows(9, 12, north), OPEN_GROUND + 4, Block.Concrete); // farmhouse
  b.fill(31, 37, ...rows(3, 7, north), OPEN_GROUND + 6, Block.Brick); // barn
  b.fill(24, 27, ...rows(3, 5, north), OPEN_GROUND + 4, Block.Brick);
  for (const x of [39, 42]) b.fill(x, x + 1, ...rows(4, 5, north), OPEN_GROUND + randInt(rng, 7, 9), Block.Metal); // silos

  const pond = randInt(rng, 27, 36);
  b.land(pond - 5, pond + 5, ...rows(4, 12, !north), OPEN_GROUND, Block.Grass);
  for (const [half, from, to] of [[3, 5, 11], [4, 6, 10]]) {
    b.land(pond - half, pond + half, ...rows(from, to, !north), OPEN_GROUND - 1, Block.Water);
  }

  // Hay bales are Sand: the colour of straw, and they wear at the edges like it.
  const bale = (x: number, z: number) => b.fill(x, x + 1, z, z, OPEN_GROUND + randInt(rng, 1, 2), Block.Sand);
  strew(b, rng, 4, [18, 45, 1, 14], 2, 1, bale);
  strew(b, rng, 4, [18, 45, 25, 38], 2, 1, bale);
  // An orchard behind each start.
  for (const x0 of [2, 51]) {
    const [z0] = rows(3, 3, rng() < 0.5);
    for (let n = 0; n < 6; n++) {
      const x = x0 + (n % 3) * 4;
      const z = z0 < 20 ? z0 + (n > 2 ? 5 : 0) : z0 - (n > 2 ? 5 : 0);
      b.fill(x, x, z, z, OPEN_GROUND + randInt(rng, 3, 4), Block.Leaf);
    }
  }
  return b;
}

/** Until the mocks are restored, or what it returns is called. */
export function oldForest(): () => void {
  const spy = vi.spyOn(MAPS.forest as Required<typeof MAPS.forest>, 'make').mockImplementation(woods);
  return () => spy.mockRestore();
}

/** Until the mocks are restored, or what it returns is called. */
export function oldFarm(): () => void {
  const spy = vi.spyOn(MAPS.farm, 'make').mockImplementation(farmField);
  return () => spy.mockRestore();
}
