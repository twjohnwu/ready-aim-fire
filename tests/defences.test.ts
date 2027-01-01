import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, ProjectileState, ShellId, SimEvent, VehicleId } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { Cutscenes } from '../src/render/cutscenes';
import { SHADOW_COUNT } from '../src/render/dodgescene';
import { Plating, PLATING_SECONDS } from '../src/render/plating';
import type { Quality } from '../src/render/quality';
import { VehicleView } from '../src/render/vehicle';
import { solvePitch } from '../src/sim/ballistics';
import { aimAt, IDLE, ofType, rig, type Rig } from './helpers';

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

describe.each(QUALITIES)('the defences of a vehicle, %s quality', (quality) => {
  let renderer: SceneRenderer;

  beforeEach(() => {
    vi.stubGlobal('location', { search: `?q=${quality}` });
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
  });
  afterEach(() => {
    renderer.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const objects = () => {
    const seen = new Set<THREE.Object3D>();
    (drawn.scene as THREE.Scene).traverse((o) => void seen.add(o));
    return seen;
  };

  /** One frame of the game loop. */
  function tick({ sim }: Rig): SimEvent[] {
    const events = renderer.inScene() ? [] : sim.step(FRAME, IDLE);
    renderer.setView('barrel');
    if (events.length > 0) renderer.handle(events, sim.state);
    renderer.frame(sim.state, FRAME);
    return events;
  }

  /** The player fires, and the match runs until the event `until`; returns the events of that step. */
  function play(
    shooter: VehicleId, target: VehicleId, shell: ShellId, until: SimEvent['type'], rolls: number[] = [],
    prepare: (match: Rig) => void = () => {},
  ) {
    const match = rig(shooter, target, shell);
    renderer.loadMatch(match.sim.state);
    tick(match);
    match.sim.endMove();
    aimAt(match.sim);
    prepare(match);
    match.force(...rolls);
    match.sim.fire();
    for (let i = 0; i < 1500; i++) {
      const events = tick(match);
      if (events.some((e) => e.type === until)) return { match, events };
    }
    throw new Error(`no ${until} event`);
  }

  describe('the machine gun of the Abrams', () => {
    it.each(['shell', 'lance', 'boulder', 'molotov'] as const)('has a scene of its own for the %s', (shell) => {
      // A lance and a boulder roll for their instant kill first.
      play('howitzer', 'abrams', shell, 'blocked', shell === 'lance' || shell === 'boulder' ? [0.5, 0] : [0]);
      expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([true, 'downed']);
    });

    it.each(['abrams', 'runner', 'quarryback'] as const)('leaves the rooster its scene at the %s', (target) => {
      play('howitzer', target, 'rooster', 'blocked', [0.5, 0]);
      expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([true, 'burst']);
    });
  });

  describe.each(['mortar', 'howitzer'] as const)('a dodge of the %s', (target) => {
    /** Plays up to the dodge; `view` is the vehicle's, `added` what the scene put into the picture. */
    function dodge() {
      const shadow = vi.spyOn(VehicleView.prototype, 'shadow');
      const { match } = play('abrams', target, 'shell', 'dodged', [0]);
      const view = shadow.mock.contexts[0] as VehicleView;
      const copies = shadow.mock.results.map((r) => r.value as THREE.Group);
      return { match, view, copies };
    }
    /** Where each part of the model is in the world. */
    function pose({ root }: VehicleView): number[] {
      root.updateMatrixWorld(true);
      const all: number[] = [];
      root.traverse((o) => void all.push(...o.matrixWorld.elements));
      return all;
    }
    const left = (copies: THREE.Group[]) => copies.filter((o) => objects().has(o)).length;

    it('slips aside from its after-images, and ends exactly where the rules have it', () => {
      const { match, view, copies } = dodge();
      const { computer: v } = match.sim.state;
      const rules = JSON.stringify(match.sim.state);
      expect(copies.length).toBe(SHADOW_COUNT[quality]);
      expect([renderer.inScene(), renderer.sceneAwaits(), left(copies)]).toEqual([true, 'missed', copies.length]);
      let farthest = 0;
      let last = Infinity;
      let seen = 0;
      while (renderer.inScene()) {
        renderer.frame(match.sim.state, FRAME);
        const off = view.root.position.length();
        farthest = Math.max(farthest, off);
        if (renderer.inScene()) last = off;
        seen = Math.max(seen, copies.filter((o) => o.visible).length);
      }
      expect(farthest).toBeGreaterThan(1);
      expect(last).toBeLessThan(1e-6); // it glides back, and does not jump
      expect(seen).toBe(copies.length);
      expect(left(copies)).toBe(0);
      expect(JSON.stringify(match.sim.state)).toBe(rules);
      expect(view.root.position.length()).toBe(0);
      const [hull] = view.root.children[0].children;
      expect([hull.position.x, hull.position.z, hull.rotation.y]).toEqual([v.x, v.z, v.heading]);
      expect(hull.position.y).toBeCloseTo(v.y, 6);
    });

    it('has the shot fly through the first after-image while the vehicle is aside', () => {
      const { match, view, copies } = dodge();
      while (renderer.sceneAwaits()) renderer.frame(match.sim.state, FRAME);
      expect(copies[0].position.length()).toBe(0);
      expect(copies[0].visible).toBe(true);
      expect(Math.hypot(view.root.position.x, view.root.position.z)).toBeGreaterThan(1);
    });

    it('frees what the after-images do not share with the vehicle', () => {
      const { copies } = dodge();
      const own: THREE.InstancedMesh[] = [];
      for (const copy of copies) copy.traverse((o) => { if (o instanceof THREE.InstancedMesh) own.push(o); });
      if (quality === 'low') expect(own.length).toBeGreaterThan(0);
      const freed = vi.fn();
      for (const mesh of own) mesh.addEventListener('dispose', freed);
      renderer.endScene();
      expect(freed).toHaveBeenCalledTimes(own.length);
    });

    it.each(['endScene', 'match end', 'new match', 'destroyed'])('is put away at once by: %s', (how) => {
      const { match: { sim }, view, copies } = dodge();
      const rest = pose(view);
      while (renderer.sceneAwaits()) renderer.frame(sim.state, FRAME);
      expect(pose(view)).not.toEqual(rest);
      if (how === 'endScene') {
        renderer.endScene();
        expect(pose(view)).toEqual(rest);
      } else if (how === 'match end') renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
      else if (how === 'destroyed') {
        const damage = {
          type: 'damage', side: 'computer', amount: 1, cause: 'burn', part: null, crit: false, halved: false, hpAfter: 0, by: 'player',
        } as const;
        renderer.handle([damage, { type: 'over', winner: 'player' }], sim.state);
      } else renderer.loadMatch(sim.state);
      expect(renderer.inScene()).toBe(false);
      renderer.frame(sim.state, FRAME);
      expect(left(copies)).toBe(0);
      expect(pose(view)).toEqual(rest);
    });
  });

  describe('one shot, one scene', () => {
    /** A volley of two at the dodging howitzer, in the air. */
    function volley() {
      const { state } = rig('howitzer', 'mangonel').sim;
      renderer.loadMatch(state);
      const shots = [0, 1].map((id): ProjectileState => ({
        id, owner: 'computer', shell: 'lance', pos: { x: state.player.x + 1, y: 4, z: state.player.z },
        vel: { x: -18, y: -5, z: 0 }, proc: id === 1, fuse: 0, rolling: false, fragment: false,
      }));
      const flight = (...ids: number[]): MatchState => (
        { ...state, turn: 'computer', phase: 'flight', projectiles: ids.map((id) => shots[id]) }
      );
      renderer.frame(flight(0, 1), FRAME);
      return { shots, flight };
    }

    it('films one dodge of a volley', () => {
      const { flight } = volley();
      const filmed = vi.spyOn(Cutscenes.prototype, 'dodge');
      renderer.handle([{ type: 'dodged', side: 'player' }, { type: 'dodged', side: 'player' }], flight());
      while (renderer.inScene()) renderer.frame(flight(), FRAME);
      renderer.handle([{ type: 'dodged', side: 'player' }], flight());
      expect([filmed.mock.calls.length, renderer.inScene()]).toEqual([1, false]);
    });

    it.each(['dodged', 'blocked'] as const)('an instant kill in the same step goes before what was %s', (type) => {
      const { shots, flight } = volley();
      const { pos } = shots[1];
      const kill: SimEvent[] = [
        { type: 'impact', pos, shell: 'lance', on: 'vehicle', radius: 0, by: 'computer' },
        { type: 'procEffect', shell: 'lance', pos },
        { type: 'damage', side: 'player', amount: 9, cause: 'kill', part: 'body', crit: false, halved: false, hpAfter: 0, by: 'computer' },
      ];
      const state = flight();
      renderer.handle([{ type, side: 'player' }, ...kill], state);
      expect([renderer.inScene(), renderer.sceneAwaits()]).toEqual([true, 'killed']);
    });

    it('a dodge in the step that ends the match is not filmed', () => {
      const { flight } = volley();
      renderer.handle([{ type: 'dodged', side: 'player' }], { ...flight(), phase: 'over' });
      expect(renderer.inScene()).toBe(false);
    });
  });

  describe('the cover of armour that halves a hit', () => {
    /** The covers in the picture now. */
    let covers: () => THREE.Object3D[];
    beforeEach(() => {
      const update = vi.spyOn(Plating.prototype, 'update');
      covers = () => {
        const { root } = update.mock.contexts.at(-1) as Plating;
        expect(objects().has(root)).toBe(true);
        return root.children;
      };
    });
    const short = ({ sim }: Rig) => { // beside the hull, within the blast
      const { player, computer } = sim.state;
      const pitch = solvePitch(player, { x: computer.x, y: computer.y, z: computer.z + 2.9 }, false);
      sim.setAim(Math.atan2(computer.x - player.x, computer.z + 2.9 - player.z), pitch);
    };

    it.each([
      ['tiger2', 'shell', 'direct', true], ['quarryback', 'shell', 'direct', true],
      ['tiger2', 'beam', 'direct', true], ['quarryback', 'beam', 'direct', true],
      ['tiger2', 'shell', 'blast', false], ['quarryback', 'shell', 'blast', false],
      ['tiger2', 'lance', 'kill', false], ['quarryback', 'lance', 'kill', false],
      ['abrams', 'shell', 'direct', false], ['howitzer', 'shell', 'direct', false], ['mortar', 'shell', 'direct', false],
      ['runner', 'shell', 'direct', false], ['ballista', 'shell', 'direct', false],
    ] as const)('%s hit by a %s, %s: %s', (target, shell, cause, shows) => {
      const { match, events } = play(
        'abrams', target, shell, 'damage', cause === 'kill' ? [0] : [], cause === 'blast' ? short : undefined,
      );
      expect(ofType(events, 'damage')).toMatchObject([{ cause, halved: shows }]);
      while (renderer.inScene()) tick(match); // the kill's
      expect(covers().length).toBe(shows ? 1 : 0);
    });

    it.each(['burn', 'reflect', 'blast', 'direct', 'kill'] as const)('does not show on damage by %s that is not halved', (cause) => {
      const { state } = rig('tiger2', 'quarryback').sim;
      renderer.loadMatch(state);
      renderer.handle([{ type: 'damage', side: 'player', amount: 9, cause, part: null, crit: false, halved: false, hpAfter: 9, by: cause === 'reflect' ? 'player' : 'computer' }], state);
      renderer.frame(state, FRAME);
      expect(covers()).toEqual([]);
    });

    it('goes along with the tank, holds nothing up, and is gone within a second', () => {
      const { match: { sim } } = play('abrams', 'tiger2', 'shell', 'damage');
      const v = sim.state.computer;
      let n = 0;
      for (; covers().length > 0; n++) {
        const [cover] = covers();
        expect([renderer.inScene(), renderer.windingUp(), renderer.collapsing(), renderer.sceneAwaits()])
          .toEqual([false, false, false, null]);
        expect(Math.hypot(cover.position.x - v.x, cover.position.z - v.z)).toBeLessThan(0.3); // but for the shake
        expect(cover.rotation.y).toBe(v.heading);
        v.x += 0.05;
        v.heading += 0.01;
        renderer.frame(sim.state, FRAME);
        expect(n).toBeLessThan(80);
      }
      expect(n * FRAME).toBeGreaterThan(PLATING_SECONDS - 0.1);
      expect(n * FRAME).toBeLessThan(1);
    });

    it('stays one cover through the pellets of a volley', () => {
      const { state } = rig('abrams', 'tiger2').sim;
      renderer.loadMatch(state);
      const hit: SimEvent = {
        type: 'damage', side: 'computer', amount: 100, cause: 'direct', part: 'body', crit: false, halved: true, hpAfter: 9000, by: 'player',
      };
      for (let i = 0; i < 4; i++) {
        renderer.handle([hit, hit], state);
        for (let f = 0; f < 8; f++) renderer.frame(state, FRAME);
        expect(covers().length).toBe(1);
      }
    });

    it.each(['over', 'endScene', 'new match'])('comes to no harm by: %s', (how) => {
      const { match: { sim } } = play('abrams', 'quarryback', 'shell', 'damage');
      if (how === 'over') renderer.handle([{ type: 'over', winner: 'player' }], sim.state);
      else if (how === 'endScene') renderer.endScene();
      else renderer.loadMatch(rig('abrams', 'howitzer').sim.state);
      renderer.frame(sim.state, FRAME);
      if (how === 'new match') expect(covers()).toEqual([]);
      for (let i = 0; i < 70; i++) renderer.frame(sim.state, FRAME);
      expect(covers()).toEqual([]);
    });
  });
});
