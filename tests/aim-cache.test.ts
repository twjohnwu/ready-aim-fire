// What the computer keeps within one decision saves it time and changes nothing: neither what it finds once for its shells, nor the look along an arc that spares a trace.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MatchConfig, Vec3, VehicleState } from '../src/contract';
import { MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../src/contract';
import { createSim } from '../src/sim';
import { direction, launchPoint, scale, traceShot } from '../src/sim/ballistics';
import { arcs } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { inMap, MAP_IDS } from '../src/sim/terrain';
import { Tactician } from '../src/sim/tactics';
import { refreshVehicle } from '../src/sim/vehicle';
import { playScript, SELECTABLE } from './script';

const MATCHES = 72;

/** The parts of a Tactician that are its own. */
interface Inside {
  bestZone(...asked: unknown[]): unknown;
  findZone(...asked: unknown[]): unknown;
  whereItWillBe(): VehicleState;
  foreseePlayer(): VehicleState;
  zones: Map<unknown, unknown>;
  foreseen: VehicleState | null;
}
const inside = Tactician.prototype as unknown as Inside;

afterEach(() => void vi.restoreAllMocks());

const configs = Array.from({ length: MATCHES }, (_, i): Omit<MatchConfig, 'playerShell'> => ({
  seed: 500 + i,
  map: MAP_IDS[i % MAP_IDS.length],
  difficulty: Math.floor(i / MAP_IDS.length) % 2 === 0 ? 'hell' : 'hard',
  playerVehicle: SELECTABLE[(5 * i) % SELECTABLE.length],
  computerVehicle: i % 3 === 0 ? 'mangonel' : SELECTABLE[(i + 2) % SELECTABLE.length],
}));
/** It drives, always the same way in a match, for the expert to reckon with where the player will be. */
const played = ({ seed, ...config }: (typeof configs)[number]) => JSON.stringify(playScript({ seed, ...config }, { x: Math.sin(seed), z: Math.cos(seed) }).events);

describe('what the computer finds once in a decision', () => {
  it(`leaves ${MATCHES} matches of hard and hell as they are without it, event for event`, { timeout: 600_000 }, () => {
    const found = vi.spyOn(inside, 'findZone');
    const asked = vi.spyOn(inside, 'bestZone');
    const looked = vi.spyOn(arcs, 'endsShort');
    const kept = configs.map(played);
    expect(found.mock.calls.length).toBeLessThan(0.7 * asked.mock.calls.length); // it is asked again and again
    expect(looked.mock.results.filter(({ value }) => value === true).length).toBeGreaterThan(1000);
    vi.restoreAllMocks();

    const zone = vi.spyOn(inside, 'bestZone').mockImplementation(function (this: Inside, shell, target) {
      return shell === 'bomb1910' ? null : this.findZone(shell, target);
    });
    const place = vi.spyOn(inside, 'whereItWillBe').mockImplementation(function (this: Inside) {
      return this.foreseePlayer();
    });
    const look = vi.spyOn(arcs, 'endsShort').mockReturnValue(false);
    configs.forEach((config, i) => expect(played(config) === kept[i], `${config.map} ${config.difficulty} ${config.seed}`).toBe(true));
    for (const spy of [zone, place, look]) expect(spy).toHaveBeenCalled();
  });

  it('is gone as the decision is made, and is no part of what is saved', () => {
    const { chooseShell, save } = Tactician.prototype;
    const minds: Tactician[] = [];
    let known = 0;
    vi.spyOn(Tactician.prototype, 'chooseShell').mockImplementation(function (this: Tactician) {
      minds.push(this);
      const shell = chooseShell.call(this);
      known += (this as unknown as Inside).zones.size;
      return shell;
    });
    let aimed = 0;
    playScript(configs[0], undefined, ({ state }) => {
      if (state.turn !== 'computer' || state.phase !== 'aim') return;
      const mind = minds.at(-1)!;
      const { zones, foreseen } = mind as unknown as Inside;
      expect([zones.size, foreseen]).toEqual([0, null]);
      const saved = Object.keys(save.call(mind));
      expect(saved.filter((key) => key === 'zones' || key === 'foreseen')).toEqual([]);
      aimed++;
    });
    expect(known).toBeGreaterThan(0);
    expect(aimed).toBeGreaterThan(0);
  });
});

describe('a look along an arc', () => {
  it('tells of none that a trace has hit the target that the ground ends it before, from anywhere on any map', () => {
    const rng = mulberry32(11);
    const total = { short: 0, hits: 0 };
    for (const [i, map] of MAP_IDS.entries()) {
      const { state } = createSim({ seed: i, map, playerVehicle: SELECTABLE[i % SELECTABLE.length], computerVehicle: SELECTABLE[(i + 4) % SELECTABLE.length], playerShell: 'shell' });
      const { player, computer, terrain, obstacles } = state;
      for (let n = 0; n < 1500; n++) {
        const far = 2 + rng() * 30; // also from right beside it
        const way = rng() * 2 * Math.PI;
        Object.assign(player, { x: 4 + rng() * 56, z: 4 + rng() * 34, heading: rng() * 6 });
        Object.assign(computer, { x: player.x + far * Math.sin(way), z: player.z + far * Math.cos(way) });
        if (!inMap(computer.x, computer.z)) continue;
        for (const v of [player, computer]) refreshVehicle(v, terrain);
        const aim = { yaw: way + Math.PI + (rng() - 0.5) * 0.3, pitch: PITCH_MIN + rng() * (PITCH_MAX - PITCH_MIN) };
        const from: Vec3 = launchPoint({ ...computer, ...aim }, player, terrain, obstacles);
        const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
        const isShort = arcs.endsShort(from, vel, player, terrain);
        for (const isSword of [false, true]) {
          const isHit = traceShot(from, vel, terrain, player, undefined, obstacles, isSword).hit === 'vehicle';
          expect(isShort && isHit, `${map} ${n}`).toBe(false);
          total.hits += Number(isHit);
        }
        total.short += Number(isShort);
      }
    }
    expect(total.short).toBeGreaterThan(500);
    expect(total.hits).toBeGreaterThan(500);
  });
});
