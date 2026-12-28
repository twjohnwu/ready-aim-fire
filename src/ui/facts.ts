// The figures of the rules as the screens word them: the line on a card, and what the guidebook says in full.
// Every number is read from the rules when the text is made.
import type { ShellId, VehicleId } from '../contract';
import { t, type MessageKey } from '../i18n';
import {
  BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blockChance, CRIT, DODGE_CHANCE, DODGE_COST, killChance, SHOCK_CHANCE,
  shockRadius, WOOD_BURN,
} from '../sim/damage';
import { VEHICLES } from '../sim/data';
import { BREAKDOWN_CHANCE, BEAM_COOLDOWN } from '../sim/match';
import { FIREBALLS, PELLETS_MAX, PELLETS_MIN, swordsFrom } from '../sim/projectile';
import { LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS } from '../sim/terrain';

export const percent = (chance: number) => Math.round(chance * 100);

/** The damage a shell is known by. The 1910 bomb never hits directly: what it does is that of its blast. */
export const shellDamage = (id: ShellId) => BASE_DAMAGE[id] * (id === 'bomb1910' ? BLAST_SHARE : 1);

/** The instant-kill chance with a shell of most vehicles, and the vehicles that have a better one. */
export function killChances(shell: ShellId): { usual: number; better: { id: VehicleId; chance: number }[] } {
  const all = Object.values(VEHICLES).map(({ id }) => ({ id, chance: killChance(id, shell) }));
  const usual = Math.min(...all.map((v) => v.chance));
  return { usual, better: all.filter((v) => v.chance > usual) };
}

/**
 * What the one line of a card says in numbers; a line takes what it names. `thrower`: the vehicle that is to
 * throw the shell, when it is known; without it the figures are those of any vehicle, and the better kill.
 */
function figures(kind: 'vehicle' | 'shell', id: VehicleId | ShellId, thrower?: VehicleId): Record<string, number> {
  if (kind === 'shell') {
    const shell = id as ShellId;
    const { usual, better } = killChances(shell);
    const any = thrower ?? 'ballista'; // any but the Mangonel
    return {
      damage: shellDamage(shell),
      radius: shell === 'mjolnir' ? shockRadius(any) : BLAST_RADIUS[shell],
      crater: any === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS, // of the 1910
      kill: percent(thrower ? killChance(thrower, shell) : usual),
      best: percent(Math.max(usual, ...better.map((v) => v.chance))),
      chance: percent(SHOCK_CHANCE),
      cool: BEAM_COOLDOWN,
      balls: FIREBALLS,
      blades: swordsFrom(any),
      each: BASE_DAMAGE[shell] / swordsFrom(any),
    };
  }
  const vehicle = id as VehicleId;
  return {
    kill: percent(killChance(vehicle, 'lance')),
    min: PELLETS_MIN,
    max: PELLETS_MAX,
    dodge: percent(DODGE_CHANCE[vehicle] ?? 0),
    cost: DODGE_COST,
    crit: CRIT,
    broken: percent(BREAKDOWN_CHANCE),
    block: percent(blockChance(vehicle, 'shell')),
    rooster: percent(blockChance(vehicle, 'rooster')),
    hp: VEHICLES[vehicle].maxHp,
  };
}

/**
 * A shell's line has a wording of its own for a Mangonel, whose pellets share the damage (the beam does not
 * break up), and for a known vehicle where the general one names another's better chance.
 */
function shellKey(id: ShellId, thrower?: VehicleId): MessageKey {
  if (thrower === 'mangonel' && id !== 'beam') return `shell.${id}.short.mangonel`;
  if (thrower && (id === 'lance' || id === 'rooster')) return `shell.${id}.short.own`;
  return `shell.${id}.short`;
}

/** The one line of a vehicle or shell card; a shell's with the figures of `thrower`, where one is chosen. */
export function shortLine(kind: 'vehicle', id: VehicleId): string;
export function shortLine(kind: 'shell', id: ShellId, thrower?: VehicleId): string;
export function shortLine(kind: 'vehicle' | 'shell', id: VehicleId | ShellId, thrower?: VehicleId): string {
  const key = kind === 'vehicle' ? `vehicle.${id as VehicleId}.short` as const : shellKey(id as ShellId, thrower);
  return t(key, figures(kind, id, thrower));
}

/** The line of a wooden vehicle, on its card and in the guidebook; null for any other. */
export function woodenLine(id: VehicleId): string | null {
  return VEHICLES[id].wooden ? t('guide.ability.wooden', { extra: WOOD_BURN }) : null;
}
