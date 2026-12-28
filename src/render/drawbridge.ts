// The drawbridge of a map: its two halves going up and down, the warning lights at its ends, the boat that passes, and the
// slide of a vehicle that was on it. In the rules a raised half is a wall and a boat a block of metal, columns of the terrain
// both; the picture has the water there instead (openWater()) and these models on it. The halves stand where the walls are.
import * as THREE from 'three';
import { Block } from '../contract';
import type { Drawbridge, MatchState, Side, SimEvent, Terrain, Vec3, VehicleState } from '../contract';
import { halvesOf, isAfloat, isOpen, openWater } from '../sim/drawbridge';
import { pointsLeft } from '../sim/span';
import { cellAt, inMap, middleOf } from '../sim/terrain';
import type { HazardFx } from './hazards';
import { NAVY, object, riverBoat } from './kit';
import { Parts } from './kit/model';
import type { Res } from './res';
import { goDown, isUnder } from './sinking';
import { COLORS } from './terrain';

/** Seconds a half takes to go up or down, a boat to its next place, and a vehicle to slide off. */
export const RAISE_SECONDS = 1.8;
export const SAIL_SECONDS = 2.4;
export const SLIDE_SECONDS = 0.7;
/** How thick a half is. It turns about its outer end, so it stays within the row of cells that the rules have as its wall. */
const THICK = 0.625;
const GIRDER = 0x3f454d;
const PIER = 0x8b857a;
const LAMP_HEIGHT = 2.2;
const RED = 0xff2418;
const DARK_RED = 0x4a1512;
/** Blinks a second. */
const BLINK = 2;
/** The hazard stripes of a closed deck: along each hinge, and half of those of the middle seam on each half. */
const HINGE_STRIPE = 0.75;
const SEAM_STRIPE = 0.375;
const YELLOW = 0xf2c21c;
const BLACK = 0x17171a;

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;
type Fx = { glow: HazardFx['glow'] };

interface Half {
  root: THREE.Group;
  leaf: THREE.Group;
  span: number;
}

interface Voyage {
  model: THREE.Group;
  from: Vec3;
  to: Vec3;
  /** Seconds since it left `from`. */
  since: number;
  /** It is gone from the match, and from the picture once it is there. */
  leaves: boolean;
  /** Seconds since it began to sink. */
  sinks: number | null;
}

const ease = (k: number) => k * k * (3 - 2 * k);
const middle = (cells: readonly number[], y: number): Vec3 => {
  const spots = cells.map(middleOf);
  const mean = (pick: (spot: { x: number; z: number }) => number) => spots.reduce((sum, spot) => sum + pick(spot), 0) / spots.length;
  return { x: mean(({ x }) => x), y, z: mean(({ z }) => z) };
};

export class DrawbridgeView {
  readonly root = new THREE.Group();
  private bridge: Drawbridge | null = null;
  private halves: Half[] = [];
  private boat: Voyage | null = null;
  private boatModel: THREE.Group | null = null;
  private lamps: Vec3[] = [];
  private lit: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  private isWarned = false;
  private open = false;
  /** How far the halves are up: 0 while the deck is part of the terrain, 1 upright. */
  private up = 0;
  /** Cells of the deck that are there again in the rules while the halves still come down. */
  private owed = new Map<number, { height: number; kind: Block; crater: number }>();
  private slides: Record<Side, { by: Vec3; since: number } | null> = { player: null, computer: null };

  /** `still`: motion is to be reduced, so everything is at its place at once. */
  constructor(private res: Res, private fx: Fx, private still: () => boolean = () => false) {
    this.root.name = 'drawbridge';
    const lamp = () => res.own(new THREE.MeshBasicMaterial({ color: DARK_RED }));
    this.lit = [lamp(), lamp()];
  }

  /** A new match, or one taken over; returns the terrain as the picture has it. */
  load(state: MatchState): Terrain {
    this.root.traverse((node) => {
      if (node instanceof THREE.Mesh && node.geometry !== this.res.box) this.res.release(node.geometry as THREE.BufferGeometry);
    });
    this.root.clear();
    this.halves = [];
    this.lamps = [];
    this.owed.clear();
    this.slides = { player: null, computer: null };
    this.boat = this.boatModel = null;
    this.bridge = state.drawbridge ?? null;
    const { bridge, res } = this;
    if (!bridge) return state.terrain;
    this.open = isOpen(state);
    this.up = this.open ? 1 : 0;
    this.build(bridge, state);
    this.boatModel = object(res, riverBoat({ ...NAVY.riverBoat, length: this.lengthOf(bridge) }));
    this.boatModel.name = 'boat';
    this.boatModel.visible = false;
    this.root.add(this.boatModel);
    const boat = state.passage?.boat ?? null;
    if (isAfloat(bridge, boat)) this.sail(boat.cells, boat.cells);
    this.sync(state);
    this.pose();
    const { height, kind, crater } = state.terrain;
    const cells = [...height.keys()];
    const seen = openWater(state, { cells, height: [...height], kind: [...kind], crater: [...crater] });
    return { height: Uint8Array.from(seen.height), kind: Uint8Array.from(seen.kind), crater: Uint8Array.from(seen.crater) };
  }

  /** The lights go by what the rules have announced. */
  sync({ passage }: Pick<MatchState, 'passage'>): void {
    this.isWarned = passage?.openings.some(({ hidden }) => !hidden) ?? false;
  }

  /** This change as it is seen: without walls and boats, and without a deck that has yet to come down. */
  seen(change: Change, state: MatchState): Change {
    const { bridge, owed } = this;
    if (!bridge) return change;
    const seen = { ...change, ...openWater(state, change) };
    if (this.up === 0 && !this.open) return seen;
    const under = new Map(halvesOf(bridge, state.spans ?? []).flatMap((span) => span.cells.map((cell, i) => [cell, span.under[i]] as const)));
    change.cells.forEach((cell, i) => {
      const water = under.get(cell);
      if (water === undefined) return;
      owed.delete(cell);
      if (seen.kind[i] === Block.Water) return;
      owed.set(cell, { height: seen.height[i], kind: seen.kind[i], crater: seen.crater[i] });
      [seen.height[i], seen.kind[i], seen.crater[i]] = [water, Block.Water, 0];
    });
    return seen;
  }

  handle(e: SimEvent, shown: Terrain): void {
    const { bridge } = this;
    if (!bridge) return;
    switch (e.type) {
      case 'bridgeOpened':
        this.open = true;
        this.sail(e.boat, e.boat, this.stepOn(e.boat, -1, shown) ?? undefined);
        break;
      case 'bridgeClosed':
        this.open = false;
        if (this.boat && this.boat.sinks === null) {
          const { to } = this.boat;
          const on = this.stepOn(bridge.boat.places[bridge.boat.places.length - 1], 1, shown);
          // Where it cannot sail on it is gone at once.
          Object.assign(this.boat, { from: to, to: { x: to.x + (on?.x ?? 0), y: to.y, z: to.z + (on?.z ?? 0) }, since: on ? 0 : SAIL_SECONDS, leaves: true });
        }
        break;
      case 'boatMoved':
        this.sail(e.from, e.to);
        break;
      case 'boatSunk':
        if (this.boat) {
          // It may still be on its way there: it goes down where the rules have it, with the splashes.
          const at = middle(e.cells, this.boat.to.y);
          Object.assign(this.boat, { from: at, to: at, sinks: 0 });
          this.pose();
        }
        break;
      case 'spanFell': // a half that falls goes down with the terrain
        for (const { root, span } of this.halves) if (bridge.halves.some((half) => half.span === span && e.cells.includes(half.hinge[0]))) root.visible = false;
        break;
      case 'slid':
        this.slides[e.side] = { by: { x: e.from.x - e.to.x, y: e.from.y - e.to.y, z: e.from.z - e.to.z }, since: 0 };
        break;
    }
  }

  /** Something is not yet where the rules have it: a half, the boat, or who slides off; or a boat that is sunk is still in sight. */
  get moving(): boolean {
    const { boat, slides } = this;
    if (!this.bridge) return false;
    const sails = boat !== null && boat.since < SAIL_SECONDS && (boat.from.x !== boat.to.x || boat.from.z !== boat.to.z);
    return this.up !== (this.open ? 1 : 0) || sails || (boat !== null && boat.sinks !== null) || slides.player !== null || slides.computer !== null;
  }

  /** Ends all that is under way: the next update() shows it so. */
  settle(): void {
    const { boat } = this;
    this.up = this.open ? 1 : 0;
    this.slides = { player: null, computer: null };
    if (!boat) return;
    boat.since = SAIL_SECONDS;
    if (boat.sinks !== null) boat.sinks = Infinity;
  }

  /** Moves on by `dt`; returns the cells of the deck that are to be drawn as terrain from now on. */
  update(dt: number): { cell: number; height: number; kind: Block; crater: number }[] {
    if (this.moving && this.still()) this.settle();
    for (const side of ['player', 'computer'] as const) {
      const slide = this.slides[side];
      if (slide && (slide.since += dt) >= SLIDE_SECONDS) this.slides[side] = null;
    }
    if (!this.bridge) return [];
    const { boat } = this;
    if (boat) {
      boat.since += dt;
      if (boat.sinks !== null) boat.sinks += dt;
      if ((boat.leaves && boat.since >= SAIL_SECONDS) || (boat.sinks !== null && isUnder(boat.sinks))) {
        boat.model.visible = false;
        this.boat = null;
      }
    }
    this.up = Math.min(1, Math.max(0, this.up + (this.open ? dt : -dt) / RAISE_SECONDS));
    this.pose();
    if (this.up > 0 || this.open || this.owed.size === 0) return [];
    const down = [...this.owed].map(([cell, column]) => ({ cell, ...column }));
    this.owed.clear();
    return down;
  }

  /** Once a frame, between the glow's begin() and end(): the lights at the two sides of the road take turns. */
  blink(time: number): void {
    const isOn = this.isWarned || this.up > 0;
    const turn = isOn ? Math.floor(time * BLINK * 2) % 2 : -1;
    this.lit.forEach((material, i) => material.color.setHex(i === turn ? RED : DARK_RED));
    this.lamps.forEach(({ x, y, z }, i) => {
      if (i % 2 === turn) this.fx.glow.sprite(x, y, z, 2.6, RED, 0.8);
    });
  }

  /** A vehicle on its way off the middle part, where it is by now. */
  slide(v: VehicleState): VehicleState {
    const slide = this.slides[v.side];
    if (!slide) return v;
    const left = 1 - ease(Math.min(1, slide.since / SLIDE_SECONDS));
    return { ...v, x: v.x + slide.by.x * left, y: v.y + slide.by.y * left, z: v.z + slide.by.z * left };
  }

  private lengthOf({ boat: { places }, along }: Drawbridge): number {
    const across = places[0].map((cell) => middleOf(cell)[along === 'x' ? 'z' : 'x']);
    return Math.max(...across) - Math.min(...across) + 1;
  }

  /** Sends the boat from these cells, or from `off` them, to those. */
  private sail(from: readonly number[], to: readonly number[], off = { x: 0, z: 0 }): void {
    const { bridge, boatModel } = this;
    if (!bridge || !boatModel) return;
    const y = Math.min(...bridge.boat.under) - 0.2;
    boatModel.visible = true;
    const start = middle(from, y);
    this.boat = { model: boatModel, from: { x: start.x + off.x, y, z: start.z + off.z }, to: middle(to, y), since: 0, leaves: false, sinks: null };
    this.pose();
  }

  /** The way to its place a step before these cells (-1) or after them, where that is water or off the map; else null. */
  private stepOn(cells: readonly number[], way: 1 | -1, shown: Terrain): { x: number; z: number } | null {
    const { along, boat: { places, direction } } = this.bridge!;
    const across = along === 'x' ? 'z' : 'x';
    const off = { x: 0, z: 0 };
    off[across] = way * direction * Math.abs(middleOf(places[1][0])[across] - middleOf(places[0][0])[across]);
    const isWet = cells.every((cell) => {
      const { x, z } = middleOf(cell);
      return !inMap(x + off.x, z + off.z) || shown.kind[cellAt(x + off.x, z + off.z)] === Block.Water;
    });
    return isWet ? off : null;
  }

  /** The two halves about their hinges, the piers under those, and a light at each corner. */
  private build({ along, halves, boat }: Drawbridge, state: MatchState): void {
    const { res } = this;
    const spans = state.spans ?? [];
    halves.forEach(({ span: at, height, kind }, isHigh) => {
      const span = spans[at];
      const spots = span.cells.map(middleOf);
      const [xs, zs] = [spots.map(({ x }) => x), spots.map(({ z }) => z)];
      const [x0, x1, z0, z1] = [Math.min(...xs) - 0.5, Math.max(...xs) + 0.5, Math.min(...zs) - 0.5, Math.max(...zs) + 0.5];
      const deck = Math.max(...height);
      const pivot = along === 'x' ? { x: isHigh ? x1 : x0, z: (z0 + z1) / 2 } : { x: (x0 + x1) / 2, z: isHigh ? z1 : z0 };
      const turn = (along === 'x' ? 0 : -Math.PI / 2) + (isHigh ? Math.PI : 0);
      const [cos, sin] = [Math.round(Math.cos(turn)), Math.round(Math.sin(turn))];
      const long = along === 'x' ? x1 - x0 : z1 - z0;
      const half = (along === 'x' ? z1 - z0 : x1 - x0) / 2;

      const parts = new Parts();
      spots.forEach(({ x, z }, i) => {
        const [dx, dz] = [x - pivot.x, z - pivot.z];
        const [out, side] = [cos * dx - sin * dz, sin * dx + cos * dz];
        parts.box(out - 0.5, out + 0.5, -0.25, height[i] - deck, side - 0.5, side + 0.5, COLORS[kind[i]]);
      });
      parts.pair(0, long, -THICK, -0.25, half - 0.5, half, GIRDER);
      parts.box(0, long, -THICK, -0.25, -0.25, 0.25, GIRDER);
      const leaf = object(res, { parts: parts.list });
      const marks = new Parts();
      spots.forEach(({ x, z }, i) => {
        const [dx, dz] = [x - pivot.x, z - pivot.z];
        const [out, side] = [cos * dx - sin * dz, sin * dx + cos * dz];
        const from = out < 1 ? 0 : out > long - 1 ? long - SEAM_STRIPE : null;
        if (from === null) return;
        const wide = (from === 0 ? HINGE_STRIPE : SEAM_STRIPE) / 2;
        // Above the worn stones of the pavement, which the road does not have.
        const top = height[i] - deck + (kind[i] === Block.Road ? 0.0625 : 0.3125);
        // Two rows of short pieces, each a step behind the other, so that the stripes read as slanted.
        for (const row of [0, 1]) for (const step of [0, 1]) {
          const at = side - 0.5 + step * 0.5;
          const color = (Math.round((at + half) * 2) + row) % 2 === 0 ? YELLOW : BLACK;
          marks.box(from + row * wide, from + (row + 1) * wide, height[i] - deck, top, at, at + 0.5, color);
        }
      });
      const stripes = object(res, { parts: marks.list });
      stripes.name = 'hazard';
      const pier = new Parts();
      const water = Math.min(...boat.under, ...span.under);
      pier.box(0, THICK, water - deck - 0.5, 0, -half, half, PIER);
      const root = new THREE.Group().add(leaf, object(res, { parts: pier.list }), stripes);
      root.name = 'half';
      root.position.set(pivot.x, deck, pivot.z);
      root.rotation.y = turn;
      root.visible = pointsLeft(span) > 0;
      this.root.add(root);
      this.halves.push({ root, leaf, span: at });

      for (const side of [-1, 1]) {
        const off = side * (half + 0.3);
        const back = isHigh ? 0.5 : -0.5;
        const [x, z] = along === 'x' ? [pivot.x + back, pivot.z + off] : [pivot.x + off, pivot.z + back];
        res.cube(this.root, res.solid(0x33363b), 0.2, LAMP_HEIGHT, 0.2, x, deck + LAMP_HEIGHT / 2, z);
        res.cube(this.root, this.lit[this.lamps.length % 2], 0.6, 0.6, 0.6, x, deck + LAMP_HEIGHT, z);
        this.lamps.push({ x, y: deck + LAMP_HEIGHT, z });
      }
    });
  }

  private pose(): void {
    const { bridge, boat } = this;
    if (!bridge) return;
    for (const { root, leaf } of this.halves) {
      leaf.rotation.z = (Math.PI / 2) * ease(this.up);
      // Else the terrain has the deck, and on it the stripes that tell where it parts.
      for (const part of root.children) part.visible = part.name === 'hazard' ? this.up === 0 && !this.open : this.up > 0;
    }
    if (!boat) return;
    const { model, from, to, since, sinks } = boat;
    const k = ease(Math.min(1, since / SAIL_SECONDS));
    const [x, y, z] = [from.x + (to.x - from.x) * k, from.y, from.z + (to.z - from.z) * k];
    const isAlongX = bridge.along === 'z'; // it goes across the road
    const heading = isAlongX ? (Math.PI / 2) * bridge.boat.direction : bridge.boat.direction > 0 ? 0 : Math.PI;
    // The model faces +x, and a heading of 0 is +z.
    const lean = new THREE.Group();
    if (sinks !== null) goDown(lean, { x, y, z, heading }, sinks);
    model.quaternion.copy(lean.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(UP, heading - Math.PI / 2));
    model.position.set(x, y, z).applyQuaternion(lean.quaternion).add(lean.position);
    const lane = bridge.boat.places[0].length / this.lengthOf(bridge);
    model.scale.z = lane / 2;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
