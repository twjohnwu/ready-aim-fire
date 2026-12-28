// Every preset of the kit by name: what builds it, and the room it takes. The model lies within
// size[0] / 2 of its origin along x, size[2] / 2 along z, and from the ground to size[1].
import { AIRCRAFT, fighterJet, helicopter } from './aircraft';
import { ANIMALS, animal } from './animals';
import { barn, bellTower, BUILDING_PRESETS, windmill } from './buildings';
import { CRANE, steelBeam } from './crane';
import { arcDeTriomphe, LANDMARKS, pearlTower } from './landmarks';
import type { Model } from './model';
import { battleship, coastalGun, hangingShip, NAVY, riverBoat } from './navy';
import { NEON, neonSign } from './neon';
import { bollard, forklift, PORT } from './port';
import { bush, cafeTable, fence, PROPS, umbrella } from './props';
import { STALLS, stall } from './stalls';
import { TREES, tree } from './trees';
import { roadVehicle, VEHICLE_PRESETS } from './vehicles';

export { AIRCRAFT, fighterJet, type FighterParams, helicopter, type HelicopterParams } from './aircraft';
export { ANIMALS, animal, type AnimalParams } from './animals';
export { barn, bellTower, BUILDING_PRESETS, windmill } from './buildings';
export { bounds, type Model, type Part, type Sails } from './model';
export { CRANE, steelBeam, type SteelBeamParams } from './crane';
export { arcDeTriomphe, type ArchParams, LANDMARKS, type PearlParams, pearlTower } from './landmarks';
export { battleship, coastalGun, hangingShip, NAVY, riverBoat } from './navy';
export { NEON, neonSign, type NeonSignParams } from './neon';
export { object, placed, stamp } from './place';
export { bollard, forklift, PORT } from './port';
export { bush, cafeTable, fence, PROPS, umbrella } from './props';
export { STALLS, stall, type StallParams } from './stalls';
export { TREES, tree, type TreeParams } from './trees';
export { roadVehicle, type RoadVehicleParams, VEHICLE_PRESETS } from './vehicles';

export interface Entry {
  build(fine?: boolean): Model;
  size: readonly [number, number, number];
}

const of = <P>(make: (params: P, fine?: boolean) => Model, params: P, size: Entry['size']): Entry => (
  { build: (fine = true) => make(params, fine), size }
);

export const KIT = {
  sheep: of(animal, ANIMALS.sheep, [1, 1.5, 1]),
  merino: of(animal, ANIMALS.merino, [1, 1.5, 1]),
  cow: of(animal, ANIMALS.cow, [1, 1.5, 1]),
  deer: of(animal, ANIMALS.deer, [1, 1.5, 1]),
  rabbit: of(animal, ANIMALS.rabbit, [1, 1.5, 1]),
  camel: of(animal, ANIMALS.camel, [1, 2, 1]),
  christmasTree: of(tree, TREES.christmasTree, [3, 8, 3]),
  palm: of(tree, TREES.palm, [3, 4.5, 3]),
  planeTree: of(tree, TREES.planeTree, [3, 4.5, 3]),
  cab: of(roadVehicle, VEHICLE_PRESETS.cab, [3, 2, 2]),
  supercar: of(roadVehicle, VEHICLE_PRESETS.supercar, [3, 1.25, 2]),
  bus: of(roadVehicle, VEHICLE_PRESETS.bus, [6, 3, 2]),
  truck: of(roadVehicle, VEHICLE_PRESETS.truck, [6, 3, 2]),
  garbageTruck: of(roadVehicle, VEHICLE_PRESETS.garbageTruck, [5, 2.75, 2]),
  wreck: of(roadVehicle, VEHICLE_PRESETS.wreck, [3, 2, 2]),
  nightMarketStall: of(stall, STALLS.nightMarketStall, [1.125, 2.25, 2]),
  hotDogCart: of(stall, STALLS.hotDogCart, [1.125, 2, 1.125]),
  foodStall: of(stall, STALLS.foodStall, [2.125, 2.25, 2]),
  umbrella: of(umbrella, PROPS.umbrella, [1, 1.75, 1]),
  parasol: of(umbrella, PROPS.parasol, [1, 1.75, 1]),
  bush: of(bush, PROPS.bush, [1, 0.875, 1]),
  fence: of(fence, PROPS.fence, [1, 0.875, 1]),
  fenceCorner: of(fence, PROPS.fenceCorner, [1, 0.875, 1]),
  cafeTable: of(cafeTable, PROPS.cafeTable, [1, 1.75, 1]),
  bellTower: of(bellTower, BUILDING_PRESETS.bellTower, [3, 9, 3]),
  windmill: of(windmill, BUILDING_PRESETS.windmill, [3, 7.5, 6]),
  barn: of(barn, BUILDING_PRESETS.barn, [6, 5, 4]),
  battleship: of(battleship, NAVY.battleship, [16, 5, 3.125]),
  coastalGun: of(coastalGun, NAVY.coastalGun, [3, 2, 3]),
  riverBoat: of(riverBoat, NAVY.riverBoat, [6, 2.75, 2]),
  hangingShip: of(hangingShip, NAVY.hangingShip, [14, 10, 5.5]),
  forklift: of(forklift, PORT.forklift, [1, 1.375, 0.625]),
  bollard: of(bollard, PORT.bollard, [0.625, 0.6875, 0.625]),
  neonSignRed: of(neonSign, NEON.neonSignRed, [6, 2, 1]),
  neonSignTeal: of(neonSign, NEON.neonSignTeal, [6, 2, 1]),
  neonSignGold: of(neonSign, NEON.neonSignGold, [6, 2, 1]),
  steelBeam: of(steelBeam, CRANE.steelBeam, [8, 2, 1]),
  arcDeTriomphe: of(arcDeTriomphe, LANDMARKS.arcDeTriomphe, [6, 10, 12]),
  pearlTower: of(pearlTower, LANDMARKS.pearlTower, [4, 16, 4]),
  fighterJet: of(fighterJet, AIRCRAFT.fighterJet, [6.25, 2, 4.5]),
  helicopter: of(helicopter, AIRCRAFT.helicopter, [6, 2, 5]),
} satisfies Record<string, Entry>;

export type KitName = keyof typeof KIT;
