// Aiming aids drawn over terrain: a flag where the player's last shot landed, and an
// arrow above the computer's vehicle. In a sandstorm neither is seen: that flag too may stand where the computer does.
import * as THREE from 'three';
import type { MatchState, Vec3 } from '../contract';
import { isStormy } from '../sim/sandstorm';
import { perPixel, standingTop } from './projectiles';
import type { Res } from './res';

const FLAG_HEIGHT = 2.2;
const MIN_FLAG_PX = 18;
/** Height of the arrow's tip above the ground under the computer. */
const ARROW_LIFT = 4;
const ARROW_WIDTH = 1.4;
const MIN_ARROW_PX = 16;

export class Markers {
  readonly root = new THREE.Group();
  private flag = new THREE.Group();
  private arrow = new THREE.Group();
  private hasLanded = false;
  /** Sum and number of the landings of the player's current shot. */
  private sum = new THREE.Vector3();
  private count = 0;

  constructor(res: Res) {
    // No depth test: visible through terrain and buildings.
    const overlay = (color: number) => res.own(new THREE.MeshBasicMaterial({
      color, transparent: true, depthTest: false, depthWrite: false, fog: false,
    }));
    const post = overlay(0xffffff);
    const cloth = overlay(0xff9a1a);
    const red = overlay(0xff2418);
    const over = (mesh: THREE.Mesh, order: number) => {
      mesh.renderOrder = order;
      return mesh;
    };

    over(res.cube(this.flag, post, 0.18, FLAG_HEIGHT, 0.18, 0, FLAG_HEIGHT / 2, 0), 6);
    over(res.cube(this.flag, cloth, 0.9, 0.6, 0.3, 0.5, FLAG_HEIGHT - 0.3, 0), 7);
    const ring = over(new THREE.Mesh(res.own(new THREE.RingGeometry(0.8, 1.15, 16)), cloth), 6);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.1;
    this.flag.add(ring);

    // Built upwards from the tip: a stepped head, then the shaft.
    [0.25, 0.65, 1.05, ARROW_WIDTH].forEach((w, i) => {
      over(res.cube(this.arrow, red, w, 0.3, w, 0, 0.15 + i * 0.3, 0), 8);
    });
    over(res.cube(this.arrow, red, 0.55, 0.9, 0.55, 0, 1.65, 0), 8);

    this.flag.visible = this.arrow.visible = false;
    this.root.add(this.flag, this.arrow);
  }

  clear(): void {
    this.newShot();
    this.hasLanded = this.flag.visible = this.arrow.visible = false;
  }

  /** The player fired: the flag stays where it is until this shot lands or misses. */
  newShot(): void {
    this.count = 0;
    this.sum.set(0, 0, 0);
  }

  /** One landing of the player's shot; several pellets put the flag at their average. */
  landed(pos: Vec3): void {
    this.sum.x += pos.x;
    this.sum.y += pos.y;
    this.sum.z += pos.z;
    this.count++;
    this.flag.position.copy(this.sum).divideScalar(this.count);
    this.hasLanded = true;
  }

  update(state: MatchState, camera: THREE.Camera, viewHeight: number, time: number, barrel: boolean): void {
    const { flag, arrow } = this;
    // The player's shot is over without a landing: an older flag would mislead.
    const spent = state.turn === 'player' && state.phase === 'flight' && state.projectiles.length === 0;
    if (spent && this.count === 0) this.hasLanded = false;
    const stormy = isStormy(state);
    flag.visible = this.hasLanded && !stormy;
    if (flag.visible) {
      // Read every frame: the shot may dig a crater under the flag, or bring down the deck that it is on.
      flag.position.y = standingTop(state.terrain, flag.position);
      const px = perPixel(camera, flag.position, viewHeight);
      flag.scale.setScalar(Math.max(1, (MIN_FLAG_PX * px) / FLAG_HEIGHT));
    }
    const foe = state.computer;
    arrow.visible = barrel && foe.hp > 0 && !stormy;
    if (!arrow.visible) return;
    arrow.position.set(foe.x, foe.y + ARROW_LIFT + Math.sin(time * 3) * 0.3, foe.z);
    const px = perPixel(camera, arrow.position, viewHeight);
    arrow.scale.setScalar(Math.max(1, (MIN_ARROW_PX * px) / ARROW_WIDTH));
  }
}
