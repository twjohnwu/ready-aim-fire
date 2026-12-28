// The levels of the awards up to version 1.5.0, before they were raised: what a player had earned by then is kept.
import type { Counts, Floors } from './table';

interface Row {
  /** A counter's key, or those of which each has to have counted something. */
  of: string | readonly string[];
  levels: readonly number[];
  lower?: boolean;
}

const VEHICLES = [
  'ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar', 'tiger2', 'abrams', 'runner', 'runnerBike', 'quarryback',
];
const CHOOSABLE = VEHICLES.filter((id) => id !== 'runnerBike');
const SHELLS = ['lance', 'boulder', 'rooster', 'shell', 'beam', 'bomb1910', 'molotov', 'mjolnir', 'sword'];
const KILLS = ['kill.lance', 'kill.boulder', 'kill.rooster'];
const RARE = [1, 3, 10, 30];

const each = (keys: readonly string[], row: (key: string) => [string, Row]) => Object.fromEntries(keys.map(row));
const all = (of: readonly string[]): Row => ({ of, levels: [of.length] });

const modeRows = (mode: string, wins: number[]): Record<string, Row> => ({
  [`mode.${mode}.wins`]: { of: `wins.${mode}`, levels: wins },
  [`mode.${mode}.matches`]: { of: `matches.${mode}`, levels: [1, 10, 50, 200] },
  [`mode.${mode}.fastest`]: { of: `fastest.${mode}`, levels: [20, 12, 7, 3], lower: true },
  [`mode.${mode}.healthy`]: { of: `healthy.${mode}`, levels: [1, 5, 20, 75] },
  [`mode.${mode}.all`]: all(CHOOSABLE.map((id) => `won.${mode}.${id}`)),
});

const EFFECTS: Record<string, number[]> = {
  'kill.lance': RARE, 'kill.rooster': RARE, 'kill.boulder': RARE, reflect: RARE, roosterDown: RARE, paralyse: RARE,
  beamHit: [1, 10, 50, 200], collapse: [1, 5, 20, 75], direct: [1, 25, 150, 500], barrel: [1, 5, 25, 100],
  wheel: [1, 10, 50, 200], swordStood: [5, 25, 100, 300], dodge: [1, 5, 20, 75], damage: [1000, 20000, 100000, 500000],
};

const COMMON: Record<string, Row> = {
  ...each(VEHICLES, (id) => [`use.vehicle.${id}`, { of: `vehicle.${id}`, levels: [1, 10, 30, 100] }]),
  ...each(SHELLS, (id) => [`use.shell.${id}`, { of: `shell.${id}`, levels: [1, 25, 100, 300] }]),
  'combo.shells': all(SHELLS.map((id) => `shell.${id}`)),
  'combo.kills': all(KILLS),
  ...each(Object.keys(EFFECTS), (key) => [`effect.${key}`, { of: key, levels: EFFECTS[key] }]),
};

const pvpKey = (key: string) => `pvp.${key}`;
const versus = ({ of, ...row }: Row): Row => ({ ...row, of: typeof of === 'string' ? pvpKey(of) : of.map(pvpKey) });

/**
 * By the id of the award. This is what version 1.5.0 gave its medals by, and must never change, whatever becomes of the
 * vehicles, the shells and the levels in table.ts: a store of that version can be opened at any time from now on, and with
 * other numbers here its player would lose medals, or get some that were never earned. So it takes nothing from elsewhere.
 */
const OLD_LEVELS: Readonly<Record<string, Row>> = {
  ...modeRows('easy', [1, 10, 50, 200]),
  ...modeRows('hard', [1, 10, 30, 100]),
  ...modeRows('hell', [1, 5, 15, 50]),
  'mode.hell.first': { of: 'wins.hell', levels: [1] },
  ...COMMON,
  ...Object.fromEntries(Object.entries({
    wins: { of: 'wins', levels: [1, 10, 30, 100] },
    losses: { of: 'losses', levels: [1, 10, 30, 100] },
    matches: { of: 'matches', levels: [1, 20, 60, 200] },
    ...COMMON,
  }).map(([id, row]) => [pvpKey(id), versus(row)])),
};

/** The level of every award that these counts had earned by the levels of version 1.5.0; those without one are left out. */
export function floorsOf(counts: Counts): Floors {
  return Object.fromEntries(Object.entries(OLD_LEVELS).flatMap(([id, { of, levels, lower }]) => {
    const counted = typeof of === 'string' ? counts[of] ?? 0 : of.filter((key) => (counts[key] ?? 0) >= 1).length;
    const value = Math.floor(counted + 1e-6); // damage is a sum of fractions
    const level = levels.filter((goal) => (lower ? value > 0 && value <= goal : value >= goal)).length;
    return level > 0 ? [[id, level]] : [];
  }));
}
