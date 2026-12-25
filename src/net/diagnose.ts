// What a failed connection can tell the players: which kinds of addresses the two devices had to offer.
// Only counts and yes or no, never an address: the text is read out or sent on.
import type { Role } from './link';
import type { Candidate } from './signal';

/** The addresses in one code. Which family a hidden one is of cannot be told. */
export interface Reach {
  /** Addresses in the own network as they are. */
  real: number;
  /** Those of the real ones that belong to a VPN or a phone company rather than to a home network. */
  vpn: number;
  /** Those behind a name that the browser made up, which other devices often cannot look up. */
  hidden: number;
  /** Seen from the internet. */
  public: boolean;
  v4: boolean;
  v6: boolean;
}

/** One try to connect, from this device's side. */
export interface Report {
  here: Reach;
  /** null: this device never had the other one's code. */
  there: Reach | null;
  ice: string;
  connection: string;
  role: Role;
  /** Host: from the invitation to the use of the reply, null without one. Guest: since the reply was made. */
  waited: number | null; // ms
  /** How many replies the host has used for its one invitation. */
  accepts: number;
  /** Whether the page was ever out of sight, where phones may stop it. */
  hidden: boolean;
  changes: readonly Change[];
  /** How many changes were left out of the middle. */
  missed: number;
  samples: readonly Sample[];
  /** From networkLines(). */
  networks: readonly string[];
  /** The latest pairs seen while it was trying: some browsers forget them all on failure. */
  lastPairs: { at: number; pairs: readonly PairStats[] } | null;
  /** Taken when the try failed and, as a guest, again when the reply expired. */
  stats: Measured[];
}

/** One part of the connection went into another state. */
export interface Change {
  /** Since the own description was set. */
  at: number; // ms
  part: string;
  state: string;
}

/** Everything up to a moment, over all pairs. */
export interface Sample {
  at: number; // ms
  /** The first four of COUNTS; null: the browser does not say. */
  checks: (number | null)[];
  dtls: string;
  ice: string;
}

/** One end of a pair: what kind of address it is, never which. */
export interface End {
  type: string;
  protocol: string;
  /** From addressClass(). */
  network: string;
}

export interface PairStats {
  state: string;
  nominated: boolean | null;
  selected: boolean;
  local: End;
  remote: End;
  /** In the order of COUNTS; null: the browser does not say. */
  counts: (number | null)[];
}

export interface TransportStats {
  dtls: string;
  dtlsRole: string;
  tls: string;
  cipher: string;
  ice: string;
  iceRole: string;
  selected: boolean;
  /** How often another pair was selected. */
  switches: number | null;
}

export interface Stats {
  pairs: PairStats[];
  /** How many there were before the least active were left out. */
  total: number;
  transports: TransportStats[];
  /** The other device was heard from an address that is not in its code. */
  prflx: boolean;
}

/** Why there is nothing: no such function, it threw, or it never answered. */
export type StatsFault = 'missing' | 'failed' | 'slow';

export interface Measured {
  at: number; // ms, like Change
  stats: Stats | StatsFault;
}

export const CHANGES_MAX = 24;
export const SAMPLES_MAX = 24;
export const PAIRS_MAX = 12;
const COUNTS = ['requestsSent', 'responsesReceived', 'requestsReceived', 'responsesSent', 'bytesSent', 'bytesReceived'];

/** 100.64.0.0/10, which VPNs like Tailscale and phone companies use, and fd00::/8, which VPNs use. */
export function inVpnRange({ kind, address }: Pick<Candidate, 'kind' | 'address'>): boolean {
  if (kind === 'v6') return /^fd[0-9a-f]{2}:/i.test(address);
  const [first, second] = address.split('.').map(Number);
  return kind === 'v4' && first === 100 && second >= 64 && second < 128;
}

export function reachOf(candidates: readonly Candidate[]): Reach {
  const hosts = candidates.filter((c) => c.type === 'host');
  const hidden = hosts.filter((c) => c.kind === 'mdns').length;
  return {
    real: hosts.length - hidden,
    vpn: hosts.filter(inVpnRange).length,
    hidden,
    public: candidates.some((c) => c.type === 'srflx'),
    v4: candidates.some((c) => c.kind === 'v4'),
    v6: candidates.some((c) => c.kind === 'v6'),
  };
}

const ICE = ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'];
/** All that browsers may say in each place, by the standards. */
const WORDS = {
  ice: ICE,
  connection: ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'],
  gathering: ['new', 'gathering', 'complete'],
  channel: ['connecting', 'open', 'closing', 'closed'],
  sctp: ['connecting', 'connected', 'closed'],
  dtls: ['new', 'connecting', 'connected', 'closed', 'failed'],
  pair: ['frozen', 'waiting', 'in-progress', 'failed', 'succeeded', 'cancelled'],
  candidate: ['host', 'srflx', 'prflx', 'relay'],
  protocol: ['udp', 'tcp'],
  iceRole: ['controlling', 'controlled', 'unknown'],
  dtlsRole: ['client', 'server', 'unknown'],
  tls: ['FEFF', 'FEFD', 'FEFC'], // DTLS 1.0, 1.2 and 1.3
  error: [
    'data-channel-failure', 'dtls-failure', 'fingerprint-failure', 'sctp-failure', 'sdp-syntax-error',
    'hardware-encoder-not-available', 'hardware-encoder-error',
  ],
};

/** What the browser says there; anything else, which might be an address or a key, is not let through. */
export const word = (place: keyof typeof WORDS, value: unknown): string => (
  typeof value === 'string' && WORDS[place].includes(value) ? value : '?');
const count = (value: unknown): number | null => (Number.isFinite(value) ? Math.round(value as number) : null);

type Entry = Record<string, unknown>;
const isEntry = (e: unknown): e is Entry => typeof e === 'object' && e !== null;

/** What an RTCError says: the kind, and the numbers of the alerts, which name the reason. */
export function errorText(error: unknown): string {
  const told = isEntry(error) ? error : {};
  const numbers = ['sentAlert', 'receivedAlert', 'sctpCauseCode'].flatMap((name) => {
    const n = count(told[name]);
    return n === null ? [] : [`${name} ${n}`];
  });
  return [word('error', told.errorDetail), ...numbers].join(' ');
}

/** What happened when. With too much, the middle goes: how it began and how it ended is worth the most. */
export class Timeline {
  readonly changes: Change[] = [];
  missed = 0;

  /** state: from word() or errorText(). */
  add(at: number, part: string, state: string): void {
    this.changes.push({ at, part, state });
    if (this.changes.length <= CHANGES_MAX) return;
    this.changes.splice(CHANGES_MAX / 2, 1);
    this.missed++;
  }
}

export function sampleOf(entries: readonly unknown[], at: number): Sample {
  const all = entries.filter(isEntry);
  const pairs = all.filter((e) => e.type === 'candidate-pair');
  const transport = all.find((e) => e.type === 'transport');
  return {
    at,
    checks: COUNTS.slice(0, 4).map((name) => {
      const known = pairs.map((e) => count(e[name])).filter((n) => n !== null);
      return known.length > 0 ? known.reduce((sum, n) => sum + n, 0) : null;
    }),
    dtls: word('dtls', transport?.dtlsState),
    ice: word('ice', transport?.iceState),
  };
}

/** Adds a sample unless it says the same as the last. With too many, the one closest to its neighbours goes. */
export function addSample(samples: Sample[], next: Sample): void {
  const states = (s: Sample) => `${s.dtls} ${s.ice}`;
  const last = samples.at(-1);
  if (last && states(last) === states(next) && last.checks.join() === next.checks.join()) return;
  samples.push(next);
  if (samples.length <= SAMPLES_MAX) return;
  let least = 1;
  let gap = Infinity;
  for (let i = 1; i < samples.length - 1; i++) {
    // One that brought a new state is worth more than any number of checks.
    const wide = samples[i + 1].at - samples[i - 1].at + (states(samples[i]) === states(samples[i - 1]) ? 0 : 1e9);
    if (wide < gap) [least, gap] = [i, wide];
  }
  samples.splice(least, 1);
}

/** The eight numbers of an IPv6 address, or null. */
function groupsOf(address: string): number[] | null {
  const plain = address.replace(/%.*$/, '').replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => (
    `${(a * 256 + Number(b)).toString(16)}:${(c * 256 + Number(d)).toString(16)}`));
  const [head, tail] = plain.split('::').map((half) => (half ? half.split(':') : []));
  const missing = 8 - head.length - (tail?.length ?? 0);
  if (tail ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(missing).fill('0'), ...(tail ?? [])];
  return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups.map((g) => parseInt(g, 16)) : null;
}

/** What kind of network an address belongs to, without the address. */
export function addressClass(address: string): string {
  if (/\.local$/i.test(address)) return 'name';
  if (/^\d+(\.\d+){3}$/.test(address)) {
    const [a, b] = address.split('.').map(Number);
    if (a === 192 && b === 168) return 'v4-192.168';
    if (a === 10) return 'v4-10';
    if (a === 172 && b >= 16 && b < 32) return 'v4-172.16';
    if (a === 169 && b === 254) return 'v4-link-local';
    return a === 100 && b >= 64 && b < 128 ? 'v4-cgnat' : 'v4-public';
  }
  const groups = groupsOf(address);
  if (!groups) return '?';
  if ((groups[0] & 0xffc0) === 0xfe80) return 'v6-link-local';
  if ((groups[0] & 0xfe00) === 0xfc00) return 'v6-ula';
  return groups.slice(0, 6).join() === [0x64, 0xff9b, 0, 0, 0, 0].join() ? 'v6-nat64' : 'v6-global';
}

/** Whether the two could be in one network, going by their codes. there: null without the other one's code. */
export function networkLines(here: readonly Candidate[], there: readonly Candidate[] | null): string[] {
  const list = (all: readonly Candidate[]) => all.map((c) => `${c.type} ${addressClass(c.address)}`).join(', ') || 'none';
  const hosts = (all: readonly Candidate[] | null, kind: Candidate['kind']) => (
    (all ?? []).filter((c) => c.type === 'host' && c.kind === kind).map((c) => c.address));
  const linkLocal = (address: string) => addressClass(address) === 'v6-link-local';
  const v4 = (all: readonly Candidate[] | null) => hosts(all, 'v4').map((a) => a.split('.').slice(0, 3).join());
  const v6 = (all: readonly Candidate[] | null) => (
    hosts(all, 'v6').filter((a) => !linkLocal(a)).map((a) => groupsOf(a)?.slice(0, 4).join() ?? ''));
  const same = (a: string[], b: string[]) => (
    a.length === 0 || b.length === 0 ? 'none to compare' : yes(a.some((net) => net !== '' && b.includes(net))));
  return [
    `this: ${list(here)}`,
    `other: ${there ? list(there) : 'no code'}`,
    `same IPv4 /24: ${same(v4(here), v4(there))}`,
    `same IPv6 /64: ${same(v6(here), v6(there))}`,
    `fe80 on both: ${yes([here, there].every((all) => hosts(all, 'v6').some(linkLocal)))}`,
  ];
}

/**
 * The class of an address. Of one that the browser keeps to itself, only the other device's can be told, by the
 * number writeDescription() gave it: a port alone may be another candidate's.
 */
function classOf(entry: Entry, there: readonly Candidate[]): string {
  const { candidateType, foundation } = entry;
  const address = [entry.address, entry.ip].find((a) => typeof a === 'string' && a !== ''); // ip: the older name
  if (typeof address === 'string') return addressClass(address);
  if (entry.type !== 'remote-candidate' || typeof foundation !== 'string' || !/^[1-9]$/.test(foundation)) return '?';
  const numbered = there[Number(foundation) - 1];
  return numbered?.type === candidateType ? addressClass(numbered.address) : '?';
}

function endOf(candidate: Entry = {}, there: readonly Candidate[] = []): End {
  return {
    type: word('candidate', candidate.candidateType),
    protocol: word('protocol', candidate.protocol),
    network: classOf(candidate, there),
  };
}

/**
 * The entries of getStats(), which every browser fills in its own way: whatever is not there is told as such.
 * there: the candidates in the other device's code.
 */
export function statsOf(entries: readonly unknown[], there: readonly Candidate[] = []): Stats {
  const all = entries.filter(isEntry);
  const of = (type: string) => all.filter((e) => e.type === type);
  const byId = new Map(all.map((e) => [e.id, e]));
  const transports = of('transport');
  const chosen: unknown[] = transports.map((e) => e.selectedCandidatePairId).filter((id) => id !== undefined);
  const pairs = of('candidate-pair').map((e): PairStats => ({
    state: word('pair', e.state),
    nominated: typeof e.nominated === 'boolean' ? e.nominated : null,
    selected: e.selected === true || chosen.includes(e.id),
    local: endOf(byId.get(e.localCandidateId)),
    remote: endOf(byId.get(e.remoteCandidateId), there),
    counts: COUNTS.map((name) => count(e[name])),
  }));
  const activity = ({ counts }: PairStats) => counts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  return {
    pairs: pairs.sort((a, b) => activity(b) - activity(a)).slice(0, PAIRS_MAX),
    total: pairs.length,
    transports: transports.map((e) => ({
      dtls: word('dtls', e.dtlsState),
      dtlsRole: word('dtlsRole', e.dtlsRole),
      tls: word('tls', typeof e.tlsVersion === 'string' ? e.tlsVersion.toUpperCase() : null),
      cipher: typeof e.dtlsCipher === 'string' && /^TLS_[A-Z0-9_]{4,60}$/.test(e.dtlsCipher) ? e.dtlsCipher : '?',
      ice: word('ice', e.iceState),
      iceRole: word('iceRole', e.iceRole),
      selected: chosen.includes(e.selectedCandidatePairId),
      switches: count(e.selectedCandidatePairChanges),
    })),
    prflx: of('remote-candidate').some((e) => e.candidateType === 'prflx'),
  };
}

/** The browser and the system out of a user agent, without the rest of it. */
export function browserOf(userAgent: string): string {
  const names = userAgent.match(/\b(EdgiOS|EdgA?|OPR|SamsungBrowser|CriOS|FxiOS|Firefox|Chrome|Version|Safari)\/\d+(\.\d+)?/g) ?? [];
  const system = /Android \d+(\.\d+)?/.exec(userAgent) ?? /(iPhone )?OS \d+(_\d+)?/.exec(userAgent)
    ?? /Mac OS X \d+(_\d+)?|Windows NT \d+\.\d+|CrOS|Linux/.exec(userAgent);
  return [...names, ...(system ? [system[0]] : [])].join(' ') || 'unknown';
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);
const yes = (value: boolean) => (value ? 'yes' : 'no');
const shown = (counts: readonly (number | null)[]) => counts.map((n) => n ?? '?');
const endText = ({ type, protocol, network }: End) => [type, protocol, network].join('/');

function pairText({ state, nominated, selected, local, remote, counts }: PairStats, i: number): string {
  const [sent, answered, heard, answers, out, back] = shown(counts);
  const marks = [nominated === null ? 'nominated?' : nominated ? 'nominated' : '', selected ? 'selected' : ''].filter(Boolean);
  return [
    `#${i + 1}`, state, ...marks, `${endText(local)} > ${endText(remote)}:`,
    `checks sent ${sent} answered ${answered}, received ${heard} answered ${answers}, bytes out ${out} in ${back}`,
  ].join(' ');
}

const transportText = (t: TransportStats) => `transport: dtls ${t.dtls}, role ${t.dtlsRole}, version ${t.tls}, cipher ${t.cipher}; `
  + `ice ${t.ice}, role ${t.iceRole}, selected pair ${yes(t.selected)}, changes ${t.switches ?? '?'}`;

function sampleText({ at, checks, dtls, ice }: Sample): string {
  const [sent, answered, heard, answers] = shown(checks);
  return `${seconds(at)}: ${sent}/${answered} ${heard}/${answers} dtls ${dtls} ice ${ice}`;
}

const NO_STATS: Record<StatsFault, string> = {
  missing: 'not offered by this browser', failed: 'the browser could not tell', slow: 'the browser did not answer',
};

function statsLines({ at, stats }: Measured): string[] {
  const head = `stats at ${seconds(at)} s:`;
  if (typeof stats === 'string') return [`${head} ${NO_STATS[stats]}`];
  const { pairs, total, transports, prflx } = stats;
  return [
    `${head} pairs ${total}${total > pairs.length ? ` (${pairs.length} shown)` : ''}, remote prflx ${yes(prflx)}`,
    ...transports.map(transportText),
    ...pairs.map(pairText),
  ];
}

/** What happened, for whoever looks for the cause. In English only; about: what names the browser and the build. */
export function traceLines(report: Report, about: readonly string[]): string[] {
  const { role, waited, accepts, hidden, changes, missed, samples, networks, lastPairs, stats } = report;
  const parts = [...new Set(changes.map((c) => c.part))];
  const newest = stats.at(-1)?.stats;
  const told = typeof newest === 'object' && newest.pairs.length > 0;
  const wait = waited === null ? 'none' : `${seconds(waited)} s`;
  return [
    ...about,
    role === 'guest' ? `guest, since the reply was made: ${wait}`
      : `host, from invitation to reply: ${wait}, replies used: ${accepts}`,
    ...networks,
    `page hidden: ${hidden ? 'yes' : 'never'}`,
    ...parts.map((part) => (
      `${part}: ${changes.filter((c) => c.part === part).map((c) => `${seconds(c.at)} ${c.state}`).join(', ')}`)),
    ...(missed > 0 ? [`changes left out: ${missed}`] : []),
    ...(samples.length > 0 ? ['second: checks sent/answered received/answered'] : []),
    ...samples.map(sampleText),
    ...stats.flatMap(statsLines),
    ...(lastPairs && !told ? [`last pairs, at ${seconds(lastPairs.at)} s:`, ...lastPairs.pairs.map(pairText)] : []),
  ];
}
