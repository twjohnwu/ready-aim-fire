import { Block } from '../src/contract';
import type { MatchConfig, ShellId, Sim, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { exactAim } from '../src/sim/computer';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { refreshVehicle } from '../src/sim/vehicle';

export const IDLE = { x: 0, z: 0 };
/** High enough to miss every percentage roll. */
export const NEVER = 0.999;

/** Limit for a measured time: ten times as much on a CI runner, which is slow and shares its processor. */
export const msLimit = (ms: number): number => (import.meta.env.CI ? 10 * ms : ms);

export interface Rig {
  sim: Sim;
  /** Rolls returned next, in order; after that every roll is NEVER. */
  force(...rolls: number[]): void;
  rollsLeft(): number;
}

/** A match on flat open ground with a forced random sequence. */
export function rig(
  playerVehicle: VehicleId, computerVehicle: VehicleId, playerShell: ShellId = 'shell',
  extra: Partial<MatchConfig> = {},
): Rig {
  const seeded = mulberry32(7);
  let forced: number[] | null = null;
  const rng = () => (forced ? forced.shift() ?? NEVER : seeded());
  const sim = createMatch({ playerVehicle, computerVehicle, playerShell, seed: 7, map: 'forest', ...extra }, rng);
  const { terrain, player, computer } = sim.state;
  terrain.height.fill(3);
  terrain.kind.fill(Block.Grass);
  forced = [];
  player.brokenDown = false;
  refreshVehicle(player, terrain);
  refreshVehicle(computer, terrain);
  sim.step(0, IDLE);
  return {
    sim,
    force: (...rolls) => { forced = rolls; },
    rollsLeft: () => forced?.length ?? 0,
  };
}

export function aimAt(sim: Sim, target: VehicleState = sim.state.computer): void {
  const { player, terrain, playerShell } = sim.state;
  const aim = exactAim(player, target, playerShell, terrain);
  sim.setAim(aim.yaw, aim.pitch);
}

/** Steps until the predicate holds and returns all events on the way. */
export function runUntil(sim: Sim, done: () => boolean, seconds = 40): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < seconds * 60 && !done(); i++) events.push(...sim.step(1 / 60, IDLE));
  if (!done()) throw new Error('condition not reached in time');
  return events;
}

/** Fires the player's shot from the move phase and runs until it has resolved. */
export function shoot(sim: Sim, target?: VehicleState): SimEvent[] {
  sim.endMove();
  aimAt(sim, target);
  sim.fire();
  return runUntil(sim, () => sim.state.phase !== 'flight' || sim.state.projectiles.length === 0);
}

export function ofType<T extends SimEvent['type']>(events: SimEvent[], type: T): Extract<SimEvent, { type: T }>[] {
  return events.filter((e): e is Extract<SimEvent, { type: T }> => e.type === type);
}
