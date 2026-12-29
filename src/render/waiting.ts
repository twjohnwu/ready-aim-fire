// What the rules have told and the picture has yet to show: one list for all scenes, the only place that says which
// event waits for what. The rule is in README.md, under "What waits". The game holds the same events, by waits(), and
// everything that is drawn or put on the HUD of a vehicle or the ground goes by pictured().
import type { MatchState, Side, SimEvent, Terrain, VehicleState } from '../contract';
import { BURN_TURNS } from '../sim/damage';
import { VEHICLES } from '../sim/data';
import { cellAt } from '../sim/terrain';
import { START_ENERGY } from '../sim/vehicle';
import type { ResultCue } from './scene';

interface Waiter {
  event: SimEvent;
  /** What has to be reached first; null once it has been. */
  cue: ResultCue | null;
  /** The change of a runner whose bike has yet to come out, and whether it has begun to. */
  parts: boolean;
  begun: boolean;
  /** It has been drawn, as the scene itself: only the game waits to tell of it. */
  drawn: boolean;
}

/** An event to be shown now, or the change of a runner whose sequence begins now. */
export interface Due { event: SimEvent; begins: boolean }

/** The match as it was last seen, and what the events shown since then have made of it. */
type Seen = Pick<MatchState, Side | 'turn' | 'phase' | 'quietTurns' | 'burning'>;

const SIDES: readonly Side[] = ['player', 'computer'];

/** Whose event it is, for the order in which a side's are shown; null for one of the match or the ground, whoever did it. */
const sideOf = (e: SimEvent): Side | null => ('side' in e && e.type !== 'fired' && e.type !== 'sceneryBroken' ? e.side : null);

/** What this event, one of its own, makes of a vehicle that is `v`, as far as it is seen. */
function changeOf(e: SimEvent, v: VehicleState): Partial<VehicleState> {
  switch (e.type) {
    case 'damage':
      // A runner is never seen with nothing left, unless it has drowned: it is the bike that comes next.
      return e.hpAfter > 0 || v.id !== 'runner' || e.cause === 'drowned' ? { hp: e.hpAfter } : {};
    case 'burn':
      return { burnStacks: e.stacks, burnTurnsLeft: e.stacks > 0 ? BURN_TURNS : 0 };
    case 'wheelHit':
      return { wheelsHit: v.wheelsHit.map((hit, i) => hit || i === e.wheel) };
    case 'breakdown':
      return { brokenDown: true };
    case 'paralysed':
      return { paralysis: 'paralysed' };
    case 'turnSkipped':
      return { paralysis: 'immune', brokenDown: false, pushed: false };
    case 'shieldDown':
      return { shieldTurns: e.turns };
    case 'shieldReady':
      return { shieldTurns: 0 };
    case 'fuelTaken':
      return { energy: Math.min(START_ENERGY, v.energy + e.energy) };
    case 'pushed':
      return { x: e.to.x, y: e.to.y, z: e.to.z, pushed: true };
    case 'droppedOff':
      return { x: e.to.x, y: e.to.y, z: e.to.z, deck: undefined };
    case 'ashore':
    case 'slid':
    case 'boarded':
      return { x: e.to.x, y: e.to.y, z: e.to.z };
    case 'transform': {
      const { maxHp, wheels } = VEHICLES[e.to];
      return { id: e.to, hp: maxHp, maxHp, burnStacks: 0, burnTurnsLeft: 0, wheelsHit: new Array<boolean>(wheels).fill(false) };
    }
    default:
      return {};
  }
}

const copyOf = (v: VehicleState): VehicleState => ({ ...v, wheelsHit: [...v.wheelsHit] });

export class Waiting {
  private list: Waiter[] = [];
  private due: Due[] = [];
  private seen: Seen | null = null;

  clear(): void {
    this.list = [];
    this.due = [];
    this.seen = null;
  }

  /** Whether anything has yet to be shown or told. */
  get any(): boolean {
    return this.list.length > 0;
  }

  /** Whether something that is no vehicle's own, or a fuel tank that one takes, has yet to be shown. */
  get ground(): boolean {
    return this.list.some(({ event, drawn }) => !drawn && (sideOf(event) === null || event.type === 'fuelTaken'));
  }

  /** Whether something of this side has yet to be shown. */
  holds(side: Side): boolean {
    return this.list.some(({ event, drawn }) => !drawn && sideOf(event) === side);
  }

  /** Whether the game has yet to tell of this event. */
  waits(event: SimEvent): boolean {
    return this.list.some((one) => one.event === event);
  }

  /** The next event has happened, and is seen at this cue; `parts`: a runner comes apart by it. */
  take(event: SimEvent, cue: ResultCue | null, parts: boolean): void {
    this.list.push({ event, cue, parts, begun: false, drawn: false });
    this.settle();
  }

  /** This event has been drawn as a scene, and is told of at its cue. */
  tell(event: SimEvent, cue: ResultCue): void {
    if (!this.waits(event)) this.list.push({ event, cue, parts: false, begun: false, drawn: true });
  }

  /** A scene has reached this cue; 'split': the bikes of these `sides` are out. */
  open(cue: ResultCue, sides: readonly Side[] = []): void {
    for (const one of this.list) {
      const side = sideOf(one.event);
      if (cue === 'split') one.parts &&= !(one.begun && side !== null && sides.includes(side));
      else if (one.cue === cue) one.cue = null;
    }
    this.settle();
  }

  /** The scenes were cut off: everything is shown now, without another one. */
  cut(): void {
    for (const one of this.list) Object.assign(one, { cue: null, parts: false });
    this.settle();
  }

  /** What is to be shown now, one after another. */
  next(): Due | undefined {
    return this.due.shift();
  }

  /** The rule: moves on what no longer waits. */
  private settle(): void {
    const ends = this.list.some(({ event, cue }) => event.type === 'over' && cue === null);
    const behind = new Set<Side>(); // the sides of which something earlier waits
    this.list = this.list.filter((one) => {
      const { event, drawn } = one;
      const side = sideOf(event);
      let free = ends || (one.cue === null && (drawn || side === null || !behind.has(side)));
      if (free && !ends && one.parts) {
        if (!one.begun) this.due.push({ event, begins: true });
        one.begun = true;
        free = false;
      }
      if (free && !drawn) this.due.push({ event, begins: false });
      if (!free && !drawn && side !== null) behind.add(side);
      return !free;
    });
  }

  // ---------- what is seen meanwhile ----------

  /** The match was drawn as it is; not while something waits. */
  saw({ player, computer, turn, phase, quietTurns, burning }: MatchState): void {
    if (this.any) return;
    this.seen = { player: copyOf(player), computer: copyOf(computer), turn, phase, quietTurns, burning: [...burning] };
  }

  /** This event has just been shown; `shown` is the terrain as it now is in the picture. */
  show(e: SimEvent, shown: Terrain): void {
    const { seen } = this;
    if (!seen) return;
    if (e.type === 'phase') Object.assign(seen, { turn: e.turn, phase: e.phase });
    else if (e.type === 'over') seen.phase = 'over';
    else if (e.type === 'groundOut' || e.type === 'groundLit') {
      const others = seen.burning.filter(({ cell }) => !e.cells.includes(cell));
      const lit = e.type === 'groundLit' ? e.cells.map((cell) => ({ cell, until: e.until })) : [];
      seen.burning = [...others, ...lit].sort((a, b) => a.cell - b.cell);
    } else if (e.type === 'terrainChanged') {
      for (const side of SIDES) if (seen[side].deck === undefined) seen[side].y = shown.height[cellAt(seen[side].x, seen[side].z)]; // on a deck it stays up
    } else {
      const side = sideOf(e);
      if (side) Object.assign(seen[side], changeOf(e, seen[side]));
    }
  }

  /** The match as it may be seen now: that of the rules, without what has yet to be shown. */
  pictured(state: MatchState, shown: Terrain): MatchState {
    const { seen } = this;
    const unseen = this.list.flatMap(({ event, drawn }) => (drawn ? [] : [event]));
    if (unseen.length === 0 || !seen) return state;
    const { turn, phase, quietTurns, burning } = seen;
    return {
      ...state, terrain: shown, turn, phase, quietTurns, burning,
      player: this.asSeen(state.player, seen.player, unseen), computer: this.asSeen(state.computer, seen.computer, unseen),
    };
  }

  /** `v` with all that the `unseen` events change on it as it `was`. */
  private asSeen(v: VehicleState, was: VehicleState, unseen: readonly SimEvent[]): VehicleState {
    let later = was;
    const kept: Partial<VehicleState> = {};
    for (const e of unseen) {
      if (sideOf(e) !== v.side) continue;
      const change = changeOf(e, later);
      later = { ...later, ...change };
      for (const name of Object.keys(change) as (keyof VehicleState)[]) Object.assign(kept, { [name]: was[name] });
    }
    const { x, z } = { ...v, ...kept };
    if (unseen.some((e) => e.type === 'terrainChanged' && e.cells.includes(cellAt(x, z)))) kept.y = was.y;
    return { ...v, ...kept };
  }
}
