// FOR TESTING ONLY, reached by `?testrange=marked` or `hidden` on a development server: a flat firing range in the
// farm's place, with a battery, two tracks, fuel tanks, scenery, a bell tower, a windmill, a big tree, a cargo tunnel under
// a roof, a ship that hangs with its cargo and comes down in three stages, a raised road with a car and a truck on it, and deep water under two bridges and a drawbridge with its boats, so that they can be looked at while no map has them.
// It is tests/range.ts again, over grass, which burns. Two devices that do not both have it cannot play each other.
import { Block, MAP_D, MAP_W, type MapId } from '../contract';
import { MAPS } from '../sim/maps';
import { Builder, christmasTree, OPEN_GROUND } from '../sim/maps/builder';
import { startsOf } from '../sim/terrain';

export const TEST_RANGE: MapId = 'farm';

export function installTestRange(how: 'marked' | 'hidden'): void {
  MAPS[TEST_RANGE].make = () => {
    const b = new Builder(Block.Grass);
    const { player } = startsOf({});
    const [sx, sz] = [Math.floor(player.x), Math.floor(player.z)];
    const cell = (x: number, z: number) => z * MAP_W + x;
    const modes = { easy: how, hard: how, hell: how, pvp: how } as const;
    b.fill(30, 37, 6, 9, 8, Block.Brick);
    b.fill(24, 24, sz - 6, sz - 6, 8, Block.Leaf);
    b.land(39, 41, 29, 31, 2, Block.Water);
    b.barrages.push({ id: 'guns', area: { rect: [sx - 4, sx + 20, sz - 8, sz + 8] }, shells: 4, rounds: [1, 1], modes });
    // One through the starts, so that who stays there is run over, and one across it.
    b.tracks.push(
      { id: 'main', along: 'x', lanes: [sz - 1, sz + 1], rounds: [2, 2], modes },
      { id: 'branch', along: 'z', lanes: [31, 33], rounds: [2, 2], modes },
    );
    // Ahead of the player and south of the track: a strip of umbrellas and a patch of bushes to drive into.
    for (let x = sx + 6; x <= sx + 17; x += 2) b.scenery.push({ kind: 'umbrella', cell: cell(x, sz + 4) });
    for (let x = sx + 6; x <= sx + 11; x++) {
      for (let z = sz + 7; z <= sz + 10; z++) b.scenery.push({ kind: 'bush', cell: cell(x, z) });
    }
    b.fill(sx + 14, sx + 16, sz + 8, sz + 10, OPEN_GROUND + 9, Block.Brick);
    b.fill(sx + 24, sx + 26, sz + 8, sz + 10, OPEN_GROUND + 6, Block.Concrete);
    Object.assign(b.landmarks, { bell: cell(sx + 14, sz + 8), windmill: cell(sx + 24, sz + 8) });
    christmasTree(b, sx + 8, sz - 5);
    b.bigTree = cell(sx + 8, sz - 5);
    // North of the player: a lane between two stacks of containers, under a roof that three shells bring down.
    b.fill(sx + 6, sx + 15, 2, 3, OPEN_GROUND + 4, Block.Metal);
    b.fill(sx + 6, sx + 15, 9, 10, OPEN_GROUND + 4, Block.Metal);
    b.slab(sx + 6, sx + 15, 4, 8, { kind: Block.Metal });
    // South of the player: a ship that three shells bring down. The first one lets its cargo fall, with two fuel tanks, the second one
    // the ship, onto that, and the third one breaks it up into two heaps of rubble with a gap that any vehicle fits through.
    const [x0, x1, z0, z1] = [sx + 4, sx + 17, sz + 13, sz + 17];
    const ship = b.slab(x0, x1, z0, z1, { kind: Block.Metal, bottom: OPEN_GROUND + 4, top: OPEN_GROUND + 8, model: 'hangingShip' });
    const cargo = [[x0 + 2, z0], [x0 + 6, z0 + 3], [x0 + 10, z0]].map(([x, z]) => (
      b.dormant(x, x + 1, z, z + 1, { kind: Block.Metal, height: OPEN_GROUND + 3 })
    ));
    const wreck = b.dormant(x0, x1, z0, z1, { kind: Block.Metal, height: OPEN_GROUND + 4, wreck: true });
    const heaps = [[x0, x0 + 3], [x0 + 9, x1]].map(([from, to]) => b.dormant(from, to, z0, z1, { kind: Block.Rubble, height: OPEN_GROUND + 2 }));
    b.drop([
      { harm: 1000, stands: cargo, tanks: [cell(x0 + 4, z0 - 2), cell(x0 + 9, z0 - 2)] },
      { falls: [ship], harm: 'kill', stands: [wreck] },
      { clears: [wreck], stands: heaps },
    ]);
    // South-west of the player: a raised road between two ramps, in one piece that three shells bring down, over a road along the track.
    // A car and a truck stand on it, the truck two cells from either ramp, with a bush beside the one and an umbrella behind the other.
    const [w, e, n, s] = [sx - 7, sx - 2, sz + 7, sz + 12];
    for (let step = 0; step < 5; step++) {
      b.land(w, e, n - 5 + step, n - 5 + step, OPEN_GROUND + 1 + step, Block.Road);
      if (step < 4) b.land(w, e, s + 4 - step, s + 4 - step, OPEN_GROUND + 1 + step, Block.Road); // up to a block below the deck
    }
    b.land(0, sx + 3, n + 1, s - 1, OPEN_GROUND, Block.Road);
    const raised = b.slab(w, e, n, s, { kind: Block.Road, deck: true });
    b.on(raised, w, w, n + 1, n + 2, { kind: Block.Metal, height: OPEN_GROUND + 7 });
    b.on(raised, e, e, n + 2, n + 3, { kind: Block.Metal, height: OPEN_GROUND + 9 });
    b.scenery.push({ kind: 'bush', cell: cell(w, s) }, { kind: 'umbrella', cell: cell(e, s) });
    b.hold(raised, [cell(w, s), cell(e, s)]);
    // West of the enemy, off the tracks: deep water with a bridge that three shells bring down, and one that nothing does.
    b.deepWater(41, 46, 4, 17);
    b.span(41, 46, 5, 9, { kind: Block.Stone });
    b.span(41, 46, 12, 16, { kind: Block.Metal, unbreakable: true });
    // South of the track: a drawbridge that opens every other round, over a strip of deep water that the boats go down.
    b.deepWater(44, 49, 23, MAP_D - 1);
    b.drawbridge(44, 49, 29, 33, { kind: Block.Stone, along: 'x', rounds: [2, 2], modes, boat: { lane: [46, 47], from: 24, to: MAP_D - 1 } });
    b.fuel = [cell(sx + 6, sz), cell(sx + 6, sz + 5), cell(sx + 9, sz - 5), cell(MAP_W / 2, sz - 6)];
    return b;
  };
}
