// The fire hydrants of a map and the jets of those that have burst. A jet is drawn as it is in the rules: all of its cell, and as high.
import * as THREE from 'three';
import type { MatchState, SimEvent, Terrain, Vec3 } from '../contract';
import { JET_HIGH } from '../sim/hydrants';
import { middleOf } from '../sim/terrain';
import type { Effects } from './effects';
import { object } from './kit';
import { type Model, Parts } from './kit/model';
import type { Quality } from './quality';
import type { Res } from './res';

export type HydrantFx = Pick<Effects, 'haze' | 'spray'>;

/** Seconds until a jet is as high as it gets. */
export const RISE_SECONDS = 0.35;
/** Lumps of water that go up and down in each jet. */
const DROPS: Record<Quality, number> = { high: 36, low: 8 };
/** Every third of them is in the spray that bursts out at the top. */
const CROWN = 3;
/** Seconds between two puffs of mist at the foot of the jets. */
const MIST_EVERY: Record<Quality, number> = { high: 0.12, low: 0.4 };
const RED = 0xf0301c;
const CAP = 0xffd23b;
const WATER = [0x4a9be0, 0x9fd0f5, 0xffffff];
const MIST = 0xe4f3fb;
/** How wide the white heart of a jet is, in its cell. */
const CORE = 0.6;

/** One that is whole, or with its upper half and its caps gone. */
export function hydrantModel(whole: boolean): Model {
  const parts = new Parts();
  parts.slab(0, 0, 0, 0.0625, 0.375, 0.375, CAP);
  parts.slab(0, 0, 0.0625, whole ? 0.6875 : 0.3125, 0.25, 0.25, RED);
  if (whole) {
    parts.slab(0, 0, 0.3125, 0.5625, 0.4375, 0.1875, RED);
    parts.slab(0, 0, 0.3125, 0.5625, 0.125, 0.375, CAP);
    parts.slab(0, 0, 0.6875, 0.8125, 0.3125, 0.3125, RED, CAP);
    parts.slab(0, 0, 0.8125, 0.9375, 0.125, 0.125, CAP);
  }
  return { parts: parts.list };
}

/** What stands on one cell. */
interface Post { cell: number; whole: THREE.Group; stump: THREE.Group; jet: THREE.Group; core: THREE.Mesh; drops: THREE.InstancedMesh; since: number }

export class HydrantView {
  readonly root = new THREE.Group();
  private posts: Post[] = [];
  private models: { whole: THREE.Group; stump: THREE.Group } | null = null;
  private water: { outer: THREE.Material; core: THREE.Material; drop: THREE.Material } | null = null;
  private mistIn = 0;
  private m = new THREE.Matrix4();

  /** `still`: motion is to be reduced, so the water stands. */
  constructor(private res: Res, private fx: HydrantFx, private quality: Quality, private still: () => boolean = () => false) {
    this.root.name = 'hydrants';
  }

  /** A new match, or one taken over: of a jet that has ended before that nothing is drawn, not its stump either. */
  load({ hydrants, terrain }: Pick<MatchState, 'hydrants' | 'terrain'>): void {
    for (const { drops } of this.posts) drops.dispose();
    this.root.clear();
    this.posts = [];
    this.mistIn = 0;
    if (!hydrants) return;
    this.posts = [...hydrants.whole, ...hydrants.jets.map(({ cell }) => cell)].map((cell) => this.build(cell));
    this.sync({ hydrants });
    this.update(terrain, RISE_SECONDS, 0);
  }

  /** Takes over what the rules now have. */
  sync({ hydrants }: Pick<MatchState, 'hydrants'>): void {
    if (!hydrants) return;
    for (const post of this.posts) {
      this.show(post, hydrants.whole.includes(post.cell), hydrants.jets.some(({ cell }) => cell === post.cell));
    }
  }

  /** `shown`: the terrain as the picture has it by now. */
  handle(e: Extract<SimEvent, { type: 'hydrantBurst' | 'jetEnded' | 'shotLost' }>, shown: Terrain): void {
    if (e.type === 'shotLost') return this.splash(e.pos, e.fragment ? 8 : 22);
    const cells = e.type === 'hydrantBurst' ? [e.cell] : e.cells;
    for (const post of this.posts) {
      if (!cells.includes(post.cell)) continue;
      this.show(post, false, e.type === 'hydrantBurst');
      if (e.type !== 'hydrantBurst') continue;
      const { x, z } = middleOf(post.cell);
      this.splash({ x, y: shown.height[post.cell] + 0.5, z }, 40);
    }
  }

  /** Once a frame. */
  update(shown: Terrain, dt: number, time: number): void {
    if (this.posts.length === 0) return;
    const still = this.still();
    this.mistIn -= dt;
    const mist = this.mistIn <= 0 && !still;
    if (mist) this.mistIn = MIST_EVERY[this.quality];
    for (const post of this.posts) {
      const { x, z } = middleOf(post.cell);
      const y = shown.height[post.cell];
      for (const one of [post.whole, post.stump, post.jet]) one.position.y = y;
      if (!post.jet.visible) continue;
      post.since += dt;
      const up = still ? 1 : Math.min(1, post.since / RISE_SECONDS);
      post.jet.scale.y = Math.max(0.05, up * (2 - up));
      this.flow(post, still ? 0 : time);
      if (mist && dt > 0) this.fx.haze(x, y + 0.3, z, 0.5, MIST, 0.8, 0.35, 0.5);
    }
  }

  private show(post: Post, whole: boolean, jet: boolean): void {
    if (jet && !post.jet.visible) post.since = 0;
    post.whole.visible = whole;
    post.stump.visible = !whole;
    post.jet.visible = jet;
  }

  private splash(pos: Vec3, n: number): void {
    this.fx.spray(pos, n, 4.5, 0.16, WATER, 0.7, 9);
  }

  /** Up in the middle of the cell and down again nearer to its edge. */
  private flow({ cell, core, drops }: Post, time: number): void {
    const n = drops.count;
    core.scale.x = core.scale.z = CORE + 0.08 * Math.sin(time * 11 + cell);
    for (let i = 0; i < n; i++) {
      const way = (time * 1.3 + i / n) % 1;
      const turn = i * 2.4 + cell;
      const crown = i % CROWN === 0;
      const size = crown ? 0.2 + 0.05 * (i % 2) : 0.14 + 0.06 * (i % 3);
      // The crown is thrown out from the top of the jet and falls a little way; the rest goes up and down the column.
      const out = crown ? 0.08 + (0.42 - size / 2) * way : 0.1 + 0.28 * way;
      const y = crown ? JET_HIGH - size / 2 - 0.7 * way * way : (JET_HIGH - size) * (1 - (2 * way - 1) ** 2) + size / 2;
      this.m.makeScale(size, size, size).setPosition(Math.cos(turn) * out, y, Math.sin(turn) * out);
      drops.setMatrixAt(i, this.m);
    }
    drops.instanceMatrix.needsUpdate = true;
  }

  private build(cell: number): Post {
    const { res } = this;
    this.models ??= { whole: object(res, hydrantModel(true)), stump: object(res, hydrantModel(false)) };
    const clear = (color: number, opacity: number) => res.own(new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false }));
    this.water ??= { outer: clear(WATER[0], 0.42), core: clear(MIST, 0.7), drop: res.flat(WATER[2]) };
    const [whole, stump, jet] = [this.models.whole.clone(), this.models.stump.clone(), new THREE.Group()];
    jet.name = 'jet';
    const columns = ([[this.water.outer, 1], [this.water.core, CORE]] as const).map(([material, wide]) => {
      const column = new THREE.Mesh(res.box, material);
      column.scale.set(wide, JET_HIGH, wide);
      column.position.y = JET_HIGH / 2;
      jet.add(column);
      return column;
    });
    const drops = new THREE.InstancedMesh(res.box, this.water.drop, DROPS[this.quality]);
    drops.frustumCulled = false; // they move after the bounds are cached
    jet.add(drops);
    const { x, z } = middleOf(cell);
    for (const one of [whole, stump, jet]) one.position.set(x, 0, z);
    this.root.add(whole, stump, jet);
    return { cell, whole, stump, jet, core: columns[1], drops, since: RISE_SECONDS };
  }
}
