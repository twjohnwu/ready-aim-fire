// Every award, one row each. Levels are derived from the counts; stored are only those, and what was earned before the
// levels were raised (floors.ts).
import type { Difficulty, VehicleId } from '../contract';
import { t, type MessageKey } from '../i18n';
import { VEHICLES } from '../sim/data';
import { DIFFICULTIES } from '../ui/difficulty';
import { SHELL_ORDER } from '../ui/shell-order';

export type Counts = Readonly<Record<string, number>>;

/** The level that an award, by its id, does not fall below; most have none. */
export type Floors = Readonly<Record<string, number>>;

export type Section = 'modes' | 'vehicles' | 'shells' | 'effects' | 'pvp';

export type IconId =
  | 'medal' | 'cross' | 'crown' | 'flag' | 'clock' | 'heart' | 'star' | 'vehicle' | 'shell' | 'lance'
  | 'boulder' | 'rooster' | 'shield' | 'beam' | 'gun' | 'tower' | 'target' | 'barrel' | 'track'
  | 'dodge' | 'burst' | 'bolt' | 'sword';

export interface AwardDef {
  id: string;
  section: Section;
  icon: IconId;
  /** The mode whose series it belongs to. */
  mode?: Difficulty;
  name: MessageKey;
  /** The requirement; {goal} is the threshold to reach. */
  need: MessageKey;
  /** The other placeholders of both texts, in the current language. */
  params?: () => Record<string, string>;
  /** A counter's key, or a rule over all the counts. */
  of: string | ((counts: Counts) => number);
  /** Four for a counter, one for a combined or one-off award. */
  levels: readonly number[];
  /** The smaller the better (a record); 0 means none yet. */
  lower?: boolean;
}

const VEHICLE_IDS = Object.keys(VEHICLES) as VehicleId[];
const SELECTABLE = VEHICLE_IDS.filter((id) => VEHICLES[id].selectable);
const KILL_COUNTERS = ['kill.lance', 'kill.boulder', 'kill.rooster'];

const USE_VEHICLE = [5, 25, 75, 200];
const USE_SHELL = [10, 60, 200, 600];
const RARE = [1, 5, 20, 60];
const WINS: Record<Difficulty, number[]> = {
  easy: [5, 30, 100, 300], hard: [3, 20, 60, 200], hell: [1, 10, 30, 100],
};
const WINS_ICON: Record<Difficulty, IconId> = { easy: 'medal', hard: 'cross', hell: 'crown' };

/** How many of these counters have counted anything. */
const reached = (keys: readonly string[]) => (counts: Counts) => keys.filter((key) => (counts[key] ?? 0) >= 1).length;

function modeRows(mode: Difficulty): AwardDef[] {
  const row = (
    id: string, icon: IconId, name: MessageKey, need: MessageKey, of: AwardDef['of'], levels: number[],
  ): AwardDef => ({
    id: `mode.${mode}.${id}`, section: 'modes', mode, icon, name, need, of, levels,
    params: () => ({ mode: t(`difficulty.${mode}`) }),
  });
  return [
    row('wins', WINS_ICON[mode], `award.wins.${mode}`, 'award.need.wins', `wins.${mode}`, WINS[mode]),
    row('matches', 'flag', 'award.matches', 'award.need.matches', `matches.${mode}`, [10, 50, 150, 500]),
    { ...row('fastest', 'clock', 'award.fastest', 'award.need.fastest', `fastest.${mode}`, [14, 9, 6, 3]), lower: true },
    row('healthy', 'heart', 'award.healthy', 'award.need.healthy', `healthy.${mode}`, [3, 15, 50, 150]),
    row('all', 'star', 'award.allVehicles', 'award.need.allVehicles',
      reached(SELECTABLE.map((v) => `won.${mode}.${v}`)), [SELECTABLE.length]),
  ];
}

function effect(id: string, icon: IconId, name: MessageKey, need: MessageKey, levels: number[]): AwardDef {
  return { id: `effect.${id}`, section: 'effects', icon, name, need, of: id, levels };
}

/** What is counted alike in every match, whoever the opponent is. */
const COMMON: readonly AwardDef[] = [
  ...VEHICLE_IDS.map((id): AwardDef => ({
    id: `use.vehicle.${id}`, section: 'vehicles', icon: 'vehicle', name: 'award.useVehicle',
    need: 'award.need.useVehicle', params: () => ({ name: t(`vehicle.${id}.name`) }),
    of: `vehicle.${id}`, levels: USE_VEHICLE,
  })),
  ...SHELL_ORDER.map((id): AwardDef => ({
    id: `use.shell.${id}`, section: 'shells', icon: 'shell', name: 'award.useShell',
    need: 'award.need.useShell', params: () => ({ name: t(`shell.${id}.name`) }),
    of: `shell.${id}`, levels: USE_SHELL,
  })),
  {
    id: 'combo.shells', section: 'shells', icon: 'star', name: 'award.allShells', need: 'award.need.allShells',
    of: reached(SHELL_ORDER.map((id) => `shell.${id}`)), levels: [SHELL_ORDER.length],
  },
  effect('kill.lance', 'lance', 'award.killLance', 'award.need.killLance', RARE),
  effect('kill.rooster', 'rooster', 'award.killRooster', 'award.need.killRooster', RARE),
  effect('kill.boulder', 'boulder', 'award.killBoulder', 'award.need.killBoulder', RARE),
  {
    id: 'combo.kills', section: 'effects', icon: 'star', name: 'award.allKills', need: 'award.need.allKills',
    of: reached(KILL_COUNTERS), levels: [KILL_COUNTERS.length],
  },
  effect('reflect', 'shield', 'award.reflect', 'award.need.reflect', RARE),
  effect('beamHit', 'beam', 'award.beamHit', 'award.need.beamHit', [5, 30, 120, 400]),
  effect('roosterDown', 'gun', 'award.roosterDown', 'award.need.roosterDown', RARE),
  effect('collapse', 'tower', 'award.collapse', 'award.need.collapse', [3, 15, 50, 150]),
  effect('direct', 'target', 'award.direct', 'award.need.direct', [10, 75, 300, 1000]),
  effect('barrel', 'barrel', 'award.barrel', 'award.need.barrel', [3, 15, 60, 200]),
  effect('wheel', 'track', 'award.wheel', 'award.need.wheel', [5, 30, 120, 400]),
  effect('paralyse', 'bolt', 'award.paralyse', 'award.need.paralyse', RARE),
  effect('swordStood', 'sword', 'award.swordStood', 'award.need.swordStood', [10, 50, 200, 600]),
  effect('dodge', 'dodge', 'award.dodge', 'award.need.dodge', [3, 15, 50, 150]),
  effect('kindToAnimals', 'heart', 'award.kindToAnimals', 'award.need.kindToAnimals', RARE),
  effect('luck', 'star', 'award.luck', 'award.need.luck', [1]),
  effect('damage', 'burst', 'award.damage', 'award.need.damage', [10000, 100000, 500000, 2000000]),
];

/** Set before the key of every counter of the matches between two humans, which count for nothing else. */
export const PVP = 'pvp.';

/** The counts of the matches between two humans, under the plain keys. */
export const pvpCounts = (counts: Counts): Counts => Object.fromEntries(
  Object.entries(counts).flatMap(([key, n]) => (key.startsWith(PVP) ? [[key.slice(PVP.length), n]] : [])),
);

/** The same award for the matches between two humans. */
function versus(award: AwardDef): AwardDef {
  const { id, of } = award;
  return {
    ...award, id: PVP + id, section: 'pvp',
    of: typeof of === 'string' ? PVP + of : (counts) => of(pvpCounts(counts)),
  };
}

const RESULTS: readonly AwardDef[] = [
  { id: 'wins', section: 'pvp', icon: 'medal', name: 'award.pvpWins', need: 'award.need.pvpWins', of: 'wins', levels: [3, 20, 60, 200] },
  { id: 'losses', section: 'pvp', icon: 'heart', name: 'award.pvpLosses', need: 'award.need.pvpLosses', of: 'losses', levels: [3, 20, 60, 200] },
  { id: 'matches', section: 'pvp', icon: 'flag', name: 'award.pvpMatches', need: 'award.need.pvpMatches', of: 'matches', levels: [5, 40, 120, 400] },
];

export const AWARDS: readonly AwardDef[] = [
  ...DIFFICULTIES.flatMap(modeRows),
  {
    id: 'mode.hell.first', section: 'modes', mode: 'hell', icon: 'star',
    name: 'award.hellFirst', need: 'award.need.hellFirst', of: 'wins.hell', levels: [1],
  },
  ...COMMON,
  ...[...RESULTS, ...COMMON].map(versus),
];

/** What has been counted towards this award, in whole numbers. */
export function valueOf(award: AwardDef, counts: Counts): number {
  const value = typeof award.of === 'string' ? counts[award.of] ?? 0 : award.of(counts);
  return Math.floor(value + 1e-6); // damage is a sum of fractions
}

/** 0 = not earned; else the number of thresholds reached. What a player has is heldLevel(). */
export function levelOf(award: AwardDef, counts: Counts): number {
  const value = valueOf(award, counts);
  return award.levels.filter((goal) => (award.lower ? value > 0 && value <= goal : value >= goal)).length;
}

/** The level that the player has: a medal once earned stays, though its level asks for more by now. */
export const heldLevel = (award: AwardDef, counts: Counts, floors: Floors): number => Math.max(floors[award.id] ?? 0, levelOf(award, counts));

/** The metal it is shown in: an award with a single level is of the highest. */
export const metalOf = (award: AwardDef, level: number): number => (level > 0 && award.levels.length === 1 ? 4 : level);

export function awardName(award: AwardDef): string {
  const name = t(award.name, award.params?.());
  return award.section === 'pvp' ? t('award.pvp', { name }) : name;
}

export const awardNeed = (award: AwardDef, goal: number): string => t(award.need, { ...award.params?.(), goal });
