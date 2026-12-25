// The renderer's time scale. The rules never see it: only effects, shots, camera and scenery slow down.

/** Slowest speed, as a share of normal. */
export const SLOW_SCALE = 0.25;
/** Real seconds to slow down, and to come back to normal. */
export const EASE_IN = 0.2;
export const EASE_OUT = 0.4;

const smooth = (t: number) => t * t * (3 - 2 * t);

export class SlowMotion {
  /** 1 is normal speed. */
  scale = 1;
  private running = false;
  /** Real seconds since the start, when the way back begins, and the scale it begins from. */
  private age = 0;
  private outAt = 0;
  private outFrom = SLOW_SCALE;

  get active(): boolean {
    return this.running;
  }

  /** Slows down now and is back at normal speed after `seconds` of real time. */
  start(seconds: number): void {
    this.running = true;
    this.age = 0;
    this.outAt = Math.max(EASE_IN, seconds - EASE_OUT);
    this.outFrom = SLOW_SCALE;
    this.scale = 1;
  }

  /** Begins the way back to normal speed now, unless it has begun. */
  release(): void {
    if (!this.running || this.age >= this.outAt) return;
    this.outAt = this.age;
    this.outFrom = this.scale;
  }

  /** Normal speed at once. */
  cancel(): void {
    this.running = false;
    this.scale = 1;
  }

  /** Moves on by `dt` real seconds and returns how much slowed time that is. */
  advance(dt: number): number {
    if (!this.running) return dt;
    const before = this.scale;
    this.age += dt;
    const out = (this.age - this.outAt) / EASE_OUT;
    // Frame times add up to a hair less than the whole.
    if (out >= 1 - 1e-9) this.cancel();
    else if (out >= 0) this.scale = this.outFrom + (1 - this.outFrom) * smooth(out);
    else this.scale = 1 + (SLOW_SCALE - 1) * smooth(Math.min(1, this.age / EASE_IN));
    return (dt * (before + this.scale)) / 2;
  }
}
