// The match waits while the renderer plays a slow-motion scene, loads a machine that has fired
// or brings a large building down.

/** Real seconds after which one scene no longer holds the match, whatever the renderer says. */
export const HOLD_LIMIT = 4;

export class SceneHold {
  /** Real seconds the current scene has held the match. */
  private waited = 0;

  constructor(private readonly playing: () => boolean) {}

  /** True while the rules have to stand still. */
  get on(): boolean {
    return this.playing() && this.waited < HOLD_LIMIT;
  }

  /** Moves on by `dt` real seconds and returns whether the rules still wait. */
  pass(dt: number): boolean {
    this.waited = this.playing() ? this.waited + dt : 0;
    return this.on;
  }
}
