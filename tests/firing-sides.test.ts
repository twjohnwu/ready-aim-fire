// The guns of both sides at once, which the rules of a match in turns never have: each goes through its own sequence.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Side, SimEvent, VehicleId } from '../src/contract';
import { createRenderer, type SceneRenderer, type Staging } from '../src/render';
import { Firing, type FireFx, settleOf, windUpOf } from '../src/render/firing';
import { Res } from '../src/render/res';
import { VehicleView } from '../src/render/vehicle';
import { rig } from './helpers';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {}
  },
}));

const FRAME = 1 / 60;
/** Frames between the two shots: 0.1 s. */
const APART = 6;

beforeEach(() => void vi.stubGlobal('location', { search: '?q=high' }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Local transform and visibility of everything in the model, but for what is not part of it: the flames and the ring. */
function pose({ root }: VehicleView): number[][] {
  const list: number[][] = [];
  root.children[0].traverse((o) => {
    if (o.matrixAutoUpdate) o.updateMatrix();
    list.push([...o.matrix.elements, Number(o.visible)]);
  });
  return list;
}

describe('Firing with both sides', () => {
  /** Lets each of these fire at its frame, and tells how each model was and what was told, frame by frame. */
  function run(shots: Partial<Record<Side, [id: VehicleId, at: number]>>, each: (firing: Firing, n: number) => void = () => {}) {
    const res = new Res();
    const fx = { haze: vi.fn(), jolt: vi.fn(), glow: { bloom: vi.fn(), ember: vi.fn() } };
    const firing = new Firing(res, fx as unknown as FireFx, 'high');
    const cues: number[] = [];
    let n = 0;
    firing.onCue = () => void cues.push(n);
    const { state } = rig('ballista', 'abrams').sim;
    const guns = (Object.entries(shots) as [Side, [VehicleId, number]][]).map(([side, [id, at]]) => {
      const v = { ...state[side], id, pitch: 0.6 };
      const view = new VehicleView(res, side, new THREE.BufferGeometry());
      view.build(id);
      view.update(v, FRAME, 0);
      return { side, at, v, view };
    });
    const poses: Partial<Record<Side, number[][][]>> = Object.fromEntries(guns.map(({ side, view }) => [side, [pose(view)]]));
    const people: number[] = [];
    for (; n < 200; n++) {
      for (const { at, v, view } of guns) if (n === at) firing.start(v, view, () => v.y);
      each(firing, n);
      people.push(firing.root.children.length);
      firing.update(FRAME);
      for (const { side, view } of guns) poses[side]!.push(pose(view));
    }
    return { firing, poses, cues, people };
  }

  it.each([['abrams', 'tiger2'], ['ballista', 'mortar'], ['trebuchet', 'trebuchet'], ['howitzer', 'mortar'], ['mangonel', 'abrams']] as [VehicleId, VehicleId][])(
    'plays the %s and the %s to their ends, each as it does alone', (mine, theirs) => {
      const both = run({ player: [mine, 0], computer: [theirs, APART] });
      const [one, other] = [run({ player: [mine, 0] }), run({ computer: [theirs, APART] })];
      expect(both.poses.player).toEqual(one.poses.player);
      expect(both.poses.computer).toEqual(other.poses.computer);
      // Both have moved, the first one after the shot of the second too, and both are at rest in the end.
      for (const side of ['player', 'computer'] as const) {
        const [rest, ...then] = both.poses[side]!.map((p) => JSON.stringify(p));
        expect(then.slice(APART + 1, APART + 10).some((p) => p !== rest) || windUpOf(side === 'player' ? mine : theirs) > 0).toBe(true);
        expect(then.some((p) => p !== rest)).toBe(true);
        expect(then.at(-1)).toBe(rest);
      }
      expect(both.cues).toEqual([...one.cues, ...other.cues].sort((a, b) => a - b));
      expect(both.people).toEqual(one.people.map((n, i) => n + other.people[i]));
      expect(both.firing.root.children.length).toBe(0);
    },
  );

  it('ends only the one of the side that it is told, or both', () => {
    const shots: Parameters<typeof run>[0] = { player: ['howitzer', 0], computer: ['mortar', APART] };
    const alone = run({ computer: shots.computer });
    const one = run(shots, (firing, n) => void (n === 20 && firing.cancel('player')));
    expect(one.poses.computer).toEqual(alone.poses.computer);
    expect(one.poses.player!.at(21)).toEqual(one.poses.player![0]);
    expect([one.cues, one.people.at(20)]).toEqual([alone.cues, alone.people.at(20)]);
    const none = run(shots, (firing, n) => void (n === 20 && firing.cancel()));
    for (const side of ['player', 'computer'] as const) expect(none.poses[side]!.at(21)).toEqual(none.poses[side]![0]);
    expect([none.cues, none.people.at(20)]).toEqual([[], 0]);
  });

  it('begins with the release where nothing is to be loaded first', () => {
    const { player } = rig('ballista', 'abrams').sim.state;
    const res = new Res();
    const view = new VehicleView(res, 'player', new THREE.BufferGeometry());
    view.build('howitzer');
    const fx = { haze: vi.fn(), jolt: vi.fn(), glow: { bloom: vi.fn(), ember: vi.fn() } };
    const firing = new Firing(res, fx as unknown as FireFx, 'high');
    firing.onCue = vi.fn();
    firing.start({ ...player, id: 'howitzer' }, view, () => player.y, false);
    expect([firing.windingUp, fx.glow.bloom.mock.calls.length]).toEqual([false, 1]);
    firing.update(settleOf('howitzer') - 0.01);
    expect(firing.root.children.length).toBeGreaterThan(0);
    firing.update(0.02);
    expect([firing.root.children.length, fx.glow.bloom.mock.calls.length]).toEqual([0, 1]);
    expect(firing.onCue).not.toHaveBeenCalled();
  });
});

describe('the picture as both sides fire within 0.1 s', () => {
  let renderer: SceneRenderer | null = null;
  afterEach(() => renderer?.dispose());

  /** The computer fires, then the player; how far the barrel of each is from rest in each frame from then on. */
  function fire(staging?: Staging) {
    const views: Partial<Record<Side, VehicleView>> = {};
    const { update } = VehicleView.prototype;
    vi.spyOn(VehicleView.prototype, 'update').mockImplementation(function (this: VehicleView, v, ...rest) {
      views[v.side] = this;
      update.call(this, v, ...rest);
    });
    const { state } = rig('abrams', 'tiger2').sim;
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state, undefined, staging);
    const shot = (side: Side): SimEvent => ({ type: 'fired', side, shell: 'shell', proc: false });
    const away = (side: Side) => views[side]!.piece('barrel')!.position.length();
    renderer.handle([shot('computer')], state);
    for (let n = 0; n < APART; n++) renderer.frame(state, FRAME);
    expect(away('computer')).toBeGreaterThan(0.1);
    renderer.handle([shot('player')], state);
    return Array.from({ length: 60 }, () => {
      renderer!.frame(state, FRAME);
      return { player: away('player'), computer: away('computer') };
    });
  }

  it('has both guns recoil to the end without scenes', () => {
    const seen = fire('none');
    for (const side of ['player', 'computer'] as const) {
      expect(seen[2][side]).toBeGreaterThan(0.1);
      expect(seen.at(-1)![side]).toBe(0);
    }
  });

  it('has every scene again in the next match, if that is not told otherwise', () => {
    const { state } = rig('howitzer', 'tiger2').sim;
    renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    let firing: Firing | null = null;
    const { start } = Firing.prototype;
    vi.spyOn(Firing.prototype, 'start').mockImplementation(function (this: Firing, ...args) {
      firing = this;
      start.apply(this, args);
    });
    /** Which sides have a gun at work. */
    const atWork = () => Object.entries((firing as unknown as { playing: Record<Side, object | null> } | null)?.playing ?? {})
      .flatMap(([side, one]) => (one ? [side] : [])).sort();
    const left: string[][] = [];
    /** Whether the crew of the howitzer is to be waited for, in a match that is loaded like this. */
    const loads = (...staging: [] | [Staging | undefined]) => {
      renderer!.loadMatch(state, undefined, ...staging);
      // Right after it, before any shot: nothing of the match before goes on.
      expect([atWork(), firing?.root.children.length ?? 0, renderer!.windingUp()]).toEqual([[], 0, false]);
      for (const side of ['computer', 'player'] as const) renderer!.handle([{ type: 'fired', side, shell: 'shell', proc: false }], state);
      left.push(atWork());
      return renderer!.windingUp();
    };
    expect([loads('none'), loads(), loads('none'), loads(undefined), loads('none'), loads('full')]).toEqual([false, true, false, true, false, true]);
    // Both were at work as the matches with every scene were loaded.
    const both = ['computer', 'player'];
    expect(left).toEqual([both, ['player'], both, ['player'], both, ['player']]);
  });

  it('has the first at rest as the second fires where the sides take turns, as ever', () => {
    const seen = fire();
    expect(seen[2].player).toBeGreaterThan(0.1);
    expect(seen.every(({ computer }) => computer === 0)).toBe(true);
  });
});
