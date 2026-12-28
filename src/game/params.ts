// Optional URL parameters for testing: vehicle, shell, map, enemy, seed, difficulty, pvp, testrange.
import type { Difficulty, MapId, ShellId, VehicleId } from '../contract';
import { SHELLS, VEHICLES } from '../sim';
import { MAPS } from '../sim/maps';
import { asDifficulty } from '../ui/difficulty';

export interface TestParams {
  /** When set, the menus are skipped and a match starts at once. */
  vehicle?: VehicleId;
  shell?: ShellId;
  map?: MapId;
  enemy?: VehicleId;
  seed?: number;
  /** Goes before the stored choice, and is not stored. */
  difficulty?: Difficulty;
  /** 'loopback': both sides of a two-player session in this page. Goes before `vehicle`. */
  pvp?: 'loopback';
  /**
   * In development only: the firing range of testrange.ts takes the farm's place, with salvos and trains that are
   * announced ('marked') or not ('hidden').
   */
  testrange?: 'marked' | 'hidden';
}

/** Unknown or missing values are left out. */
export function readParams(search: string): TestParams {
  const query = new URLSearchParams(search);
  function pick<K extends string>(name: string, table: Record<K, unknown>): K | undefined {
    const value = query.get(name);
    return value !== null && Object.hasOwn(table, value) ? (value as K) : undefined;
  }
  const vehicle = (name: string): VehicleId | undefined => {
    const id = pick(name, VEHICLES);
    return id && VEHICLES[id].selectable ? id : undefined;
  };
  const seed = Number.parseInt(query.get('seed') ?? '', 10);
  return {
    vehicle: vehicle('vehicle'),
    shell: pick('shell', SHELLS),
    map: pick('map', MAPS),
    enemy: vehicle('enemy'),
    seed: Number.isFinite(seed) ? seed : undefined,
    difficulty: asDifficulty(query.get('difficulty')),
    pvp: pick('pvp', { loopback: true }),
    testrange: import.meta.env.DEV ? pick('testrange', { marked: true, hidden: true }) : undefined,
  };
}
