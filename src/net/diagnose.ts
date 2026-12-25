// What a failed connection can tell the players: which kinds of addresses the two devices had to offer.
// Only counts and yes or no, never an address: the text is read out or sent on.
import type { Candidate } from './signal';

/** The addresses in one code. Which family a hidden one is of cannot be told. */
export interface Reach {
  /** Addresses in the own network as they are. */
  real: number;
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
}

export function reachOf(candidates: readonly Candidate[]): Reach {
  const hosts = candidates.filter((c) => c.type === 'host');
  const hidden = hosts.filter((c) => c.kind === 'mdns').length;
  return {
    real: hosts.length - hidden,
    hidden,
    public: candidates.some((c) => c.type === 'srflx'),
    v4: candidates.some((c) => c.kind === 'v4'),
    v6: candidates.some((c) => c.kind === 'v6'),
  };
}
