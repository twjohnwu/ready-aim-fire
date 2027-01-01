// Buildings on the tall Brick, Concrete and Metal columns: a style per footprint, as the rules have laid it, and the
// extra boxes that dress it, New York's unless the map has a look of its own (looks.ts). Drawing only; collision stays the plain column.
import { Block, MAP_D, MAP_W, type MapObject, type Terrain } from '../contract';
import { OPEN_GROUND } from '../sim/terrain';
import { type Look, NEW_YORK } from './looks';
import { shade } from './skins';
import { Tile } from './textures';

const CELLS = MAP_W * MAP_D;
/** A column this far above open ground is a building. */
const MIN_STOREYS = 3;

export const enum Style { None, Brick, Deco, Glass }

export const enum Prop { Tank = 1, AirCon = 2, Hut = 4, Spire = 8, Escape = 16, Stoop = 32 }

/** Neighbour steps: +x, -x, +z, -z. */
export const DX = [1, -1, 0, 0];
export const DZ = [0, 0, 1, -1];
/** The stages of what rises without any. */
const ALWAYS = { from: 0, to: Infinity };
/** How far each side of the two upper levels of an Art Deco tower is drawn in. */
const SETBACK = [0.14, 0.3];

/** One decoration box: centre, size, colour and the three face tiles (see tiledMaterial). */
export type AddBox = (
  x: number, y: number, z: number, w: number, h: number, d: number,
  color: number, top: number, side: number, below: number, lit: number,
) => void;

export function hash(n: number): number {
  let h = Math.imul(n + 1, 2654435761);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return (h ^ (h >>> 13)) >>> 0;
}

const isWhole = (t: Terrain, { height, block }: MapObject, cell: number, n: number): boolean => (
  t.height[cell] === height[n] && t.kind[cell] === block[n] && t.crater[cell] === 0
);

/**
 * What stands by now of the things that rise with the stages of one building; not heaps of rubble, which are drawn as any other. Several of
 * them can have cells in common, one after the other, so one cell tells nothing: of all stages it is the one that the terrain fits best.
 * What has risen is whole, rubble or a crater, and what has yet to rise or is gone stands nowhere. Of those that fit alike it is the one
 * with the fewest cells lost, and then the last: a guess where just those cells are left of one that another one, as high and of the same
 * kind, would be whole on. No map has two such.
 */
function standingOf(t: Terrain, risers: readonly MapObject[]): MapObject[] {
  const stages = [...new Set(risers.flatMap(({ stages: { from, to } = ALWAYS }) => [from, to]))].filter(Number.isFinite).sort((a, b) => b - a);
  let best: { up: MapObject[]; odd: number; lost: number } | null = null;
  for (const stage of stages) {
    const up = risers.filter(({ stages: { from, to } = ALWAYS }) => from <= stage && stage < to);
    const taken = new Set(up.flatMap(({ cells }) => cells));
    let [odd, lost] = [0, 0];
    for (const one of risers) {
      const isUp = up.includes(one);
      one.cells.forEach((cell, n) => {
        const whole = isWhole(t, one, cell, n);
        if (isUp && !whole) {
          lost++;
          if (t.kind[cell] !== Block.Rubble && t.crater[cell] === 0) odd++;
        } else if (!isUp && whole && one.block[n] !== Block.Rubble && !taken.has(cell)) odd++;
      });
    }
    if (!best || odd < best.odd || (odd === best.odd && lost < best.lost)) best = { up, odd, lost };
  }
  return (best?.up ?? []).filter((one) => one.block[0] !== Block.Rubble && one.cells.some((cell, n) => isWhole(t, one, cell, n)));
}

/**
 * What the rules say was laid on the map (MatchState.objects) over the ground as it is by now. By this and not by what is left a thing is
 * told, so that a repair in the middle of a match finds it again. Of a cell that is in no object the ground now is all that is known.
 */
export class Layout {
  /** The columns as they were laid; `crater` is 0 on all that are of an object or beside one. */
  readonly laid: Terrain = { height: new Uint8Array(CELLS), kind: new Uint8Array(CELLS), crater: new Uint8Array(CELLS) };
  /** The object of each cell, null for none. One that has yet to rise has none of them. */
  readonly of: (MapObject | null)[] = new Array<MapObject | null>(CELLS).fill(null);
  /** As it was given them; without them every cell is told by the ground alone. */
  private objects?: readonly MapObject[];
  /** Those among them that rise, by the building whose stages let them. */
  private risers: MapObject[][] = [];
  /** Those among them that have risen and of which something still stands. */
  private up: MapObject[] = [];

  load(t: Terrain, objects?: readonly MapObject[]): this {
    if (objects !== this.objects) {
      const risers = new Map<number, MapObject[]>();
      for (const one of objects ?? []) {
        if (!one.rises) continue;
        const of = one.stages?.of ?? one.id;
        risers.set(of, [...risers.get(of) ?? [], one]);
      }
      this.risers = [...risers.values()];
    }
    this.objects = objects;
    for (const layer of ['height', 'kind', 'crater'] as const) this.laid[layer].set(t[layer]);
    this.of.fill(null);
    for (const { beside } of objects ?? []) {
      for (const [cell, height] of beside) [this.laid.height[cell], this.laid.crater[cell]] = [height, 0];
    }
    this.up = this.risen(t);
    for (const one of objects ?? []) if (!one.rises) this.lay(one);
    for (const one of this.up) this.lay(one);
    return this;
  }

  /**
   * Lays all out as load() would by now, when something has risen since or the last of what had is gone. Returns the cells of that and of
   * what is right beside it, each once, which may be told as something else from now on.
   */
  follow(t: Terrain): number[] {
    if (this.risers.length === 0) return [];
    const [before, up] = [this.up, this.risen(t)];
    const other = [...up.filter((one) => !before.includes(one)), ...before.filter((one) => !up.includes(one))];
    if (other.length === 0) return [];
    this.load(t, this.objects);
    return [...new Set(other.flatMap(({ cells, beside }) => [...cells, ...beside.flatMap(([cell]) => this.of[cell]?.cells ?? [])]))];
  }

  /** False for a match that does not say what was laid: all is told by the ground alone. */
  get isKnown(): boolean {
    return this.objects !== undefined;
  }

  /** True for a cell that is known to be in no object, however it looks by now: what craters leave of a paved yard is no barrier. */
  isGround(i: number): boolean {
    return this.isKnown && this.of[i] === null;
  }

  /** What of it stands the terrain tells, so that it is the same in play as after a repair. */
  private risen(t: Terrain): MapObject[] {
    return this.risers.flatMap((risers) => standingOf(t, risers));
  }

  /**
   * The cells that join this one in a footprint: of its own object, and laid as high and of the same kind. It counts as `seen` with them. Where
   * it is not known what was laid, a crater ends it, unless it goes on `throughCraters`.
   */
  footprint(first: number, seen: Uint8Array, throughCraters = false): number[] {
    const { laid: { height, kind, crater }, of } = this;
    const cells = [first];
    seen[first] = 1;
    for (let n = 0; n < cells.length; n++) {
      for (let side = 0; side < 4; side++) {
        const j = nextTo(cells[n], side);
        if (j < 0 || seen[j] || of[j] !== of[first] || kind[j] !== kind[first] || height[j] !== height[first]) continue;
        if (!throughCraters && crater[j] !== crater[first]) continue;
        seen[j] = 1;
        cells.push(j);
      }
    }
    return cells;
  }

  private lay(one: MapObject): void {
    const { laid, of } = this;
    one.cells.forEach((cell, n) => {
      of[cell] = one;
      [laid.height[cell], laid.kind[cell], laid.crater[cell]] = [one.height[n], one.block[n], 0];
    });
  }
}

/** The cell on that side of one, -1 off the map. */
export function nextTo(i: number, side: number): number {
  const x = (i % MAP_W) + DX[side];
  const z = Math.floor(i / MAP_W) + DZ[side];
  return x < 0 || z < 0 || x >= MAP_W || z >= MAP_D ? -1 : z * MAP_W + x;
}

export class Buildings {
  look = NEW_YORK;
  /** Style of each cell as it was laid. */
  readonly style = new Uint8Array(CELLS);
  /** Brightness of each cell's footprint, so neighbouring buildings differ a little. */
  readonly tone = new Float32Array(CELLS);
  private height = new Uint8Array(CELLS);
  private kind = new Uint8Array(CELLS);
  /** A number that differs from footprint to footprint, for choices made per building. */
  readonly seed = new Uint32Array(CELLS);
  readonly props = new Uint8Array(CELLS);
  /** Street face of a fire escape or stoop. */
  readonly face = new Uint8Array(CELLS);

  load(t: Terrain, look: Look = NEW_YORK, layout = new Layout().load(t)): void {
    this.look = look;
    this.style.fill(0);
    this.props.fill(0);
    this.tone.fill(1);
    const { laid } = layout;
    this.height.set(laid.height);
    this.kind.set(laid.kind);
    const seen = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      if (seen[i] || layout.isGround(i) || this.styleFor(laid, i) === Style.None) continue;
      this.dress(laid, layout.footprint(i, seen), this.styleFor(laid, i));
    }
  }

  /** True while the column still stands as it was laid. */
  intact(t: Terrain, i: number): boolean {
    return this.style[i] !== Style.None && t.crater[i] === 0 && t.height[i] === this.height[i]
      && t.kind[i] === this.kind[i];
  }

  /** Wall colour of a building on a map with a look of its own, else null. */
  wall(i: number): number | null {
    const colors = this.look.walls?.[this.kind[i] as Block];
    return colors ? colors[this.seed[i] % colors.length] : null;
  }

  /** Colour of the sign that hangs out from the cell on this side, else null. */
  sign(i: number, side: number): number | null {
    const { signs } = this.look;
    const n = hash(i * 4 + side + 9000);
    return signs && n % 5 === 0 ? signs[(n >>> 6) % signs.length] : null;
  }

  /** Emits the decoration boxes of one intact cell. */
  decorate(t: Terrain, i: number, add: AddBox): void {
    const style = this.style[i];
    const h = t.height[i];
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    const tone = this.tone[i];
    if (style === Style.Deco) {
      for (let level = 0; level < 2; level++) {
        const inset = SETBACK[level];
        const x0 = x - 0.5 + (this.open(t, i, 1) ? inset : 0);
        const x1 = x + 0.5 - (this.open(t, i, 0) ? inset : 0);
        const z0 = z - 0.5 + (this.open(t, i, 3) ? inset : 0);
        const z1 = z + 0.5 - (this.open(t, i, 2) ? inset : 0);
        const color = shade(this.look.mansard ?? this.wall(i) ?? 0xffffff, Math.min(1, tone));
        add((x0 + x1) / 2, h - 1.5 + level, (z0 + z1) / 2, x1 - x0, 1, z1 - z0,
          color, Tile.Roof, Tile.Deco, Tile.Deco, 0.3);
      }
    } else if (!(style === Style.Glass && this.look.sheds)) {
      for (let side = 0; side < 4; side++) {
        if (!this.open(t, i, side)) continue;
        // A dark cornice on brownstone, a louvred mechanical floor on a glass tower.
        if (style === Style.Brick) this.slab(add, x, z, side, h - 0.12, 0.56, 0.16, 0.26, 1.12, 0x3b2a24, Tile.Plain);
        else this.slab(add, x, z, side, h - 1.75, 0.52, 0.06, 0.5, 1.04, 0xffffff, Tile.Louvre);
      }
    }
    for (let side = 0; style !== Style.Glass && side < 4; side++) {
      const sign = this.sign(i, side);
      const j = this.next(i, side);
      if (sign === null || j < 0 || t.height[j] > OPEN_GROUND) continue;
      this.slab(add, x, z, side, OPEN_GROUND + 2.2, 0.62, 0.24, 1.4, 0.3, sign, Tile.Plain);
    }
    const props = this.props[i];
    if (props & Prop.Escape) this.fireEscape(add, x, z, this.face[i], h);
    if (props & Prop.Stoop) {
      for (let step = 0; step < 3; step++) {
        this.slab(add, x, z, this.face[i], OPEN_GROUND + 0.1 + step * 0.2, 0.5, 0.6 - step * 0.18, 0.2, 0.8, 0xa98d78, Tile.Plain);
      }
    }
    if (props & Prop.Spire) {
      add(x, h + 0.25, z, 0.34, 0.5, 0.34, 0xd6cab0, Tile.Plain, Tile.Plain, Tile.Plain, 0);
      add(x, h + 1.4, z, 0.12, 1.8, 0.12, 0xb9c2cc, Tile.Plain, Tile.Plain, Tile.Plain, 0);
      add(x, h + 2.7, z, 0.05, 0.8, 0.05, 0xe6edf4, Tile.Plain, Tile.Plain, Tile.Plain, 0);
    }
    if (props & Prop.AirCon) {
      add(x - 0.1, h + 0.18, z + 0.08, 0.5, 0.36, 0.4, 0xc4c8cc, Tile.Plain, Tile.Louvre, Tile.Louvre, 0);
      add(x - 0.1, h + 0.4, z + 0.08, 0.3, 0.08, 0.26, 0x50555c, Tile.Plain, Tile.Plain, Tile.Plain, 0);
    }
    if (props & Prop.Hut) {
      add(x, h + 0.42, z, 0.72, 0.84, 0.72, 0xffffff, Tile.Roof, Tile.Brick, Tile.Brick, 0);
      add(x, h + 0.9, z, 0.84, 0.12, 0.84, 0x4a4440, Tile.Plain, Tile.Plain, Tile.Plain, 0);
      add(x, h + 0.3, z + 0.37, 0.26, 0.6, 0.04, 0x2e3338, Tile.Plain, Tile.Plain, Tile.Plain, 0);
    }
    if (props & Prop.Tank) this.waterTank(add, x, z, h);
  }

  private styleFor(t: Terrain, i: number): Style {
    if (t.height[i] < OPEN_GROUND + MIN_STOREYS || t.crater[i]) return Style.None;
    const kind = t.kind[i] as Block;
    if (this.look.low?.[kind] && t.height[i] <= OPEN_GROUND + MIN_STOREYS) return Style.None;
    return kind === Block.Brick ? Style.Brick : kind === Block.Concrete ? Style.Deco
      : kind === Block.Metal ? Style.Glass : Style.None;
  }

  next(i: number, side: number): number {
    return nextTo(i, side);
  }

  /** True where the neighbour on that side is lower, so the face shows at the top. */
  open(t: Terrain, i: number, side: number): boolean {
    const j = this.next(i, side);
    return j < 0 || t.height[j] < t.height[i];
  }

  /** Picks the footprint's rooftop props and street face from a stable hash of its position. */
  private dress(t: Terrain, cells: number[], style: Style): void {
    const seed = hash(cells[0]);
    const tone = 0.9 + ((seed >>> 4) % 100) / 700;
    let cx = 0;
    let cz = 0;
    for (const i of cells) {
      this.style[i] = style;
      this.tone[i] = tone;
      this.seed[i] = seed;
      cx += i % MAP_W;
      cz += Math.floor(i / MAP_W);
    }
    cx /= cells.length;
    cz /= cells.length;
    const off = (i: number) => Math.hypot((i % MAP_W) - cx, Math.floor(i / MAP_W) - cz);

    // Roof cells away from the edge come first, so props do not hang over a setback.
    const inner = cells.filter((i) => [0, 1, 2, 3].every((side) => !this.open(t, i, side)));
    const roof = inner.length >= 3 ? inner : cells;
    const put = (prop: Prop, n: number) => {
      const i = roof[hash(seed + n) % roof.length];
      if (this.props[i] === 0) this.props[i] = prop;
    };
    const { plain, sheds } = this.look;
    if (style === Style.Glass && sheds) return;
    if (style === Style.Deco && !plain) {
      let middle = cells[0];
      for (const i of cells) if (off(i) < off(middle)) middle = i;
      this.props[middle] = Prop.Spire;
    }
    if (!plain && (style === Style.Brick ? seed % 4 !== 0 : style === Style.Deco && seed % 3 === 0)) put(Prop.Tank, 1);
    if (seed % 5 !== 0) put(Prop.AirCon, 2);
    if (cells.length > 12) put(Prop.AirCon, 3);
    if ((seed >>> 3) % 2 === 0) put(Prop.Hut, 4);

    if (style !== Style.Brick || plain) return;
    // One street face: the first, from a hashed start, with ground in front of it.
    for (let n = 0; n < 4; n++) {
      const side = (seed + n) % 4;
      const edge = cells.filter((i) => {
        const j = this.next(i, side);
        return j >= 0 && t.height[j] <= OPEN_GROUND;
      });
      if (edge.length === 0) continue;
      const escape = edge[edge.length >> 1];
      const stoop = edge[edge.length >> 2];
      this.props[escape] |= Prop.Escape;
      this.face[escape] = side;
      if (stoop !== escape) {
        this.props[stoop] |= Prop.Stoop;
        this.face[stoop] = side;
      }
      return;
    }
  }

  /**
   * A box lying along one face of a cell: its centre `out` blocks from the cell's centre,
   * `depth` deep and `width` along the face.
   */
  private slab(
    add: AddBox, x: number, z: number, side: number, y: number,
    out: number, depth: number, height: number, width: number, color: number, tile: Tile,
  ): void {
    const along = side < 2;
    add(x + DX[side] * out, y, z + DZ[side] * out, along ? depth : width, height, along ? width : depth,
      color, tile, tile, tile, 0);
  }

  /** A landing and rail per storey, joined by stairs that step one way and then the other. */
  private fireEscape(add: AddBox, x: number, z: number, side: number, h: number): void {
    const iron = 0x1f2226;
    for (let y = OPEN_GROUND + 1; y < h; y++) {
      this.slab(add, x, z, side, y, 0.66, 0.32, 0.07, 0.96, iron, Tile.Plain);
      this.slab(add, x, z, side, y + 0.38, 0.81, 0.04, 0.05, 0.96, iron, Tile.Plain);
      if (y + 1 >= h) continue;
      const way = y % 2 === 0 ? 1 : -1;
      for (let step = 0; step < 3; step++) {
        const shift = way * (step - 1) * 0.28;
        this.slab(add, x + Math.abs(DZ[side]) * shift, z + Math.abs(DX[side]) * shift, side,
          y + 0.22 + step * 0.28, 0.66, 0.22, 0.07, 0.3, iron, Tile.Plain);
      }
    }
  }

  private waterTank(add: AddBox, x: number, z: number, h: number): void {
    for (const sx of [-0.28, 0.28]) {
      for (const sz of [-0.28, 0.28]) {
        add(x + sx, h + 0.3, z + sz, 0.09, 0.6, 0.09, 0x2e2a28, Tile.Plain, Tile.Plain, Tile.Plain, 0);
      }
    }
    // Two crossed boxes make the barrel nearly round.
    add(x, h + 1.05, z, 0.86, 0.9, 0.6, 0xffffff, Tile.Planks, Tile.Planks, Tile.Planks, 0);
    add(x, h + 1.05, z, 0.6, 0.9, 0.86, 0xffffff, Tile.Planks, Tile.Planks, Tile.Planks, 0);
    // The conical cap, in steps.
    for (let n = 0; n < 3; n++) {
      const w = 0.98 - n * 0.3;
      add(x, h + 1.57 + n * 0.14, z, w, 0.14, w, 0x5a4a42, Tile.Plain, Tile.Plain, Tile.Plain, 0);
    }
  }
}
