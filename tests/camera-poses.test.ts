import * as THREE from 'three';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import type { MapId, MatchState, ProjectileState } from '../src/contract';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig, type StageView } from '../src/render/camera';
import { Res } from '../src/render/res';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { recordedIn } from './digests';

const recorded = recordedIn('camera-poses');
const MAPS: MapId[] = ['forest', 'downtown'];
const SCREENS = [[844, 390], [390, 844]];
const FRAME = 1 / 30;

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => void vi.unstubAllGlobals());

/** To 6 decimals, and without a negative zero, which JSON does not keep. */
const rounded = (numbers: number[]) => numbers.map((n) => Math.round(n * 1e6) / 1e6 + 0);

// As the two views were before they came from a table (src/render/views.ts). After a change of a framing or
// of one of these maps on purpose, record these again as digests.ts tells.
describe.each(MAPS)('the camera on %s', (map) => {
  it.each(SCREENS)('goes through a match as recorded, at %ix%i', (width, height) => {
    const { state } = createMatch({ playerVehicle: 'tiger2', computerVehicle: 'abrams', playerShell: 'shell', seed: 7, map }, mulberry32(7));
    const ground = new BoxTerrain(new Res());
    ground.load(state.terrain);
    const rig = new CameraRig(ground);
    rig.resize(width / height);
    const { player, computer } = state;
    const fog = new THREE.Fog(0);
    const [eye, at] = [new THREE.Vector3(), new THREE.Vector3()];

    /** Runs `frames` of them, and holds what the last one shows against what was recorded as `name`. */
    function see(name: string, frames: number, change: Partial<MatchState> = {}, shake = 0): void {
      Object.assign(state, change);
      let camera!: THREE.Camera;
      for (let i = 0; i < frames; i++) camera = rig.update(state, FRAME, shake);
      rig.fog(fog);
      const sight = rig.sight(state, eye, at) ? [...eye.toArray(), ...at.toArray()] : [];
      recorded(`${map} ${width}x${height} ${name}`, {
        position: rounded(camera.position.toArray()),
        quaternion: rounded(camera.quaternion.toArray()),
        projection: rounded(camera.projectionMatrix.toArray()),
        yaw: rounded([rig.yaw()]),
        fog: rounded([fog.near, fog.far]),
        sight: rounded(sight),
      });
    }
    const shot = (x: number, y: number) => (
      { id: 1, pos: { x, y, z: player.z + 2 }, vel: { x: 0, y: 0, z: 0 }, shell: 'shell' } as ProjectileState
    );

    see('top', 2, { turn: 'player', phase: 'move' });
    see('top, shaken', 1, {}, 0.4);
    rig.mode = 'barrel';
    see('top to barrel, midway', 7);
    rig.mode = 'top';
    see('turned back to top on the way', 3);
    rig.mode = 'barrel';
    see('barrel, moving', 30);
    Object.assign(player, { yaw: player.yaw + 2.5, pitch: 0.8 });
    see('aim', 1, { phase: 'aim' });
    see('aim, shaken', 1, {}, 0.4);
    rig.mode = 'top';
    see('barrel to top, midway', 7);
    player.yaw += 2;
    see('barrel to top, turning on', 3);
    see('top again', 20);
    rig.mode = 'barrel';
    see('barrel to aim', 30);

    rig.newShot();
    see('fire, on the way to the shot', 5, { phase: 'flight', projectiles: [shot(player.x + 5, 9)] });
    see('follow', 15, { projectiles: [shot(player.x + 15, 12)] });
    see('the shot has landed', 10, { projectiles: [] });
    see('to watch, midway', 26, { turn: 'computer', phase: 'aim' });
    see('watch', 20);

    rig.newShot();
    see('follow again', 20, { turn: 'player', phase: 'flight', projectiles: [shot(computer.x - 2, 6)] });
    rig.hit('computer');
    see('hit', 1, { projectiles: [] });
    rig.mode = 'top';
    see('hit, held although the view is the top one', 20);
    see('hit to top, midway', 34, { turn: 'computer', phase: 'move' });
    rig.mode = 'barrel';
    see('from there to watch', 30);

    const scene = (yaw: number): StageView => ({ at: new THREE.Vector3(computer.x, computer.y + 1, computer.z), yaw, back: 8, lift: 3 });
    rig.stage([scene(0.4), scene(2)], state);
    see('stage', 3);
    rig.unstage();
    see('stage to watch, midway', 5);
    rig.stageGun({ at: new THREE.Vector3(player.x, player.y + 1.5, player.z), radius: 2.7, yaw: player.yaw, turn: 1.2 }, state);
    see('a machine being loaded', 2, { turn: 'player', phase: 'flight' });
    rig.unstage();
    see('back to aim', 20, { phase: 'aim' });
    see('over', 5, { phase: 'over' });

    rig.mode = 'top';
    see('top once more', 20, { phase: 'move' });
    rig.stage([scene(0.4), scene(2)], state);
    see('stage from the top view', 2);
    rig.unstage();
    rig.reset();
    see('a new match', 1);

    /** As `loadMatch()` of index.ts leaves the rig: at the selected view's end of the blend, and reset. */
    const load = () => {
      rig.blend = rig.mode === 'barrel' ? 1 : 0;
      rig.reset();
    };
    rig.stage([scene(0.4), scene(2)], state);
    see('stage before a load into the top view', 2);
    load();
    see('the first frame after a load, top', 1);
    rig.mode = 'barrel';
    see('in the loaded match to the barrel', 20, { phase: 'aim' });
    rig.stage([scene(0.4), scene(2)], state);
    see('stage before a load into the barrel view', 2);
    load();
    see('the first frame after a load, barrel', 1);

    rig.newShot();
    see('a shot to switch the view under', 15, { phase: 'flight', projectiles: [shot(player.x + 12, 11)] });
    rig.mode = 'top';
    see('followed to top, midway', 7, { projectiles: [shot(player.x + 16, 12)] });
    see('followed, from above', 12, { projectiles: [shot(player.x + 20, 10)] });
    rig.mode = 'barrel';
    see('followed to barrel, midway', 7, { projectiles: [shot(player.x + 24, 8)] });
    see('followed again from the barrel', 15, { projectiles: [shot(player.x + 28, 6)] });

    // Long enough that the shot is no longer held in view.
    see('watch before the turn', 50, { turn: 'computer', phase: 'aim', projectiles: [] });
    see('watch straight to aim, midway', 6, { turn: 'player' });
    see('watch straight to aim', 12);
  });
});
