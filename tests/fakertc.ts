// A stand-in for the browser's RTCPeerConnection: pairs find each other by what their descriptions say.

type Schedule = (run: () => void, ms: number) => void;

export const HOME = [ // as Chrome writes them; the TCP one is of no use
  'a=candidate:1 1 udp 2122260223 192.168.1.23 54321 typ host generation 0 network-id 1 network-cost 10',
  'a=candidate:2 1 udp 2122202367 2001:db8:85a3::8a2e:370:7334 54322 typ host generation 0 network-id 2',
  'a=candidate:3 1 tcp 1518280447 192.168.1.23 9 typ host tcptype active generation 0',
  'a=candidate:4 1 udp 1686052607 203.0.113.77 61002 typ srflx raddr 192.168.1.23 rport 54321 generation 0',
];

const DELAY = 5; // ms, for whatever takes time
const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const random = (n: number) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * 64)]).join('');
const field = (sdp: string, name: string) => new RegExp(`^a=${name}:(.*)$`, 'm').exec(sdp)?.[1].trim();

export class FakeNet {
  peers: FakePeer[] = [];
  /** Whether two that know each other can also reach each other. */
  reachable = true;
  /** Whether the search for addresses ever says that it is over. */
  completes = true;
  candidates = HOME;
  /** What the peers were asked to do, in order; tests add what else has its place in it. */
  log: string[] = [];
  /** What getStats() tells. */
  stats: () => Promise<object[]> = async () => [];
  /** Runs what a peer made now will report; two pages in one process have globals of their own. */
  owner: (work: () => void) => void = (work) => work();

  constructor(readonly schedule: Schedule = (run, ms) => void setTimeout(run, ms)) {}

  /** The class for the global RTCPeerConnection. */
  get Peer(): new (config: RTCConfiguration) => FakePeer {
    const net = this;
    return class extends FakePeer {
      constructor(config: RTCConfiguration) {
        super(net, config);
      }
    };
  }

  /** The connection state of every open peer changes. */
  all(state: RTCPeerConnectionState): void {
    for (const peer of this.peers) if (peer.connectionState !== 'closed') peer.change(state);
  }
}

export class FakePeer extends EventTarget {
  connectionState: RTCPeerConnectionState = 'new';
  iceConnectionState: RTCIceConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'new';
  signalingState: RTCSignalingState = 'stable';
  localDescription: RTCSessionDescriptionInit | null = null;
  remote = '';
  channel!: FakeChannel;
  other: FakePeer | null = null;
  readonly dtls = Object.assign(new EventTarget(), { state: 'new' });
  readonly sctp = Object.assign(new EventTarget(), { state: 'connecting', transport: this.dtls });
  readonly owner: (work: () => void) => void;
  private readonly ufrag = random(4);
  private readonly pwd = random(24);
  private readonly print = Array.from({ length: 32 }, () => (
    Math.floor(Math.random() * 256).toString(16).padStart(2, '0').toUpperCase())).join(':');

  constructor(readonly net: FakeNet, readonly config: RTCConfiguration) {
    super();
    this.owner = net.owner;
    net.peers.push(this);
    net.log.push('peer');
  }

  createDataChannel(label: string, init: RTCDataChannelInit): FakeChannel {
    return (this.channel = new FakeChannel(this, label, init));
  }

  getStats = async () => new Map((await this.net.stats()).map((entry, i) => [i, entry]));

  createOffer = async () => ({ type: 'offer' as const, sdp: this.sdp('actpass', []) });

  createAnswer = async () => {
    if (this.signalingState !== 'have-remote-offer') throw new Error('no offer');
    return { type: 'answer' as const, sdp: this.sdp('active', []) };
  };

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    if (description.sdp !== this.sdp(description.type === 'offer' ? 'actpass' : 'active', [])) throw new Error('edited');
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
    this.iceGatheringState = 'gathering';
    this.net.log.push(description.type);
    this.net.schedule(() => {
      const sdp = this.sdp(description.type === 'offer' ? 'actpass' : 'active', this.net.candidates);
      this.localDescription = { type: description.type, sdp };
      if (!this.net.completes) return;
      this.iceGatheringState = 'complete';
      this.net.log.push('gathered');
      this.owner(() => this.dispatchEvent(new Event('icegatheringstatechange')));
    }, DELAY);
  }

  async setRemoteDescription({ type, sdp = '' }: RTCSessionDescriptionInit): Promise<void> {
    if (type === 'answer' ? this.signalingState !== 'have-local-offer' : this.signalingState !== 'stable') {
      throw new DOMException('wrong state', 'InvalidStateError');
    }
    if (!sdp.endsWith('\r\n') || !/^m=application 9 UDP\/DTLS\/SCTP webrtc-datachannel\r$/m.test(sdp)) throw new Error('bad sdp');
    this.remote = sdp;
    this.signalingState = type === 'offer' ? 'have-remote-offer' : 'stable';
    this.net.schedule(() => this.find(), DELAY);
  }

  close(): void {
    if (this.connectionState === 'closed') return;
    this.connectionState = this.iceConnectionState = 'closed'; // without an event, as in a browser
    this.channel.readyState = 'closed';
    const { other } = this;
    if (other) this.net.schedule(() => other.channel.end(), DELAY);
  }

  change(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.iceConnectionState = state === 'connecting' ? 'checking' : state;
    for (const type of ['iceconnectionstatechange', 'connectionstatechange']) this.owner(() => this.dispatchEvent(new Event(type)));
  }

  /** The encryption goes into another state, perhaps with an error. */
  secure(state: string, error?: object): void {
    this.dtls.state = state;
    this.owner(() => this.dtls.dispatchEvent(new Event('statechange')));
    if (error) this.owner(() => this.dtls.dispatchEvent(Object.assign(new Event('error'), { error })));
  }

  private knows(peer: FakePeer): boolean {
    return field(this.remote, 'ice-ufrag') === peer.ufrag && field(this.remote, 'ice-pwd') === peer.pwd
      && field(this.remote, 'fingerprint') === `sha-256 ${peer.print}` && /^a=candidate:/m.test(this.remote);
  }

  private find(): void {
    const other = this.net.peers.find((p) => p !== this && p.connectionState !== 'closed' && p.knows(this) && this.knows(p));
    if (!other || this.connectionState !== 'new') return;
    const pair: FakePeer[] = [this, other];
    if (!this.net.reachable) return pair.forEach((p) => p.change('failed'));
    this.other = other;
    other.other = this;
    for (const p of pair) p.change('connected');
    for (const p of pair) p.channel.start();
  }

  private sdp(setup: string, candidates: string[]): string {
    return [
      'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', ...candidates,
      `a=ice-ufrag:${this.ufrag}`, `a=ice-pwd:${this.pwd}`, 'a=ice-options:trickle',
      `a=fingerprint:sha-256 ${this.print}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', '',
    ].join('\r\n');
  }
}

export class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';

  constructor(private readonly peer: FakePeer, readonly label: string, readonly init: RTCDataChannelInit) {
    super();
  }

  private get far(): FakeChannel {
    return this.peer.other!.channel;
  }

  start(): void {
    this.readyState = 'open';
    this.peer.owner(() => this.dispatchEvent(new Event('open')));
  }

  /** Anything, as another program could send it. */
  send(data: unknown): void {
    if (this.readyState !== 'open') throw new DOMException('not open', 'InvalidStateError');
    const { far } = this;
    this.peer.net.schedule(() => {
      // Lost when the connection itself was closed before it could leave.
      if (this.peer.connectionState === 'closed' || far.readyState !== 'open') return;
      far.peer.owner(() => far.dispatchEvent(Object.assign(new Event('message'), { data })));
    }, DELAY);
  }

  close(): void {
    if (this.readyState !== 'open') return;
    this.readyState = 'closing';
    const far = this.peer.other?.channel; // a test may open one side alone
    this.peer.net.schedule(() => [far, this].forEach((c) => c?.end()), DELAY);
  }

  end(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.peer.owner(() => this.dispatchEvent(new Event('close')));
  }
}
