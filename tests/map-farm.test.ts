import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W, type SceneryKind } from '../src/contract';
import { Dressing } from '../src/render/dressing';
import { Res } from '../src/render/res';
import { THEMES } from '../src/render/themes';
import { createSim, VEHICLES } from '../src/sim';
import { farm, FENCE_COLS, FENCE_ROWS, GATES, PASTURES, ROAD_COLS, ROAD_ROWS } from '../src/sim/maps/farm';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { cellAt, generateMap, type GeneratedMap, nearStart, pathExists, standing, startsConnected } from '../src/sim/terrain';
import { playScript, SELECTABLE } from './script';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const WIDEST = Math.max(...Object.values(VEHICLES).map((v) => v.radius));
const cellOf = (x: number, z: number) => z * MAP_W + x;
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);
const world = (seed: number) => generateMap('farm', mulberry32(seed));
const onRoad = (x: number, z: number) => (
  (x >= ROAD_COLS[0] && x <= ROAD_COLS[1]) || (z >= ROAD_ROWS[0] && z <= ROAD_ROWS[1])
);
const cellsOf = (map: GeneratedMap, kind: SceneryKind) => map.scenery!.filter((one) => one.kind === kind).map(({ cell }) => cell);
const inArea = (cell: number, [x0, x1, z0, z1]: readonly number[]) => xOf(cell) >= x0 && xOf(cell) <= x1 && zOf(cell) >= z0 && zOf(cell) <= z1;
const pastureOf = (cell: number) => PASTURES.findIndex((area) => inArea(cell, area));

/** The buildings, cover objects left out. */
function built({ buildings, cover }: GeneratedMap): number[][] {
  const covered = new Set(cover.flatMap((c) => c.cells));
  return buildings.map((b) => b.cells).filter(([cell]) => !covered.has(cell));
}

describe('Farm', () => {
  it('is level grass with a dirt road from edge to edge each way', () => {
    expect([ROAD_ROWS, ROAD_COLS]).toEqual([[17, 22], [29, 34]]);
    for (const seed of SEEDS) {
      const { terrain, ground } = world(seed);
      for (let c = 0; c < terrain.height.length; c++) {
        expect(ground[c], `${seed}: ${c}`).toBe(OPEN_GROUND);
        if (onRoad(xOf(c), zOf(c))) expect([terrain.height[c], terrain.kind[c]], `${seed}: ${c}`).toEqual([OPEN_GROUND, Block.Dirt]);
        else if (terrain.height[c] === OPEN_GROUND) expect(terrain.kind[c], `${seed}: ${c}`).toBe(Block.Grass);
      }
    }
  });

  it('starts the player at the west end of the road and the computer at the east end, facing along it', () => {
    for (const seed of SEEDS) {
      const { starts } = world(seed);
      expect(starts).toEqual({ first: { x: 10, z: 20 }, second: { x: 54, z: 20 } });
    }
  });

  it('has nothing that stands, and no animal, within 5 blocks of a start', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const { terrain, ground } = map;
      for (let c = 0; c < terrain.height.length; c++) {
        if (terrain.height[c] > ground[c]) expect(nearStart(map, xOf(c) + 0.5, zOf(c) + 0.5, 5), `${seed}: ${c}`).toBe(false);
      }
      for (const { kind, cell } of map.scenery!) {
        if (kind !== 'fence') expect(nearStart(map, xOf(cell) + 0.5, zOf(cell) + 0.5, 5), `${seed}: ${cell}`).toBe(false);
      }
    }
  });

  it('has fences in closed lines along both sides of both roads, open at the crossing and one gate to a field', () => {
    expect([FENCE_ROWS, FENCE_COLS]).toEqual([[16, 23], [28, 35]]);
    const lines = new Set<number>();
    for (const z of FENCE_ROWS) {
      for (let x = 0; x < MAP_W; x++) {
        if (x > 28 && x < 35) continue;
        if ((x >= 23 && x <= 26) || (x >= 37 && x <= 40)) continue;
        lines.add(cellOf(x, z));
      }
    }
    for (const x of FENCE_COLS) for (let z = 0; z < MAP_D; z++) if (z <= 16 || z >= 23) lines.add(cellOf(x, z));
    expect(GATES).toEqual([[23, 26], [37, 40]]);
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(cellsOf(map, 'fence'), `seed ${seed}`).toEqual([...lines].sort((a, b) => a - b));
      // No cover in a gate.
      for (const z of FENCE_ROWS) {
        for (const [from, to] of GATES) for (let x = from; x <= to; x++) expect(map.terrain.height[cellOf(x, z)]).toBe(OPEN_GROUND);
      }
    }
  });

  it('keeps sheep, cows and Merino in the two pastures, north-west and south-east, so many of each', () => {
    expect(PASTURES).toEqual([[0, 27, 0, 15], [36, 63, 24, 39]]);
    const totals = new Set<number>();
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      for (const kind of ['sheep', 'cow', 'merino'] as const) {
        for (const cell of cellsOf(map, kind)) expect(pastureOf(cell), `${seed}: ${kind} ${cell}`).not.toBe(-1);
      }
      for (const pasture of [0, 1]) {
        const count = (kind: SceneryKind) => cellsOf(map, kind).filter((cell) => pastureOf(cell) === pasture).length;
        expect(count('sheep')).toBeGreaterThanOrEqual(14);
        expect(count('sheep')).toBeLessThanOrEqual(20);
        expect(count('cow')).toBeGreaterThanOrEqual(4);
        expect(count('cow')).toBeLessThanOrEqual(7);
        expect(count('merino')).toBeGreaterThanOrEqual(1);
      }
      totals.add(cellsOf(map, 'merino').length);
    }
    expect([...totals].sort()).toEqual([3, 4, 5, 6, 7, 8]);
  }, 60_000);

  it('hides each Merino among at least 2 plain sheep within 3 cells, away from the starts and the roads', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const map = world(seed);
      const sheep = cellsOf(map, 'sheep');
      for (const cell of cellsOf(map, 'merino')) {
        const beside = sheep.filter((one) => Math.hypot(xOf(one) - xOf(cell), zOf(one) - zOf(cell)) <= 3);
        expect(beside.length, `${seed}: ${cell}`).toBeGreaterThanOrEqual(2);
        expect(onRoad(xOf(cell), zOf(cell))).toBe(false);
        expect(nearStart(map, xOf(cell) + 0.5, zOf(cell) + 0.5, 8), `${seed}: ${cell}`).toBe(false);
      }
    }
  }, 60_000);

  it('has a barn and a windmill in the north-eastern field and in the south-western one, and nothing else built', () => {
    const fields = [[36, 63, 0, 15], [0, 27, 24, 39]] as const;
    for (const seed of SEEDS) {
      const map = world(seed);
      const all = built(map);
      expect(all.length, `seed ${seed}`).toBe(4);
      for (const field of fields) {
        const own = all.filter((cells) => cells.every((cell) => inArea(cell, field)));
        const sorted = own.sort((a, b) => a.length - b.length);
        expect(sorted.map((cells) => [cells.length, map.terrain.kind[cells[0]], map.terrain.height[cells[0]] - OPEN_GROUND]), `seed ${seed}`)
          .toEqual([[9, Block.Concrete, 6], [24, Block.Brick, 5]]);
      }
    }
  });

  it('stands windowless barns and a mill without sails for the buildings with no name', () => {
    expect(THEMES.farm.stands).toEqual({ [Block.Brick]: 'barn', [Block.Concrete]: 'mill' });
    for (const seed of [1, 2, 3]) {
      const { state } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'farm', seed });
      const { kind, height } = state.terrain;
      const of = (block: Block) => [...kind.keys()].filter((cell) => kind[cell] === block && height[cell] > OPEN_GROUND + 3);
      const res = new Res();
      const dressing = new Dressing(res, 'high');
      // The columns of both barns and both mills are left to the models.
      const bare = dressing.load(state, undefined);
      expect([of(Block.Brick).length, of(Block.Concrete).length]).toEqual([48, 18]);
      expect([...bare].sort((a, b) => a - b), `seed ${seed}`).toEqual([...of(Block.Brick), ...of(Block.Concrete)].sort((a, b) => a - b));
      const models = dressing.root.children;
      expect(models.map(({ name }) => name).sort()).toEqual(['barn', 'barn', 'mill', 'windmill']);
      for (const model of models) expect(!!model.getObjectByName('sails'), model.name).toBe(model.name === 'windmill');
      // What is left of a barn that has lost a cell keeps its model, and a fallen one has none.
      const standing = () => {
        dressing.update(state.terrain, { isCut: () => false, isCracked: () => false }, 0);
        return dressing.root.children.filter(({ name }) => name === 'barn').length;
      };
      const west = of(Block.Brick).filter((cell) => xOf(cell) < MAP_W / 2);
      kind[west[0]] = Block.Rubble;
      expect(standing()).toBe(2);
      for (const cell of west) kind[cell] = Block.Rubble;
      expect(standing()).toBe(1);
      res.dispose();
    }
  });

  it('names one windmill, that of the south-western field, and has no other name, barrage, track or big tree', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      expect(Object.keys(map.landmarks!)).toEqual(['windmill']);
      const mill = map.landmarks!.windmill;
      expect(mill).toHaveLength(9);
      expect(mill.every((cell) => inArea(cell, [0, 27, 24, 39]))).toBe(true);
      expect([map.barrages, map.tracks, map.bigTree]).toEqual([undefined, undefined, undefined]);
    }
  });

  it('has a fuel tank beside the road near each start and one on the crossing, none in a pasture', () => {
    const middles = new Set<number>();
    for (const seed of SEEDS) {
      const { fuel, terrain } = world(seed);
      expect(fuel, `seed ${seed}`).toHaveLength(3);
      expect(fuel[0]).toBe(cellOf(16, 17));
      expect(fuel[2]).toBe(cellOf(47, 22));
      expect([cellOf(31, 19), cellOf(32, 20)]).toContain(fuel[1]);
      middles.add(fuel[1]);
      for (const cell of fuel) {
        expect(pastureOf(cell)).toBe(-1);
        expect(terrain.kind[cell]).toBe(Block.Dirt);
      }
    }
    expect(middles.size).toBe(2);
  });

  it('lets the widest vehicle drive along the road from start to start and touch no fence or animal', () => {
    for (const seed of SEEDS) {
      const map = world(seed);
      const { terrain, starts, scenery } = map;
      // The straight line along the road: cells under the hull can be stood on, and no piece is within its radius.
      const z = starts!.first.z;
      for (const { cell, kind } of scenery!) expect(Math.abs(zOf(cell) + 0.5 - z), `${seed}: ${kind} ${cell}`).toBeGreaterThan(WIDEST);
      const fits = standing(terrain, WIDEST);
      for (let x = Math.floor(starts!.first.x); x <= Math.floor(starts!.second.x); x++) {
        expect(fits(x, Math.floor(z)), `${seed}: ${x}`).toBe(true);
      }
      expect(pathExists(terrain, cellAt(starts!.first.x, z), cellAt(starts!.second.x, z), WIDEST), `seed ${seed}`).toBe(true);
      expect(startsConnected(map), `seed ${seed}`).toBe(true);
    }
  });

  it('is the same for the same seed, and others differ only in what is drawn by chance', () => {
    for (const seed of SEEDS) expect(world(seed)).toEqual(world(seed));
    expect(farm(mulberry32(1)).scenery).toEqual(farm(mulberry32(1)).scenery);
    const [a, b] = [world(1), world(2)];
    expect(cellsOf(a, 'sheep')).not.toEqual(cellsOf(b, 'sheep'));
    expect(cellsOf(a, 'fence')).toEqual(cellsOf(b, 'fence'));
    expect(b.starts).toEqual(a.starts);
  });

  it('draws among its maps', () => {
    expect(createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'farm', seed: 1 }).state.map).toBe('farm');
  });

  it.each(['easy', 'hard', 'hell'] as Difficulty[])('matches against %s end with a winner within 200 turns', (difficulty) => {
    for (const seed of [1, 2, 3]) {
      const { sim } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'farm', seed, difficulty });
      expect([sim.state.phase, sim.state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      expect(sim.state.turnNumber).toBeLessThanOrEqual(200);
    }
  }, 120_000);
});
