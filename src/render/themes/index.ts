// The picture of every map: what lies around it, light and weather, and the look of its buildings.
// A further map is a file here with a row below, next to its row in src/sim/maps.
import type { MapId } from '../../contract';
import { OUTSKIRTS } from '../outskirts';
import type { SkyKind } from '../sky';
import type { Weather } from '../weather';
import { airport } from './airport';
import { dubai } from './dubai';
import { farm } from './farm';
import { hongkong } from './hongkong';
import { london } from './london';
import { city, downtown } from './newyork';
import { paris } from './paris';
import type { Theme } from './parts';
import { shanghai } from './shanghai';
import { taipei } from './taipei';
import { tokyo } from './tokyo';

export const THEMES: Record<MapId, Theme> = {
  city, downtown,
  battlefield: { ...OUTSKIRTS.battlefield, mood: [0xdcbc8e, 0xffd29a, 1.8, 0x6a5540], weather: 'dust' },
  railway: { ...OUTSKIRTS.railway, mood: [0x98a2ae, 0xdfe6f0, 1.6, 0x5c564e], weather: 'rain' },
  highway: { ...OUTSKIRTS.highway, mood: [0xa6cdf0, 0xffdcae, 2.1, 0x70604c], weather: 'clear', look: { traffic: true } },
  forest: { ...OUTSKIRTS.forest, mood: [0x9fd0c8, 0xf4ffd8, 1.9, 0x3f5a34], weather: 'leaves' },
  warehouse: { ...OUTSKIRTS.warehouse, mood: [0xa4c0e2, 0xe8ecff, 1.8, 0x4c4a48], weather: 'clear' },
  river: { ...OUTSKIRTS.river, mood: [0x92cdf2, 0xfff6e0, 2.1, 0x4f6a60], weather: 'clear' },
  beach: { ...OUTSKIRTS.beach, mood: [0x8bd8f5, 0xfff0c0, 2.3, 0x9a8660], weather: 'clear' },
  farm, airport, taipei, tokyo, london, paris, dubai, shanghai, hongkong,
};

const SKY_OF: Record<Weather, SkyKind> = {
  clear: 'clear', leaves: 'clear', snow: 'overcast', rain: 'overcast', dust: 'haze',
};

export function skyOf({ sky, weather }: Theme): SkyKind {
  return sky ?? SKY_OF[weather];
}
