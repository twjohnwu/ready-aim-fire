// What a copy of a match tells of the shots that can have burst a hydrant since an earlier moment. Whoever made the copy is not trusted,
// but an honest one must never be refused: where the copy cannot tell, any hydrant may have burst.
import { GRAVITY, MUZZLE_SPEED } from '../contract';
import type { Salvo, ShellId, Terrain, VehicleState } from '../contract';
import { gunPivot, MAX_STEP } from '../sim/ballistics';
import { SALVO_TURNS } from '../sim/barrage';
import { BLAST_RADIUS } from '../sim/damage';
import { VEHICLES } from '../sim/data';
import { STRIKE_HIGH } from '../sim/hydrants';
import { mayThrowBack, PELLET_YAW_SPREAD } from '../sim/projectile';
import { cellAt, inMap, middleOf, SMALL_CRATER_RADIUS } from '../sim/terrain';
import * as trig from '../sim/trig';

const CORNER = 0.71; // blocks from the middle of a cell to its corner, rounded up
const SLACK = 0.5; // blocks; more than the steps of a shot, and rounding, make of its way
/** These go on from where they come down, or split into others that do not fly on in one line. */
const STRAYS = new Set<ShellId>(['sword', 'bomb1910']);

/** Whether the ground of this cell has been dug or buried since. */
export const isAltered = (then: Terrain, now: Terrain, cell: number): boolean => (
  then.height[cell] !== now.height[cell] || then.kind[cell] !== now.kind[cell] || then.crater[cell] !== now.crater[cell]
);

/** The lowest that the ground of this cell and of those around it was or is. */
const lowestAround = (then: Terrain, now: Terrain, cell: number): number => (
  Math.min(...[-1, 0, 1].flatMap((dz) => [-1, 0, 1].flatMap((dx) => {
    const { x, z } = middleOf(cell);
    return inMap(x + dx, z + dz) ? [then, now].map(({ height }) => height[cellAt(x + dx, z + dz)]) : [];
  })))
);

/**
 * Whether the shot of this turn can have come down so near to this cell that it burst a hydrant there, by the way that it flies from the gun
 * as that is laid: nobody turns it, or drives its vehicle, before the turn is over. What stopped the shot on that way nobody asks. True where
 * that is not the way that it flew: for a shell that strays, for one who has split, or may be on other ground than as it fired.
 */
export function mayBurstBy(shooter: VehicleState, shell: ShellId, then: Terrain, now: Terrain, cell: number): boolean {
  if (STRAYS.has(shell) || shooter.id === 'runnerBike' || isAltered(then, now, cellAt(shooter.x, shooter.z))) return true;
  const radius = BLAST_RADIUS[shell];
  const near = Math.max(radius, CORNER) + SLACK;
  const { x, z } = middleOf(cell);
  const [dx, dz] = [x - shooter.x, z - shooter.z];
  const [ahead, aside] = [trig.sin(shooter.yaw), trig.cos(shooter.yaw)];
  const along = dx * ahead + dz * aside;
  const across = Math.abs(dx * aside - dz * ahead);
  const scatters = shooter.id === 'mangonel' && shell !== 'beam';
  const far = scatters && mayThrowBack(shooter) ? Math.abs(along) : along;
  if (far < -near) return false;
  if (scatters) return across <= near + SLACK + (Math.max(0, far) * trig.sin(PELLET_YAW_SPREAD)) / trig.cos(PELLET_YAW_SPREAD); // and as far as each of its pellets likes
  if (across > near) return false;

  // It has gone off there, or without a blast struck a vehicle over that. Whether one was there nobody can tell: it may have driven on since.
  // Without a blast it may have struck the side of its cell too, from a crater beside that.
  const low = (radius > 0 ? now.height[cell] - radius : lowestAround(then, now, cell)) - SLACK;
  const high = now.height[cell] + (radius > 0 ? radius : STRIKE_HIGH) + SLACK;
  const [pace, climb] = [MUZZLE_SPEED * trig.cos(shooter.pitch), MUZZLE_SPEED * trig.sin(shooter.pitch)];
  const pull = shell === 'beam' ? 0 : GRAVITY;
  const gun = gunPivot(shooter);
  const { muzzleLen } = VEHICLES[shooter.id];
  const heightAt = (from: number, t: number) => gun.y + trig.sin(shooter.pitch) * from + climb * t - (pull * t * t) / 2;
  // It may have left the barrel before the muzzle, where that pokes into something.
  for (let out = 0; out < muzzleLen + MAX_STEP; out += MAX_STEP) {
    const from = Math.min(out, muzzleLen);
    const start = trig.cos(shooter.pitch) * from;
    if (along + near < start) break;
    const [first, last] = [Math.max(0, along - near - start) / pace, (along + near - start) / pace];
    const top = heightAt(from, pull > 0 ? Math.min(last, Math.max(first, climb / pull)) : climb > 0 ? last : first);
    if (top >= low && Math.min(heightAt(from, first), heightAt(from, last)) <= high) return true;
  }
  return false;
}

/** Whether a salvo of the map can have burst it as this turn began: one of those that were known `then`, or one that has been drawn since. */
export function mayBurstBySalvo({ turnNumber, salvos, nextSalvos }: { turnNumber: number; salvos: readonly Salvo[]; nextSalvos: number[] | null }, turn: number, cell: number): boolean {
  if (turn <= turnNumber) return false;
  if (nextSalvos === null || turn > turnNumber + SALVO_TURNS) return true;
  const { x, z } = middleOf(cell);
  return salvos.some(({ lands, cells }) => lands === turn && cells.some((of) => (
    trig.hypot(middleOf(of).x - x, middleOf(of).z - z) <= Math.max(BLAST_RADIUS.shell, SMALL_CRATER_RADIUS) + SLACK
  )));
}
