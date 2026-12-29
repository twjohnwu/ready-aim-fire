// The marks of what a map has in store that is no blast: where its fireworks are about to come down. Drawn from the state.
import * as THREE from 'three';
import { MAP_W, type MatchState } from '../contract';
import { footOf } from './foot';
import type { Res } from './res';

const GOLD = 0xffc040;
/** From the middle of a mark to its corners: over the cells that are lit. */
const MARK_SIZE = 1.5;

export class MapEvents {
  readonly root = new THREE.Group();
  private marks: THREE.Group[] = [];
  private marked = '';
  private diamond: THREE.BufferGeometry;
  private gold: THREE.MeshBasicMaterial;

  constructor(private res: Res) {
    this.root.name = 'mapEvents';
    this.diamond = res.own(new THREE.RingGeometry(0.8, 1, 4).rotateX(-Math.PI / 2));
    // No depth test: a mark is seen through whatever stands there.
    this.gold = res.own(new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, depthTest: false, depthWrite: false, fog: false }));
  }

  /** A new match, or one taken over. */
  load(state: MatchState): void {
    this.marked = '-'; // of no state, so that they are placed anew
    this.sync(state);
  }

  /** Takes over what the rules now have; only what differs is written. */
  sync({ salvos, terrain }: Pick<MatchState, 'salvos' | 'terrain'>): void {
    const cells = salvos.flatMap((s) => (s.fires && !s.hidden ? s.cells : []));
    if (cells.join() === this.marked) return;
    this.marked = cells.join();
    while (this.marks.length < cells.length) {
      const group = new THREE.Group();
      group.name = 'fireworkMark';
      group.add(new THREE.Mesh(this.diamond, this.gold));
      this.res.cube(group, this.gold, 0.4, 0.04, 0.4).rotation.y = Math.PI / 4;
      for (const child of group.children) child.renderOrder = 5;
      this.marks.push(group);
      this.root.add(group);
    }
    this.marks.forEach((group, i) => {
      group.visible = i < cells.length;
      if (group.visible) group.position.set((cells[i] % MAP_W) + 0.5, footOf(terrain, cells[i]) + 0.12, Math.floor(cells[i] / MAP_W) + 0.5);
    });
  }

  /** The terrain of some cells has changed: the marks lie on it as it is now. */
  dug(terrain: MatchState['terrain']): void {
    for (const { position } of this.marks) position.y = footOf(terrain, Math.floor(position.z) * MAP_W + Math.floor(position.x)) + 0.12;
  }

  /** The fireworks have come down. */
  landed(): void {
    for (const mark of this.marks) mark.visible = false;
  }

  /** Once a frame. */
  animate(time: number): void {
    const pulse = 0.5 + 0.5 * Math.sin(time * 7);
    this.gold.opacity = 0.45 + 0.55 * pulse;
    for (const mark of this.marks) if (mark.visible) mark.scale.setScalar(MARK_SIZE * (0.9 + 0.1 * pulse));
  }
}
