import type {
  DamageCause, MatchState, ShellId, Side, SimEvent, Vec3, VehicleId, VehicleState,
} from '../contract';
import { VEHICLES } from './data';
import type { PartHit } from './hit';
import type { Rng } from './rng';
import { blastReaches } from './roof';
import type { World3 } from './terrain';
import { HAS_SHIELD, refreshVehicle } from './vehicle';

/** Whose doing something is: that of a side, or of the map. */
export type Cause = Side | 'field';
export type Fires = Partial<Record<Side, Cause>>;

/** Everything the rules need to read or change during a match. */
export interface Arena {
  state: MatchState;
  world: World3;
  rng: Rng;
  emit(event: SimEvent): void;
  /** Set while damage lands on several vehicles at once: nobody has won until all of it is applied. */
  batch?: boolean;
  /** Who has lit the vehicle of each side first, of the fire that is on it. It counts for just those that are isOnFire(): what an older fire has left here is overwritten by the next. */
  fires?: Fires;
}

/** As much of it as breaking what lies on the ground takes. */
export type Stage = Pick<Arena, 'state' | 'emit'>;

export const BASE_DAMAGE: Record<ShellId, number> = {
  lance: 1000, boulder: 1000, rooster: 1000, shell: 1000, beam: 3000, bomb1910: 1000, molotov: 500,
  mjolnir: 1000, sword: 1000,
};
export const BLAST_RADIUS: Record<ShellId, number> = {
  lance: 0, boulder: 2, rooster: 0, shell: 2, beam: 0, bomb1910: 5, molotov: 0,
  mjolnir: 0, sword: 0,
};
export const BLAST_SHARE = 0.5;
export const SHOCK_RADIUS = 5; // Mjölnir, measured as a blast is
const MANGONEL_SHOCK_RADIUS = 3; // of each of its hammers
export const SHOCK_CHANCE = 0.3;
export const REFLECT_DAMAGE = 2000;
export const SHIELD_COOLDOWN = 2; // turns of the opponent, after the one of the reflection
export const DODGE_COST = 5;
export const CRIT = 1.5;
/** What heavy armor lets through of a direct hit. */
export const HALVED_SHARE = 0.5;
export const BURN_TURNS = 4;
export const MAX_BURN_STACKS = 3;
/** What a fire takes more off a wooden vehicle each turn, however many stacks it has. */
export const WOOD_BURN = 50;

export const DODGE_CHANCE: Partial<Record<VehicleId, number>> = { howitzer: 0.1, mortar: 0.3 };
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

export const shockRadius = (id: VehicleId): number => (id === 'mangonel' ? MANGONEL_SHOCK_RADIUS : SHOCK_RADIUS);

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

/** A side at 0 HP has lost. When both are, the side whose turn it is wins, but by `lots` either of them, each as likely. */
function decideWinner(arena: Arena, lots = false): void {
  const { state, rng } = arena;
  if (state.phase === 'over') return;
  const active = state.turn;
  const other = otherSide(active);
  if (lots && state[active].hp === 0 && state[other].hp === 0) return endMatch(arena, rng() < 0.5 ? 'player' : 'computer', true);
  if (state[other].hp === 0) endMatch(arena, active);
  else if (state[active].hp === 0) endMatch(arena, other);
}

/**
 * Damage of one step, such as a blast or a burn tick: all of it is applied, then the winner is decided. Of one batch within
 * another that is done as the outer one ends. `lots`: it is nobody's doing, so when it takes both sides the winner is drawn.
 */
export function damageBatch(arena: Arena, deal: () => void, lots = false): void {
  const { batch: isWithin = false } = arena;
  arena.batch = true;
  deal();
  arena.batch = isWithin;
  if (!isWithin) decideWinner(arena, lots);
}

/** `lots`: both sides are destroyed, and it was drawn. */
export function endMatch(arena: Arena, winner: Side, lots = false): void {
  const { state, emit } = arena;
  state.phase = 'over';
  state.winner = winner;
  state.projectiles.length = 0;
  emit({ type: 'phase', turn: state.turn, phase: 'over' });
  emit({ type: 'over', winner, ...(lots && { lots }) });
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
  arena: Arena, v: VehicleState, amount: number, cause: DamageCause, by: Cause, detail: DamageDetail = {},
): void {
  if (arena.state.phase === 'over') return;
  v.hp = hpAfter(v.hp, amount);
  arena.emit({
    type: 'damage', side: v.side, amount, cause, part: detail.part ?? null,
    crit: detail.crit ?? false, halved: detail.halved ?? false, hpAfter: v.hp, by,
  });
  if (v.hp === 0) defeat(arena, v);
}

/**
 * It has come to be over deep water, or over water that it cannot leave: gone with all that it has left, and with the
 * motorbike of a Kamikaze Tank, so this is no applyDamage(). Who has won is told as after any damage. So too one that has fallen
 * with its deck where there is no room for it on the ground: `cause`.
 */
export function drown(arena: Arena, v: VehicleState, by: Cause, cause: 'drowned' | 'fell' = 'drowned'): void {
  if (arena.state.phase === 'over' || v.hp === 0) return;
  const amount = v.hp;
  v.hp = 0;
  arena.emit({ type: 'damage', side: v.side, amount, cause, part: null, crit: false, halved: false, hpAfter: 0, by });
  if (!arena.batch) decideWinner(arena);
}

/** The dodge skill. A paralysed vehicle does not use it. */
export function isDodged(arena: Arena, v: VehicleState): boolean {
  const { rng, emit } = arena;
  const dodge = DODGE_CHANCE[v.id];
  if (v.paralysis !== 'paralysed' && dodge && v.energy > 0 && rng() < dodge) {
    v.energy = Math.max(0, v.energy - DODGE_COST);
    emit({ type: 'dodged', side: v.side });
    return true;
  }
  return false;
}

/** The machine gun. A paralysed vehicle does not fire it. */
export function isBlocked(arena: Arena, v: VehicleState, shell: ShellId): boolean {
  const { rng, emit } = arena;
  const block = v.paralysis === 'paralysed' ? 0 : blockChance(v.id, shell);
  if (block > 0 && rng() < block) {
    emit({ type: 'blocked', side: v.side });
    return true;
  }
  return false;
}

/** Dodge skill, then machine gun. A stopped shot does nothing to the vehicle. */
export function isStopped(arena: Arena, v: VehicleState, shell: ShellId): boolean {
  return isDodged(arena, v) || isBlocked(arena, v, shell);
}

/** Damage of a direct hit that was neither dodged nor blocked. */
export function dealDirect(
  arena: Arena, v: VehicleState, part: PartHit, shot: { shell: ShellId; damage: number; proc: boolean; pos: Vec3; by: Cause },
): void {
  const { emit } = arena;
  if (HAS_SHIELD.has(v.id)) emit({ type: 'shield', side: v.side });
  if (shot.proc) {
    emit({ type: 'procEffect', shell: shot.shell, pos: shot.pos });
    applyDamage(arena, v, v.hp, 'kill', shot.by, { part: part.role });
    return;
  }

  const crit = part.role === 'barrel' || v.id === 'mortar';
  const halved = HALVES_DIRECT.has(v.id);
  const target = v.id;
  applyDamage(arena, v, shot.damage * (crit ? CRIT : 1) * (halved ? HALVED_SHARE : 1), 'direct', shot.by, {
    part: part.role, crit, halved,
  });

  if (part.wheel !== undefined && v.id === target) hitWheel(arena, v, part.wheel);
}

/** A wheel or track zone that is hit for the first time stops doing its part. */
export function hitWheel(arena: Pick<Arena, 'emit'> & { state: Pick<MatchState, 'terrain'> }, v: VehicleState, wheel: number): void {
  if (v.wheelsHit[wheel] || v.hp === 0) return;
  v.wheelsHit[wheel] = true;
  refreshVehicle(v, arena.state.terrain);
  arena.emit({ type: 'wheelHit', side: v.side, wheel });
}

/** Shield soldiers throw the beam back at the shooter, unless they did so a short while ago. */
export function reflectsBeam(v: VehicleState): boolean {
  return v.shieldTurns === 0;
}

export function reflectBeam(arena: Arena, shooter: VehicleState, target: VehicleState): void {
  arena.emit({ type: 'shield', side: target.side });
  target.shieldTurns = SHIELD_COOLDOWN;
  arena.emit({ type: 'shieldDown', side: target.side, turns: SHIELD_COOLDOWN });
  applyDamage(arena, shooter, REFLECT_DAMAGE, 'reflect', shooter.side);
}

/** Vehicles caught in a blast, the shooter's opponent first. */
export function blastVictims(
  state: MatchState, owner: Side, pos: Vec3, radius: number, directlyHit: VehicleState | null,
): VehicleState[] {
  if (radius <= 0) return [];
  return [state[otherSide(owner)], state[owner]]
    .filter((v) => v !== directlyHit && blastReaches(state.terrain, v, pos, radius));
}

/**
 * The shock of Mjölnir: no damage, but every living vehicle in reach, the shooter's too, may be paralysed.
 * The rolls come from the match's generator in the order of blastVictims, the shooter's opponent first, one for
 * each vehicle that can be paralysed and has had none from this throw yet (`rolled`, shared by its pellets).
 * A shot that has decided the match rolls nothing.
 */
export function shock(arena: Arena, owner: Side, pos: Vec3, rolled: Set<Side>): void {
  const { state, rng, emit } = arena;
  const radius = shockRadius(state[owner].id);
  emit({ type: 'shock', pos, radius });
  if (state.player.hp === 0 || state.computer.hp === 0) return; // the winner may not be named yet
  for (const v of blastVictims(state, owner, pos, radius, null)) {
    if (v.paralysis || rolled.has(v.side)) continue;
    rolled.add(v.side);
    if (rng() >= SHOCK_CHANCE) continue;
    v.paralysis = 'paralysed';
    emit({ type: 'paralysed', side: v.side });
  }
}

/** A fire that is on it already burns stronger and longer, and stays the doing of who has lit it first. */
export function igniteVehicle(arena: Arena, v: VehicleState, by: Cause): void {
  if (arena.state.phase === 'over') return;
  if (v.burnStacks === 0 && arena.fires) arena.fires[v.side] = by;
  v.burnStacks = Math.min(MAX_BURN_STACKS, v.burnStacks + 1);
  v.burnTurnsLeft = BURN_TURNS;
  arena.emit({ type: 'burn', side: v.side, stacks: v.burnStacks });
}

export const burnDamage = (id: VehicleId, stacks: number): number => 100 + stacks * 100 + (VEHICLES[id].wooden ? WOOD_BURN : 0);

/** Whether it is there and burns: for just as long it is told who has lit it. A wreck keeps the stacks that it had. */
export const isOnFire = ({ hp, burnStacks }: Pick<VehicleState, 'hp' | 'burnStacks'>): boolean => hp > 0 && burnStacks > 0;

export const causeOfFire = ({ fires }: Pick<Arena, 'fires'>, side: Side): Cause => fires?.[side] ?? 'field';

/** One burn tick, run at the start of every turn of either side. */
export function tickBurn(arena: Arena, v: VehicleState): void {
  if (v.burnStacks === 0 || arena.state.phase === 'over') return;
  const id = v.id;
  applyDamage(arena, v, burnDamage(id, v.burnStacks), 'burn', causeOfFire(arena, v.side));
  if (v.id !== id || v.hp === 0) return;
  v.burnTurnsLeft -= 1;
  if (v.burnTurnsLeft > 0) return;
  v.burnStacks = 0;
  arena.emit({ type: 'burn', side: v.side, stacks: 0 });
}
