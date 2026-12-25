// A link straight from one device to the other (WebRTC). The two are joined by hand: each side's
// description travels as a short code (signal.ts), not over a server.
import { reachOf, type Report } from './diagnose';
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
  /** The browser found no way to the other device; on the guest's side the host may still come. */
  onFail(): void;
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

  constructor(private readonly role: Role, private readonly hooks: DialHooks) {
    if (!canDial()) throw new DialError('unsupported');
    this.pc = new RTCPeerConnection({ iceServers: [{ urls: STUN_SERVER }] });
    // Agreed on beforehand, so that both sides have it before anything can arrive.
    const channel = this.pc.createDataChannel('match', { negotiated: true, id: 0, ordered: true });
    this.end = new RtcLink(this.pc, channel);
    channel.addEventListener('open', () => {
      this.open = true;
      hooks.onLink(this.end);
    });
    channel.addEventListener('close', () => {
      if (!this.open) hooks.onFail(); // the two met, but could not agree
    });
    this.pc.addEventListener('connectionstatechange', () => {
      if (!this.open && this.pc.connectionState === 'failed') hooks.onFail();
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

  /** The host's second step. After a code that is no reply to this invitation it still waits for the right one. */
  async accept(code: string): Promise<void> {
    const signal = readCode(code, 'guest');
    if (signal.id !== this.id) throw new DialError('mismatch');
    this.there = signal;
    try {
      await this.pc.setRemoteDescription(writeDescription(signal));
    } catch {
      throw new DialError('connect');
    }
  }

  /** How the try stands, for the players to read out. Ask before close(), which ends the states too. */
  report(): Report {
    const { iceConnectionState: ice, connectionState: connection } = this.pc;
    return { here: reachOf(this.here?.candidates ?? []), there: this.there && reachOf(this.there.candidates), ice, connection };
  }

  /** Gives up. Not once there is a link: that has its own close(). */
  close(): void {
    this.pc.close();
  }

  private async describe(create: () => Promise<RTCSessionDescriptionInit>): Promise<string> {
    let signal: Signal | null = null;
    try {
      await this.pc.setLocalDescription(await create());
      await gathered(this.pc);
      signal = readDescription(this.pc.localDescription?.sdp ?? '', this.role, this.id);
    } catch {
      // told below, like a description without an address
    }
    if (!signal) throw new DialError('connect');
    this.here = signal;
    return encodeSignal(signal);
  }
}

/** Resolves when all addresses are found, or after GATHER_LIMIT: some browsers never say so. */
function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', look);
      resolve();
    };
    const look = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, GATHER_LIMIT);
    pc.addEventListener('icegatheringstatechange', look);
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
