// FOR TESTING ONLY, reached by `?testrange=marked` or `hidden` on a development server: a flat firing range in the
// farm's place, with a battery, two tracks, fuel tanks, scenery, a bell tower, a windmill, a big tree, and deep water under
// two bridges and a drawbridge with its boats, so that they can be looked at while no map has them.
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
