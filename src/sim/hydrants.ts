// The fire hydrants of a map, one to a cell, and the jets of water of those that have burst. MatchState.hydrants has both; the rest
// of the rules asks Terrain.jets, which follows from it. A hydrant stops and covers nothing, but one that is whole lights the fuse of a 1910 shell that touches it. Its jet stops all that flies or rolls but the beam,
// and puts out what burns beside it.
import { MAP_W } from '../contract';
import type { MatchState, Side, Terrain, Vec3, VehicleState } from '../contract';
import { BURNING_TURNS } from './burning';
import type { Stage } from './damage';
import { VEHICLES } from './data';
import { entry, exit } from './obstacles';
import type { Spot } from './terrain';
import * as trig from './trig';
import { distanceToCell } from './vehicle';

/** From the turn in which a hydrant bursts to the one as which begins its jet has ended: two whole turns between them, as for burning ground. */
export const JET_TURNS = BURNING_TURNS;
/** From the ground of its cell, all of which it takes up; not below that, where a crater beside it is deeper. */
export const JET_HIGH = 6;
/** What one that is whole takes up about the middle of its cell, as it is drawn: from where to where along x and z, and how high. */
export const HYDRANT_SHAPE = { x: [-0.4375, 0.4375], z: [-0.375, 0.375], high: 0.9375 } as const;
/** Blocks from its cell to the hull of a vehicle that it puts out, whatever the height. */
export const JET_REACH = 1;
/** Blocks above the ground of its cell up to which a shot without a blast, or a beam, that strikes a vehicle over it bursts it. */
export const STRIKE_HIGH = 3;

/** Those of a match on this map as it begins; nothing on a map without any. */
export const hydrantsOf = ({ hydrants }: { hydrants?: readonly number[] }): Pick<MatchState, 'hydrants'> => (
  hydrants ? { hydrants: { whole: [...hydrants], jets: [] } } : {}
);

/** Brings the terrain in line with the jets that run. One without any has no such field, as on every other map. */
export function renewJets({ terrain, hydrants }: Pick<MatchState, 'terrain' | 'hydrants'>): void {
  if (hydrants && hydrants.jets.length > 0) terrain.jets = hydrants.jets.map(({ cell }) => cell);
  else delete terrain.jets;
}

/** The same terrain without its jets. */
export const dry = ({ jets: _, ...terrain }: Terrain): Terrain => terrain;

/**
 * The one test of whether something that moves comes into a jet: where the straight way between two places first does, as the share of the
 * way, 0 when it begins in one, and the place, which is in the jet to the last digit: what goes on from there is lost whichever way it goes.
 */
export function firstJet({ jets, height }: Pick<Terrain, 'jets' | 'height'>, from: Vec3, to: Vec3): { share: number; pos: Vec3 } | null {
  if (!jets) return null; // asked at every step of every shot
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  let share = Infinity;
  let pos = from;
  for (const cell of jets) {
    const [x, z, low, high] = [cell % MAP_W, Math.floor(cell / MAP_W), height[cell], height[cell] + JET_HIGH];
    const enters = Math.max(0, entry(from.x, dx, x, x + 1), entry(from.y, dy, low, high), entry(from.z, dz, z, z + 1));
    const leaves = Math.min(1, exit(from.x, dx, x, x + 1), exit(from.y, dy, low, high), exit(from.z, dz, z, z + 1));
    if (enters > leaves || enters >= share) continue;
    share = enters;
    pos = { x: between(from.x + dx * share, x, x + 1), y: between(from.y + dy * share, low, high), z: between(from.z + dz * share, z, z + 1) };
  }
  return share === Infinity ? null : { share, pos };
}

const between = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

/** The same, unless what was `met` on that way comes no later. */
export function jetBefore(met: { share: number } | null, terrain: Terrain, from: Vec3, to: Vec3): ReturnType<typeof firstJet> {
  const jet = firstJet(terrain, from, to);
  return jet && met && met.share <= jet.share ? null : jet;
}

export const isInJet = (terrain: Terrain, pos: Vec3): boolean => firstJet(terrain, pos, pos) !== null;

/** The height that no jet reaches above. */
export const jetTop = ({ jets = [], height }: Terrain): number => jets.reduce((top, cell) => Math.max(top, height[cell] + JET_HIGH), 0);

/** Whether the jet of a hydrant on one of these cells reaches the hull. */
export const isSprayed = (cells: readonly number[] | undefined, { id, x, z }: Pick<VehicleState, 'id' | 'x' | 'z'>): boolean => (
  cells !== undefined && cells.some((cell) => distanceToCell(x, z, cell % MAP_W, Math.floor(cell / MAP_W)) <= VEHICLES[id].radius + JET_REACH)
);

/** The same anywhere on its way, straight from each of these places to the next one, not only at the end. */
export const isSprayedOn = (cells: readonly number[] | undefined, { id }: Pick<VehicleState, 'id'>, way: readonly Spot[]): boolean => (
  cells !== undefined && cells.some((cell) => way.some((to, i) => distanceOnWay(way[Math.max(0, i - 1)], to, cell) <= VEHICLES[id].radius + JET_REACH))
);

/** The least distance to a cell on the straight way between two places. */
function distanceOnWay(from: Spot, to: Spot, cell: number): number {
  const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
  const [dx, dz] = [to.x - from.x, to.z - from.z];
  const ends = Math.min(distanceToCell(from.x, from.z, x, z), distanceToCell(to.x, to.z, x, z));
  const long = dx * dx + dz * dz;
  if (ends === 0 || long === 0) return ends;
  if (Math.max(0, entry(from.x, dx, x, x + 1), entry(from.z, dz, z, z + 1)) <= Math.min(1, exit(from.x, dx, x, x + 1), exit(from.z, dz, z, z + 1))) return 0;
  // It passes beside the cell: nearest is an end of it, or the place on it that is nearest to a corner.
  return [[x, z], [x + 1, z], [x, z + 1], [x + 1, z + 1]].reduce((least, [cx, cz]) => {
    const share = between(((cx - from.x) * dx + (cz - from.z) * dz) / long, 0, 1);
    return Math.min(least, trig.hypot(from.x + dx * share - cx, from.z + dz * share - cz));
  }, ends);
}

/** Whether a jet puts out the ground of this cell: its own and all those around it, corner to corner too. */
export const isWetted = (jets: readonly number[] | undefined, cell: number): boolean => jets !== undefined && jets.some((jet) => (
  Math.abs((jet % MAP_W) - (cell % MAP_W)) <= 1 && Math.abs(Math.floor(jet / MAP_W) - Math.floor(cell / MAP_W)) <= 1
));

/** Puts out the vehicles and the ground that the jets reach, one that has `moved` anywhere on its way. Returns the sides whose fire that was. */
export function douse({ state, emit }: Stage, moved?: { v: VehicleState; way: readonly Spot[] }): Side[] {
  const { terrain: { jets }, burning, phase } = state;
  if (!jets) return [];
  const out = burning.filter(({ cell }) => isWetted(jets, cell)).map(({ cell }) => cell);
  if (out.length > 0) {
    state.burning = burning.filter(({ cell }) => !out.includes(cell));
    emit({ type: 'groundOut', cells: out });
  }
  return [state.player, state.computer].flatMap((v) => {
    if (v.burnStacks === 0 || v.hp === 0 || phase === 'over' || !(isSprayed(jets, v) || (moved?.v === v && isSprayedOn(jets, v, moved.way)))) return [];
    v.burnStacks = v.burnTurnsLeft = 0;
    emit({ type: 'burn', side: v.side, stacks: 0 });
    return [v.side];
  });
}

/** Those of the cells that a shot without a blast has struck, on the ground as on a vehicle, on which it bursts a hydrant from that high up. */
export const underStrike = ({ height }: Pick<Terrain, 'height'>, cells: readonly number[], { y }: Pick<Vec3, 'y'>): number[] => (
  cells.filter((cell) => y - height[cell] <= STRIKE_HIGH)
);

/** Those of these cells that have a whole hydrant get a jet instead, of which nobody is told: for a match, or a copy with a terrain of its own. Returns them. */
export function openJets(state: Pick<MatchState, 'terrain' | 'hydrants' | 'turnNumber'>, cells: readonly number[]): number[] {
  const { hydrants } = state;
  const burst = hydrants ? hydrants.whole.filter((cell) => cells.includes(cell)) : [];
  if (!hydrants || burst.length === 0) return [];
  const until = state.turnNumber + JET_TURNS;
  // New lists, as those that there were may be in a copy of the match too.
  state.hydrants = {
    whole: hydrants.whole.filter((cell) => !burst.includes(cell)),
    jets: [...hydrants.jets, ...burst.map((cell) => ({ cell, until }))].sort((a, b) => a.cell - b.cell),
  };
  renewJets(state);
  return burst;
}

/** Those of these cells that have a whole hydrant burst: from now on there is a jet, and no hydrant. Returns the sides that it puts out. */
export function burstHydrants(stage: Stage, cells: readonly number[]): Side[] {
  const { state, emit } = stage;
  const burst = openJets(state, cells);
  for (const cell of burst) emit({ type: 'hydrantBurst', cell, until: state.turnNumber + JET_TURNS });
  return burst.length > 0 ? douse(stage) : [];
}

/** As a turn begins: the jets whose time is over end, and the others put out what has come to burn beside them. */
export function runJets(stage: Stage): Side[] {
  const { state, emit } = stage;
  const { hydrants, turnNumber } = state;
  if (!hydrants) return [];
  const jets = hydrants.jets.filter(({ until }) => until > turnNumber);
  if (jets.length < hydrants.jets.length) {
    const cells = hydrants.jets.filter((jet) => !jets.includes(jet)).map(({ cell }) => cell);
    state.hydrants = { ...hydrants, jets };
    renewJets(state);
    emit({ type: 'jetEnded', cells });
  }
  return douse(stage);
}
