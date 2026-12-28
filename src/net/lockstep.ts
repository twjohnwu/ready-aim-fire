// One match reckoned on two devices at once: they exchange only what the players do, and each moves
// the rules on by the same fixed ticks. A tick waits until the inputs of both sides for it are there.
import type { AimPreview, DriveInput, MatchState, ShellId, Side, Sim, SimEvent } from '../contract';
import { createDuel, type Duel, type Snapshot } from '../sim';
import { otherSide } from '../sim/damage';
import { Perspective } from './perspective';
import type { Role } from './link';
import {
  boundAim, duelOf, isCopyOf, type Act, type MatchSetup, type SyncMessage, type TickInput,
} from './protocol';

export const TICK_RATE = 60; // per second
const TICK = 1 / TICK_RATE;
/** Ticks between an input and its effect: 0.1 s, in which it reaches the other device unnoticed. */
export const INPUT_DELAY = 6;
/** The devices compare their matches this often. */
export const HASH_EVERY = TICK_RATE;
/** Inputs and hashes are kept this long, to repair a match from a little earlier: no repair goes back farther. */
export const KEEP = 10 * TICK_RATE;
/**
 * Inputs and hashes are taken for ticks this far behind and ahead of the next one. Each device waits
 * for the other's inputs, so the two are never more than about twice the input delay apart.
 */
const RECEIVE_BEHIND = TICK_RATE;
const RECEIVE_AHEAD = TICK_RATE;
/** A repair starts at most this many ticks before or after the guest's next one, for the same reason. */
export const REPAIR_WINDOW = TICK_RATE;
/** Seconds the host lets pass between two copies of its match, and how many it sends before it gives the match up. */
export const REPAIR_PAUSE = 1;
export const REPAIRS_MAX = 10;
/** Local inputs made in one go: enough for the largest step of a repair and the input delay after it. */
const SAMPLE_MAX = 2 * TICK_RATE;
/** Seconds of the match that a slow frame may leave to the next one. */
const MAX_OWED = 0.1;

const NOTHING: TickInput = {};
const STILL: Record<Side, DriveInput> = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };

interface Theirs { h: number; e: number; end: boolean }

/** The match before a tick that the two had alike. */
interface Agreed { tick: number; match: Snapshot }

function perform(duel: Duel, side: Side, act: Act): void {
  if (act === 'endMove') duel.endMove(side);
  else if (act === 'fire') duel.fire(side);
  else if (act === 'pass') duel.passTurn(side);
  else if ('aim' in act) duel.setAim(side, ...act.aim);
  else duel.changeShell(side, act.shell);
}

/** Seen from this device: 'player' is the local human. It offers what the game needs of a Sim. */
export class Lockstep implements Sim {
  readonly local: Side;
  /** Times the two matches were found to differ, and times this one was replaced by the host's. */
  mismatches = 0;
  repairs = 0;
  /** The match is decided, and the other device has come to the same end. */
  settled = false;
  /** The two came to differ more often than can be repaired: the match has no result. */
  broken = false;
  /** Told the events of every tick, as this side sees them; a repair tells those since the last match alike again. */
  onEvents: ((tick: number, events: SimEvent[]) => void) | null = null;
  /** What was told of this tick and all after it is void: it is told anew, from the last match that both had alike. */
  onRewind: ((tick: number) => void) | null = null;

  private readonly duel: Duel;
  private readonly view: Perspective;
  /** The next tick to reckon, and the next one whose local input is still to be sent. */
  private tick = 0;
  private sent: number;
  private owed = 0;
  private readonly inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
  /** Acts since the last tick that was sent. */
  private acts: Act[] = [];
  /** Where the local human aims, ahead of the rules by the input delay. */
  private aim: { yaw: number; pitch: number } | null = null;
  /** The shot is on its way to the rules: the aim stays until this tick, Infinity while it is not sent. */
  private firedAt = -1;
  private epoch = 0;
  /** The two were found to differ, and the host's copy is still to be sent, or on the guest to come. */
  private repairDue = false;
  /** Host only: seconds since the last copy was sent. */
  private sinceRepair = Infinity;
  /** Tick and epoch of the last hash sent, so that no answer is answered. */
  private told = '';
  private readonly ours = new Map<number, number>();
  private readonly theirs = new Map<number, Theirs>();
  /** Guest only: its match before the ticks whose hash was sent, and before the last of them that the host had alike. */
  private readonly copies = new Map<number, Snapshot>();
  private agreed: Agreed;

  constructor(
    private readonly role: Role,
    private readonly number: number,
    private readonly setup: MatchSetup,
    private readonly send: (message: SyncMessage) => void,
    /** The match on this device was replaced by the host's. */
    private readonly onRepair: () => void = () => {},
  ) {
    this.duel = createDuel(duelOf(setup));
    this.local = role === 'host' ? setup.host : otherSide(setup.host);
    this.view = new Perspective(this.duel.state, this.local);
    this.sent = setup.delay;
    this.agreed = { tick: 0, match: structuredClone(this.duel.save()) }; // both begin alike
    this.record();
  }

  get state(): MatchState {
    return this.view.state;
  }

  /** The rules' own match, for tests and diagnostics. */
  get rules(): Duel {
    return this.duel;
  }

  /** Ticks reckoned so far. */
  get ticks(): number {
    return this.tick;
  }

  /** The next tick cannot be reckoned, or the end not be confirmed, before the other device is heard. */
  get starved(): boolean {
    return this.over ? !this.settled : !this.inputOf(otherSide(this.local), this.tick);
  }

  private get over(): boolean {
    return this.duel.state.phase === 'over';
  }

  /** Moves the match on by up to `dt` seconds. It stops at a shot, which has to be shown before it flies. */
  step(dt: number, drive: DriveInput): SimEvent[] {
    const events: SimEvent[] = [];
    this.owed = Math.min(this.owed + dt, MAX_OWED);
    this.sinceRepair += dt;
    if (this.repairDue && this.role === 'host') this.repair();
    // An end that no tick came to is wrong; the other device has to hear of it all the same.
    if (this.over && !this.told.startsWith(`${this.tick}/`)) this.record();
    const batch: TickInput[] = [];
    const from = this.sent;
    this.sample(drive, batch);
    while (this.owed > TICK - 1e-9 && !this.over && !this.starved) {
      this.owed -= TICK;
      const now = this.advance();
      events.push(...now);
      this.sample(drive, batch);
      if (now.some((e) => e.type === 'fired')) {
        this.owed = 0;
        break;
      }
    }
    if (this.starved) this.owed = Math.min(this.owed, TICK); // no rush once the other one is back
    if (batch.length > 0) this.send({ t: 'in', m: this.number, n: from, i: batch });
    this.refresh();
    return events;
  }

  endMove(): boolean {
    return this.act(this.mine('move'), 'endMove');
  }

  setAim(yaw: number, pitch: number): void {
    if (!this.mine('move', 'aim') || this.firedAt >= 0 || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    const aim = boundAim(yaw, pitch); // as the other device will read it
    this.aim = { yaw: aim[0], pitch: aim[1] };
    const last = this.acts.at(-1);
    if (typeof last === 'object' && 'aim' in last) this.acts.pop(); // only the latest one counts
    this.acts.push({ aim });
    this.refresh();
  }

  changeShell(id: ShellId): boolean {
    const { playerShell, shellChangesLeft } = this.state;
    const unsent = this.acts.filter((act) => typeof act === 'object' && 'shell' in act).length;
    return this.act(this.mine('move', 'aim') && shellChangesLeft > unsent && id !== playerShell, { shell: id });
  }

  fire(): boolean {
    // Until the rules have it, the end of the move may still be on its way too.
    if (!this.act(this.mine('move', 'aim') && this.firedAt < 0 && !this.cooling, 'fire')) return false;
    this.firedAt = Infinity;
    return true;
  }

  passTurn(): boolean {
    return this.act(this.mine('aim') && this.cooling, 'pass');
  }

  preview(): AimPreview {
    const me = this.duel.state[this.local];
    const { yaw, pitch } = me;
    try {
      Object.assign(me, this.aim);
      return this.duel.preview(this.local);
    } finally {
      Object.assign(me, { yaw, pitch });
    }
  }

  /**
   * Takes a message of this match from the other device. False when the match cannot go on after it:
   * it is a repair that nothing here asked for or that does not fit, or it asks for one too many.
   */
  receive(message: SyncMessage): boolean {
    if (message.t === 'in') {
      const theirs = this.inputs[otherSide(this.local)];
      message.i.forEach((input, i) => {
        const tick = message.n + i;
        if (this.isNear(tick) && !theirs.has(tick)) theirs.set(tick, input); // what was sent once stands
      });
    } else if (message.t === 'hash') {
      const { n, h, e, end = false } = message;
      if (!this.isNear(n)) return true;
      this.theirs.set(n, { h, e, end });
      // The other one is done and waits to hear whether this one ended alike.
      if (end && this.told !== `${n}/${this.epoch}`) this.sendHash(n);
      this.compare(n);
    } else if (this.role === 'guest') {
      const { n, e, s } = message;
      if (!this.isCopyDue(n, e)) return false;
      const since = this.check(n, s);
      if (!since) return false;
      this.adopt(n, e, s, since);
    }
    return !this.broken;
  }

  /**
   * Whether this device waits for a copy of the host's match, and for one of this tick and epoch: never on the host. This can be asked before
   * anything of the copy itself is looked at, which takes long.
   */
  isCopyDue(n: number, e: number): boolean {
    return this.role === 'guest' && this.repairDue && e > this.epoch && e <= REPAIRS_MAX && Math.abs(n - this.tick) <= REPAIR_WINDOW
      && n >= this.agreed.tick; // the host had come so far by then
  }

  /**
   * Both looks at the host's match before tick `n`: see reckonTo(); null when it is refused. So is one on which a check itself
   * fails: the session has to end by it.
   */
  private check(n: number, s: Snapshot): SimEvent[][] | null {
    try {
      return isCopyOf(s, this.setup, this.duel.state.map, undefined, this.agreed.match) ? this.reckonTo(n, s) : null;
    } catch {
      return null;
    }
  }

  private isNear(tick: number): boolean {
    return tick >= this.tick - RECEIVE_BEHIND && tick <= this.tick + RECEIVE_AHEAD;
  }

  private get cooling(): boolean {
    return this.state.playerShell === 'beam' && this.state.beamCooldown.player > 0;
  }

  private mine(...phases: MatchState['phase'][]): boolean {
    return this.state.turn === 'player' && phases.includes(this.state.phase);
  }

  /** While the match stands still nothing is sent: the same word again adds nothing to the one that waits. */
  private act(allowed: boolean, act: Act): boolean {
    if (allowed && !(typeof act === 'string' && this.acts.includes(act))) this.acts.push(act);
    return allowed;
  }

  /** The inputs of the first ticks, which nobody could send in time, are empty. */
  private inputOf(side: Side, tick: number): TickInput | undefined {
    return tick < this.setup.delay ? NOTHING : this.inputs[side].get(tick);
  }

  /** Gives each tick up to the input delay ahead its local input. */
  private sample({ x, z }: DriveInput, batch: TickInput[]): void {
    for (let i = 0; i < SAMPLE_MAX && this.sent <= this.tick + this.setup.delay && !this.over; i++, this.sent++) {
      const input: TickInput = {};
      if (x !== 0 || z !== 0) input.drive = [x + 0, z + 0]; // JSON knows no -0
      if (this.acts.length > 0) input.acts = this.acts.splice(0);
      if (this.firedAt === Infinity) this.firedAt = this.sent;
      this.inputs[this.local].set(this.sent, input);
      batch.push(input);
    }
  }

  /** Reckons one tick of a match: first the time, then the acts of its end, so that a shot has yet to move. */
  private reckon(duel: Duel, tick: number): SimEvent[] {
    const input = (side: Side) => this.inputOf(side, tick) ?? NOTHING;
    const drive = (side: Side): DriveInput => {
      const [x, z] = input(side).drive ?? [0, 0];
      return { x, z };
    };
    const events = duel.step(TICK, { player: drive('player'), computer: drive('computer') });
    for (const side of ['player', 'computer'] as const) {
      for (const act of input(side).acts ?? []) perform(duel, side, act);
    }
    events.push(...duel.step(0, STILL));
    return events;
  }

  private advance(): SimEvent[] {
    const { tick } = this;
    const events = this.reckon(this.duel, tick);
    const seen = events.map((e) => this.view.event(e));
    this.onEvents?.(tick, seen);
    this.tick++;
    if (tick === this.firedAt) this.firedAt = -1; // flying now, or refused
    for (const map of this.kept) map.delete(this.tick - KEEP);
    this.record();
    return seen;
  }

  private get kept(): Map<number, unknown>[] {
    return [this.inputs.player, this.inputs.computer, this.ours, this.theirs, this.copies];
  }

  /**
   * What happened in each tick since the last match that both had alike, when the match before tick `n` is this one, to the
   * last digit; null when it is not. The rules leave no choice: it follows from the last one alike and from what the two
   * players have done since, which this device has. An honest host had it all by then, and sends its own inputs before it
   * reckons with them, so none can be missing.
   */
  private reckonTo(n: number, s: Snapshot): SimEvent[][] | null {
    const { tick: from, match } = this.agreed;
    const duel = createDuel(duelOf(this.setup));
    const opening = duel.step(0, STILL); // what a match tells of its beginning comes with the first tick
    duel.load(structuredClone(match));
    const since: SimEvent[][] = [];
    for (let tick = from; tick < n; tick++) {
      if (duel.state.phase === 'over' || !this.inputOf('player', tick) || !this.inputOf('computer', tick)) return null;
      since.push(this.reckon(duel, tick));
    }
    if (from === 0) since[0]?.unshift(...opening);
    return JSON.stringify(duel.save()) === JSON.stringify(s) ? since : null;
  }

  /** Notes the hash of the match before the next tick, and compares it when it is time to. */
  private record(): void {
    const { tick } = this;
    const hash = this.duel.hash();
    this.ours.set(tick, hash);
    if (this.over || (tick > 0 && tick % HASH_EVERY === 0) || this.theirs.get(tick)?.end) {
      if (this.role === 'guest') this.copies.set(tick, structuredClone(this.duel.save()));
      this.sendHash(tick);
    }
    this.compare(tick);
  }

  private sendHash(n: number): void {
    const h = this.ours.get(n);
    if (h === undefined) return;
    const end = this.over && n === this.tick;
    this.told = `${n}/${this.epoch}`;
    this.send({ t: 'hash', m: this.number, n, h, e: this.epoch, ...(end && { end }) });
  }

  private compare(n: number): void {
    const ours = this.ours.get(n);
    const theirs = this.theirs.get(n);
    // Both have confirmed the end: nothing that is said later changes it.
    if (this.settled || ours === undefined || !theirs || theirs.e !== this.epoch) return;
    if (theirs.h === ours) {
      const match = this.copies.get(n);
      if (match && n >= this.agreed.tick) this.agreed = { tick: n, match };
      if (this.over && n === this.tick && !this.repairDue) this.settled = true;
      return;
    }
    this.theirs.delete(n);
    this.mismatches++;
    this.repairDue = true;
    if (this.role === 'host') this.repair();
  }

  /** Sends the host's match, and goes on from the very same data; not before the last time is long enough ago. */
  private repair(): void {
    if (this.epoch >= REPAIRS_MAX) this.broken = true;
    if (this.broken || this.sinceRepair < REPAIR_PAUSE) return;
    this.repairDue = false;
    this.sinceRepair = 0;
    const s = JSON.parse(JSON.stringify(this.duel.save())) as Snapshot;
    this.epoch++;
    this.send({ t: 'snap', m: this.number, n: this.tick, e: this.epoch, s });
    this.duel.load(s);
    this.refresh();
  }

  /**
   * Takes over the host's match, and catches up to where this one was. `since`: what happened in each tick from the last match
   * alike to the host's; this one may have gone wrong, and told so, in any of them.
   */
  private adopt(n: number, epoch: number, s: Snapshot, since: SimEvent[][]): void {
    const until = this.tick;
    const from = this.agreed.tick;
    this.agreed = { tick: n, match: structuredClone(s) };
    this.duel.load(s);
    this.onRewind?.(from);
    since.forEach((events, i) => this.onEvents?.(from + i, events.map((e) => this.view.event(e))));
    this.tick = n;
    this.epoch = epoch;
    this.repairDue = false;
    this.settled = false;
    this.repairs++;
    for (const map of [this.ours, this.copies]) for (const tick of [...map.keys()]) if (tick >= n) map.delete(tick);
    // A step ahead passes over ticks whose old entries advance() would have dropped.
    for (const map of this.kept) for (const tick of [...map.keys()]) if (tick <= n - KEEP) map.delete(tick);
    this.record();
    for (let i = 0; i < REPAIR_WINDOW && this.tick < until; i++) {
      if (this.over || this.starved || !this.inputOf(this.local, this.tick)) break;
      this.advance();
    }
    if (this.firedAt < this.tick) this.firedAt = -1;
    this.refresh();
    this.onRepair();
  }

  private refresh(): void {
    this.view.refresh();
    if (!this.mine('move', 'aim')) {
      this.aim = null;
      if (this.over) this.acts.length = 0;
    }
    if (this.aim && this.state.phase === 'aim') Object.assign(this.state.player, this.aim);
  }
}
