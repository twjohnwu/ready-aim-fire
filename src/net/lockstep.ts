// One match reckoned on two devices at once: they exchange only what the players do, and each moves
// the rules on by the same fixed ticks. A tick waits until the inputs of both sides for it are there.
import {
  PITCH_MAX, PITCH_MIN, type AimPreview, type DriveInput, type MatchState, type ShellId, type Side, type Sim, type SimEvent,
} from '../contract';
import { createDuel, type Duel, type Snapshot } from '../sim';
import { otherSide } from '../sim/damage';
import { Perspective } from './perspective';
import type { Role } from './link';
import type { Act, MatchSetup, Pick, SyncMessage, TickInput } from './protocol';

export const TICK_RATE = 60; // per second
const TICK = 1 / TICK_RATE;
/** Ticks between an input and its effect: 0.1 s, in which it reaches the other device unnoticed. */
export const INPUT_DELAY = 6;
/** The devices compare their matches this often. */
export const HASH_EVERY = TICK_RATE;
/** Inputs and hashes are kept this long, to repair a match from a little earlier. */
const KEEP = 10 * TICK_RATE;
/** Seconds of the match that a slow frame may leave to the next one. */
const MAX_OWED = 0.1;

const NOTHING: TickInput = {};

interface Theirs { h: number; e: number; end: boolean }

/** Seen from this device: 'player' is the local human. It offers what the game needs of a Sim. */
export class Lockstep implements Sim {
  readonly local: Side;
  /** Times the two matches were found to differ, and times this one was replaced by the host's. */
  mismatches = 0;
  repairs = 0;
  /** The match is decided, and the other device has come to the same end. */
  settled = false;
  /** Called with every tick's number and hash; for tests. */
  onTick: ((tick: number, hash: number) => void) | null = null;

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
  /** Tick and epoch of the last hash sent, so that no answer is answered. */
  private told = '';
  private readonly ours = new Map<number, number>();
  private readonly theirs = new Map<number, Theirs>();

  constructor(
    private readonly role: Role,
    private readonly number: number,
    private readonly setup: MatchSetup,
    private readonly send: (message: SyncMessage) => void,
    /** The match on this device was replaced by the host's. */
    private readonly onRepair: () => void = () => {},
  ) {
    const { player, computer, seed, map } = setup;
    this.duel = createDuel({
      seed, map, playerVehicle: player.vehicle, playerShell: player.shell,
      computerVehicle: computer.vehicle, pvp: { computerShell: computer.shell },
    });
    this.local = role === 'host' ? setup.host : otherSide(setup.host);
    this.view = new Perspective(this.duel.state, this.local);
    this.sent = setup.delay;
    this.record();
  }

  get state(): MatchState {
    return this.view.state;
  }

  /** What the local human started the match with. */
  get pick(): Pick {
    return this.setup[this.local];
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
    return events.map((e) => this.view.event(e));
  }

  endMove(): boolean {
    return this.act(this.mine('move'), 'endMove');
  }

  setAim(yaw: number, pitch: number): void {
    if (!this.mine('move', 'aim') || this.firedAt >= 0 || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    this.aim = { yaw, pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)) };
    const last = this.acts.at(-1);
    if (typeof last === 'object' && 'aim' in last) this.acts.pop(); // only the latest one counts
    this.acts.push({ aim: [this.aim.yaw, this.aim.pitch] });
    this.refresh();
  }

  changeShell(id: ShellId): boolean {
    const { playerShell, shellChangesLeft } = this.state;
    return this.act(this.mine('move', 'aim') && shellChangesLeft > 0 && id !== playerShell, { shell: id });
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

  /** Takes a message of this match from the other device. */
  receive(message: SyncMessage): void {
    if (message.t === 'in') {
      if (message.n > this.tick + KEEP) return; // never sent so early
      const theirs = this.inputs[otherSide(this.local)];
      message.i.forEach((input, i) => theirs.set(message.n + i, input));
    } else if (message.t === 'hash') {
      const { n, h, e, end = false } = message;
      this.theirs.set(n, { h, e, end });
      // The other one is done and waits to hear whether this one ended alike.
      if (end && this.told !== `${n}/${this.epoch}`) this.sendHash(n);
      this.compare(n);
    } else if (this.role === 'guest') this.adopt(message.n, message.e, message.s);
  }

  private get cooling(): boolean {
    return this.state.playerShell === 'beam' && this.state.beamCooldown.player > 0;
  }

  private mine(...phases: MatchState['phase'][]): boolean {
    return this.state.turn === 'player' && phases.includes(this.state.phase);
  }

  private act(allowed: boolean, act: Act): boolean {
    if (allowed) this.acts.push(act);
    return allowed;
  }

  /** The inputs of the first ticks, which nobody could send in time, are empty. */
  private inputOf(side: Side, tick: number): TickInput | undefined {
    return tick < this.setup.delay ? NOTHING : this.inputs[side].get(tick);
  }

  /** Gives each tick up to the input delay ahead its local input. */
  private sample({ x, z }: DriveInput, batch: TickInput[]): void {
    for (; this.sent <= this.tick + this.setup.delay && !this.over; this.sent++) {
      const input: TickInput = {};
      if (x !== 0 || z !== 0) input.drive = [x + 0, z + 0]; // JSON knows no -0
      if (this.acts.length > 0) input.acts = this.acts.splice(0);
      if (this.firedAt === Infinity) this.firedAt = this.sent;
      this.inputs[this.local].set(this.sent, input);
      batch.push(input);
    }
  }

  /** Reckons one tick: first the time, then the acts of its end, so that a shot has yet to move. */
  private advance(): SimEvent[] {
    const { duel, tick } = this;
    const input = (side: Side) => this.inputOf(side, tick) ?? NOTHING;
    const drive = (side: Side): DriveInput => {
      const [x, z] = input(side).drive ?? [0, 0];
      return { x, z };
    };
    const events = duel.step(TICK, { player: drive('player'), computer: drive('computer') });
    for (const side of ['player', 'computer'] as const) {
      for (const act of input(side).acts ?? []) this.perform(side, act);
    }
    events.push(...duel.step(0, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } }));
    this.tick++;
    if (tick === this.firedAt) this.firedAt = -1; // flying now, or refused
    for (const map of [this.inputs.player, this.inputs.computer, this.ours, this.theirs]) map.delete(this.tick - KEEP);
    this.record();
    return events;
  }

  private perform(side: Side, act: Act): void {
    const { duel } = this;
    if (act === 'endMove') duel.endMove(side);
    else if (act === 'fire') duel.fire(side);
    else if (act === 'pass') duel.passTurn(side);
    else if ('aim' in act) duel.setAim(side, ...act.aim);
    else duel.changeShell(side, act.shell);
  }

  /** Notes the hash of the match before the next tick, and compares it when it is time to. */
  private record(): void {
    const { tick } = this;
    const hash = this.duel.hash();
    this.ours.set(tick, hash);
    this.onTick?.(tick, hash);
    if (this.over || (tick > 0 && tick % HASH_EVERY === 0) || this.theirs.get(tick)?.end) this.sendHash(tick);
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
    if (ours === undefined || !theirs || theirs.e !== this.epoch) return;
    if (theirs.h === ours) {
      if (this.over && n === this.tick) this.settled = true;
      return;
    }
    this.theirs.delete(n);
    this.mismatches++;
    if (this.role === 'host') this.repair();
  }

  /** Sends the host's match, and goes on from the very same data. */
  private repair(): void {
    const s = JSON.parse(JSON.stringify(this.duel.save())) as Snapshot;
    this.epoch++;
    this.send({ t: 'snap', m: this.number, n: this.tick, e: this.epoch, s });
    this.duel.load(s);
    this.refresh();
  }

  /** Takes over the host's match, and catches up to where this one was. */
  private adopt(n: number, epoch: number, s: Snapshot): void {
    const until = this.tick;
    this.duel.load(s);
    this.tick = n;
    this.epoch = epoch;
    this.settled = false;
    this.repairs++;
    for (const tick of [...this.ours.keys()]) if (tick >= n) this.ours.delete(tick);
    this.record();
    while (this.tick < until && !this.over && !this.starved && this.inputOf(this.local, this.tick)) this.advance();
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
