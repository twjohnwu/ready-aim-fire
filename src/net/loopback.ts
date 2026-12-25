// Two joined ends inside one page: for tests, and for trying the mode without a second device.
import type { Link } from './link';

export interface LoopbackOptions {
  /** Milliseconds each message is on its way, asked anew for every one. Default 0. */
  delay?: () => number;
  /** How many earlier messages a faster one may overtake. Default 0: in order, as a Link promises. */
  overtake?: number;
  /** Runs `deliver` after that time. Default: the page's timer. */
  schedule?: (deliver: () => void, ms: number) => void;
}

export interface Loopback {
  host: Link;
  guest: Link;
  /** Holds back everything that would arrive, until it is called with false. */
  pause(on: boolean): void;
  /** Ends the link without a word; what is on its way is lost. */
  cut(): void;
}

class End implements Link {
  other!: End;
  private listener: ((message: unknown) => void) | null = null;
  private closed: (() => void) | null = null;
  private inbox: unknown[] = [];
  /** Sent to this end and not delivered yet, in the order of sending. */
  private coming: { text: string | null; arrived: boolean }[] = [];
  private open = true;
  /** The other side has ended the link, and its listener has yet to hear of it. */
  private ended = false;
  paused = false;

  constructor(private readonly options: Required<LoopbackOptions>) {}

  send(message: object): void {
    if (this.open) this.other.expect(JSON.stringify(message));
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.other.expect(null);
  }

  onMessage(listener: (message: unknown) => void): void {
    this.listener = listener;
    for (const message of this.inbox.splice(0)) listener(message);
  }

  onClose(listener: () => void): void {
    this.closed = listener;
    if (this.ended) this.tellEnd();
  }

  /** Something is on its way to this end; null stands for the end of the link. */
  private expect(text: string | null): void {
    const item = { text, arrived: false };
    this.coming.push(item);
    this.options.schedule(() => {
      item.arrived = true;
      this.deliver();
    }, this.options.delay());
  }

  deliver(): void {
    while (!this.paused && this.open) {
      const at = this.coming.findIndex((item) => item.arrived);
      const held = at < 0 || at > this.options.overtake || (this.coming[at].text === null && at > 0);
      if (held) return;
      const [{ text }] = this.coming.splice(at, 1);
      if (text === null) this.end();
      else if (this.listener) this.listener(JSON.parse(text));
      else this.inbox.push(JSON.parse(text));
    }
  }

  end(): void {
    if (!this.open) return;
    this.open = false;
    this.coming.length = 0;
    this.ended = true;
    if (this.closed) this.tellEnd();
  }

  private tellEnd(): void {
    this.ended = false;
    this.closed?.();
  }
}

export function createLoopback(options: LoopbackOptions = {}): Loopback {
  const all: Required<LoopbackOptions> = {
    delay: () => 0, overtake: 0, schedule: (deliver, ms) => void setTimeout(deliver, ms), ...options,
  };
  const host = new End(all);
  const guest = new End(all);
  host.other = guest;
  guest.other = host;
  return {
    host,
    guest,
    pause(on) {
      host.paused = guest.paused = on;
      if (on) return;
      host.deliver();
      guest.deliver();
    },
    cut() {
      host.end();
      guest.end();
    },
  };
}
