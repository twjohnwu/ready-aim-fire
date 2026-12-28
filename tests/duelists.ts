// Scripted humans for the two-player tests.
import type { DriveInput, MatchState, Sim } from '../src/contract';
import type { Lockstep } from '../src/net/lockstep';
import type { MatchSetup } from '../src/net/protocol';
import { exactAim } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { SELECTABLE } from './script';

const SHELL_IDS = ['shell', 'lance', 'boulder', 'rooster', 'beam', 'bomb1910', 'molotov'] as const;

/**
 * Plays one side from what that side sees: drives a little, aims near the other vehicle, now and then
 * changes shells, and dodges. Returns the stick for the coming step. What it does depends on its
 * device's frames, as with a human, and its random source has nothing to do with the rules'.
 */
export function createDuelist(seed: number, spread = 0.02): (sim: Sim, dt: number) => DriveInput {
  const rng = mulberry32(seed);
  let turn = -1;
  let left = 0;
  let way: DriveInput = { x: 0, z: 0 };
  /** Seconds until it looks whether its last act has come to anything. */
  let wait = 0;
  const newWay = (seconds: number) => {
    const yaw = rng() * Math.PI * 2;
    way = { x: Math.sin(yaw), z: Math.cos(yaw) };
    left = seconds;
  };
  return (sim, dt) => {
    const { state } = sim;
    if (state.turnNumber !== turn) {
      turn = state.turnNumber;
      wait = 0;
      newWay(rng() * 0.5);
    }
    left -= dt;
    wait -= dt;
    if (state.turn === 'computer') return state.phase === 'flight' ? way : { x: 0, z: 0 };
    if (left > 0 && state.phase === 'move') return way;
    if (wait <= 0) act(sim, state);
    return { x: 0, z: 0 };
  };

  function act(sim: Sim, state: MatchState): void {
    wait = 0.7; // more than any delay on the way
    if (state.phase === 'move') {
      if (rng() < 0.2) sim.changeShell(SHELL_IDS[Math.floor(rng() * SHELL_IDS.length)]);
      sim.endMove();
    } else if (state.phase === 'aim') {
      const { player, computer, playerShell, terrain } = state;
      const aim = exactAim(player, computer, playerShell, terrain);
      sim.setAim(aim.yaw + (rng() - 0.5) * spread, aim.pitch + (rng() - 0.5) * spread);
      if (playerShell === 'beam' && state.beamCooldown.player > 0) sim.passTurn();
      else sim.fire();
    }
  }
}

/** Any two vehicles and shells, from the seed. */
export function randomSetup(seed: number): MatchSetup {
  const rng = mulberry32(seed ^ 0x77);
  const pick = () => ({
    vehicle: SELECTABLE[Math.floor(rng() * SELECTABLE.length)], shell: SHELL_IDS[Math.floor(rng() * SHELL_IDS.length)],
  });
  return { seed, host: seed % 2 ? 'player' : 'computer', delay: 6, player: pick(), computer: pick() };
}

/** Time that moves only when told, for the messages under way and the two devices. */
export class Clock {
  now = 0; // ms
  private queue: { at: number; order: number; run: () => void }[] = [];
  private order = 0;

  after = (run: () => void, ms: number): void => {
    this.queue.push({ at: this.now + ms, order: this.order++, run });
  };

  /** Runs everything due up to `until`, in time order. */
  to(until: number): void {
    for (let i = 0; ; i++) {
      if (i > 100_000) throw new Error('messages without end'); // each one answered by another
      this.queue.sort((a, b) => a.at - b.at || a.order - b.order);
      if (!this.queue.length || this.queue[0].at > until) break;
      const next = this.queue.shift()!;
      this.now = Math.max(this.now, next.at);
      next.run();
    }
    this.now = until;
  }
}

/** Tells of the number and the hash of every tick that this device reckons from now on, as the match notes them. */
export function watchTicks(match: Lockstep, onTick: (tick: number, hash: number) => void): void {
  const { ours } = match as unknown as { ours: Map<number, number> };
  const note = ours.set.bind(ours);
  ours.set = (tick, hash) => {
    onTick(tick, hash);
    return note(tick, hash);
  };
}

/** Each tick's hash, as long as no two answers for one tick differ. */
export function recordTicks(match: Lockstep): Map<number, number> {
  const ticks = new Map<number, number>();
  watchTicks(match, (tick, hash) => void ticks.set(tick, hash));
  return ticks;
}
