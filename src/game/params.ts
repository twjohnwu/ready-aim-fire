// Optional URL parameters for testing: vehicle, shell, map, enemy, seed.
import type { MapId, ShellId, VehicleId } from '../contract';
import { SHELLS, VEHICLES } from '../sim';

export interface TestParams {
  /** When set, the menus are skipped and a match starts at once. */
  vehicle?: VehicleId;
  shell?: ShellId;
  map?: MapId;
  enemy?: VehicleId;
  seed?: number;
}

const MAPS: Record<MapId, true> = {
  city: true, downtown: true, battlefield: true, railway: true, highway: true,
  forest: true, warehouse: true, river: true, beach: true,
};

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
  };
}
