// What the rules tell of the things that the map has laid out (MatchState.objects): each as it was, for good, on every device of itself.
import { describe, expect, it } from 'vitest';
import { Block, type MapId } from '../src/contract';
import { Perspective } from '../src/net/perspective';
import { createDuel, createSim, type DuelConfig, mapOfDuel, resumeSim, type Snapshot, type TurnStart } from '../src/sim';
import { drawStart } from '../src/sim/match';
import { generateMap, MAP_IDS, objectsOf } from '../src/sim/terrain';
import { mulberry32 } from '../src/sim/rng';
import { IDLE, ofType, runUntil, throwOnto } from './helpers';

const configOf = (map: MapId, seed = 1): DuelConfig => ({
  seed, map, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'bomb1910', pvp: { computerShell: 'shell' },
});

describe('the objects of a match', () => {
  it.each(MAP_IDS)('%s: every building with columns, by its place in the list, and the cover by its shape', (map) => {
    const { terrain, ground, buildings, cover } = mapOfDuel(configOf(map));
    const { objects = [] } = createDuel(configOf(map)).state;
    expect(objects.map(({ id, cells }) => [id, cells])).toEqual(buildings.flatMap(({ cells }, i) => (cells.length > 0 ? [[i, cells]] : [])));
    expect(objects.filter(({ kind }) => kind !== 'building').map(({ kind, cells }) => ({ shape: kind, cells }))).toEqual(cover);
    for (const { id, cells, height, block, ground: under, beside, rises, stages } of objects) {
      const dormant = buildings[id].rises;
      expect(rises ?? false).toBe(dormant !== undefined);
      expect(stages).toEqual(dormant && { of: dormant.by ?? id, from: dormant.from, to: dormant.to });
      expect([height, block, under]).toEqual([
        cells.map((cell) => dormant?.height ?? terrain.height[cell]), cells.map((cell) => dormant?.kind ?? terrain.kind[cell]), cells.map((cell) => ground[cell]),
      ]);
      expect(height.every((top, n) => top > under[n])).toBe(true);
      expect(beside.every(([cell, top]) => !cells.includes(cell) && top === terrain.height[cell])).toBe(true);
    }
  });

  it('are left out where the map has nothing', () => {
    expect('objects' in createDuel(configOf('forest')).state).toBe(false);
  });

  it('take no roll: a map is the same with and without them', () => {
    const [rng, other] = [mulberry32(3), mulberry32(3)];
    const world = generateMap('farm', rng);
    const before = structuredClone(world);
    objectsOf(world);
    generateMap('farm', other);
    expect([world, rng.state]).toEqual([before, other.state]);
  });

  // By the map alone: on these nothing else is rolled for as a match is created.
  it.each(['farm', 'highway', 'downtown'] as const)('%s: creating a match takes no roll for them, after those that make the map', (map) => {
    const config = configOf(map);
    const rng = mulberry32(config.seed);
    drawStart(config, rng);
    const duel = createDuel(config);
    expect(duel.state.objects).toBeDefined();
    expect(duel.save().rng).toBe(rng.state);
  });

  it('are in no snapshot, and a device that takes one over has them of itself, damaged or not', () => {
    const duel = createDuel(configOf('farm'));
    const laid = structuredClone(duel.state.objects!);
    const hit = laid.find(({ kind }) => kind === 'building')!;
    const at = { x: (hit.cells[0] % 64) + 0.5, y: hit.height[0], z: Math.floor(hit.cells[0] / 64) + 0.5 };
    throwOnto(duel, 'player', [at]);
    expect(hit.cells.some((cell) => duel.state.terrain.kind[cell] !== Block.Brick && duel.state.terrain.height[cell] < hit.height[0])).toBe(true);
    const sent = JSON.stringify(duel.save());
    for (const word of ['objects', 'beside', 'barrier', 'crates']) expect(sent).not.toContain(word);
    const other = createDuel(configOf('farm'));
    other.load(JSON.parse(sent) as Snapshot);
    expect(other.state.objects).toEqual(laid);
    expect(other.hash()).toBe(duel.hash());
    expect(new Perspective(other.state, 'computer').state.objects).toBe(other.state.objects);
  });

  it('do not count for the hash', () => {
    const duel = createDuel(configOf('farm'));
    const before = duel.hash();
    duel.state.objects = undefined;
    expect(duel.hash()).toBe(before);
  });

  it('are in no saved match, and one that goes on has them as they were laid', () => {
    const config = { seed: 1, map: 'farm', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'bomb1910', difficulty: 'easy' } as const;
    const sim = createSim(config);
    const laid = structuredClone(sim.state.objects!);
    let last: TurnStart | null = null;
    let isHit = false;
    // Straight ahead until something that was laid has lost a part.
    for (let turn = 0; turn < 12 && !isHit; turn++) {
      if (sim.state.turn === 'player' && sim.state.phase === 'move') {
        sim.endMove();
        const { x, z } = sim.state.player;
        const [cell] = laid.map(({ cells }) => cells[0]).sort((a, b) => Math.hypot((a % 64) - x, a / 64 - z) - Math.hypot((b % 64) - x, b / 64 - z));
        sim.setAim(Math.atan2((cell % 64) + 0.5 - x, Math.floor(cell / 64) + 0.5 - z), 0.05);
        sim.fire();
      }
      const { turnNumber } = sim.state;
      isHit = ofType(runUntil(sim, () => sim.state.turnNumber > turnNumber || sim.state.phase === 'over'), 'terrainChanged')
        .some(({ cells }) => laid.some((one) => one.cells.some((cell) => cells.includes(cell))));
      last = sim.turnBegun() ?? last;
    }
    expect([isHit, last !== null]).toEqual([true, true]);
    const saved = JSON.stringify(last);
    for (const word of ['objects', 'beside', 'barrier', 'crates']) expect(saved).not.toContain(word);
    const resumed = resumeSim(config, JSON.parse(saved) as TurnStart)!;
    expect(resumed.state.objects).toEqual(laid);
    expect(laid.some(({ cells, height }) => cells.some((cell, n) => resumed.state.terrain.height[cell] !== height[n]))).toBe(true);
    resumed.step(1 / 60, IDLE);
    expect(resumed.state.objects).toEqual(laid);
  });
});
