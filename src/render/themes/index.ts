// The picture of every map: what lies around it, light and weather, and the look of its buildings.
// A further map is a file here with a row below, next to its row in src/sim/maps.
import type { MapId } from '../../contract';
import { OUTSKIRTS } from '../outskirts';
import type { SkyKind } from '../sky';
import type { Weather } from '../weather';
import { airport } from './airport';
import { battlefield } from './battlefield';
import { beach } from './beach';
import { dubai } from './dubai';
import { farm } from './farm';
import { forest } from './forest';
import { hongkong } from './hongkong';
import { london } from './london';
import { city, downtown } from './newyork';
import { paris } from './paris';
import { railway } from './railway';
import type { Theme } from './parts';
import { shanghai } from './shanghai';
import { taipei } from './taipei';
import { tokyo } from './tokyo';

export const THEMES: Record<MapId, Theme> = {
  city, downtown,
  battlefield,
  railway,
  highway: { ...OUTSKIRTS.highway, mood: [0xa6cdf0, 0xffdcae, 2.1, 0x70604c], weather: 'clear', look: { traffic: true } },
  forest,
  warehouse: { ...OUTSKIRTS.warehouse, mood: [0xa4c0e2, 0xe8ecff, 1.8, 0x4c4a48], weather: 'clear' },
  river: { ...OUTSKIRTS.river, mood: [0x92cdf2, 0xfff6e0, 2.1, 0x4f6a60], weather: 'clear' },
  beach,
  farm, airport, taipei, tokyo, london, paris, dubai, shanghai, hongkong,
};

const SKY_OF: Record<Weather, SkyKind> = {
  clear: 'clear', leaves: 'clear', snow: 'overcast', rain: 'overcast', dust: 'haze',
};

export function skyOf({ sky, weather }: Theme): SkyKind {
  return sky ?? SKY_OF[weather];
}
