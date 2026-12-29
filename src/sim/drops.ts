// What comes down in stages: the table that the map has laid out for a building with slabs (slabplan.ts), and what follows from the
// points that it has lost. Buildings that the map keeps back for a stage, the dormant ones, stand only from that one on.
import type { Block, Drop, Fall, FallPart, Leads, Slab, Terrain, VehicleState } from '../contract';
import { isUnderHull, pointsOf } from './collapse';
import { isUnderFall } from './roof';
import type { Building } from './terrain';

/** What one stage does as it comes about. */
export interface Stage {
  /** So many points bring it on, after the stage before. */
  points: number;
  /** Any shot that strikes it takes one of them, and not only a shell, a boulder or a 1910. */
  any?: true;
  /** The slabs that fall, by their places in the building's list. */
  slabs: readonly number[];
  /** The damage to a vehicle under one of its `parts`: 0 for none, Infinity for all it has. Whom that is tells isHarmedBy(). */
  harm: number;
  parts: readonly FallPart[];
  /** All cells on which something falls or rises. */
  cells: readonly number[];
  /** Where fuel tanks come down with it. */
  tanks: readonly number[];
}

/** When a dormant building stands. */
export interface Rise {
  /** The place in the list of the building whose stages these are; null for what is left of that one itself. */
  by: number | null;
  /** From so many stages on, and no longer after so many: Infinity when only shots break it. */
  from: number;
  to: number;
  /** All of its cells as it rises. When a vehicle keeps down any that rises with that stage it does not: then they are flat rubble, for good. */
  height: number;
  kind: Block;
}

/** What falls in one go is a building of one stage; what stands on a deck is gone where it stands, over nobody. */
const wholeOf = ({ slabs = [], points = 0, on }: Building): readonly Stage[] => [on !== undefined ? {
  points, slabs: slabs.map((_, i) => i), harm: 0, parts: [], cells: [], tanks: [],
} : {
  points, slabs: slabs.map((_, i) => i), harm: Infinity, parts: slabs.map(({ cells, bottom }) => ({ cells, bottom })), cells: slabs.flatMap(({ cells }) => cells), tanks: [],
}];

/** The stages in which it comes down; none of a building without slabs. */
export const stagesOf = (building: Building): readonly Stage[] => building.drop ?? (building.slabs ? wholeOf(building) : []);

/** How many of them have come about once it has lost so many points. */
export function stagesAt(building: Building, lost: number): number {
  let [left, count] = [lost, 0];
  for (const { points } of stagesOf(building)) {
    left -= points;
    if (left < 0) break;
    count++;
  }
  return count;
}

/** How many have come about: fewer than its points say until what is due has fallen. */
export const stageOf = (building: Building): number => building.stage ?? (building.collapsed ? stagesOf(building).length : 0);

/** Brings that in line with the points that it has lost, as a copy of a match has them. */
export function setStage(building: Building, lost: number): void {
  if (building.drop) building.stage = stagesAt(building, lost);
}

export const isDue = (building: Building): boolean => stagesAt(building, building.lost ?? 0) > stageOf(building);

/** The points that are left until the stage with this place has come. */
export const leftUntil = (building: Building, place: number, lost = building.lost ?? 0): number => (
  stagesOf(building).slice(0, place + 1).reduce((sum, { points }) => sum + points, 0) - lost
);

/** The slabs of it that hang after so many stages. */
export function hangingOf(building: Building, stage = stageOf(building)): readonly Slab[] {
  const { slabs = [], drop, collapsed } = building;
  if (!drop) return collapsed || stage > 0 ? [] : slabs;
  return drop.slice(stage).flatMap((one) => one.slabs.map((i) => slabs[i]));
}

/** What still stands on the decks among these: it goes with them. */
export const carriedBy = (buildings: readonly Building[], decks: readonly Building[]): Building[] => (
  buildings.filter(({ on, collapsed }) => on !== undefined && !collapsed && decks.includes(buildings[on]))
);

/** Whether it stands so far as it is for the stages to say: all but the dormant ones do. That a hull has kept it from rising is for the terrain to tell. */
export function isUp(buildings: readonly Building[], building: Building): boolean {
  const { rises } = building;
  if (!rises) return true;
  const stage = stageOf(rises.by === null ? building : buildings[rises.by]);
  return stage >= rises.from && stage < rises.to;
}

/** The dormant buildings that rise, or go, as this one comes to a stage. */
export function dormantsOf(buildings: readonly Building[], carrier: Building, what: 'from' | 'to', stage: number): Building[] {
  return buildings.filter((one) => one.rises?.[what] === stage && (one.rises.by === null ? one : buildings[one.rises.by]) === carrier);
}

/** Whether what is left of a building with slabs stands on the ground: whole, or it has never risen. */
export const isWreckUp = (buildings: readonly Building[], building: Building, { height }: Pick<Terrain, 'height'>): boolean => (
  building.rises !== undefined && isUp(buildings, building) && building.cells.every((cell) => height[cell] === building.rises!.height)
);

/**
 * Whether a stage kills for good: one that lets something come down under the open sky, beside what hung. Whom it harms has nothing left to go
 * on as, so that no bike of a Runner is left in its way. Where all that rises is under what falls a Runner goes on as its bike.
 */
export const isFinal = ({ parts, harm }: Pick<Fall, 'parts' | 'harm'>): boolean => harm === Infinity && parts.some(({ bottom }) => bottom === Infinity);

/**
 * Whether what comes down under the open sky in a stage that kills lands on this vehicle: by its own hull, and not by the widest there is as
 * in isHeldDown(). So whoever lives on stands clear of it, and nobody in a gap between two pieces does.
 */
export const isLandedOn = (fall: Pick<Fall, 'parts' | 'harm'>, v: VehicleState): boolean => (
  isFinal(fall) && v.hp > 0 && fall.parts.some(({ cells, bottom }) => bottom === Infinity && cells.some((cell) => isUnderHull([v], cell)))
);

/**
 * Whether nobody can ever keep what rises on these cells down as this stage comes: all of it lands under the open sky, where it kills for good
 * whose hull is in its way.
 */
export const isNeverHeld = (stage: Pick<Fall, 'parts' | 'harm'>, cells: readonly number[]): boolean => (
  isFinal(stage) && cells.every((cell) => stage.parts.some((part) => part.bottom === Infinity && part.cells.includes(cell)))
);

/** Whom a stage, or a fall that is to come, harms: who is under any piece of it, or where one lands. */
export const isHarmedBy = (fall: Pick<Fall, 'parts' | 'harm'>, v: VehicleState): boolean => isUnderFall(fall, v) || isLandedOn(fall, v);

/** What of a building is to come down: see Fall. One hit can bring on several stages, so all of them have the same to be struck. */
export function fallsOf(buildings: readonly Building[], building: Building, terrain: Pick<Terrain, 'height'>): Fall[] {
  const stages = stagesOf(building);
  const now = stageOf(building);
  const on = hangingOf(building).flatMap((slab) => slab.cells);
  const columns = isWreckUp(buildings, building, terrain) ? building.cells : [];
  const deck = building.slabs?.some((slab) => slab.deck) ? { deck: buildings.indexOf(building), ...(building.leads && { leads: building.leads }) } : {};
  return stages.slice(now).map(({ parts, harm }, i) => {
    const any = stages.slice(now, now + i + 1).every((stage) => stage.any);
    return { parts, harm, left: leftUntil(building, now + i), ...(any && { any }), ...(building.drop && { staged: true as const }), ...deck, on, columns };
  });
}

/**
 * The decks that would be stranded by the fall of one that hangs: each falls with that as well, by what can be struck for it, and with
 * the points that are left of it.
 */
export function strandingsOf(buildings: readonly Building[], terrain: Pick<Terrain, 'height'>): Fall[] {
  return buildings.flatMap((building, i) => {
    if (!building.leads || building.collapsed) return [];
    const [{ left, on, columns }] = fallsOf(buildings, building, terrain);
    return strandedBy(buildings, (place) => place === i || buildings[place].collapsed)
      .flatMap((place) => fallsOf(buildings, buildings[place], terrain).map((fall) => ({ ...fall, left, on, columns })));
  });
}

export function dropsOf(buildings: readonly Building[], terrain: Pick<Terrain, 'height'>): Drop[] {
  return buildings.flatMap((building, id) => {
    const { slabs = [], drop, cells, rises } = building;
    if (!drop) return [];
    const model = slabs.find((slab) => slab.model)?.model;
    return [{
      id, cells: slabs.flatMap((slab) => slab.cells), stage: stageOf(building), stages: drop.length, ...(model && { model }),
      ...(rises && { wreck: { cells, top: rises.height, stands: isWreckUp(buildings, building, terrain) } }),
    }];
  });
}

/**
 * The decks from which no way leads off once those that are `down` are gone: to the ground, or to a deck from which one does. Nothing
 * holds them: they fall with the last one that led away, so that nobody is ever left on one that he cannot drive off.
 */
export function strandedBy(buildings: readonly { leads?: Leads }[], isDown: (place: number) => boolean): number[] {
  let left = buildings.flatMap(({ leads }, i) => (leads && leads.ground.length === 0 && !isDown(i) ? [i] : []));
  for (let before = 0; before !== left.length;) {
    before = left.length;
    left = left.filter((i) => buildings[i].leads!.to.every((to) => isDown(to) || left.includes(to)));
  }
  return left;
}

/** Which of the buildings are down by these losses: those with no points left, the decks that this strands, and what stood on either. */
export function downBy(buildings: readonly Building[], lost: readonly number[]): boolean[] {
  const own = buildings.map((building, i) => lost[i] === pointsOf(building));
  for (const i of strandedBy(buildings, (place) => own[place])) own[i] = true;
  return buildings.map(({ on }, i) => own[i] || (on !== undefined && own[on]));
}

/** How many stages of each have come about by these losses: a deck that has been stranded has had its only one. */
export function stagesBy(buildings: readonly Building[], lost: readonly number[]): number[] {
  const down = downBy(buildings, lost);
  return buildings.map((building, i) => (building.drop || !down[i] ? stagesAt(building, lost[i]) : stagesOf(building).length));
}

/** The buildings of a map as they are once they have lost so many points each, with all that was due come down. */
export const withLosses = (buildings: readonly Building[], lost: readonly number[]): Building[] => {
  const down = downBy(buildings, lost);
  return buildings.map((building, i) => {
    const of = { ...building, lost: lost[i], collapsed: down[i] };
    setStage(of, lost[i]);
    return of;
  });
};

/** What stages do to a cell, in between two moments of a match. */
export interface Staged {
  /** What has risen there since, whether it still stands or not, if a hull did not keep it down. */
  risen: { height: number; kind: Block } | null;
  /** Something that stood there, or lay there as rubble, was crushed or broken up. */
  sunk: boolean;
}

/** The cells that stages have changed on the way from the one list of losses to the other. */
export function stagedSince(buildings: readonly Building[], now: readonly number[], then: readonly number[]): Map<number, Staged> {
  const staged = new Map<number, Staged>();
  const on = (cell: number): Staged => {
    const known = staged.get(cell) ?? { risen: null, sunk: false };
    staged.set(cell, known);
    return known;
  };
  buildings.forEach((building, i) => {
    const { drop, rises, cells } = building;
    for (const { cells: under } of drop?.slice(stagesAt(building, then[i]), stagesAt(building, now[i])) ?? []) under.forEach(on);
    if (!rises) return;
    const by = rises.by ?? i;
    const [from, to] = [stagesAt(buildings[by], then[by]), stagesAt(buildings[by], now[by])];
    if (from < rises.from && to >= rises.from) for (const cell of cells) on(cell).risen = { height: rises.height, kind: rises.kind };
    if (from < rises.to && to >= rises.to) for (const cell of cells) on(cell).sunk = true;
  });
  return staged;
}

/** The cells onto which stages have let fuel tanks fall since; those that a later one has fallen on only if `all` are asked for. */
export function tanksSince(buildings: readonly Building[], now: readonly number[], then: readonly number[], all = false): number[] {
  return buildings.flatMap((building, i) => {
    const [from, to] = [stagesAt(building, then[i]), stagesAt(building, now[i])];
    const { drop = [] } = building;
    return drop.slice(from, to).flatMap(({ tanks }, n) => tanks.filter((cell) => (
      all || !drop.slice(from + n + 1, to).some(({ cells }) => cells.includes(cell))
    )));
  });
}
