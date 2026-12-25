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
  ice: RTCIceConnectionState;
  connection: RTCPeerConnectionState;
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
  family: 'v4' | 'v6' | 'name' | '?';
  vpn: boolean;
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

/** A state as browsers name them; anything else, which might be an address or a key, is not let through. */
export const word = (value: unknown): string => (typeof value === 'string' && /^[a-z][a-z-]{1,24}$/.test(value) ? value : '?');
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
  return [word(told.errorDetail), ...numbers].join(' ');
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
    dtls: word(transport?.dtlsState),
    ice: word(transport?.iceState),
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

function endOf(candidate: Entry = {}): End {
  const address = candidate.address ?? candidate.ip; // the older name
  const known = typeof address === 'string' && address !== '' ? address : null;
  const family = !known ? '?' : known.includes(':') ? 'v6' : /^\d+(\.\d+){3}$/.test(known) ? 'v4' : 'name';
  return {
    type: word(candidate.candidateType),
    protocol: word(candidate.protocol),
    family,
    vpn: known !== null && (family === 'v4' || family === 'v6') && inVpnRange({ kind: family, address: known }),
  };
}

/** The entries of getStats(), which every browser fills in its own way: whatever is not there is told as such. */
export function statsOf(entries: readonly unknown[]): Stats {
  const all = entries.filter(isEntry);
  const of = (type: string) => all.filter((e) => e.type === type);
  const byId = new Map(all.map((e) => [e.id, e]));
  const transports = of('transport');
  const chosen: unknown[] = transports.map((e) => e.selectedCandidatePairId).filter((id) => id !== undefined);
  const pairs = of('candidate-pair').map((e): PairStats => ({
    state: word(e.state),
    nominated: typeof e.nominated === 'boolean' ? e.nominated : null,
    selected: e.selected === true || chosen.includes(e.id),
    local: endOf(byId.get(e.localCandidateId)),
    remote: endOf(byId.get(e.remoteCandidateId)),
    counts: COUNTS.map((name) => count(e[name])),
  }));
  const activity = ({ counts }: PairStats) => counts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const matching = (value: unknown, shape: RegExp) => (typeof value === 'string' && shape.test(value) ? value : '?');
  return {
    pairs: pairs.sort((a, b) => activity(b) - activity(a)).slice(0, PAIRS_MAX),
    total: pairs.length,
    transports: transports.map((e) => ({
      dtls: word(e.dtlsState),
      dtlsRole: word(e.dtlsRole),
      tls: matching(e.tlsVersion, /^[0-9A-F]{4}$/i),
      cipher: matching(e.dtlsCipher, /^TLS_[A-Z0-9_]{4,60}$/),
      ice: word(e.iceState),
      iceRole: word(e.iceRole),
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
const endText = ({ type, protocol, family, vpn }: End) => [type, protocol, family, ...(vpn ? ['vpn'] : [])].join('/');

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
  const { role, waited, accepts, hidden, changes, missed, samples, stats } = report;
  const parts = [...new Set(changes.map((c) => c.part))];
  const wait = waited === null ? 'none' : `${seconds(waited)} s`;
  return [
    ...about,
    role === 'guest' ? `guest, since the reply was made: ${wait}`
      : `host, from invitation to reply: ${wait}, replies used: ${accepts}`,
    `page hidden: ${hidden ? 'yes' : 'never'}`,
    ...parts.map((part) => (
      `${part}: ${changes.filter((c) => c.part === part).map((c) => `${seconds(c.at)} ${c.state}`).join(', ')}`)),
    ...(missed > 0 ? [`changes left out: ${missed}`] : []),
    ...(samples.length > 0 ? ['second: checks sent/answered received/answered'] : []),
    ...samples.map(sampleText),
    ...stats.flatMap(statsLines),
  ];
}
