// What hangs over the ground of a map: one model for each slab of `terrain.roof`, in the colour of its kind, or the model of the
// kit that the slab names (hung.ts), which stays in the picture as what it leaves on the ground. It goes by the
// events and not by the match itself, which may be a throw ahead of the picture. A deck is a piece of road on pillars, with a rail
// wherever nothing drives onto it, and what stands on it a car or a truck. The terrain draws the ground under a slab as anywhere else; the pieces of one that falls are thrown about by collapse.ts.
import * as THREE from 'three';
import { Block, type Drop, MAP_W, type MatchState, type SimEvent, type Slab, type Terrain, type Vec3 } from '../contract';
import { isUnder } from '../sim/roof';
import { cracks } from './dressing';
import { cellAt, inMap } from '../sim/terrain';
import { Hung, type HungFx, isKit } from './hung';
import { KIT, object, placed } from './kit';
import { type Part, Parts } from './kit/model';
import type { Res } from './res';
import { COLORS, GHOST_OPACITY, NEAR_CAMERA, noise } from './terrain';
import { THEMES } from './themes';
import type { Shell } from './themes/parts';

/** Seconds a slab takes to fade, or to be there again. */
const FADE_SECONDS = 0.25;
/** The beams along its underside, a block from edge to edge of each, and the rim of its top. */
const BEAM = 0.25;
const RIM = 0.25;
const CRACK = 0x17120f;
/** A damaged shell is drawn darker by this, as a landmark is. */
const DARKENED = 0xa8a8a8;
/** The rail of a deck: its height, and how wide it and a pillar are. */
const RAIL = 0.75;
const RAIL_WIDTH = 0.1875;
const PILLAR = 0.5;
const [CONCRETE, LINE] = [0x9a9a94, 0xd8d4c4];
/** What stands on a deck is a truck from this height on, and lower a car. */
const TRUCK_HEIGHT = 3;
/** Places on the way of a look at which it is asked whether a slab is there. */
const LOOKS = 24;

type Event = Extract<SimEvent, { type: 'slabHit' | 'slabFell' }>;
type StageEvent = Extract<SimEvent, { type: 'dropStage' }>;

/** What a stage does to the terrain of the picture: the cells for which a model stands now, and those of one that broke up. */
export interface Left { bare: readonly number[]; broken: readonly number[] }

interface Hanging {
  slab: Slab & { points: number; left: number };
  model: THREE.Group;
  /** Its own, as each fades alone. */
  material: THREE.MeshLambertMaterial;
  /** What it is a part of the picture of, in place of plates. */
  shell?: Shell;
  /** For the parts of a shell that are lit from within (tag 'lit'), which no light of the map darkens. */
  glow?: THREE.MeshBasicMaterial;
}

const shaded = (color: number, by: number) => new THREE.Color(color).multiplyScalar(by).getHex();

export class Overhead {
  readonly root = new THREE.Group();
  private hanging: Hanging[] = [];
  /** The ground as it was when the match was loaded: what a deck stands on and leads to, of which nothing is dug. */
  private ground: Uint8Array = new Uint8Array(0);
  private hung: Hung[] = [];
  /** What comes down in stages, with how far the events have told. */
  private drops: { drop: Drop; stage: number }[] = [];
  /** Slabs with a model that have fallen by the last events, whose stage is told next. */
  private fallen: number[] = [];
  private shells: readonly Shell[] = [];
  /** Shells that have lost one of their slabs, or whose slabs have been struck. */
  private damaged = new Set<Shell>();

  /** `still`: motion is to be reduced, so everything is at its place at once. */
  constructor(private res: Res, private fine = true, private fx?: HungFx, private still: () => boolean = () => false) {
    this.root.name = 'overhead';
  }

  /** A new match, or one taken over. Returns the cells for whose columns a model stands. */
  load({ terrain, map }: Pick<MatchState, 'terrain'> & Partial<Pick<MatchState, 'map'>>): readonly number[] {
    for (const one of this.hanging) this.discard(one);
    for (const one of this.hung) one.discard();
    this.hung = [];
    this.hanging = [];
    this.fallen = [];
    this.ground = terrain.height.slice();
    this.shells = (map && THEMES[map]?.shells) || [];
    this.damaged.clear();
    this.drops = (terrain.roof?.drops ?? []).map((drop) => ({ drop, stage: drop.stage }));
    const drawn = new Set<Slab>();
    const bare = this.drops.flatMap(({ drop, stage }) => {
      if (!isKit(drop.model)) return [];
      const slab = terrain.roof!.slabs.find((one) => one.model === drop.model && drop.cells.includes(one.cells[0]));
      const box = slab ?? (drop.wreck?.stands ? Hung.lying(drop, terrain) : null);
      if (!box) return [];
      if (slab) drawn.add(slab);
      const one = new Hung(this.res, drop.model, drop, box, stage, this.fine);
      this.hung.push(one);
      this.root.add(one.root);
      return slab ? [] : box.cells;
    });
    this.hanging = (terrain.roof?.slabs ?? []).filter((slab) => !drawn.has(slab)).map((slab) => (
      {
        slab: { ...slab }, material: this.res.own(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true })),
        model: new THREE.Group(), shell: slab.deck || slab.rides ? undefined : this.shells.find((shell) => isIn(slab, shell)),
      }
    ));
    for (const one of this.hanging) if (one.shell) one.glow = this.res.own(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true }));
    for (const { shell, slab } of this.hanging) if (shell && slab.left < slab.points) this.damaged.add(shell);
    // All that hang have lost points once the one that has the most left has.
    for (const shell of this.damaged) {
      if (this.hanging.some((one) => one.shell === shell && one.slab.left >= one.slab.points)) this.damaged.delete(shell);
    }
    for (const one of this.hanging) one.model = this.build(one); // all of them are there: a deck leads onto the next one
    return bare;
  }

  /** A slab that was struck has more cracks; one that fell is gone. Whether it goes in pieces, as all but a model do. */
  handle(e: Event): boolean {
    const one = this.hanging.find(({ slab }) => isOf(slab, e.cells));
    if (!one) {
      if (e.type === 'slabFell') this.fallen.push(e.cells[0]);
      return false;
    }
    if (one.shell) this.damaged.add(one.shell);
    if (e.type === 'slabHit') {
      one.slab.left = e.left;
      this.redraw(one);
    } else {
      this.discard(one);
      this.hanging = this.hanging.filter((other) => other !== one);
      for (const other of this.hanging) if (one.shell && other.shell === one.shell) this.redraw(other); // the rest is damaged
      if (one.slab.deck) {
        for (const other of this.hanging) { // those that led onto it have a rail there from now on
          if (other.slab.deck) this.redraw(other);
        }
      }
    }
    return true;
  }

  /** A stage has come about, after the slabs that fell with it; `t` is the terrain as the events so far have left it. */
  stage(e: StageEvent, t: Terrain): Left {
    const fallen = this.fallen.splice(0);
    const none = { bare: [], broken: [] };
    const next = this.drops.find(({ drop }) => drop.id === e.drop);
    if (!next) return none;
    next.stage = e.stage;
    const { drop } = next;
    const one = this.hung.find((other) => other.drop === drop);
    if (e.stage === e.stages && fallen.length === 0) {
      if (one) this.drop(one);
      return { ...none, broken: drop.wreck?.cells ?? [] };
    }
    if (!one) return none;
    const isDown = drop.cells.some((cell) => fallen.includes(cell));
    const lying = isDown ? Hung.lying(drop, t) : undefined;
    one.advance(e.stage, lying, this.still());
    if (one.done) this.drop(one);
    return { ...none, bare: lying?.cells ?? [] };
  }

  /** True while a model falls; the rules have to wait for it. */
  get moving(): boolean {
    return this.hung.some(({ moving }) => moving);
  }

  /** Everything is where it comes to rest, or gone. */
  settle(): void {
    for (const one of [...this.hung]) {
      one.settle();
      if (one.done) this.drop(one);
    }
  }

  /** Once a frame: see-through while one of these vehicles is under it, or while it is in the way of the look from `eye` to `at`. */
  update(vehicles: readonly Vec3[], eye: Vec3 | null, at: Vec3, dt: number): void {
    for (const one of [...this.hung]) {
      one.update(dt, this.fx);
      if (one.done) this.drop(one);
    }
    for (const { slab, material, glow } of [...this.hanging, ...this.hung] as Hanging[]) {
      const isFaded = vehicles.some((v) => isUnder(slab, v)) || (eye !== null && isInTheWay(slab, eye, at));
      const step = ((1 - GHOST_OPACITY) * dt) / FADE_SECONDS;
      material.opacity = isFaded ? Math.max(GHOST_OPACITY, material.opacity - step) : Math.min(1, material.opacity + step);
      material.depthWrite = material.opacity === 1; // else it would hide what is drawn after it
      if (glow) [glow.opacity, glow.depthWrite] = [material.opacity, material.depthWrite];
    }
  }

  /** The top of the slab of these cells, as the picture has it. */
  topOf(cells: readonly number[]): number | undefined {
    return [...this.hanging, ...this.hung].find(({ slab }) => isOf(slab, cells))?.slab.top;
  }

  /** The top of what hangs over this cell, what stands on a deck too, as the picture has it; 0 for nothing. */
  topOver(cell: number): number {
    return Math.max(0, ...[...this.hanging, ...this.hung].filter(({ slab }) => slab.cells.includes(cell) && !this.fallen.includes(slab.cells[0])).map(({ slab }) => slab.top));
  }

  /** The kind of the slab that a blast at this place has struck, as the picture has it; null for none. */
  kindAt({ x, y, z }: Vec3): Block | null {
    if (!inMap(x, z)) return null;
    const cell = cellAt(x, z);
    return [...this.hanging, ...this.hung].find(({ slab }) => y >= slab.bottom - 0.1 && y < slab.top + 0.6 && slab.cells.includes(cell))?.slab.kind ?? null;
  }

  private redraw(one: Hanging): void {
    this.clear(one.model);
    one.model = this.build(one);
  }

  private build({ slab, material, shell, glow }: Hanging): THREE.Group {
    const isDamaged = shell !== undefined && this.damaged.has(shell);
    const parts = shell ? this.shellParts(slab, shell, isDamaged)
      : slab.deck ? deckParts(slab, this.ground, (cell) => this.leadsOn(slab, cell)) : slab.rides ? riderParts(slab, this.fine) : partsOf(slab);
    const lit = glow ? parts.filter(({ tag }) => tag === 'lit') : [];
    const model = object(this.res, { parts: lit.length > 0 ? parts.filter(({ tag }) => tag !== 'lit') : parts });
    model.name = shell ? 'shell' : slab.deck ? 'deck' : slab.rides ? 'rider' : 'slab';
    material.color.setHex(isDamaged ? DARKENED : 0xffffff);
    model.traverse((node) => void (node instanceof THREE.Mesh && (node.material = material)));
    if (lit.length > 0) {
      glow!.color.setHex(isDamaged ? DARKENED : 0xffffff);
      const windows = object(this.res, { parts: lit }).children[0] as THREE.Mesh;
      windows.material = glow!;
      windows.name = 'lit';
      model.add(windows);
    }
    this.root.add(model);
    return model;
  }

  /** What of the shell lies within the cells of this slab, and from its underside to its top (or all above, if it rises); the lowest has what is under it too. */
  private shellParts(slab: Hanging['slab'], shell: Shell, isDamaged: boolean): Part[] {
    const { cells, bottom, top } = slab;
    const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs) + 1, Math.min(...zs), Math.max(...zs) + 1];
    const lowest = Math.min(bottom, ...this.hanging.filter((one) => one.shell === shell).map((one) => one.slab.bottom));
    const floor = bottom === lowest ? 0 : bottom;
    const ceiling = shell.rises ? Infinity : top + 0.0625;
    const all = shell.parts(this.fine);
    if (isDamaged && shell.cracks === 'walls') {
      all.push(...placed(cracks(x1 - x0, z1 - z0, top - bottom, 0.0625), (x0 + x1) / 2, bottom, (z0 + z1) / 2));
    }
    const parts = all.flatMap((p) => {
      const piece: Part = {
        ...p, x0: Math.max(p.x0, x0), x1: Math.min(p.x1, x1), y0: Math.max(p.y0, floor), y1: Math.min(p.y1, ceiling),
        z0: Math.max(p.z0, z0), z1: Math.min(p.z1, z1),
      };
      return piece.x1 > piece.x0 && piece.y1 > piece.y0 && piece.z1 > piece.z0 ? [piece] : [];
    });
    if (!isDamaged || shell.cracks !== 'top') return parts;
    const lines = new Parts();
    for (const cell of cells) crack(lines, cell, slab);
    return [...parts, ...lines.list];
  }

  /** Whether vehicles get from this deck onto the cell beside it: to the ground, or to another deck, within one block. */
  private leadsOn({ top }: Slab, cell: number): boolean {
    const next = this.hanging.find(({ slab }) => slab.deck && slab.cells.includes(cell))?.slab;
    return Math.abs((next?.top ?? this.ground[cell]) - top) <= 1;
  }

  private clear(model: THREE.Group): void {
    model.removeFromParent();
    model.traverse((node) => void (node instanceof THREE.Mesh && this.res.release(node.geometry as THREE.BufferGeometry)));
  }

  private drop(one: Hung): void {
    one.discard();
    this.hung = this.hung.filter((other) => other !== one);
  }

  private discard({ model, material, glow }: Hanging): void {
    this.clear(model);
    this.res.release(material);
    if (glow) this.res.release(glow);
  }
}

/** Whether all of the slab lies in the area of the shell. */
const isIn = ({ cells }: Slab, { area: [x0, x1, z0, z1] }: Shell): boolean => cells.every((cell) => {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  return x >= x0 && x <= x1 && z >= z0 && z <= z1;
});

/** Whether an event tells of this slab: a deck and what stands on that can begin with the same cell. */
const isOf = ({ cells }: Slab, others: readonly number[]): boolean => cells[0] === others[0] && cells.length === others.length;

/** As on a deck over water: on half of the cells once it was struck, and on all with one point left. */
function crack(parts: Parts, cell: number, { top, points, left }: Hanging['slab']): void {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  if (left >= points || (left > 1 && (x + z) % 2 !== 0)) return;
  parts.box(x + 0.25, x + 0.75, top, top + 0.0625, z + 0.4375, z + 0.5625, CRACK, CRACK, 'crack');
  parts.box(x + 0.5, x + 0.625, top, top + 0.0625, z + 0.125, z + 0.875, CRACK, CRACK, 'crack');
}

/** The cells to the four sides of one, with the box of that edge of it: `wide` is how far that goes in. */
function edgesOf(cell: number, wide: number) {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  return [
    { next: x > 0 ? cell - 1 : -1, x0: x, x1: x + wide, z0: z, z1: z + 1 }, { next: x < MAP_W - 1 ? cell + 1 : -1, x0: x + 1 - wide, x1: x + 1, z0: z, z1: z + 1 },
    { next: cell - MAP_W, x0: x, x1: x + 1, z0: z, z1: z + wide }, { next: cell + MAP_W, x0: x, x1: x + 1, z0: z + 1 - wide, z1: z + 1 },
  ];
}

/** A piece of raised road: the plate with a line along its middle, a rail on each edge over which no way leads, and a pillar in each corner. */
function deckParts(slab: Hanging['slab'], ground: Uint8Array, leadsOn: (cell: number) => boolean): Part[] {
  const { cells, bottom, top, kind } = slab;
  const parts = new Parts();
  const own = new Set(cells);
  const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const isAlongX = cells.some((cell) => cell % MAP_W === x0 && edgesOf(cell, 0)[0].next >= 0 && leadsOn(cell - 1))
    || cells.some((cell) => cell % MAP_W === x1 && edgesOf(cell, 0)[1].next >= 0 && leadsOn(cell + 1));
  const middle = isAlongX ? (z0 + z1 + 1) / 2 : (x0 + x1 + 1) / 2;
  for (const cell of cells) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    parts.box(x, x + 1, bottom, top, z, z + 1, shaded(CONCRETE, 0.8), shaded(COLORS[kind], 1 - noise(cell) * 0.08));
    // A dash on every other cell of the middle line.
    if (isAlongX && x % 2 === 0 && z === z0) parts.box(x, x + 1, top, top + 0.0625, middle - 0.0625, middle + 0.0625, LINE);
    if (!isAlongX && z % 2 === 0 && x === x0) parts.box(middle - 0.0625, middle + 0.0625, top, top + 0.0625, z, z + 1, LINE);
    for (const { next, ...edge } of edgesOf(cell, RAIL_WIDTH)) {
      if (own.has(next) || (next >= 0 && next < ground.length && leadsOn(next))) continue;
      parts.box(edge.x0, edge.x1, top, top + RAIL, edge.z0, edge.z1, CONCRETE, CONCRETE, 'rail');
    }
    crack(parts, cell, slab);
  }
  for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
    const cell = z * MAP_W + x;
    if (!own.has(cell)) continue;
    const [px, pz] = [x === x0 ? x : x + 1 - PILLAR, z === z0 ? z : z + 1 - PILLAR];
    parts.box(px, px + PILLAR, ground[cell], bottom, pz, pz + PILLAR, shaded(CONCRETE, 0.7), CONCRETE, 'pillar');
  }
  return parts.list;
}

/** The car or the truck of the kit in the room of what stands on a deck, turned along the longer side of that. */
function riderParts(slab: Hanging['slab'], fine: boolean): Part[] {
  const { cells, bottom, top } = slab;
  const name = top - bottom >= TRUCK_HEIGHT ? 'truck' : 'supercar';
  const [length, height, width] = KIT[name].size;
  const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs) + 1, Math.min(...zs), Math.max(...zs) + 1];
  const isAlongX = x1 - x0 >= z1 - z0;
  const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  const [long, high, wide] = [(isAlongX ? x1 - x0 : z1 - z0) / length, (top - bottom) / height, (isAlongX ? z1 - z0 : x1 - x0) / width];
  const parts = new Parts();
  for (const { x0: a, x1: b, y0, y1, z0: c, z1: d, side, roof, tag } of KIT[name].build(fine).parts) {
    const [from, to, near, far] = [a * long, b * long, c * wide, d * wide];
    const [y, up] = [bottom + y0 * high, bottom + y1 * high];
    if (isAlongX) parts.box(mx + from, mx + to, y, up, mz + near, mz + far, side, roof, tag);
    else parts.box(mx + near, mx + far, y, up, mz + from, mz + to, side, roof, tag);
  }
  for (const cell of cells) crack(parts, cell, slab);
  return parts.list;
}

/** The boxes of a slab, all within the room that it takes up in the rules but for its cracks. */
function partsOf(slab: Hanging['slab']): Part[] {
  const { cells, bottom, top, kind } = slab;
  const parts = new Parts();
  const own = new Set(cells);
  const color = COLORS[kind];
  for (const cell of cells) {
    const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
    const plate = shaded(color, (x % 2 ? 0.92 : 1) - noise(cell) * 0.08); // sheets, a block wide
    parts.box(x, x + 1, bottom + BEAM, top, z, z + 1, shaded(color, 0.8), plate);
    if (x % 2 === 0) parts.box(x + 0.375, x + 0.625, bottom, bottom + BEAM, z, z + 1, shaded(color, 0.55));
    for (const { next, x0, x1, z0, z1 } of edgesOf(cell, RIM)) {
      if (!own.has(next)) parts.box(x0, x1, bottom, top + 0.0625, z0, z1, shaded(color, 0.65));
    }
    crack(parts, cell, slab);
  }
  return parts.list;
}

/** Whether the camera is close to the slab, or looks through it: not through a deck at what is on that, nor from over it. */
function isInTheWay({ cells, bottom, top, deck }: Slab, eye: Vec3, at: Vec3): boolean {
  if (deck && eye.y >= top && at.y >= top) return false;
  const isClose = eye.y > bottom - NEAR_CAMERA && eye.y < top + NEAR_CAMERA
    && cells.some((cell) => Math.hypot((cell % MAP_W) + 0.5 - eye.x, Math.floor(cell / MAP_W) + 0.5 - eye.z) <= NEAR_CAMERA);
  if (isClose) return true;
  for (let i = 0; i <= LOOKS; i++) {
    const share = i / LOOKS;
    const [x, y, z] = [eye.x + (at.x - eye.x) * share, eye.y + (at.y - eye.y) * share, eye.z + (at.z - eye.z) * share];
    if (y >= bottom - 0.5 && y <= top + 0.5 && inMap(x, z) && cells.includes(cellAt(x, z))) return true;
  }
  return false;
}
