import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_W, type Obstacle, type SimEvent, type Terrain } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import type { Quality } from '../src/render/quality';
import { Res } from '../src/render/res';
import { FLASH_SECONDS, SHATTERS, Swords, type SwordFx } from '../src/render/swords';
import { aimAt, changed, IDLE, ofType, rig, runUntil, type Rig } from './helpers';
import { oldForest } from './oldfield';

/** What the stand-in for the GPU was last asked to draw. */
const drawn = vi.hoisted(() => ({ scene: null as unknown }));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      drawn.scene = scene;
    }
  },
}));

const FRAME = 1 / 60;
const QUALITIES: Quality[] = ['high', 'low'];
const EAST = Math.PI / 2;

beforeEach(() => void oldForest()); // the stage that these were written on

const m = new THREE.Matrix4();
/** The cells the instances stand in. */
function cellsOf(mesh: THREE.InstancedMesh): number[] {
  return Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, m);
    return Math.floor(m.elements[14]) * MAP_W + Math.floor(m.elements[12]);
  });
}

function stage(quality: Quality) {
  const fx = { spray: vi.fn(), glow: { sprite: vi.fn() } };
  const swords = new Swords(new Res(), fx as unknown as SwordFx, quality);
  const [standing, streaks] = swords.root.children as THREE.InstancedMesh[];
  return { fx, swords, standing, streaks };
}

const ground = (): Terrain => rig('ballista', 'howitzer').sim.state.terrain;
const list = (...cells: number[]): Obstacle[] => cells.map((cell) => ({ kind: 'sword', cell }));

describe.each(QUALITIES)('the swords, %s quality', (quality) => {
  it('are written only when the list or the ground under one changes, and lean the same every time', () => {
    const { swords, standing } = stage(quality);
    const terrain = ground();
    const write = vi.spyOn(standing, 'setMatrixAt');
    swords.stand({ terrain, obstacles: list(5, 700, 900) });
    swords.hear([{ type: 'swordLanded', cell: 900 }]);
    swords.stand({ terrain, obstacles: list(5, 700, 900) });
    expect([standing.count, write.mock.calls.length]).toEqual([3, 3]);
    swords.hear([{ type: 'swordBroken', cell: 700, cause: 'blast' }]);
    swords.stand({ terrain, obstacles: list(5, 900) });
    expect(cellsOf(standing)).toEqual([5, 900]);
    expect(write).toHaveBeenCalledTimes(4);
    terrain.height[900] = 4;
    swords.hear([changed(terrain, [900])]);
    swords.stand({ terrain, obstacles: list(5, 900) });
    expect(write).toHaveBeenCalledTimes(5);

    const other = stage(quality);
    other.swords.stand({ terrain, obstacles: list(5, 900) });
    expect(other.standing.instanceMatrix.array.slice(0, 32)).toEqual(standing.instanceMatrix.array.slice(0, 32));
  });

  it('are not looked over again until something has happened to them', () => {
    const { swords, standing } = stage(quality);
    const terrain = ground();
    const obstacles = list(5, 700);
    let reads = 0;
    const state = { terrain, get obstacles() { reads++; return obstacles; } };
    swords.stand(state);
    const first = reads;
    for (let i = 0; i < 10; i++) swords.stand(state);
    expect(reads - first).toBe(0);
    expect(standing.count).toBe(2);
  });

  it('throw shards for no more of them in one frame than the cap', () => {
    const { swords, fx } = stage(quality);
    const terrain = ground();
    for (let cell = 0; cell < 100; cell++) swords.shatter(cell, terrain);
    expect(fx.spray).toHaveBeenCalledTimes(SHATTERS[quality]);
    swords.update(FRAME);
    swords.shatter(1, terrain);
    expect(fx.spray).toHaveBeenCalledTimes(SHATTERS[quality] + 1);
  });

  it('flash in three streaks as one splits to the left and right only', () => {
    const { swords, streaks } = stage(quality);
    swords.split({ x: 10, y: 12, z: 10 }, EAST, true);
    swords.update(FRAME);
    expect(streaks.count).toBe(3);
  });

  it('flash in five streaks as one splits, for a moment', () => {
    const { swords, streaks, fx } = stage(quality);
    swords.split({ x: 10, y: 12, z: 10 }, EAST);
    swords.update(FRAME);
    expect(streaks.count).toBe(5);
    expect(fx.glow.sprite).toHaveBeenCalled();
    swords.update(FLASH_SECONDS);
    expect(streaks.count).toBe(0);
  });
});

describe.each(QUALITIES)('the renderer, %s quality', (quality) => {
  let renderer: SceneRenderer;

  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
  });

  /** The one mesh that has room for a sword on every cell. */
  function standing(): THREE.InstancedMesh {
    const found: THREE.InstancedMesh[] = [];
    (drawn.scene as THREE.Scene).traverse((o) => {
      if (o instanceof THREE.InstancedMesh && o.parent?.children.length === 2 && o.parent.name !== 'scenery' && o.geometry.attributes.color) found.push(o);
    });
    expect(found).toHaveLength(1);
    return found[0];
  }

  /** One frame of the game loop. */
  function tick({ sim }: Rig): SimEvent[] {
    const events = sim.step(FRAME, IDLE);
    renderer.handle(events, sim.state);
    renderer.frame(sim.state, FRAME);
    return events;
  }

  it('stands what the rules have, after a landing, a breaking and a restored match', () => {
    const match = rig('ballista', 'howitzer', 'sword');
    const { sim } = match;
    const cells = () => sim.state.obstacles.map((o) => o.cell);
    renderer.loadMatch(sim.state);
    tick(match);
    sim.endMove();
    sim.setAim(EAST, 0.2);
    sim.fire();
    let landed = false;
    for (let i = 0; i < 600 && !landed; i++) {
      landed = ofType(tick(match), 'swordLanded').length > 0;
      expect(cellsOf(standing())).toEqual(cells()); // none before its landing
    }
    for (let i = 0; i < 600 && sim.state.projectiles.length > 0; i++) tick(match);
    tick(match);
    expect(cells()).toHaveLength(5);
    expect(cellsOf(standing())).toEqual(cells());

    const [gone] = sim.state.obstacles.splice(2, 1);
    renderer.handle([{ type: 'swordBroken', cell: gone.cell, cause: 'blast' }], sim.state);
    renderer.frame(sim.state, FRAME);
    expect(cellsOf(standing())).toEqual(cells());

    const under = sim.state.obstacles[0].cell;
    const lift = () => (standing().getMatrixAt(0, m), m.elements[13]);
    const before = lift();
    sim.state.terrain.height[under] -= 1;
    renderer.handle([changed(sim.state.terrain, [under])], sim.state);
    renderer.frame(sim.state, FRAME);
    expect(lift()).toBeCloseTo(before - 1);

    // A repair or a resumed match hands over a copy of the state, with no events.
    const copy = structuredClone(sim.state);
    copy.obstacles.push({ kind: 'sword', cell: copy.obstacles.at(-1)!.cell + 1 });
    renderer.loadMatch(copy);
    renderer.frame(copy, FRAME);
    expect(cellsOf(standing())).toEqual(copy.obstacles.map((o) => o.cell));
  });

  it.each(['howitzer', 'mortar'] as const)('films a %s dodging the hammer, which then comes down', (target) => {
    const match = rig('ballista', target, 'mjolnir');
    const { sim } = match;
    renderer.loadMatch(sim.state);
    tick(match);
    sim.endMove();
    aimAt(sim);
    match.force(0);
    sim.fire();
    let events: SimEvent[] = [];
    for (let i = 0; i < 600 && ofType(events, 'dodged').length === 0; i++) events = tick(match);
    expect(ofType(events, 'dodged')).toHaveLength(1);
    expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([true, 'missed']);
    expect(sim.state.projectiles).toHaveLength(1);
    while (renderer.inScene()) renderer.frame(sim.state, FRAME);
    expect(ofType(runUntil(sim, () => sim.state.projectiles.length === 0), 'shock')).toHaveLength(1);
  });
});
