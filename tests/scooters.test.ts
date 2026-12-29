// The scooter wave of Taipei: when it comes, whom it hurts, and that it harms nothing else. Two devices and the computer: tram.test.ts.
import { describe, expect, it } from 'vitest';
import { Block, MAP_D, MAP_W, type Difficulty, type VehicleId, type VehicleState } from '../src/contract';
import type { Duel } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { CROSSING_TANK, SCOOTERS } from '../src/sim/maps/taipei';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { ofType } from './helpers';
import { beforeRun, cellOf, nextTurn } from './range';
import { playScript } from './script';

const put = (v: VehicleState, x: number, z: number, { state }: Duel) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, state.terrain);
};

/** The first wave has just come, with everything where `set` has put it. */
function crossed(set: (duel: Duel) => void, vehicle: VehicleId = 'abrams') {
  const duel = beforeRun('taipei', { playerVehicle: vehicle });
  set(duel);
  const before = duel.save();
  const events = nextTurn(duel);
  return { duel, state: duel.state, before, events, damage: ofType(events, 'damage') };
}

describe('the scooter wave of Taipei', () => {
  it('rides up the side road from bottom to top, every 2 to 3 rounds', () => {
    expect(generateMap('taipei', mulberry32(1)).tracks).toEqual([SCOOTERS]);
    expect([SCOOTERS.along, SCOOTERS.lanes, SCOOTERS.direction, SCOOTERS.rounds]).toEqual(['z', [29, 34], -1, [2, 3]]);
    const gaps = new Set<number>();
    for (let seed = 1; seed <= 6; seed++) {
      const duel = beforeRun('taipei', { seed });
      let last = 0;
      for (let n = 0; n < 16; n++) {
        for (const e of ofType(nextTurn(duel), 'trainPassed')) {
          expect(e).toEqual({ type: 'trainPassed', track: 'scooters', direction: -1, kind: 'scooters' });
          if (last) gaps.add(duel.state.turnNumber - last);
          last = duel.state.turnNumber;
        }
      }
    }
    expect([...gaps].sort()).toEqual([4, 6]);
  });

  it('is marked on hard and between two players, unmarked on hell, and never comes on easy', () => {
    const how = (difficulty: Difficulty, pvp = false) => runningIn([SCOOTERS], { difficulty, pvp }).map(({ hidden }) => hidden);
    expect([how('easy'), how('hard'), how('hell'), how('easy', true)]).toEqual([[], [false], [true], [false]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const { events } = playScript({ seed: 1, map: 'taipei', playerVehicle: 'tiger2', computerVehicle: 'tiger2', difficulty });
      const [told, passed] = [ofType(events, 'trainAnnounced'), ofType(events, 'trainPassed')];
      expect([told.length > 0, passed.length > 0], difficulty).toEqual([difficulty === 'hard', difficulty !== 'easy']);
      if (told[0]) expect(told[0]).toEqual({ type: 'trainAnnounced', track: 'scooters', direction: -1, turns: 2, kind: 'scooters' });
    }
  });

  it.each<VehicleId>(['abrams', 'tiger2', 'mortar', 'quarryback'])('takes 300 off a %s and leaves it where it is, free to drive', (vehicle) => {
    const { damage, events, duel, state: { player } } = crossed((of) => put(of.state.player, 31.5, 25.5, of), vehicle);
    expect(damage).toEqual([{
      type: 'damage', side: 'player', amount: 300, cause: 'scooters', part: null, crit: false, halved: false, hpAfter: player.maxHp - 300,
    }]);
    expect([ofType(events, 'pushed'), player.x, player.z, player.pushed]).toEqual([[], 31.5, 25.5, false]);
    player.brokenDown = false;
    for (let i = 0; i < 20; i++) duel.step(1 / 60, { player: { x: 1, z: 0 }, computer: { x: 0, z: 0 } });
    expect(player.x).toBeGreaterThan(31.6);
  });

  it('hits whose middle is in columns 29 to 34 alone, from the top edge to the bottom one', () => {
    for (const [x, z, hits] of [[28.99, 25.5, 0], [29, 25.5, 1], [34.99, 25.5, 1], [35, 25.5, 0], [31.5, 2.5, 1], [31.5, MAP_D - 2.5, 1]]) {
      expect(crossed((duel) => put(duel.state.player, x, z, duel)).damage.length, `${x}, ${z}`).toBe(hits);
    }
  });

  it('hits both, whatever stands between, and no building, rubble, tree, sword or fuel tank', () => {
    const on = { sword: cellOf(30, 10), tree: cellOf(33, 12), wall: [29, 30, 31, 32, 33, 34].map((x) => cellOf(x, 15)), rubble: cellOf(31, 30) };
    const { state, before, duel, events, damage } = crossed((of) => {
      const { terrain, obstacles, player, computer } = of.state;
      put(player, 31.5, 25.5, of);
      put(computer, 32.5, 34.5, of);
      obstacles.push({ kind: 'sword', cell: on.sword });
      const stands: [number, Block, number][] = [[on.tree, Block.Leaf, 6], [on.rubble, Block.Rubble, 4], ...on.wall.map((c): [number, Block, number] => [c, Block.Brick, 8])];
      for (const [cell, kind, height] of stands) Object.assign(terrain.height, { [cell]: height }), Object.assign(terrain.kind, { [cell]: kind });
    });
    expect(damage.map(({ side, amount }) => [side, amount])).toEqual([['computer', 300], ['player', 300]]);
    expect(events.filter(({ type }) => (
      ['terrainChanged', 'collapse', 'buildingHit', 'swordBroken', 'fuelBroken', 'fuelTaken', 'sceneryBroken', 'wheelHit'].includes(type)
    ))).toEqual([]);
    const after = duel.save();
    expect([after.terrain, after.lost, after.state.obstacles, after.state.fuel]).toEqual([before.terrain, before.lost, before.state.obstacles, before.state.fuel]);
    expect(state.fuel).toContain(CROSSING_TANK[1] * MAP_W + CROSSING_TANK[0]);
  });

  it('can take the last hit points', () => {
    const { state } = crossed((duel) => {
      put(duel.state.player, 31.5, 25.5, duel);
      duel.state.player.hp = 300;
    });
    expect([state.phase, state.winner]).toEqual(['over', 'computer']);
  });
});
