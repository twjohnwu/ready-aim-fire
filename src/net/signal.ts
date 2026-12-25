// The codes two players hand each other to connect: all a browser has to know about the other one,
// in a few bytes. A code comes from outside, so nothing of it reaches the browser unchecked.
import type { Role } from './link';

export type AddressKind = 'v4' | 'v6' | 'mdns';

/** An address the sender may be reached at. host: in its own network. srflx: as seen from the internet. */
export interface Candidate {
  type: 'host' | 'srflx';
  kind: AddressKind;
  address: string;
  port: number;
}

/** The host's code is the invitation, the guest's the reply. */
export interface Signal {
  role: Role;
  /** Names the invitation; the reply repeats it. */
  id: number;
  ufrag: string;
  pwd: string;
  /** SHA-256 of the sender's certificate. */
  fingerprint: Uint8Array;
  candidates: Candidate[];
}

/** invalid: no code of this game, or a damaged one. version: from another version of the game. */
export type SignalFault = 'invalid' | 'version';

const FORMAT = 1;
const HOSTS_MAX = 4;
const CANDIDATES_MAX = 6;
const TEXT_MAX = 1000; // characters of a code; real ones have about 150
const PAYLOAD_SUM = 2; // bytes; in every format the last ones
const KINDS: AddressKind[] = ['v4', 'v6', 'mdns'];
const MARK = '#join=';

/** What both devices must have alike, as both reckon the match; see scripts/rules-key.mjs. */
export const rulesKey = (): string => (typeof __RULES_KEY__ === 'undefined' ? 'dev' : __RULES_KEY__);

const UFRAG = /^[A-Za-z0-9+/]{4,32}$/;
const PWD = /^[A-Za-z0-9+/]{22,64}$/;
const UUID = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

// ---------- the code ----------

/** FNV-1a, folded to 16 bits: against slips, not against malice. */
function sum(bytes: Iterable<number>): number {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return (h >>> 16) ^ (h & 0xffff);
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const word = (n: number) => [(n >>> 8) & 255, n & 255];
const buildSum = (build: string) => sum(new TextEncoder().encode(build));

export function encodeSignal(signal: Signal, build = rulesKey()): string {
  const { role, id, ufrag, pwd, fingerprint, candidates } = signal;
  const bytes = [
    (FORMAT << 1) | (role === 'guest' ? 1 : 0),
    ...word(buildSum(build)),
    ...word(id >>> 16), ...word(id),
    ufrag.length, ...ascii(ufrag),
    pwd.length, ...ascii(pwd),
    ...fingerprint,
    candidates.length,
    ...candidates.flatMap((c) => [
      KINDS.indexOf(c.kind) | (c.type === 'srflx' ? 4 : 0), ...addressBytes(c.kind, c.address)!, ...word(c.port),
    ]),
  ];
  const all = [...bytes, ...word(sum(bytes))];
  return btoa(String.fromCharCode(...all)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeSignal(text: string, build = rulesKey()): Signal | SignalFault {
  if (text.length > TEXT_MAX || text.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(text)) return 'invalid';
  const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const end = bytes.length - PAYLOAD_SUM;
  if (end < 3 || sum(bytes.subarray(0, end)) !== bytes[end] * 256 + bytes[end + 1]) return 'invalid';
  if (bytes[0] >> 1 !== FORMAT || bytes[1] * 256 + bytes[2] !== buildSum(build)) return 'version';
  return parse(bytes.subarray(0, end)) ?? 'invalid';
}

function parse(bytes: Uint8Array): Signal | null {
  let at = 3;
  const take = (n: number) => bytes.subarray(at, (at += n));
  const number = (n: number) => take(n).reduce((all, b) => all * 256 + b, 0);
  const string = () => String.fromCharCode(...take(number(1)));

  const role: Role = bytes[0] & 1 ? 'guest' : 'host';
  const id = number(4);
  const ufrag = string();
  const pwd = string();
  const fingerprint = take(32).slice();
  const count = number(1);
  if (!UFRAG.test(ufrag) || !PWD.test(pwd) || fingerprint.length !== 32) return null;
  if (count < 1 || count > CANDIDATES_MAX) return null;
  const candidates: Candidate[] = [];
  for (let i = 0; i < count; i++) {
    const flags = number(1);
    const kind = KINDS[flags & 3];
    if (!kind || flags > 7) return null;
    const address = addressText(kind, take(kind === 'v4' ? 4 : 16));
    const port = number(2);
    if (port === 0) return null;
    candidates.push({ type: flags & 4 ? 'srflx' : 'host', kind, address, port });
  }
  return at === bytes.length ? { role, id, ufrag, pwd, fingerprint, candidates } : null;
}

// ---------- addresses ----------

function addressBytes(kind: AddressKind, address: string): number[] | null {
  if (kind === 'v4') {
    const parts = /^\d{1,3}(\.\d{1,3}){3}$/.test(address) ? address.split('.').map(Number) : [];
    return parts.length === 4 && parts.every((n) => n < 256) ? parts : null;
  }
  if (kind === 'mdns') {
    const hex = UUID.exec(address)?.slice(1).join('');
    return hex ? hex.match(/../g)!.map((h) => parseInt(h, 16)) : null;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const [head, tail = []] = halves.map((half) => (half ? half.split(':') : []));
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(missing).fill('0'), ...tail];
  return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups.flatMap((g) => word(parseInt(g, 16))) : null;
}

function addressText(kind: AddressKind, bytes: Uint8Array): string {
  if (kind === 'v4') return bytes.join('.');
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (kind === 'v6') return hex.match(/.{1,4}/g)?.map((g) => parseInt(g, 16).toString(16)).join(':') ?? '';
  return `${[[0, 8], [8, 12], [12, 16], [16, 20], [20, 32]].map(([a, b]) => hex.slice(a, b)).join('-')}.local`;
}

// ---------- the browser's descriptions ----------

/** What this device's own description says, or null when nobody could reach it with that. */
export function readDescription(sdp: string, role: Role, id: number): Signal | null {
  const value = (name: string) => new RegExp(`^a=${name}:(.*?)\\s*$`, 'm').exec(sdp)?.[1] ?? '';
  const ufrag = value('ice-ufrag');
  const pwd = value('ice-pwd');
  const print = /^sha-256 ((?:[0-9a-f]{2}:){31}[0-9a-f]{2})$/i.exec(value('fingerprint'))?.[1];
  const candidates = readCandidates(sdp);
  if (!UFRAG.test(ufrag) || !PWD.test(pwd) || !print || candidates.length === 0) return null;
  const fingerprint = Uint8Array.from(print.split(':'), (h) => parseInt(h, 16));
  return { role, id, ufrag, pwd, fingerprint, candidates };
}

/**
 * The UDP addresses, those of the own network first. Too many would make the code hard to scan, so what
 * is most likely to work comes first: IPv4, then IPv6, then the names that hide an address.
 */
function readCandidates(sdp: string): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const [, address, port, type] of sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (host|srflx)\b/gim)) {
    const kind = UUID.test(address) ? 'mdns' : address.includes(':') ? 'v6' : 'v4';
    if (!addressBytes(kind, address) || !(Number(port) > 0 && Number(port) < 65536)) continue;
    found.set(`${address} ${port}`, { type: type.toLowerCase() as Candidate['type'], kind, address, port: Number(port) });
  }
  const of = (type: Candidate['type']) => [...found.values()].filter((c) => c.type === type);
  const hosts = of('host').sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  return [...hosts.slice(0, HOSTS_MAX), ...of('srflx')].slice(0, CANDIDATES_MAX);
}

/** The other device's description, put together anew: only checked values go into fixed lines. */
export function writeDescription(signal: Signal): RTCSessionDescriptionInit {
  const print = [...signal.fingerprint].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
  const lines = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=mid:0',
    `a=ice-ufrag:${signal.ufrag}`,
    `a=ice-pwd:${signal.pwd}`,
    `a=fingerprint:sha-256 ${print}`,
    `a=setup:${signal.role === 'host' ? 'actpass' : 'active'}`, // what every browser says in each role
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    ...signal.candidates.map((c, i) => {
      // By the usual formula: the own network before the internet, then in the order sent.
      const priority = (c.type === 'host' ? 126 : 100) * 2 ** 24 + (65535 - i) * 2 ** 8 + 255;
      const base = c.type === 'host' ? '' : ` raddr ${c.kind === 'v6' ? '::' : '0.0.0.0'} rport 0`;
      return `a=candidate:${i + 1} 1 udp ${priority} ${c.address} ${c.port} typ ${c.type}${base}`;
    }),
    'a=end-of-candidates',
  ];
  return { type: signal.role === 'host' ? 'offer' : 'answer', sdp: `${lines.join('\r\n')}\r\n` };
}

// ---------- the invitation link ----------

/** The page's own address with the code behind the #, which is never sent to the web server. */
export const invitationLink = (page: string, code: string): string => `${page.split(/[?#]/)[0]}${MARK}${code}`;

/** The code in what was scanned or pasted: a link, perhaps in the middle of a message, or the code alone. */
export function codeIn(text: string): string {
  const at = text.indexOf(MARK);
  return at < 0 ? text.replace(/\s+/g, '') : /^\S*/.exec(text.slice(at + MARK.length))![0];
}

/** The code the page was opened with, or null. It is taken out of the address, so that a reload does not use it again. */
export function takeInvitation(location: Location, history: History): string | null {
  const hash = location.hash ?? '';
  if (!hash.startsWith(MARK)) return null;
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  return codeIn(hash);
}
