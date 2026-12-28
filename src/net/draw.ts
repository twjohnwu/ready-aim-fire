// What a player may leave to chance, and the draws of it. Between two devices only the host draws, at the start
// of a match, from the seed of that match, and sends what came out (session.ts). Against the computer the game
// draws from the seed it has made for the match.
import type { MapId, ShellId, VehicleId } from '../contract';
import { BASE_DAMAGE } from '../sim/damage';
import { SHELLS, VEHICLES } from '../sim/data';
import { mulberry32, type Rng } from '../sim/rng';
import { MAP_IDS } from '../sim/terrain';
import type { Pick } from './protocol';

export type Chosen<T> = T | 'random';

/** What a player asks for. */
export interface Wish {
  vehicle: Chosen<VehicleId>;
  shell: Chosen<ShellId>;
}

export const RANDOM: Wish = { vehicle: 'random', shell: 'random' };

export const CHOOSABLE: readonly VehicleId[] = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);

/** What a random shell is drawn from. Every vehicle may use every shell; one that did no damage is left out. */
export const DAMAGING_SHELLS: readonly ShellId[] = (Object.keys(SHELLS) as ShellId[]).filter((id) => BASE_DAMAGE[id] > 0);

/** Apart from the rolls of the rules, which begin from the same seed. */
export const drawsOf = (seed: number): Rng => mulberry32(seed ^ 0x5eed);

const any = <T>(list: readonly T[], rng: Rng): T => list[Math.floor(rng() * list.length)];

/** The vehicle first, then the shell. */
export function drawPick({ vehicle, shell }: Wish, rng: Rng): Pick {
  return {
    vehicle: vehicle === 'random' ? any(CHOOSABLE, rng) : vehicle,
    shell: shell === 'random' ? any(DAMAGING_SHELLS, rng) : shell,
  };
}

export const drawMap = (rng: Rng): MapId => any(MAP_IDS, rng);

/** An "All random" match, for the two sides of the rules: the guest draws it too, to see that it is what the host has sent. */
export function drawAll(seed: number): { player: Pick; computer: Pick; map: MapId } {
  const draws = drawsOf(seed);
  return { player: drawPick(RANDOM, draws), computer: drawPick(RANDOM, draws), map: drawMap(draws) };
}
