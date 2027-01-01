import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, ViewMode } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { Res } from '../src/render/res';
import { BARREL_FRAMES, type Framing, type View, VIEWS } from '../src/render/views';
import { rig as match } from './helpers';

const FRAME = 1 / 60;
/** A view of this test alone: the barrel view from elsewhere, looking the same way in every turn. */
const THIRD = 'third' as ViewMode;
const EYE = { side: 3, height: 6, pitch: -0.2 };
const beside: Framing = {
  ...BARREL_FRAMES.aim,
  place(goal, { player }) {
    goal.pos.set(player.x + EYE.side, player.y + EYE.height, player.z);
    goal.yaw = player.yaw;
    goal.pitch = EYE.pitch;
  },
};
const views = VIEWS as Record<string, View>;

beforeEach(() => {
  vi.stubGlobal('location', { search: '?q=low' });
  views[THIRD] = { ...VIEWS.barrel, eye: { aim: beside, follow: beside, watch: beside } };
});
afterEach(() => {
  delete views[THIRD];
  vi.unstubAllGlobals();
});

function setup(from: ViewMode) {
  const { state } = match('tiger2', 'abrams').sim;
  Object.assign(state, { turn: 'player', phase: 'aim' });
  const ground = new BoxTerrain(new Res());
  ground.load(state.terrain);
  const rig = new CameraRig(ground);
  rig.mode = from;
  rig.update(state, 1, 0);
  return { rig, state };
}
const shown = (rig: CameraRig, state: MatchState, dt: number) => {
  const camera = rig.update(state, dt, 0);
  return { above: camera instanceof THREE.OrthographicCamera, pos: camera.position.clone(), yaw: rig.yaw(), turn: camera.quaternion.clone() };
};

describe('the two views', () => {
  it.each([['top', false], ['barrel', true]] as [ViewMode, boolean][])('differ in the close look and the arrow: %s, %s', (mode, has) => {
    const { rig } = setup(mode);
    rig.hit('computer');
    expect(rig.hitting).toBe(has);
    expect(rig.view.arrow).toBe(has);
  });
});

describe('a third view, by an entry in the table alone', () => {
  it('frames what its entry says, in every turn', () => {
    const { rig, state } = setup(THIRD);
    for (const turn of ['player', 'computer'] as const) {
      state.turn = turn;
      state.player.x += 1; // it goes along, and does not trail behind as from one framing to another
      const { above, pos, yaw } = shown(rig, state, FRAME);
      expect(above).toBe(false);
      expect(pos.toArray()).toEqual([state.player.x + EYE.side, state.player.y + EYE.height, state.player.z]);
      expect(yaw).toBeCloseTo(state.player.yaw, 9);
    }
    const [eye, at] = [new THREE.Vector3(), new THREE.Vector3()];
    expect(rig.sight(state, eye, at)).toBe(true);
    expect(eye.x).toBe(state.player.x + EYE.side);
  });

  it.each([
    ['top', THIRD], [THIRD, 'top'], ['barrel', THIRD], [THIRD, 'barrel'], ['top', 'barrel'], ['barrel', 'top'],
  ] as [ViewMode, ViewMode][])('is blended, from %s to %s', (from, to) => {
    const { rig, state } = setup(from);
    const first = shown(rig, state, 0);
    const last = (({ rig: there, state: same }) => shown(there, same, 0))(setup(to));
    rig.mode = to;
    const steps = Array.from({ length: 40 }, () => shown(rig, state, FRAME));
    const end = steps.at(-1)!;
    expect(end.above).toBe(last.above);
    expect(end.pos.distanceTo(last.pos)).toBeLessThan(1e-9);
    expect(end.turn.angleTo(last.turn)).toBeLessThan(1e-6);
    // Smoothly: no step is more than a small part of the whole way, neither of the place nor of the direction.
    // The parallel camera is left out: it stands lower than the eye with which the blend has the same picture.
    const way = steps.filter((s) => !s.above);
    const whole = Math.max(...way.map((s) => s.pos.distanceTo(way[0].pos)));
    expect(whole).toBeGreaterThan(1);
    for (let i = 1; i < way.length; i++) expect(way[i].pos.distanceTo(way[i - 1].pos)).toBeLessThan(0.1 * whole);
    const turned = [first, ...steps];
    for (let i = 1; i < turned.length; i++) expect(turned[i].turn.angleTo(turned[i - 1].turn)).toBeLessThan(0.15);
    const middle = steps[10].pos;
    expect(Math.min(middle.distanceTo(way[0].pos), middle.distanceTo(way.at(-1)!.pos))).toBeGreaterThan(0.1 * whole);
  });

  it('is changed to from another eye in 0.4 seconds', () => {
    const at = (dt: number) => {
      const { rig, state } = setup('barrel');
      rig.mode = THIRD;
      return shown(rig, state, dt).pos;
    };
    const from = at(0);
    const to = at(1);
    expect(from.distanceTo(to)).toBeGreaterThan(1);
    expect(at(0.399).distanceTo(to)).toBeGreaterThan(1e-6);
    expect(at(0.4).distanceTo(to)).toBeLessThan(1e-9);
    // Eased, so half the time is half the way; a blend of another length would not be there yet or be past it.
    expect(at(0.2).distanceTo(from.clone().lerp(to, 0.5))).toBeLessThan(1e-9);
  });

  it('leaves nothing of its framings to the next match', () => {
    // A match loaded under the top view, and a scene filmed in it, which is then left for the view from above.
    const leaving = (before: ViewMode) => {
      const { rig, state } = setup(before);
      rig.mode = 'top';
      rig.blend = 0; // as loadMatch() of index.ts
      rig.reset();
      rig.update(state, FRAME, 0);
      const { x, y, z } = state.computer;
      const scene = { at: new THREE.Vector3(x, y + 1, z), yaw: 0.4, back: 8, lift: 3 };
      rig.stage([scene, scene], state);
      rig.update(state, FRAME, 0);
      rig.unstage();
      return Array.from({ length: 8 }, () => shown(rig, state, FRAME));
    };
    expect(leaving(THIRD)).toEqual(leaving('barrel'));
  });

  it('takes over on the way from one of the others to the other, without a jump', () => {
    const { rig, state } = setup('top');
    rig.mode = 'barrel';
    let before = shown(rig, state, FRAME);
    for (const [mode, frames] of [['barrel', 10], [THIRD, 8], ['top', 8], [THIRD, 10], ['barrel', 40]] as [ViewMode, number][]) {
      rig.mode = mode;
      for (let i = 0; i < frames; i++) {
        const now = shown(rig, state, FRAME);
        expect(now.pos.distanceTo(before.pos)).toBeLessThan(8); // of more than 110 blocks in half a second
        expect(now.turn.angleTo(before.turn)).toBeLessThan(0.15);
        before = now;
      }
    }
    expect(before.pos.distanceTo(shown(setup('barrel').rig, state, 0).pos)).toBeLessThan(1e-9);
  });
});
