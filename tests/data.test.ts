import { describe, expect, it } from 'vitest';
import { voxelModel } from '../src/render/voxmodels';
import { SHELLS, VEHICLES } from '../src/sim';
import { DODGE_COST } from '../src/sim/damage';

const WHEELS = {
  ballista: 2, mangonel: 4, trebuchet: 4, howitzer: 2, mortar: 0,
  tiger2: 2, abrams: 2, runner: 4, runnerBike: 2, quarryback: 4,
};
const SPEEDS = {
  ballista: 8, mangonel: 7, trebuchet: 6, howitzer: 9, mortar: 10,
  tiger2: 6, abrams: 6, runner: 4, runnerBike: 7, quarryback: 4,
};

describe('vehicle data', () => {
  for (const def of Object.values(VEHICLES)) {
    it(`${def.id} matches the design and the model rules`, () => {
      expect(def.speed).toBe(SPEEDS[def.id]);
      expect(def.wheels).toBe(WHEELS[def.id]);
      expect(def.maxHp).toBe(def.id === 'runnerBike' ? 3000 : 10000);
      expect(def.selectable).toBe(def.id !== 'runnerBike');
      expect([def.pivot[0], def.pivot[2]]).toEqual([0, 0]);
      expect(def.parts.length).toBeGreaterThanOrEqual(6);
      expect(def.parts.length).toBeLessThanOrEqual(45);
      const wheels = def.parts.filter((p) => p.role === 'wheel').map((p) => p.wheel);
      expect(wheels).toEqual(Array.from({ length: def.wheels }, (_, i) => i));
      for (const role of ['body', 'turret', 'barrel']) {
        expect(def.parts.some((p) => p.role === role)).toBe(true);
      }
      // The Mangonel's loaded arm is at the rear and turns without pitching.
      const attach = def.id === 'mangonel' ? 'turret' : 'barrel';
      for (const p of def.parts.filter((part) => part.role === 'barrel')) expect(p.attach).toBe(attach);
    });
  }

  it('gives every vehicle one wheel hit box per wheel', () => {
    for (const def of Object.values(VEHICLES)) {
      expect(def.parts.filter((p) => p.role === 'wheel'), def.id).toHaveLength(def.wheels);
    }
  });

  it('draws each of the four Mangonel wheels in the voxel model', () => {
    const wheels = voxelModel('mangonel').filter((m) => typeof m.key === 'number');
    expect(wheels.map((m) => m.key)).toEqual([0, 1, 2, 3]);
    for (const m of wheels) expect(m.positions.length).toBeGreaterThan(0);
  });

  it('says of the Howitzer what a dodge takes at most', () => {
    expect(VEHICLES.howitzer.descZh).toContain(`最多消耗 ${DODGE_COST} 點移動能量`);
  });

  it('has nine shells', () => {
    expect(Object.keys(SHELLS)).toHaveLength(9);
  });
});
