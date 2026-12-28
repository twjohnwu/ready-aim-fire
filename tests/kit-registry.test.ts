import { describe, expect, it } from 'vitest';
import { KIT } from '../src/render/kit';
import { SCENERY } from '../src/sim/scenery';

const NAMES = [
  'sheep', 'merino', 'cow', 'deer', 'rabbit', 'camel', 'christmasTree', 'palm', 'planeTree',
  'cab', 'supercar', 'bus', 'truck', 'garbageTruck', 'wreck', 'nightMarketStall', 'hotDogCart', 'foodStall',
  'umbrella', 'parasol', 'bush', 'fence', 'fenceCorner', 'cafeTable', 'bellTower', 'windmill', 'barn',
  'battleship', 'coastalGun', 'riverBoat', 'hangingShip', 'forklift', 'bollard',
  'neonSignRed', 'neonSignTeal', 'neonSignGold',
  'steelBeam',
  'fighterJet', 'helicopter',
  'arcDeTriomphe', 'pearlTower',
];

describe('the registry of the kit', () => {
  it('has every preset', () => {
    expect(Object.keys(KIT).sort()).toEqual([...NAMES].sort());
  });

  it.each(Object.entries(KIT))('builds %s, the same every time', (_name, { build }) => {
    for (const fine of [true, false]) {
      expect(build(fine).parts.length).toBeGreaterThan(0);
      expect(build(fine)).toEqual(build(fine));
    }
  });

  it('has a model for every kind of scenery of the rules', () => {
    for (const { model } of Object.values(SCENERY)) expect(KIT).toHaveProperty(model);
  });
});
