import type { DriveInput, MatchConfig, ShellId, Sim, SimEvent, VehicleId } from '../src/contract';
import { createSim, VEHICLES } from '../src/sim';
import { computerAim } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { IDLE } from './helpers';

export const SELECTABLE = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
const FAVOURITE: Partial<Record<VehicleId, ShellId>> = { ballista: 'lance', mangonel: 'rooster', trebuchet: 'boulder' };

/**
 * The scripted player: aims with the easy computer's own aiming on a random source of its own, and fires
 * one shell all match, the one its vehicle has an instant-kill bonus for or else the Molotov. It drives
 * for half a second at the start of its turns when given a direction, and never during the enemy's shot.
 */
export function playScript(
  config: Omit<MatchConfig, 'playerShell'>, move: DriveInput = IDLE, watch: (sim: Sim, events: SimEvent[]) => void = () => {},
): { sim: Sim; events: SimEvent[] } {
  const sim = createSim({ ...config, playerShell: FAVOURITE[config.playerVehicle] ?? 'molotov' });
  const { state } = sim;
  const rng = mulberry32(config.seed ^ 0x5eed);
  const events: SimEvent[] = [];
  const step = (input: DriveInput) => {
    const now = sim.step(1 / 30, input);
    events.push(...now);
    watch(sim, now);
  };
  for (let time = 0; state.phase !== 'over' && time < 3600; time += 1 / 30) {
    if (state.turn === 'player' && state.phase === 'move') {
      if (move !== IDLE) for (let i = 0; i < 15; i++) step(move);
      sim.endMove();
      const aim = computerAim(rng, state.player, state.computer, state.playerShell, state.terrain);
      sim.setAim(aim.yaw, aim.pitch);
      sim.fire();
    }
    step(IDLE);
  }
  return { sim, events };
}

/** FNV-1a over the event log. */
export function digest(events: SimEvent[]): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(events)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}
