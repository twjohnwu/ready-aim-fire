// Everything two players do over one open link: they greet, pick, play match after match and part.
// It knows no screens; the game shows what the hooks report and calls frame() while it runs.
import type { MapId, Side } from '../contract';
import { drawAll, drawPick, drawsOf, RANDOM, type Wish } from './draw';
import type { Link, Role } from './link';
import { INPUT_DELAY, Lockstep } from './lockstep';
import {
  headOfCopy, PROTOCOL, readMessage, type EndWord, type MatchSetup, type Message, type Pick, type SyncMessage,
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
/** Seconds that a wish for an "All random" match which only one of the two has is told on both, before the ordinary match starts. */
export const DECLINE_NOTICE = 3;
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
  /** Guest only: the map the host has chosen; null or left out for a random one. */
  map?: MapId | null;
  /** Host only: the guest is at the selection or its result, and "All random" may be asked for. */
  lobby?: boolean;
  /** Is ready for an "All random" match after this one, which takes the same wish of this player. */
  proposes?: boolean;
  /** Is ready without that, though this player has asked for it: an ordinary match is about to start. */
  declined?: boolean;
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
  /**
   * Host only: seed and map of the next match; the map goes before the host's choice, but not before the draw of an
   * "All random" match. `seeded`: the seed was chosen, not drawn. Default: a random seed, the map drawn from it.
   */
  pickMatch?: () => NextMatch;
}

export interface NextMatch { seed: number; map?: MapId; seeded?: boolean }

const isSamePick = (a: Pick, b: Pick): boolean => a.vehicle === b.vehicle && a.shell === b.shell;

export class Session {
  /** The match being played, or the last one. */
  match: Lockstep | null = null;
  readonly peer: Peer = { ready: false, away: false };
  ended = false;
  private greeted = false;
  private number = 0;
  private mine: Wish | null = null;
  private theirs: Wish | null = null;
  /** What this player asked for in the match being played, for a rematch. */
  private asked: Wish = RANDOM;
  /** This player has asked for an "All random" match after another one: that needs both, see Peer.proposes. */
  private allAgain = false;
  /** Host only: seconds until the start of a match that only one of them wanted "All random"; null when none is due. */
  private startIn: number | null = null;
  /** The number of the match that the guest has said it is free for. */
  private declared = 0;
  /** Host only: its choice of map for the next match; null for a random one. */
  map: MapId | null = null;
  /** The match being played, or the last one, was an "All random" one. */
  all = false;
  /** Its seed was chosen by the host: see MatchSetup.seeded. */
  seeded = false;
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
  private readonly pickMatch: () => NextMatch;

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

  /** The local player has picked and wants the next match. */
  ready(wish: Wish): void {
    this.ask(wish, false);
  }

  /**
   * A rematch: what was left to chance is drawn again. After an "All random" match, and when the other player proposes one, it
   * is the wish for such a match.
   */
  again(): void {
    const all = this.all || this.peer.proposes === true;
    this.ask(all ? RANDOM : this.asked, all);
  }

  /** The guest is done with its match and at the selection or the result. */
  lobby(): void {
    const next = this.number + 1;
    if (this.ended || this.role !== 'guest' || this.playing || this.declared === next) return;
    this.declared = next;
    this.send({ t: 'lobby', m: next });
  }

  /**
   * Everything drawn. The host starts the first match by it at once, without waiting for the guest to pick; after a match it
   * is a proposal, and waits for the guest to ask for the same. A guest can only accept one.
   */
  allRandom(): void {
    if (this.ended || this.playing || this.mine) return;
    if (this.number > 0) {
      if (this.role === 'host' || this.peer.proposes) this.ask(RANDOM, true);
    } else if (this.role === 'host' && this.peer.lobby) this.startMatch(RANDOM, RANDOM, true);
  }

  /**
   * Host only: it is back at the selection, and its proposal of an "All random" match no longer holds. The guest cannot do the
   * same: the start could be on its way to it.
   */
  takeBack(): void {
    if (this.ended || this.role !== 'host' || !this.mine || !this.allAgain) return;
    this.mine = null;
    this.allAgain = false;
    this.startIn = null;
    this.send({ t: 'lobby', m: this.number + 1 });
    this.changePeer({ declined: false });
  }

  /** Host only: tells the guest which map it has chosen. */
  chooseMap(map: MapId | null): void {
    if (this.role !== 'host' || map === this.map) return;
    this.map = map;
    this.send({ t: 'map', map });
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
    const passed = Math.min(real, MAX_FRAME);
    if (this.startIn !== null && (this.startIn -= passed) <= 0) return this.startWished();
    if (busy) return;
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
    const copy = headOfCopy(data);
    if (copy && !(this.greeted && copy.m === this.number && this.match?.isCopyDue(copy.n, copy.e))) return this.refuseCopy(copy.m);
    const message = this.read(data);
    if (message === 'version') this.end('version');
    else if (!message) this.end('lost'); // nothing sensible can follow
    else if (message.t === 'hello') this.greet(message.build);
    else if (this.greeted) this.handle(message);
    else this.keep(message);
  }

  /**
   * A copy of the host's match `m` that nothing here waits for, before the checks look at it: they take long. It ends the session, but on the host,
   * which never takes one, and when that match is no longer played here.
   */
  private refuseCopy(m: number): void {
    const isIdle = m < this.number || (m === this.number && (this.role === 'host' || !this.match));
    if (!this.greeted || !isIdle) this.end('lost');
  }

  /** A message on which the checks themselves fail is not a valid one either. */
  private read(data: unknown): ReturnType<typeof readMessage> {
    try {
      return readMessage(data);
    } catch {
      return null;
    }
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

  private ask(wish: Wish, all: boolean): void {
    if (this.ended || this.mine) return;
    this.mine = wish;
    this.allAgain = all;
    this.send({ t: 'ready', m: this.number + 1, ...wish, ...(all && { all }) });
    if (this.startDue) this.waited = 0;
    if (this.isDeclined) this.changePeer({ declined: true });
    this.startIfReady();
  }

  private handle(message: Message): void {
    switch (message.t) {
      case 'ready':
        this.heard();
        // One that was under way when an "All random" match began is of no further use, and none is for a later match.
        if (message.m !== this.number + 1) break;
        this.theirs = { vehicle: message.vehicle, shell: message.shell };
        this.hearReady(this.number > 0 && message.all === true && message.vehicle === 'random' && message.shell === 'random');
        this.startIfReady();
        break;
      case 'start': {
        const { t: _, m, ...setup } = message;
        if (this.role !== 'guest' || m !== this.number + 1 || (!this.mine && !setup.all)) break;
        const match = this.accept(setup);
        if (match) this.start(setup, match);
        else this.end('lost'); // not the match this player asked for, or was told of
        break;
      }
      case 'map':
        this.heard();
        if (this.role === 'guest') this.changePeer({ map: message.map });
        break;
      case 'lobby':
        this.heard();
        if (message.m !== this.number + 1) break;
        if (this.role === 'host') this.changePeer({ lobby: true });
        else {
          this.theirs = null; // the host has taken back what it asked for
          this.changePeer({ ready: false, proposes: false, declined: false });
        }
        break;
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

  /** The other player is ready; `proposes`: for an "All random" match. */
  private hearReady(proposes: boolean): void {
    const { ready, proposes: before = false } = this.peer;
    if (ready && proposes === before) return;
    Object.assign(this.peer, { ready: true, proposes });
    this.changePeer({ declined: this.isDeclined });
  }

  /** Only this player wants all of the next match random. */
  private get isDeclined(): boolean {
    return this.mine !== null && this.allAgain && this.peer.ready && !this.peer.proposes;
  }

  /** The side of the host in the next match. 'player' moves first: the host in the first match, then in turns. */
  private get hostSide(): Side {
    return this.number % 2 === 0 ? 'player' : 'computer';
  }

  /**
   * Guest only: whether the next match may be an "All random" one. The first comes unasked, but only once this device has said
   * that it is at the selection; each later one only when this player has asked for it.
   */
  private get mayDrawAll(): boolean {
    return this.number === 0 ? this.declared === 1 : this.mine !== null && this.allAgain;
  }

  /**
   * Guest only: whether the host starts the match by the rules of the session: an "All random" one just as its seed draws it, any
   * other on the map that the guest was told of, with what the two have asked for and what the seed draws of it. The host always
   * says what it asks for before it starts one.
   */
  private isAgreed(setup: MatchSetup): boolean {
    if (setup.host !== this.hostSide || setup.delay !== INPUT_DELAY) return false;
    if (setup.all) {
      const { player, computer, map } = drawAll(setup.seed);
      return this.mayDrawAll && setup.map === map && isSamePick(setup.player, player) && isSamePick(setup.computer, computer);
    }
    const { mine, theirs } = this;
    if (!mine || !theirs || (this.allAgain && this.peer.proposes)) return false; // both want everything drawn
    const { player, computer } = this.drawFor(setup.seed, theirs, mine);
    return setup.map === (this.peer.map ?? undefined) && isSamePick(setup.player, player) && isSamePick(setup.computer, computer);
  }

  /** Guest only: the match that the host starts; null when it is refused. So is one on which a check or the making of it fails. */
  private accept(setup: MatchSetup): Lockstep | null {
    try {
      return this.isAgreed(setup) ? this.make(setup) : null;
    } catch {
      return null;
    }
  }

  private startIfReady(): void {
    if (this.role !== 'host' || !this.mine || !this.theirs) return;
    if (this.allAgain === (this.peer.proposes === true)) this.startWished();
    else this.startIn ??= DECLINE_NOTICE; // both players read first that it will be an ordinary match
  }

  /** Host only: starts the match that the two have asked for. */
  private startWished(): void {
    // When only one of them wants all of it random, each gets its own pick, on the host's choice of map.
    this.startMatch(this.mine!, this.theirs!, this.allAgain && this.peer.proposes === true);
  }

  /**
   * Host only. Every draw of the match is made here, from its seed, and sent with the start. The match is made before
   * the guest is told of it: one that cannot be made ends the session, like a start the guest refuses.
   */
  private startMatch(mine: Wish, theirs: Wish, all: boolean): void {
    let setup: MatchSetup;
    let match: Lockstep;
    try {
      const { seed, map: forced, seeded = false } = this.pickMatch();
      if (forced && !all) this.chooseMap(forced); // the guest takes no map that it was not told of
      const { player, computer, map } = all ? drawAll(seed) : this.drawFor(seed, mine, theirs);
      setup = {
        seed, ...(map && { map }), host: this.hostSide, delay: INPUT_DELAY, player, computer, ...(all && { all }), ...(seeded && { seeded }),
      };
      match = this.make(setup);
    } catch {
      return this.end('lost');
    }
    this.mine = mine;
    this.send({ t: 'start', m: this.number + 1, ...setup });
    this.start(setup, match);
  }

  /** What the two have asked for, the side that moves first drawing first. A random map is left out: both draw it from the seed. */
  private drawFor(seed: number, ofHost: Wish, ofGuest: Wish): { player: Pick; computer: Pick; map?: MapId } {
    const draws = drawsOf(seed);
    const [first, second] = this.hostSide === 'player' ? [ofHost, ofGuest] : [ofGuest, ofHost];
    return { player: drawPick(first, draws), computer: drawPick(second, draws), map: this.map ?? undefined };
  }

  /** The next match, from its setup. */
  private make(setup: MatchSetup): Lockstep {
    return new Lockstep(this.role, this.number + 1, setup, (m) => this.send(m), () => this.hooks.onRepair());
  }

  private start(setup: MatchSetup, match: Lockstep): void {
    this.number += 1;
    this.asked = this.mine ?? RANDOM;
    this.mine = this.theirs = null;
    this.all = setup.all === true;
    this.seeded = setup.seeded === true;
    this.startIn = null;
    this.peer.ready = false;
    for (const key of ['lobby', 'proposes', 'declined'] as const) if (this.peer[key]) this.peer[key] = false;
    this.waited = this.stalled = this.ticks = 0;
    this.match = match;
    this.hooks.onMatch(match);
    this.handleEarly();
  }
}
