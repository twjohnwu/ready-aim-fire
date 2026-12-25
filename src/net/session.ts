// Everything two players do over one open link: they greet, pick, play match after match and part.
// It knows no screens; the game shows what the hooks report and calls frame() while it runs.
import type { MapId, Side } from '../contract';
import { otherSide } from '../sim/damage';
import type { Link, Role } from './link';
import { INPUT_DELAY, Lockstep } from './lockstep';
import {
  PROTOCOL, readMessage, type EndWord, type MatchSetup, type Message, type Pick, type SyncMessage,
} from './protocol';
import { rulesKey } from './signal';

/** Seconds without a tick from the other device until the player is told, and until it counts as lost. */
export const WAIT_NOTICE = 2;
export const WAIT_LIMIT = 20;
/** The same limit for a device that has said it is away, from then on: its player may well come back. */
export const AWAY_LIMIT = 120;
/** Seconds without any progress of the match until it is given up, however often the other page comes and goes. */
export const STALL_LIMIT = AWAY_LIMIT + WAIT_LIMIT;
/** Seconds between two matches without a word until the other device counts as lost. */
export const LOBBY_LIMIT = WAIT_LIMIT;
/** Between two matches each device says this often that it is there: its player may take long to pick. */
export const LOBBY_BEAT = 5;
/** Seconds the host may take to start the match once both are ready. */
export const START_LIMIT = WAIT_LIMIT;
/** A single frame counts for at most this long: the page may have been frozen. */
const MAX_FRAME = 1; // s
/**
 * What is kept for a match this device has yet to start. The host can go ahead by no more ticks than the
 * input delay: that is one short message for each, and a word or two about its player.
 */
export const EARLY_MAX = 32; // messages
export const EARLY_SIZE = 4096; // characters of all of them; less than a single copy of a match

/** left: the other one chose to go. lost: the link broke or went silent. version: different builds. */
export type EndReason = EndWord;

export interface Peer {
  /** Has picked and waits for the next match. */
  ready: boolean;
  /** The other player cannot play for now: the page is hidden, paused or without a picture. */
  away: boolean;
}

export interface SessionHooks {
  /** Both run the same build: the players may pick. */
  onOpen(): void;
  /** Both are ready: play this one. */
  onMatch(match: Lockstep): void;
  onPeer(peer: Peer): void;
  /** The running match was replaced by the host's, because the two had come to differ. */
  onRepair(): void;
  /** The session is over, and not by this side's leave(). Called once, and nothing after it. */
  onEnd(reason: EndReason): void;
}

export interface SessionOptions {
  build?: string;
  /** Host only: seed and map of the next match. Default: a random seed, the map drawn from it. */
  pickMatch?: () => { seed: number; map?: MapId };
}

export class Session {
  /** The match being played, or the last one. */
  match: Lockstep | null = null;
  readonly peer: Peer = { ready: false, away: false };
  ended = false;
  private greeted = false;
  private number = 0;
  private mine: Pick | null = null;
  private theirs: Pick | null = null;
  /** Seconds without a sign of the other device, and those in which nothing went on that has to. */
  private waited = 0;
  private stalled = 0;
  /** A match was under way at the last frame. */
  private wasPlaying = false;
  private sinceBeat = 0;
  /** This player is away, as the other device was told. */
  private hidden = false;
  /** Ticks of the match at the last frame. */
  private ticks = 0;
  /** What came before the greeting or before the start of its match. */
  private early: Message[] = [];
  private earlySize = 0;
  private readonly build: string;
  private readonly pickMatch: () => { seed: number; map?: MapId };

  constructor(
    private readonly link: Link, readonly role: Role, private readonly hooks: SessionHooks, options: SessionOptions = {},
  ) {
    this.build = options.build ?? rulesKey();
    this.pickMatch = options.pickMatch ?? (() => ({ seed: Math.floor(Math.random() * 2 ** 32) }));
  }

  /** Greets the other device; the hooks may be called from here on. */
  begin(): void {
    this.send({ t: 'hello', build: this.build });
    this.link.onClose(() => this.end('lost'));
    this.link.onMessage((data) => this.receive(data));
  }

  /** The local player has picked and wants the next match; also asks for a rematch. */
  ready(pick: Pick): void {
    if (this.ended || this.mine) return;
    this.mine = pick;
    this.send({ t: 'ready', ...pick });
    if (this.startDue) this.waited = 0;
    this.startIfReady();
  }

  /** Whether the local player has asked for the next match. */
  get isReady(): boolean {
    return this.mine !== null;
  }

  /** The local player cannot play for now, or is back. To be told once for each. */
  away(on: boolean): void {
    this.hidden = on;
    this.send({ t: 'away', on });
  }

  /** The local player chose to disconnect. */
  leave(): void {
    this.quit('left');
  }

  /**
   * `real` seconds have passed on a page that is shown. `busy` while the match stands still for a
   * scene here: then it is not the other side that keeps it waiting.
   */
  frame(real: number, busy = false): void {
    if (this.ended) return;
    this.beat(real);
    if (busy) return;
    const passed = Math.min(real, MAX_FRAME);
    // The wait for the last ticks is over once both have confirmed the end; the lobby starts anew.
    if (this.wasPlaying && !this.playing) this.waited = 0;
    this.wasPlaying = this.playing;
    const ticks = this.match?.ticks ?? 0;
    // The device that is ahead lacks the next input after every frame: only one without a tick counts.
    const waiting = !this.playing || (this.match?.starved === true && ticks <= this.ticks);
    this.ticks = ticks;
    this.waited = waiting ? this.waited + passed : 0;
    this.stalled = waiting && (this.playing || this.startDue) ? this.stalled + passed : 0;
    if (!this.match?.broken && this.waited < this.limit && this.stalled < STALL_LIMIT) return;
    this.quit('lost');
    this.hooks.onEnd('lost');
  }

  /** What to tell the player about the other one during a match. */
  get notice(): 'waiting' | 'away' | null {
    if (this.ended || !this.match?.starved) return null;
    if (this.peer.away) return 'away';
    return this.waited >= WAIT_NOTICE ? 'waiting' : null;
  }

  /** A match is under way, and its end not yet confirmed. */
  private get playing(): boolean {
    return this.match !== null && !this.match.settled;
  }

  /** Both are ready, and it is for the host to start the match. */
  private get startDue(): boolean {
    return this.role === 'guest' && this.mine !== null && this.theirs !== null;
  }

  private get limit(): number {
    if (this.peer.away) return AWAY_LIMIT;
    if (this.playing || !this.greeted) return WAIT_LIMIT;
    return this.startDue ? START_LIMIT : LOBBY_LIMIT;
  }

  /** Between two matches: tells the other device now and then that this one is still there. */
  private beat(real: number): void {
    if (!this.greeted || this.playing || this.hidden) return;
    this.sinceBeat += real;
    if (this.sinceBeat < LOBBY_BEAT) return;
    this.sinceBeat = 0;
    this.send({ t: 'away', on: false });
  }

  /** A word from the other device between two matches. A start that is due does not get more time by it. */
  private heard(): void {
    if (!this.playing && !this.startDue) this.waited = 0;
  }

  private send(message: Message): void {
    if (!this.ended) this.link.send({ v: PROTOCOL, ...message });
  }

  private quit(why: EndWord): void {
    if (this.ended) return;
    this.send({ t: 'bye', why });
    this.ended = true;
    this.link.close();
  }

  private end(reason: EndReason): void {
    if (this.ended) return;
    this.ended = true;
    this.link.close();
    this.hooks.onEnd(reason);
  }

  private receive(data: unknown): void {
    if (this.ended) return;
    const message = readMessage(data);
    if (message === 'version') this.end('version');
    else if (!message) this.end('lost'); // nothing sensible can follow
    else if (message.t === 'hello') this.greet(message.build);
    else if (this.greeted) this.handle(message);
    else this.keep(message);
  }

  private greet(build: string): void {
    if (build !== this.build) return this.end('version');
    if (this.greeted) return;
    this.greeted = true;
    this.waited = 0;
    this.hooks.onOpen();
    this.handleEarly();
  }

  private keep(message: Message): void {
    this.earlySize += JSON.stringify(message).length;
    if (this.early.length >= EARLY_MAX || this.earlySize > EARLY_SIZE) this.end('lost');
    else this.early.push(message);
  }

  private handleEarly(): void {
    this.earlySize = 0;
    for (const message of this.early.splice(0)) if (!this.ended) this.handle(message);
  }

  private handle(message: Message): void {
    switch (message.t) {
      case 'ready':
        this.heard();
        this.theirs = { vehicle: message.vehicle, shell: message.shell };
        if (!this.peer.ready) this.changePeer({ ready: true });
        this.startIfReady();
        break;
      case 'start': {
        const { t: _, m, ...setup } = message;
        if (this.role !== 'guest' || !this.mine || m !== this.number + 1) break;
        if (this.isAgreed(setup, this.mine)) this.start(setup);
        else this.end('lost'); // not the match this player asked for
        break;
      }
      case 'in':
      case 'hash':
      case 'snap':
        this.sync(message);
        break;
      case 'away':
        if (message.on !== this.peer.away) {
          this.waited = 0; // a page that is back gets the usual time for its first word
          this.changePeer({ away: message.on });
        } else if (!message.on) this.heard();
        break;
      case 'bye':
        this.end(message.why);
        break;
    }
  }

  private sync(message: SyncMessage): void {
    if (message.m > this.number) this.keep(message);
    else if (message.m === this.number && this.match?.receive(message) === false) this.end('lost');
  }

  private changePeer(change: Partial<Peer>): void {
    Object.assign(this.peer, change);
    this.hooks.onPeer(this.peer);
  }

  /** The side of the host in the next match. 'player' moves first: the host in the first match, then in turns. */
  private get hostSide(): Side {
    return this.number % 2 === 0 ? 'player' : 'computer';
  }

  /** Whether the host starts the match by the rules of the session, with what the guest has picked. */
  private isAgreed(setup: MatchSetup, mine: Pick): boolean {
    const { vehicle, shell } = setup[otherSide(this.hostSide)];
    return setup.host === this.hostSide && setup.delay === INPUT_DELAY && vehicle === mine.vehicle && shell === mine.shell;
  }

  private startIfReady(): void {
    if (this.role !== 'host' || !this.mine || !this.theirs) return;
    const host = this.hostSide;
    const [player, computer] = host === 'player' ? [this.mine, this.theirs] : [this.theirs, this.mine];
    const setup: MatchSetup = { ...this.pickMatch(), host, delay: INPUT_DELAY, player, computer };
    this.send({ t: 'start', m: this.number + 1, ...setup });
    this.start(setup);
  }

  private start(setup: MatchSetup): void {
    this.number += 1;
    this.mine = this.theirs = null;
    this.peer.ready = false;
    this.waited = this.stalled = this.ticks = 0;
    this.match = new Lockstep(this.role, this.number, setup, (m) => this.send(m), () => this.hooks.onRepair());
    this.hooks.onMatch(this.match);
    this.handleEarly();
  }
}
