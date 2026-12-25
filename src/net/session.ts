// Everything two players do over one open link: they greet, pick, play match after match and part.
// It knows no screens; the game shows what the hooks report and calls frame() while it runs.
import type { MapId, Side } from '../contract';
import type { Link, Role } from './link';
import { INPUT_DELAY, Lockstep } from './lockstep';
import {
  buildVersion, PROTOCOL, readMessage, type EndWord, type MatchSetup, type Message, type Pick, type SyncMessage,
} from './protocol';

/** Seconds without a tick from the other device until the player is told, and until it counts as lost. */
export const WAIT_NOTICE = 2;
export const WAIT_LIMIT = 20;
/** The same limit for a device that has said its page is hidden: its player may well come back. */
export const AWAY_LIMIT = 120;
/** A single frame counts for at most this long: the page may have been frozen. */
const MAX_FRAME = 1; // s
const EARLY_MAX = 1000; // messages kept for a match this device has yet to start

/** left: the other one chose to go. lost: the link broke or went silent. version: different builds. */
export type EndReason = EndWord;

export interface Peer {
  /** Has picked and waits for the next match. */
  ready: boolean;
  /** The page of the other device is hidden. */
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
  private waited = 0;
  /** Ticks of the match at the last frame. */
  private ticks = 0;
  /** What came before the greeting or before the start of its match. */
  private early: Message[] = [];
  private readonly build: string;
  private readonly pickMatch: () => { seed: number; map?: MapId };

  constructor(
    private readonly link: Link, readonly role: Role, private readonly hooks: SessionHooks, options: SessionOptions = {},
  ) {
    this.build = options.build ?? buildVersion();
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
    this.startIfReady();
  }

  /** Whether the local player has asked for the next match. */
  get isReady(): boolean {
    return this.mine !== null;
  }

  /** The page was hidden or is back. */
  away(on: boolean): void {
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
    if (this.ended || busy) return;
    const ticks = this.match?.ticks ?? 0;
    // The device that is ahead lacks the next input after every frame: only one without a tick counts.
    const waiting = this.greeted ? this.match?.starved === true && ticks === this.ticks : true;
    this.ticks = ticks;
    this.waited = waiting ? this.waited + Math.min(real, MAX_FRAME) : 0;
    if (this.waited < (this.peer.away ? AWAY_LIMIT : WAIT_LIMIT)) return;
    this.quit('lost');
    this.hooks.onEnd('lost');
  }

  /** What to tell the player about the other one during a match. */
  get notice(): 'waiting' | 'away' | null {
    if (this.ended || !this.match?.starved) return null;
    if (this.peer.away) return 'away';
    return this.waited >= WAIT_NOTICE ? 'waiting' : null;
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
    this.hooks.onOpen();
    this.handleEarly();
  }

  private keep(message: Message): void {
    if (this.early.length < EARLY_MAX) this.early.push(message);
  }

  private handleEarly(): void {
    for (const message of this.early.splice(0)) if (!this.ended) this.handle(message);
  }

  private handle(message: Message): void {
    switch (message.t) {
      case 'ready':
        this.theirs = { vehicle: message.vehicle, shell: message.shell };
        this.changePeer({ ready: true });
        this.startIfReady();
        break;
      case 'start': {
        const { t: _, m, ...setup } = message;
        if (this.role === 'guest' && this.mine && m === this.number + 1) this.start(setup);
        break;
      }
      case 'in':
      case 'hash':
      case 'snap':
        this.sync(message);
        break;
      case 'away':
        this.waited = 0; // a page that is back gets the usual time for its first word
        this.changePeer({ away: message.on });
        break;
      case 'bye':
        this.end(message.why);
        break;
    }
  }

  private sync(message: SyncMessage): void {
    if (message.m > this.number) this.keep(message);
    else if (message.m === this.number) this.match?.receive(message);
  }

  private changePeer(change: Partial<Peer>): void {
    Object.assign(this.peer, change);
    this.hooks.onPeer(this.peer);
  }

  private startIfReady(): void {
    if (this.role !== 'host' || !this.mine || !this.theirs) return;
    // The side 'player' moves first: the host in the first match, then in turns.
    const host: Side = this.number % 2 === 0 ? 'player' : 'computer';
    const [player, computer] = host === 'player' ? [this.mine, this.theirs] : [this.theirs, this.mine];
    const setup: MatchSetup = { ...this.pickMatch(), host, delay: INPUT_DELAY, player, computer };
    this.send({ t: 'start', m: this.number + 1, ...setup });
    this.start(setup);
  }

  private start(setup: MatchSetup): void {
    this.number += 1;
    this.mine = this.theirs = null;
    this.peer.ready = false;
    this.waited = 0;
    this.match = new Lockstep(this.role, this.number, setup, (m) => this.send(m), () => this.hooks.onRepair());
    this.hooks.onMatch(this.match);
    this.handleEarly();
  }
}
