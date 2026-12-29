// The ferry of a map: its model going from place to place, with who is aboard. In the rules its deck is level ground, columns of the
// terrain; the picture has the water there instead, at all times, and this model on it.
import * as THREE from 'three';
import { Block } from '../contract';
import type { Ferry, MatchState, Side, SimEvent, Terrain, Vec3, VehicleState } from '../contract';
import { otherSide } from '../sim/damage';
import { deckAt, spotAt } from '../sim/ferryplan';
import { middleOf } from '../sim/terrain';
import type { Spot } from '../sim/terrain';
import { object } from './kit';
import { type Model, Parts } from './kit/model';
import type { Res } from './res';
import { COLORS } from './terrain';

/** Seconds that it takes to its next place, and a vehicle to the middle of the deck. */
export const FERRY_SECONDS = 1.6;
export const ROLL_SECONDS = 0.5;
export const RAIL_HEIGHT = 0.5;
/** The hull reaches so far under the deck, down into the water. */
const DRAUGHT = 1.25;
const RAIL_THICK = 0.125;
const HULL = 0x2f5a50;
const EDGE = 0xd8d2c0;
const CABIN = 0xe6e0d0;
const ROOF = 0x9a4a38;
const GLASS = 0x8fb4c4;
const DARK = 0x33363b;
const YELLOW = 0xf2c21c;

/** What comes to a vehicle where it stands, but for the shot itself. */
const MEETS: ReadonlySet<SimEvent['type']> = new Set(['damage', 'transform', 'shield', 'blocked', 'dodged']);

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;

/** From where something is drawn that is somewhere else by now, measured from there, and the seconds since. */
interface Way { by: Vec3; since: number }

const ease = (k: number) => k * k * (3 - 2 * k);

/**
 * A flat ferry that goes along x, `long` by `wide`: open at both ends, a low rail on both sides, and its small cabin outside of the one, over
 * the water, so that nothing stands on the deck. The origin is in the middle of that.
 */
export function ferryModel(long: number, wide: number, deck: number): Model {
  const parts = new Parts();
  const [end, side] = [long / 2, wide / 2];
  parts.box(-end + 0.25, end - 0.25, -DRAUGHT, -0.25, -side + 0.125, side - 0.125, HULL);
  for (let n = 0; n < long; n++) parts.box(n - end, n - end + 1, -0.25, 0, -side, side, n % 2 ? deck : new THREE.Color(deck).multiplyScalar(0.92).getHex());
  for (const at of [-end, end - 0.25]) parts.box(at, at + 0.25, 0, 0.0625, -side + 0.25, side - 0.25, YELLOW, YELLOW, 'edge');
  parts.pair(-end, end, RAIL_HEIGHT - RAIL_THICK, RAIL_HEIGHT, side - RAIL_THICK, side, EDGE, 'rail');
  for (let n = 0; n <= long; n++) {
    const at = Math.min(end - RAIL_THICK, n - end);
    parts.pair(at, at + RAIL_THICK, 0, RAIL_HEIGHT - RAIL_THICK, side - RAIL_THICK, side, EDGE, 'rail');
  }
  parts.box(-0.875, 0.875, -0.5, 0, side, side + 1.125, HULL, DARK, 'cabin');
  parts.box(-0.75, 0.75, 0, 0.75, side, side + 1, CABIN, CABIN, 'cabin');
  parts.box(-0.75, 0.75, 0.75, 1.25, side, side + 1, GLASS, GLASS, 'cabin');
  parts.box(-0.875, 0.875, 1.25, 1.4375, side - 0.0625, side + 1.125, ROOF, ROOF, 'cabin');
  parts.box(-0.125, 0.125, 1.4375, 2, side + 0.375, side + 0.625, DARK, DARK, 'cabin');
  return { parts: parts.list };
}

export class FerryView {
  readonly root = new THREE.Group();
  private ferry: Ferry | null = null;
  private model: THREE.Group | null = null;
  private at: Spot = { x: 0, z: 0 };
  private sails: Way | null = null;
  private rolls: Record<Side, Way | null> = { player: null, computer: null };
  private aboard: Side | null = null;
  /** From where the rules have the ferry by now to where it has come by what has been shown: something else while it is to be seen sailing again. */
  private behind: Spot = { x: 0, z: 0 };

  /** `still`: motion is to be reduced, so everything is at its place at once. */
  constructor(private res: Res, private still: () => boolean = () => false) {
    this.root.name = 'ferry';
  }

  /** Frees the model; there is no ferry until the next match. */
  clear(): void {
    this.root.traverse((node) => {
      if (node instanceof THREE.Mesh && node.geometry !== this.res.box) this.res.release(node.geometry as THREE.BufferGeometry);
    });
    this.root.clear();
    this.sails = this.model = this.ferry = this.aboard = null;
    this.rolls = { player: null, computer: null };
    this.behind = { x: 0, z: 0 };
  }

  /** A new match, or one taken over; returns the terrain as the picture has it, from what that has of it without a ferry. */
  load(state: Pick<MatchState, 'ferry' | 'aboard' | 'turnNumber'>, terrain: Terrain): Terrain {
    this.clear();
    this.ferry = state.ferry ?? null;
    this.aboard = state.aboard?.side ?? null;
    const { ferry } = this;
    if (!ferry) return terrain;
    const [long, wide] = this.sizeOf(ferry);
    this.model = object(this.res, ferryModel(long, wide, COLORS[ferry.kind]));
    if (ferry.along === 'z') this.model.rotation.y = Math.PI / 2; // its cabin is on the side of the higher coordinates still
    this.root.add(this.model);
    this.at = spotAt(ferry, state.turnNumber);
    this.pose();
    const [height, kind] = [terrain.height.slice(), terrain.kind.slice()];
    ferry.lane.forEach((cell, i) => ([height[cell], kind[cell]] = [ferry.under[i], Block.Water]));
    return { ...terrain, height, kind };
  }

  /** This change as it is seen: with the water of the lane. */
  seen(change: Change): Change {
    const { ferry } = this;
    if (!ferry || !change.cells.some((cell) => ferry.lane.includes(cell))) return change;
    const seen = { ...change, height: [...change.height], kind: [...change.kind] };
    change.cells.forEach((cell, i) => {
      const n = ferry.lane.indexOf(cell);
      if (n >= 0) [seen.height[i], seen.kind[i]] = [ferry.under[n], Block.Water];
    });
    return seen;
  }

  /** `state`: of after all that has happened, which may be more than this. */
  handle(e: SimEvent, { turnNumber }: Pick<MatchState, 'turnNumber'>): void {
    const { ferry } = this;
    if (!ferry) return;
    if (e.type === 'boarded') {
      this.rolls[e.side] = { by: { x: e.from.x - e.to.x, y: e.from.y - e.to.y, z: e.from.z - e.to.z }, since: 0 };
    } else if (e.type === 'ferryMoved') {
      const from = this.shownAt();
      this.at = this.middleOf(e.to);
      this.sails = { by: { x: from.x - this.at.x, y: 0, z: from.z - this.at.z }, since: 0 };
      this.aboard = e.aboard ?? null;
      const now = spotAt(ferry, turnNumber);
      this.behind = { x: this.at.x - now.x, z: this.at.z - now.z };
      this.pose();
    }
  }

  /**
   * This is about to be seen. What strikes a vehicle, or breaks it up, did so where the rules have that by now, so its roll to the middle of
   * the deck is over by then, and so is the way that it goes with the ferry: a fire takes its points just after that has sailed. It is at that
   * place then, also when the ferry has sailed once more in the same step.
   */
  meet(e: SimEvent): void {
    const struck = e.type === 'impact' ? e.struck
      : e.type === 'beam' ? ((e.result === 'vehicle' || e.result === 'reflected') && otherSide(e.side))
        : MEETS.has(e.type) && 'side' in e && e.side;
    if (!struck) return;
    this.rolls[struck] = null;
    if (struck !== this.aboard || !this.sails) return;
    this.sails = null;
    this.pose();
  }

  /** The ferry, or who rolls to the middle of its deck, is not yet where the rules have it. */
  get moving(): boolean {
    return this.sails !== null || this.rolls.player !== null || this.rolls.computer !== null;
  }

  /** Ends all that is under way. */
  settle(): void {
    this.sails = null;
    this.rolls = { player: null, computer: null };
    this.pose();
  }

  update(dt: number): void {
    if (!this.moving) return;
    if (this.still()) return this.settle();
    if (this.sails && (this.sails.since += dt) >= FERRY_SECONDS) this.sails = null;
    for (const side of ['player', 'computer'] as const) {
      const roll = this.rolls[side];
      if (roll && (roll.since += dt) >= ROLL_SECONDS) this.rolls[side] = null;
    }
    this.pose();
  }

  /** A vehicle on its way with the ferry, or to the middle of the deck, where it is by now or, with another way of the ferry to be seen yet, was before that. */
  ride(v: VehicleState): VehicleState {
    const { sails, rolls, aboard, behind } = this;
    const roll = rolls[v.side];
    const isOn = aboard === v.side;
    const [on, to] = [isOn ? sails : null, roll];
    const isBehind = isOn && (behind.x !== 0 || behind.z !== 0);
    if (!on && !to && !isBehind) return v;
    const off = isBehind ? { ...behind, y: 0 } : { x: 0, y: 0, z: 0 };
    for (const [way, seconds] of [[on, FERRY_SECONDS], [to, ROLL_SECONDS]] as const) {
      if (!way) continue;
      const left = 1 - ease(Math.min(1, way.since / seconds));
      for (const axis of ['x', 'y', 'z'] as const) off[axis] += way.by[axis] * left;
    }
    return { ...v, x: v.x + off.x, y: v.y + off.y, z: v.z + off.z };
  }

  /** The height of the deck at a place, null where it is not over that by now. */
  topAt(x: number, z: number): number | null {
    const { ferry } = this;
    if (!ferry) return null;
    const [long, wide] = this.sizeOf(ferry);
    const at = this.shownAt();
    const [half, side] = ferry.along === 'x' ? [long / 2, wide / 2] : [wide / 2, long / 2];
    return Math.abs(x - at.x) < half && Math.abs(z - at.z) < side ? ferry.height : null;
  }

  /** Along the way that it goes, and across that. */
  private sizeOf(ferry: Ferry): [long: number, wide: number] {
    const deck = deckAt(ferry, 1);
    const [first, last] = [middleOf(deck[0]), middleOf(deck[deck.length - 1])];
    const [w, d] = [last.x - first.x + 1, last.z - first.z + 1];
    return ferry.along === 'x' ? [w, d] : [d, w];
  }

  private middleOf(cells: readonly number[]): Spot {
    const [first, last] = [middleOf(cells[0]), middleOf(cells[cells.length - 1])];
    return { x: (first.x + last.x) / 2, z: (first.z + last.z) / 2 };
  }

  private shownAt(): Spot {
    const { at, sails } = this;
    if (!sails) return at;
    const left = 1 - ease(Math.min(1, sails.since / FERRY_SECONDS));
    return { x: at.x + sails.by.x * left, z: at.z + sails.by.z * left };
  }

  private pose(): void {
    const { ferry, model } = this;
    if (!ferry || !model) return;
    const { x, z } = this.shownAt();
    model.position.set(x, ferry.height, z);
  }
}
