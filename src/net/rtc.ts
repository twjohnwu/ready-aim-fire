// A link straight from one device to the other (WebRTC). The two are joined by hand: each side's
// description travels as a short code (signal.ts), not over a server.
import {
  addSample, errorText, networkLines, reachOf, sampleOf, statsOf, Timeline, word, type Measured, type Report, type Sample, type Stats, type StatsFault,
} from './diagnose';
import type { Link, Role } from './link';
import { decodeSignal, encodeSignal, readDescription, writeDescription, type Signal, type SignalFault } from './signal';

/**
 * Tells a device how it is seen from the internet, for two that are not in the same network. It is a
 * service of a third party (Cloudflare), which gets to see each phone's public address and when it
 * asked, but neither the codes nor the match. Without an answer the same Wi-Fi still works.
 */
export const STUN_SERVER = 'stun:stun.cloudflare.com:3478';

/** How long to look for addresses; then those found so far have to do. */
export const GATHER_LIMIT = 3000; // ms
/** An open connection may be broken for this long before the link counts as lost. */
export const BROKEN_LIMIT = 8000; // ms
/** How long the last messages may take to leave after close(). */
const CLOSE_LIMIT = 3000; // ms
/** How long the browser may take to tell what went over the wire. */
export const STATS_LIMIT = 1000; // ms
/** While the two look for each other, the browser is asked this often, and at most so many times. */
const SAMPLE_EVERY = 1000; // ms
const SAMPLES = 300;

/** mismatch: a reply to another invitation. connect: no way to the other device. unsupported: not in this browser. */
export type DialFault = SignalFault | 'mismatch' | 'connect' | 'unsupported';

export class DialError extends Error {
  constructor(readonly fault: DialFault) {
    super(fault);
  }
}

/** The invitation or reply in this code, or why it is none. */
export function readCode(code: string, from: Role): Signal {
  const signal = decodeSignal(code);
  if (typeof signal === 'string') throw new DialError(signal);
  if (signal.role !== from) throw new DialError('invalid');
  return signal;
}

export interface DialHooks {
  /** Called once: the way to the other device is open. */
  onLink(link: Link): void;
  /**
   * The browser found no way to the other device. over: and never will. Otherwise it may still, once
   * the other one tries (again).
   */
  onFail(over: boolean): void;
}

/** Whether this browser can connect two devices at all. */
export const canDial = (): boolean => typeof RTCPeerConnection !== 'undefined';

/** One try to connect, from either side. */
export class Dial {
  private readonly pc: RTCPeerConnection;
  private readonly end: RtcLink;
  private id = 0;
  /** What the two codes said, as far as there are any. */
  private here: Signal | null = null;
  private there: Signal | null = null;
  private open = false;
  private ended = false;
  /** Stops the search for addresses. */
  private readonly left = new AbortController();
  private readonly timeline = new Timeline();
  private readonly samples: Sample[] = [];
  private lastPairs: Report['lastPairs'] = null;
  private readonly followed = new Set<EventTarget>();
  private sampler: ReturnType<typeof setTimeout> | undefined;
  /** Goes up when the samples begin anew; those before no longer go on. */
  private sampling = 0;
  /** Neither linked nor given up. */
  private trying = true;
  private hidden = false;
  private accepts = 0;
  /** Takes the listener off the page. */
  private unwatchPage = () => {};
  /** When the own description was set, the own code was made and the reply was used. */
  private begunAt: number | null = null;
  private madeAt: number | null = null;
  private usedAt: number | null = null;

  constructor(private readonly role: Role, private readonly hooks: DialHooks) {
    if (!canDial()) throw new DialError('unsupported');
    this.pc = new RTCPeerConnection({ iceServers: [{ urls: STUN_SERVER }] });
    // Agreed on beforehand, so that both sides have it before anything can arrive.
    const channel = this.pc.createDataChannel('match', { negotiated: true, id: 0, ordered: true });
    this.end = new RtcLink(this.pc, channel);
    this.record(channel); // first, so that a failure is written down before it is told
    channel.addEventListener('open', () => {
      this.open = true;
      this.stopRecording();
      hooks.onLink(this.end);
    });
    channel.addEventListener('close', () => {
      if (this.open || this.ended) return;
      this.ended = true; // the two met, but could not agree
      hooks.onFail(true);
    });
    this.pc.addEventListener('connectionstatechange', () => {
      if (!this.open && !this.ended && this.pc.connectionState === 'failed') hooks.onFail(false);
    });
  }

  /** The host's first step: the code of the invitation. */
  async invite(): Promise<string> {
    this.id = crypto.getRandomValues(new Uint32Array(1))[0];
    return this.describe(() => this.pc.createOffer());
  }

  /** The guest's only step: the code of the reply. */
  async reply(invitation: Signal): Promise<string> {
    this.id = invitation.id;
    this.there = invitation;
    return this.describe(async () => {
      await this.pc.setRemoteDescription(writeDescription(invitation));
      return this.pc.createAnswer();
    });
  }

  /** Whether there can be no link any more. */
  get over(): boolean {
    return this.ended;
  }

  /** The reply in this code; throws when it is none to this invitation. */
  check(code: string): Signal {
    const signal = readCode(code, 'guest');
    if (signal.id !== this.id) throw new DialError('mismatch');
    return signal;
  }

  /** The host's second step. After a code that check() refuses it still waits for the right one. */
  async accept(code: string): Promise<void> {
    const signal = this.check(code);
    this.there = signal;
    this.sample(SAMPLES);
    try {
      this.accepts++;
      await this.pc.setRemoteDescription(writeDescription(signal));
      this.usedAt = Date.now();
      this.followTransports();
    } catch {
      throw new DialError('connect');
    }
  }

  /** How the try stands, for the players to read out. Ask before close(), which ends the states too. */
  report(): Report {
    const { iceConnectionState: ice, connectionState: connection } = this.pc;
    const until = this.role === 'host' ? this.usedAt : Date.now();
    return {
      here: reachOf(this.here?.candidates ?? []),
      there: this.there && reachOf(this.there.candidates),
      ice: word('ice', ice),
      connection: word('connection', connection),
      role: this.role,
      waited: this.madeAt === null || until === null ? null : until - this.madeAt,
      accepts: this.accepts,
      hidden: this.hidden,
      changes: [...this.timeline.changes],
      missed: this.timeline.missed,
      samples: [...this.samples],
      networks: networkLines(this.here?.candidates ?? [], this.there && this.there.candidates),
      lastPairs: this.lastPairs,
      stats: [],
    };
  }

  /** What went over the wire so far, as far as the browser says. Never fails. Ask, and wait for it, before close(). */
  async stats(): Promise<Measured> {
    const at = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<StatsFault>((resolve) => (timer = setTimeout(() => resolve('slow'), STATS_LIMIT)));
    const ask = async () => (this.hasStats() ? this.read(await this.entries()) : 'missing');
    const stats = await Promise.race([ask().catch((): StatsFault => 'failed'), slow]);
    clearTimeout(timer);
    return { at, stats };
  }

  /** Gives up. Not once there is a link: that has its own close(). */
  close(): void {
    this.ended = true;
    this.left.abort();
    this.stopRecording();
    this.pc.close();
  }

  // ---------- what is written down for report() ----------

  /** Since the own description was set. */
  private now(): number {
    return this.begunAt === null ? 0 : Date.now() - this.begunAt;
  }

  private note(part: string, state: string): void {
    if (this.trying) this.timeline.add(this.now(), part, state);
  }

  private record(channel: RTCDataChannel): void {
    const { pc } = this;
    pc.addEventListener('icegatheringstatechange', () => this.note('gathering', word('gathering', pc.iceGatheringState)));
    pc.addEventListener('iceconnectionstatechange', () => {
      this.note('ice', word('ice', pc.iceConnectionState));
      this.followTransports();
    });
    pc.addEventListener('connectionstatechange', () => {
      this.note('connection', word('connection', pc.connectionState));
      this.followTransports();
    });
    for (const type of ['open', 'closing', 'close']) channel.addEventListener(type, () => this.note('channel', word('channel', channel.readyState)));
    channel.addEventListener('error', (event) => this.note('channel error', errorText(event.error)));
    if (typeof document === 'undefined') return;
    const page = document;
    const look = () => {
      this.hidden ||= page.hidden;
      this.note('page', page.hidden ? 'hidden' : 'visible');
    };
    if (page.hidden) look();
    page.addEventListener('visibilitychange', look);
    this.unwatchPage = () => page.removeEventListener('visibilitychange', look);
  }

  /** These come into being on the way, at a time that depends on the browser. */
  private followTransports(): void {
    const { sctp } = this.pc;
    this.follow('sctp', sctp);
    this.follow('dtls', sctp?.transport);
  }

  private follow(part: 'sctp' | 'dtls', target: (EventTarget & { state: string }) | null | undefined): void {
    if (!target || this.followed.has(target)) return;
    this.followed.add(target);
    const look = () => this.note(part, word(part, target.state));
    look();
    target.addEventListener('statechange', look);
    target.addEventListener('error', (event) => this.note(`${part} error`, errorText((event as RTCErrorEvent).error)));
  }

  private hasStats(): boolean {
    return typeof this.pc.getStats === 'function';
  }

  private async entries(): Promise<unknown[]> {
    const all: unknown[] = [];
    (await this.pc.getStats()).forEach((entry) => all.push(entry));
    return all;
  }

  private read(entries: unknown[]): Stats {
    return statsOf(entries, this.there?.candidates);
  }

  /** One at a time: a browser that does not answer is not asked again. Takes the place of an earlier call. */
  private sample(left: number): void {
    clearTimeout(this.sampler);
    const mine = ++this.sampling;
    if (!this.trying || left === 0 || !this.hasStats()) return;
    this.sampler = setTimeout(async () => {
      const at = this.now();
      const entries = await this.entries().catch(() => null);
      if (mine !== this.sampling) return;
      if (entries && this.trying) {
        addSample(this.samples, sampleOf(entries, at));
        const { pairs } = this.read(entries);
        if (pairs.length > 0) this.lastPairs = { at, pairs };
      }
      this.sample(left - 1);
    }, SAMPLE_EVERY);
  }

  /** What comes after this is not written down any more. */
  stopRecording(): void {
    this.trying = false;
    clearTimeout(this.sampler);
    this.unwatchPage();
  }

  private async describe(create: () => Promise<RTCSessionDescriptionInit>): Promise<string> {
    let signal: Signal | null = null;
    try {
      const description = await create();
      this.begunAt = Date.now();
      await this.pc.setLocalDescription(description);
      this.followTransports();
      this.sample(SAMPLES);
      await gathered(this.pc, this.left.signal);
      signal = readDescription(this.pc.localDescription?.sdp ?? '', this.role, this.id);
    } catch {
      // told below, like a description without an address
    }
    if (!signal || this.left.signal.aborted) throw new DialError('connect');
    this.here = signal;
    this.madeAt = Date.now();
    return encodeSignal(signal);
  }
}

/** Resolves when all addresses are found, when nobody waits any more, or after GATHER_LIMIT: some browsers never say so. */
function gathered(pc: RTCPeerConnection, left: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', look);
      left.removeEventListener('abort', done);
      resolve();
    };
    const look = () => {
      if (pc.iceGatheringState === 'complete' || left.aborted) done();
    };
    const timer = setTimeout(done, GATHER_LIMIT);
    pc.addEventListener('icegatheringstatechange', look);
    left.addEventListener('abort', done);
    look();
  });
}

/** What does not parse becomes undefined, which no reader of messages accepts. */
function parse(data: unknown): unknown {
  try {
    return typeof data === 'string' ? JSON.parse(data) : undefined;
  } catch {
    return undefined;
  }
}

class RtcLink implements Link {
  private listener: ((message: unknown) => void) | null = null;
  private closed: (() => void) | null = null;
  private inbox: unknown[] = [];
  private open = true;
  /** The link is lost, and its listener has yet to hear of it. */
  private ended = false;
  private broken: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly pc: RTCPeerConnection, private readonly channel: RTCDataChannel) {
    channel.addEventListener('message', ({ data }) => {
      if (!this.open) return;
      if (this.listener) this.listener(parse(data));
      else this.inbox.push(parse(data));
    });
    channel.addEventListener('close', () => this.end());
    pc.addEventListener('connectionstatechange', () => this.watch());
  }

  send(message: object): void {
    if (!this.open || this.channel.readyState !== 'open') return;
    try {
      this.channel.send(JSON.stringify(message));
    } catch {
      this.end(); // the browser's buffer is full: nobody has been taking anything for long
    }
  }

  onMessage(listener: (message: unknown) => void): void {
    this.listener = listener;
    for (const message of this.inbox.splice(0)) listener(message);
  }

  onClose(listener: () => void): void {
    this.closed = listener;
    if (this.ended) this.tellEnd();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.broken);
    // The channel first sends what it still has; closing the connection would drop it.
    const timer = setTimeout(() => this.pc.close(), CLOSE_LIMIT);
    this.channel.addEventListener('close', () => {
      clearTimeout(timer);
      this.pc.close();
    });
    this.channel.close();
  }

  private watch(): void {
    const { connectionState } = this.pc;
    clearTimeout(this.broken);
    if (this.channel.readyState !== 'open') return; // still connecting: the dial's business
    if (connectionState === 'failed' || connectionState === 'closed') this.end();
    else if (connectionState === 'disconnected') this.broken = setTimeout(() => this.end(), BROKEN_LIMIT);
  }

  private end(): void {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.broken);
    this.pc.close();
    this.ended = true;
    if (this.closed) this.tellEnd();
  }

  private tellEnd(): void {
    this.ended = false;
    this.closed?.();
  }
}
