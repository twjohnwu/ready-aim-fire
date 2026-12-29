// The fountain show of a map: lights on the water where it is to come, and the wall of jets while it stands. Drawn from the state.
import * as THREE from 'three';
import { MAP_W, type MatchState } from '../contract';
import type { Wall } from '../sim/fountain';
import { isOn } from '../sim/spells';
import type { Glow } from './glow';
import type { Quality } from './quality';
import type { Res } from './res';

/** Jets along a cell of the wall, and boxes one above the other in each. */
const ALONG: Record<Quality, number> = { high: 2, low: 1 };
const PIECES = 5;
const MAX_JETS = 128;
const LAMP = 0xffd060;
const LAMP_EVERY = 2;

export class FountainView {
  readonly root = new THREE.Group();
  private readonly jets: THREE.InstancedMesh;
  private readonly lamps: THREE.InstancedMesh;
  private readonly lit: THREE.MeshBasicMaterial;
  private wall: Wall | null = null;
  /** The water that it stands on. */
  private level = 0;
  private m = new THREE.Matrix4();
  private at = new THREE.Vector3();
  private size = new THREE.Vector3();
  private turn = new THREE.Quaternion();

  constructor(res: Res, private fx: { glow: Pick<Glow, 'sprite'> }, private quality: Quality) {
    this.root.name = 'fountain';
    const water = res.own(new THREE.MeshBasicMaterial({ color: 0xd8f0ff, transparent: true, opacity: 0.5, depthWrite: false }));
    this.lit = res.own(new THREE.MeshBasicMaterial({ color: LAMP }));
    this.jets = res.own(new THREE.InstancedMesh(res.box, water, MAX_JETS * PIECES));
    this.lamps = res.own(new THREE.InstancedMesh(res.box, this.lit, MAX_JETS));
    for (const mesh of [this.jets, this.lamps]) {
      mesh.frustumCulled = false; // instances change after the bounds are cached
      mesh.count = 0;
      this.root.add(mesh);
    }
  }

  /** A new match, or one taken over; `wall`: that of its map, null for none. */
  load(state: MatchState, wall: Wall | null): void {
    this.wall = wall;
    this.jets.count = this.lamps.count = 0;
    if (wall) this.level = state.terrain.height[wall.z0 * MAP_W + wall.x0];
  }

  /** Once a frame, between the glow's begin() and end(). */
  update(state: Pick<MatchState, 'fountain' | 'turnNumber'>, time: number): void {
    if (!this.wall) return;
    const stands = isOn(state.fountain, state);
    this.shine(this.wall, !!state.fountain && !stands && !state.fountain.hidden, time);
    this.spout(this.wall, stands, time);
  }

  private shine({ x0, x1, z0, z1 }: Wall, isDue: boolean, time: number): void {
    let n = 0;
    const isLit = Math.floor(time * 4) % 2 === 0;
    for (let z = z0; isDue && z <= z1; z += LAMP_EVERY) {
      for (const x of [x0 - 0.25, x1 + 1.25]) {
        this.at.set(x, this.level + 0.15, z + 0.5);
        this.lamps.setMatrixAt(n++, this.m.compose(this.at, this.turn, this.size.setScalar(0.45)));
        if (isLit) this.fx.glow.sprite(x, this.level + 0.3, z + 0.5, 2.2, LAMP, 0.8);
      }
    }
    this.lit.color.setHex(isLit ? LAMP : 0x6a5020);
    this.lamps.count = n;
    this.lamps.instanceMatrix.needsUpdate = true;
  }

  /** At its full height for just as long as it takes shots: no aim line is to end over it, nor to go through it. */
  private spout({ x0, x1, z0, z1, top }: Wall, stands: boolean, time: number): void {
    const along = ALONG[this.quality];
    const high = top - this.level;
    let n = 0;
    for (let x = x0; stands && x <= x1; x++) {
      for (let k = 0; k < (z1 - z0 + 1) * along; k++) {
        const z = z0 + (k + 0.5) / along;
        for (let i = 0; i < PIECES; i++) {
          const wide = (0.95 / along) * (1 - i * 0.09) * (0.85 + 0.15 * Math.sin(time * 9 + k * 1.7 + i * 2.1 + x));
          this.at.set(x + 0.5, this.level + (high * (i + 0.5)) / PIECES, z);
          this.jets.setMatrixAt(n++, this.m.compose(this.at, this.turn, this.size.set(wide, high / PIECES, wide)));
        }
      }
    }
    this.jets.count = n;
    this.jets.instanceMatrix.needsUpdate = true;
  }
}
