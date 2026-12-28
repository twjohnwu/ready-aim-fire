// Every map: its names and what the rules have to know about it. A further map is a generator file
// here with a row below, its id in MapId, and a theme for the picture (src/render/themes).
// Generators use + - * / only, and `rng` for every choice: two phones have to build the same world.
import type { MapId } from '../../contract';
import type { Rng } from '../rng';
import { airport } from './airport';
import { battlefield } from './battlefield';
import { beach } from './beach';
import type { Builder } from './builder';
import { downtown } from './downtown';
import { dubai } from './dubai';
import { farm } from './farm';
import { forest } from './forest';
import { highway } from './highway';
import { hongkong } from './hongkong';
import { london } from './london';
import { paris } from './paris';
import { railway } from './railway';
import { shanghai } from './shanghai';
import { taipei } from './taipei';
import { tokyo } from './tokyo';
import { warehouse } from './warehouse';

export interface MapInfo {
  nameZh: string;
  nameEn: string;
  /** Lays the map out; the maps without one have it in terrain.ts. */
  make?: (rng: Rng) => Builder;
  /** Shipping containers are among the cover objects. */
  containers?: boolean;
}

export type FirstMaps = 'city' | 'downtown' | 'railway' | 'highway' | 'forest' | 'warehouse' | 'river';
type LaterMaps = Exclude<MapId, FirstMaps>;

/** New rows go at the end: the draw of a map goes by the order. */
export const MAPS: Record<FirstMaps, MapInfo> & Record<LaterMaps, MapInfo & Required<Pick<MapInfo, 'make'>>> = {
  city: { nameZh: '城市', nameEn: 'City' },
  downtown: { nameZh: '市中心', nameEn: 'Downtown', make: downtown },
  battlefield: { nameZh: '戰場', nameEn: 'Battlefield', make: battlefield },
  railway: { nameZh: '鐵路', nameEn: 'Railway', make: railway },
  highway: { nameZh: '高速公路', nameEn: 'Highway', make: highway, containers: true },
  forest: { nameZh: '森林', nameEn: 'Forest', make: forest },
  warehouse: { nameZh: '倉庫', nameEn: 'Warehouse', make: warehouse, containers: true },
  river: { nameZh: '河流', nameEn: 'River' },
  beach: { nameZh: '海灘', nameEn: 'Beach', make: beach },
  farm: { nameZh: '農場', nameEn: 'Farm', make: farm },
  airport: { nameZh: '機場', nameEn: 'Airport', make: airport, containers: true },
  taipei: { nameZh: '台北', nameEn: 'Taipei', make: taipei },
  tokyo: { nameZh: '東京', nameEn: 'Tokyo', make: tokyo },
  london: { nameZh: '倫敦', nameEn: 'London', make: london },
  paris: { nameZh: '巴黎', nameEn: 'Paris', make: paris },
  dubai: { nameZh: '杜拜', nameEn: 'Dubai', make: dubai },
  shanghai: { nameZh: '上海', nameEn: 'Shanghai', make: shanghai },
  hongkong: { nameZh: '香港', nameEn: 'Hong Kong', make: hongkong },
};
