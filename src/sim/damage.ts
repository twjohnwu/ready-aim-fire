import type {
  DamageCause, MatchState, ShellId, Side, SimEvent, Vec3, VehicleId, VehicleState,
} from '../contract';
import { VEHICLES } from './data';
import { distanceToHull } from './hit';
import type { PartHit } from './hit';
import type { Rng } from './rng';
import type { World3 } from './terrain';
import { HAS_SHIELD, refreshVehicle } from './vehicle';

/** Everything the rules need to read or change during a match. */
export interface Arena {
  state: MatchState;
  world: World3;
  rng: Rng;
  emit(event: SimEvent): void;
  /** Set while damage lands on several vehicles at once: nobody has won until all of it is applied. */
  batch?: boolean;
}

export const BASE_DAMAGE: Record<ShellId, number> = {
  lance: 1000, boulder: 1000, rooster: 1000, shell: 1000, beam: 3000, bomb1910: 1000, molotov: 500,
};
export const BLAST_RADIUS: Record<ShellId, number> = {
  lance: 0, boulder: 2, rooster: 0, shell: 2, beam: 0, bomb1910: 5, molotov: 0,
};
export const BLAST_SHARE = 0.5;
const REFLECT_DAMAGE = 2000;
export const SHIELD_COOLDOWN = 2; // turns of the opponent, after the one of the reflection
const DODGE_COST = 10;
export const CRIT = 1.5;
export const BURN_TURNS = 4;
export const MAX_BURN_STACKS = 3;

const DODGE_CHANCE: Partial<Record<VehicleId, number>> = { howitzer: 0.1, mortar: 0.3 };
export const HALVES_DIRECT: ReadonlySet<VehicleId> = new Set<VehicleId>(['tiger2', 'quarryback']);

/** Chance that the machine gun stops this shell. */
export function blockChance(id: VehicleId, shell: ShellId): number {
  if (id === 'abrams') return shell === 'rooster' ? 0.3 : 0.1;
  if (id === 'runner' || id === 'quarryback') return shell === 'rooster' ? 0.3 : 0;
  return 0;
}

export function killChance(id: VehicleId, shell: ShellId): number {
  if (shell === 'lance') return id === 'ballista' ? 0.2 : 0.01;
  if (shell === 'boulder') return id === 'trebuchet' ? 0.2 : 0.01;
  if (shell === 'rooster') return id === 'mangonel' ? 0.1 : 0.01;
  return 0;
}

export function otherSide(side: Side): Side {
  return side === 'player' ? 'computer' : 'player';
}

function defeat(arena: Arena, v: VehicleState): void {
  const { state, emit } = arena;
  if (v.id === 'runner') {
    const bike = VEHICLES.runnerBike;
    v.id = bike.id;
    v.hp = v.maxHp = bike.maxHp;
    v.wheelsHit = new Array<boolean>(bike.wheels).fill(false);
    v.burnStacks = 0;
    v.burnTurnsLeft = 0;
    refreshVehicle(v, state.terrain);
    emit({ type: 'transform', side: v.side, to: bike.id });
    return;
  }
  if (!arena.batch) decideWinner(arena);
}

/** A side at 0 HP has lost. When both are, the side whose turn it is wins. */
function decideWinner(arena: Arena): void {
  const { state } = arena;
  if (state.phase === 'over') return;
  const active = state.turn;
  const other = otherSide(active);
  if (state[other].hp === 0) endMatch(arena, active);
  else if (state[active].hp === 0) endMatch(arena, other);
}

/** Damage of one step, such as a blast or a burn tick: all of it is applied, then the winner is decided. */
export function damageBatch(arena: Arena, deal: () => void): void {
  arena.batch = true;
  deal();
  arena.batch = false;
  decideWinner(arena);
}

export function endMatch(arena: Arena, winner: Side): void {
  const { state, emit } = arena;
  state.phase = 'over';
  state.winner = winner;
  state.projectiles.length = 0;
  emit({ type: 'phase', turn: state.turn, phase: 'over' });
  emit({ type: 'over', winner });
}

/** HP left after a loss. Pellet damage is a fraction, so rounding noise near a whole number is dropped. */
function hpAfter(hp: number, amount: number): number {
  const left = Math.max(0, hp - amount);
  const whole = Math.round(left);
  return Math.abs(left - whole) < 1e-6 ? whole : left;
}

interface DamageDetail {
  part?: PartHit['role'];
  crit?: boolean;
  halved?: boolean;
}

export function applyDamage(
  arena: Arena, v: VehicleState, amount: number, cause: DamageCause, detail: DamageDetail = {},
): void {
  if (arena.state.phase === 'over') return;
  v.hp = hpAfter(v.hp, amount);
  arena.emit({
    type: 'damage', side: v.side, amount, cause, part: detail.part ?? null,
    crit: detail.crit ?? false, halved: detail.halved ?? false, hpAfter: v.hp,
  });
  if (v.hp === 0) defeat(arena, v);
}

/** Dodge skill, then machine gun. A stopped shot does nothing at all. */
export function isStopped(arena: Arena, v: VehicleState, shell: ShellId): boolean {
  const { rng, emit } = arena;
  const dodge = DODGE_CHANCE[v.id];
  if (dodge && v.energy > 0 && rng() < dodge) {
    v.energy = Math.max(0, v.energy - DODGE_COST);
    emit({ type: 'dodged', side: v.side });
    return true;
  }
  const block = blockChance(v.id, shell);
  if (block > 0 && rng() < block) {
    emit({ type: 'blocked', side: v.side });
    return true;
  }
  return false;
}

/** Damage of a direct hit that was neither dodged nor blocked. */
export function dealDirect(
  arena: Arena, v: VehicleState, part: PartHit, shot: { shell: ShellId; damage: number; proc: boolean; pos: Vec3 },
): void {
  const { emit, state } = arena;
  if (HAS_SHIELD.has(v.id)) emit({ type: 'shield', side: v.side });
  if (shot.proc) {
    emit({ type: 'procEffect', shell: shot.shell, pos: shot.pos });
    applyDamage(arena, v, v.hp, 'kill', { part: part.role });
    return;
  }

  const crit = part.role === 'barrel' || v.id === 'mortar';
  const halved = HALVES_DIRECT.has(v.id);
  const target = v.id;
  applyDamage(arena, v, shot.damage * (crit ? CRIT : 1) * (halved ? 0.5 : 1), 'direct', {
    part: part.role, crit, halved,
  });

  const { wheel } = part;
  if (wheel === undefined || v.id !== target || v.wheelsHit[wheel] || v.hp === 0) return;
  v.wheelsHit[wheel] = true;
  refreshVehicle(v, state.terrain);
  emit({ type: 'wheelHit', side: v.side, wheel });
}

/** Shield soldiers throw the beam back at the shooter, unless they did so a short while ago. */
export function reflectsBeam(v: VehicleState): boolean {
  return v.shieldTurns === 0;
}

export function reflectBeam(arena: Arena, shooter: VehicleState, target: VehicleState): void {
  arena.emit({ type: 'shield', side: target.side });
  target.shieldTurns = SHIELD_COOLDOWN;
  arena.emit({ type: 'shieldDown', side: target.side, turns: SHIELD_COOLDOWN });
  applyDamage(arena, shooter, REFLECT_DAMAGE, 'reflect');
}

/** Vehicles caught in a blast, the shooter's opponent first. */
export function blastVictims(
  state: MatchState, owner: Side, pos: Vec3, radius: number, directlyHit: VehicleState | null,
): VehicleState[] {
  if (radius <= 0) return [];
  return [state[otherSide(owner)], state[owner]]
    .filter((v) => v !== directlyHit && distanceToHull(v, pos) <= radius);
}

export function igniteVehicle(arena: Arena, v: VehicleState): void {
  if (arena.state.phase === 'over') return;
  v.burnStacks = Math.min(MAX_BURN_STACKS, v.burnStacks + 1);
  v.burnTurnsLeft = BURN_TURNS;
  arena.emit({ type: 'burn', side: v.side, stacks: v.burnStacks });
}

export const burnDamage = (stacks: number): number => 100 + stacks * 100;

/** One burn tick, run at the start of every turn of either side. */
export function tickBurn(arena: Arena, v: VehicleState): void {
  if (v.burnStacks === 0 || arena.state.phase === 'over') return;
  const id = v.id;
  applyDamage(arena, v, burnDamage(v.burnStacks), 'burn');
  if (v.id !== id || v.hp === 0) return;
  v.burnTurnsLeft -= 1;
  if (v.burnTurnsLeft > 0) return;
  v.burnStacks = 0;
  arena.emit({ type: 'burn', side: v.side, stacks: 0 });
}
