// The barges of a map: models that slide in along the river, lie there for a round and slide out again, with a stack of containers for each
// that the rules have. As for the ferry, the picture has water where they lie, at all times.
import * as THREE from 'three';
import { Block, MAP_W } from '../contract';
import type { Barges, MatchState, SimEvent, Terrain } from '../contract';
import { visitAt } from '../sim/bargeplan';
import { middleOf } from '../sim/terrain';
import { object } from './kit';
import { type Model, Parts } from './kit/model';
import type { Res } from './res';

/** Seconds that they take to come, or to go, and how far that is: from beyond the edge of the map on their side. */
export const SLIDE_SECONDS = 2.2;
export const SLIDE = 44;
/** The hull reaches so far under the deck, down into the water. */
const DRAUGHT = 1.25;
/** A stack leans so much for each point that it has lost. */
const LEAN = 0.035;
const TIERS = 3;
const HULL = 0x4a3a36;
const DECK = 0x6c6660;
const EDGE = 0xa89a80;
/** Plain colours: no line of ships is meant. */
const BOXES = [0xb4552d, 0x4c7d4a, 0x3a6a9c, 0xc09a3a, 0x7c7f84, 0x8a4a5c] as const;
/** A container that a shot has broken: burnt black, torn, and what still glows in it. */
const [BURNT, TORN, EMBER] = [0x1c1816, 0x3a302a, 0xff8a1e];

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;

const ease = (k: number) => k * k * (3 - 2 * k);
const darker = (color: number, by: number) => new THREE.Color(color).multiplyScalar(by).getHex();

/** A flat hull, `long` along x and `wide`: the origin is in the middle of its deck. */
export function bargeModel(long: number, wide: number): Model {
  const parts = new Parts();
  const [end, side] = [long / 2, wide / 2];
  parts.box(-end + 0.5, end - 0.5, -DRAUGHT, -0.5, -side + 0.125, side - 0.125, darker(HULL, 0.8));
  parts.box(-end, end, -0.5, 0, -side, side, HULL, DECK);
  parts.pair(-end, end, 0, 0.125, side - 0.125, side, EDGE);
  for (const at of [-end + 0.25, end - 0.5]) parts.pair(at, at + 0.25, 0, 0.375, side - 0.75, side - 0.5, EDGE);
  return { parts: parts.list };
}

/**
 * Containers, as many side by side as the stack is cells wide, up to `high`; `n` picks their colours. Half of the top tier is broken for each
 * point that the stack has lost: scorched and torn, but as high as before, as shots still stop there.
 */
export function stackModel(long: number, wide: number, high: number, n: number, lost = 0): Model {
  const parts = new Parts();
  const [end, side, tall] = [long / 2, wide / 2, high / TIERS];
  for (let tier = 0; tier < TIERS; tier++) for (let row = 0; row < wide; row++) {
    const color = BOXES[(n * 2 + tier * 3 + row * 5 + (n % 3) * tier) % BOXES.length];
    const [y0, y1, z0] = [tier * tall, (tier + 1) * tall, row - side];
    // The top tier breaks a half at a time, across both rows, so that it shows from either bank.
    const halves = tier === TIERS - 1 && lost > 0 ? [[-end, 0], [0, end]] : [[-end, end]];
    halves.forEach(([from, to], half) => {
      if (tier === TIERS - 1 && half < lost) return wreckage(parts, from, to, y0, y1, z0, color);
      parts.box(from + 0.0625, to - 0.0625, y0, y1 - 0.0625, z0 + 0.0625, z0 + 0.9375, color, darker(color, 0.85), 'container');
      for (let x = from + 0.5; x < to; x += 1) parts.box(x - 0.0625, x + 0.0625, y0 + 0.125, y1 - 0.1875, z0, z0 + 1, darker(color, 0.8), darker(color, 0.8), 'rib');
    });
  }
  return { parts: parts.list };
}

/** A container that is broken: burnt all over but as large as before, a stub of its paint, torn ribs out of its walls, and embers. */
function wreckage(parts: Parts, from: number, to: number, y0: number, y1: number, z0: number, color: number): void {
  const [tall, top] = [y1 - y0, y1 - 0.0625];
  parts.box(from + 0.0625, to - 0.0625, y0, top, z0 + 0.0625, z0 + 0.9375, BURNT, BURNT, 'wreckage');
  for (let x = from + 0.25, i = 0; x < to - 0.25; x += 0.75, i++) {
    const up = y0 + tall * [0.9375, 0.5, 0.6875, 0.375, 0.8125][i % 5];
    for (const at of [z0, z0 + 0.9375]) parts.box(x, x + 0.25, y0, up, at, at + 0.0625, TORN, TORN, 'wreckage');
    // Embers in the walls beside each rib, and on the roof, across which a torn rib lies.
    for (const at of [z0 + 0.03125, z0 + 0.9375]) parts.box(x + 0.25, x + 0.5, y0 + tall * 0.3125, y0 + tall * 0.4375, at, at + 0.03125, EMBER, EMBER, 'ember');
    parts.box(x, x + 0.1875, top, y1, z0 + 0.125, z0 + 0.875, TORN, TORN, 'wreckage');
    parts.box(x + 0.1875, x + 0.5625, top, y1, z0 + (i % 2 ? 0.5 : 0.1875), z0 + (i % 2 ? 0.8125 : 0.5), EMBER, EMBER, 'ember');
  }
  for (const at of [z0 + 0.03125, z0 + 0.9375]) parts.box(to - 0.375, to - 0.0625, y0, y0 + tall * 0.5, at, at + 0.03125, darker(color, 0.7), BURNT, 'wreckage');
}

export class BargesView {
  readonly root = new THREE.Group();
  private barges: Barges | null = null;
  /** What comes from the lower end of the river, and from the other one. */
  private halves: THREE.Group[] = [];
  private stacks: THREE.Group[] = [];
  private lost: number[] = [];
  /** They are there, or on their way to it. */
  private isThere = false;
  /** Seconds since they began to come or to go; null while they lie there, or are away. */
  private since: number | null = null;

  /** `still`: motion is to be reduced, so they are there, or gone, at once. */
  constructor(private res: Res, private still: () => boolean = () => false) {
    this.root.name = 'barges';
  }

  /** Frees the models; there are none until the next match. */
  clear(): void {
    this.root.traverse((node) => {
      if (node instanceof THREE.Mesh && node.geometry !== this.res.box) this.res.release(node.geometry as THREE.BufferGeometry);
    });
    this.root.clear();
    [this.halves, this.stacks, this.lost] = [[], [], []];
    this.barges = this.since = null;
    this.isThere = false;
  }

  /** A new match, or one taken over; returns the terrain as the picture has it, from what that has of it without barges. */
  load({ barges, stacks, turnNumber }: Pick<MatchState, 'barges' | 'stacks' | 'turnNumber'>, terrain: Terrain): Terrain {
    this.clear();
    if (!barges) return terrain;
    this.barges = barges;
    this.halves = [new THREE.Group(), new THREE.Group()];
    this.root.add(...this.halves);
    const put = (cells: readonly number[], y: number, model: (long: number, wide: number) => Model): THREE.Group => {
      const [first, last] = [middleOf(cells[0]), middleOf(cells[cells.length - 1])];
      const x = (first.x + last.x) / 2;
      const group = object(this.res, model(last.x - first.x + 1, last.z - first.z + 1));
      group.position.set(x, y, (first.z + last.z) / 2);
      this.halves[x < MAP_W / 2 ? 0 : 1].add(group);
      return group;
    };
    for (const hull of barges.hulls) put(hull, barges.deck, bargeModel);
    // One model for each number of points that it may have lost, of which one is seen.
    this.stacks = barges.stacks.map((cells, i) => {
      let group!: THREE.Group;
      for (let lost = 0; lost < barges.points; lost++) {
        const one = (long: number, wide: number) => stackModel(long, wide, barges.top - barges.deck, i, lost);
        if (lost === 0) group = put(cells, barges.deck, one);
        else {
          const [first, last] = [middleOf(cells[0]), middleOf(cells[cells.length - 1])];
          group.add(...object(this.res, one(last.x - first.x + 1, last.z - first.z + 1)).children);
        }
      }
      return group;
    });
    this.lost = [...(stacks ?? barges.stacks.map(() => 0))];
    this.isThere = visitAt(barges, turnNumber) !== null;
    this.pose();
    const [height, kind] = [terrain.height.slice(), terrain.kind.slice()];
    barges.cells.forEach((cell, i) => ([height[cell], kind[cell]] = [barges.under[i], Block.Water]));
    return { ...terrain, height, kind };
  }

  /** This change as it is seen: with the water under them. */
  seen(change: Change): Change {
    const { barges } = this;
    if (!barges || !change.cells.some((cell) => barges.cells.includes(cell))) return change;
    const seen = { ...change, height: [...change.height], kind: [...change.kind] };
    change.cells.forEach((cell, i) => {
      const n = barges.cells.indexOf(cell);
      if (n >= 0) [seen.height[i], seen.kind[i]] = [barges.under[n], Block.Water];
    });
    return seen;
  }

  handle(e: SimEvent): void {
    const { barges } = this;
    if (!barges) return;
    if (e.type === 'bargesCame' || e.type === 'bargesLeft') {
      this.isThere = e.type === 'bargesCame';
      if (this.isThere) this.lost = barges.stacks.map(() => 0);
      this.since = 0;
    } else if (e.type === 'stackHit' || e.type === 'stackGone') {
      this.lost[e.stack] = e.type === 'stackHit' ? barges.points - e.left : barges.points;
      this.since = null; // it was struck where the rules have it
    } else return;
    this.pose();
  }

  /** They are not yet where the rules have them. */
  get moving(): boolean {
    return this.since !== null;
  }

  /** Ends what is under way. */
  settle(): void {
    this.since = null;
    this.pose();
  }

  update(dt: number): void {
    if (this.since === null) return;
    this.since += dt;
    if (this.still() || this.since >= SLIDE_SECONDS) this.since = null;
    this.pose();
  }

  /** The height of the deck or of the stack at a place, null where neither is by now. */
  topAt(x: number, z: number): number | null {
    const { barges } = this;
    if (!barges || !this.isThere || this.since !== null) return null;
    const cell = Math.floor(z) * MAP_W + Math.floor(x);
    if (!barges.cells.includes(cell)) return null;
    const stack = barges.stacks.findIndex((cells) => cells.includes(cell));
    return stack >= 0 && this.lost[stack] < barges.points ? barges.top : barges.deck;
  }

  /** The open water on either side of the hull that carries these cells, where what goes over its side comes down. */
  beside(cells: readonly number[]): number[] {
    const hull = this.barges?.hulls.find((own) => own.includes(cells[0]));
    if (!hull) return [];
    const row = (cell: number) => Math.floor(cell / MAP_W);
    return [(row(hull[0]) - 1) * MAP_W + (cells[0] % MAP_W), (row(hull[hull.length - 1]) + 1) * MAP_W + (cells[cells.length - 1] % MAP_W)];
  }

  private pose(): void {
    const { barges, since, isThere } = this;
    if (!barges) return;
    this.root.visible = isThere || since !== null;
    const way = since === null ? 0 : ease(Math.min(1, since / SLIDE_SECONDS));
    const off = since === null ? 0 : SLIDE * (isThere ? 1 - way : way);
    this.halves.forEach((half, i) => half.position.setX(i === 0 ? -off : off));
    this.stacks.forEach((stack, i) => {
      stack.visible = this.lost[i] < barges.points;
      stack.rotation.x = LEAN * this.lost[i] * (i % 2 ? 1 : -1);
      stack.children.forEach((one, lost) => (one.visible = lost === this.lost[i]));
    });
  }
}
