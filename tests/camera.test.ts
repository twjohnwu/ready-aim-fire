import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, VehicleId, VehicleState } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig, type StageView } from '../src/render/camera';
import { Res } from '../src/render/res';
import { COMPUTER_SPAWN_X, PLAYER_SPAWN_X, SPAWN_Z } from '../src/sim/terrain';
import { VEHICLES } from '../src/sim/data';
import { rig as match } from './helpers';

const PHONES = [390 / 844, 320 / 568, 430 / 932];
const SIDEWAYS = 844 / 390;
const IDS = (Object.keys(VEHICLES) as VehicleId[]).filter((id) => VEHICLES[id].selectable);

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => void vi.unstubAllGlobals());

function setup(aspect: number, id: VehicleId = 'tiger2') {
  const { state } = match(id, 'abrams').sim;
  const ground = new BoxTerrain(new Res());
  ground.load(state.terrain);
  const camera = new CameraRig(ground);
  camera.resize(aspect);
  return { state, camera };
}
/** Where a point is in the picture: x and y from -1 to 1. */
function at(camera: THREE.Camera, x: number, y: number, z: number): THREE.Vector3 {
  camera.updateMatrixWorld();
  return new THREE.Vector3(x, y, z).project(camera);
}
const middle = (camera: THREE.Camera, v: VehicleState) => at(camera, v.x, v.y + 1, v.z);
function barrel(aspect: number, id?: VehicleId, change: (state: MatchState) => void = () => {}) {
  const { state, camera } = setup(aspect, id);
  camera.mode = 'barrel';
  Object.assign(state, { phase: 'aim' });
  change(state);
  return { state, rig: camera, camera: camera.update(state, 1, 0) as THREE.PerspectiveCamera };
}

describe('the top view', () => {
  it.each(PHONES)('runs up an upright screen of %f, with both starts clear of the bars', (aspect) => {
    const { state, camera } = setup(aspect);
    const top = camera.update(state, 0, 0);
    const [own, foe] = [PLAYER_SPAWN_X, COMPUTER_SPAWN_X].map((x) => at(top, x, 3, SPAWN_Z));
    expect([own.x, foe.x]).toEqual([expect.closeTo(0, 6), expect.closeTo(0, 6)]);
    expect(own.y).toBeLessThan(-0.4);
    expect(foe.y).toBeGreaterThan(0.4);
    expect(Math.max(-own.y, foe.y)).toBeLessThan(0.55);
    // The map is in the picture as a whole and takes most of the width.
    const side = Math.abs(at(top, 32, 3, 0).x);
    expect(side).toBeGreaterThan(0.75);
    expect(side).toBeLessThan(1);
  });

  it.each([...PHONES, SIDEWAYS])('has the yaw that the stick follows, at %f', (aspect) => {
    const { state, camera } = setup(aspect);
    const top = camera.update(state, 0, 0);
    const yaw = camera.yaw();
    const centre = at(top, 32, 3, 20);
    const up = at(top, 32 + Math.sin(yaw), 3, 20 + Math.cos(yaw));
    expect(up.y - centre.y).toBeGreaterThan(0.01);
    expect(up.x).toBeCloseTo(centre.x, 6);
  });

  it('is as it was sideways: the long axis to the right', () => {
    const { state, camera } = setup(SIDEWAYS);
    const top = camera.update(state, 0, 0) as THREE.OrthographicCamera;
    expect(camera.yaw()).toBe(Math.PI);
    expect(top.top).toBe(21);
    expect(at(top, 40, 3, 20).x).toBeGreaterThan(0.1);
  });
});

describe('the barrel view', () => {
  it('has the lens and the distance it had on a sideways screen', () => {
    const { state, camera } = barrel(SIDEWAYS);
    expect(camera.fov).toBe(62);
    const { player } = state;
    expect(Math.hypot(camera.position.x - player.x, camera.position.z - player.z))
      .toBeCloseTo(VEHICLES.tiger2.muzzleLen * 1.2 + 4.5, 6);
  });

  it.each(PHONES)('shows an upright screen of %f as much across as a square one', (aspect) => {
    const across = (a: number) => {
      const { state, camera } = barrel(a, 'tiger2', (s) => Object.assign(s, { turn: 'computer' }));
      const reach = Math.hypot(camera.position.x - state.player.x, camera.position.z - state.player.z);
      return reach * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
    };
    expect(across(aspect)).toBeCloseTo(across(1), 6);
  });

  describe.each(IDS)('of the %s', (id) => {
    it.each(PHONES)('has the vehicle above the controls and the way ahead in the picture, at %f', (aspect) => {
      for (const pitch of [0, 0.5, 1.2, Math.PI / 2]) {
        const { state, camera } = barrel(aspect, id, ({ player, computer }) => {
          player.pitch = pitch;
          player.yaw = Math.atan2(computer.x - player.x, computer.z - player.z);
        });
        const { player, computer } = state;
        const gun = at(camera, player.x, player.y + VEHICLES[id].pivot[1], player.z);
        expect(gun.x).toBeCloseTo(0, 6);
        expect(gun.y).toBeLessThan(-0.2);
        expect(gun.y).toBeGreaterThan(-0.45);
        const side = VEHICLES[id].radius;
        const edge = at(camera, player.x + Math.cos(player.yaw) * side, player.y + 1, player.z - Math.sin(player.yaw) * side);
        expect(Math.abs(edge.x)).toBeLessThan(0.95);
        const foe = middle(camera, computer);
        expect(Math.abs(foe.x)).toBeLessThan(0.1);
        expect(Math.abs(foe.y)).toBeLessThan(0.35); // between the bars and the controls
      }
    });
  });

  it.each([...PHONES, SIDEWAYS])('looks up no farther than before with the gun straight up, and neither rolls nor turns round, at %f', (aspect) => {
    const looks = [60, 80, 85, 89, 90].map((degrees) => {
      const { state, camera } = barrel(aspect, 'tiger2', ({ player }) => Object.assign(player, { yaw: 0.7, pitch: THREE.MathUtils.degToRad(degrees) }));
      const { position: { x, y, z }, rotation } = camera;
      expect([x, y, z, rotation.x, rotation.y].every(Number.isFinite)).toBe(true);
      expect([rotation.order, rotation.z]).toEqual(['YXZ', 0]);
      expect(rotation.y).toBeCloseTo(0.7 + Math.PI, 9);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
      expect(up.y).toBeGreaterThan(0.9);
      const gun = at(camera, state.player.x, state.player.y + VEHICLES.tiger2.pivot[1], state.player.z);
      expect([Math.abs(gun.x) < 1e-6, gun.y < -0.2, gun.y > -1]).toEqual([true, true, true]);
      return rotation.x;
    });
    for (let i = 1; i < looks.length; i++) expect(looks[i]).toBeGreaterThan(looks[i - 1]); // up to the very end
    const tilt = looks.at(-1)! - THREE.MathUtils.degToRad(10);
    expect(tilt).toBeLessThan(1e-9);
    expect(tilt).toBeGreaterThan(THREE.MathUtils.degToRad(-6) - 1e-9); // of an upright screen
  });

  it.each(PHONES)('watches the computer with both vehicles in the picture, at %f', (aspect) => {
    const { state, camera } = barrel(aspect, 'tiger2', (s) => Object.assign(s, { turn: 'computer' }));
    for (const v of [state.player, state.computer]) {
      const p = middle(camera, v);
      expect([Math.abs(p.x) < 0.1, Math.abs(p.y) < 0.5]).toEqual([true, true]);
    }
  });

  it.each(PHONES)('shows the subject of a slow-motion scene as wide as on a square screen, at %f', (aspect) => {
    const edge = (a: number) => {
      const { state, rig } = barrel(a);
      const { computer: v } = state;
      const view: StageView = { at: new THREE.Vector3(v.x, v.y + 1, v.z), yaw: 0.4, back: 8, lift: 3 };
      rig.stage([view, view], state);
      const camera = rig.update(state, 0.1, 0);
      expect(middle(camera, v).length()).toBeLessThan(1.01);
      return at(camera, v.x + Math.cos(0.4) * 3, v.y + 1, v.z - Math.sin(0.4) * 3).x;
    };
    expect(Math.abs(edge(aspect))).toBeCloseTo(Math.abs(edge(1)), 2);
    expect(Math.abs(edge(aspect))).toBeLessThan(1);
  });
});
