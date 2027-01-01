// The tram of Hong Kong: when it comes, whom it hurts and pushes, what it leaves alone, and who gets to know. What holds for
// the scooters of Taipei as well, between two devices and for the computer, is asked of both maps here.
import { describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type Difficulty, type MapId, type Side, type SimEvent, type VehicleId, type VehicleState } from '../src/contract';
import { HASH_EVERY, Lockstep } from '../src/net/lockstep';
import { createLoopback } from '../src/net/loopback';
import { duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { MAP_IDS, generateMap } from '../src/sim/terrain';
import { SIGN_BOTTOM, SIGN_HARM, SIGN_ROWS, SIGNS, TANKS, TRAM, TRAM_LANES } from '../src/sim/maps/hongkong';
import { SCOOTERS } from '../src/sim/maps/taipei';
import { mulberry32 } from '../src/sim/rng';
import { type Drive, Tactician } from '../src/sim/tactics';
import { isOnTrack, RUNS, SHOVE_MOST } from '../src/sim/train';
import { canStand, distanceToCell, drive, refreshVehicle } from '../src/sim/vehicle';
import { Clock, createDuelist, randomSetup, recordTicks } from './duelists';
import { bestOf, msLimit, ofType, throwOnto, worked } from './helpers';
import { beforeRun, cellOf, nextTurn, playUntil } from './range';
import { digest, playScript, portably, SELECTABLE } from './script';
import { copyOf, TRAIN_TAMPERS } from './tamper';

const put = (v: VehicleState, x: number, z: number, { state }: Pick<Duel, 'state'>) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, state.terrain);
};
const away = (duel: Duel) => { // both in the side lane, off the track
  put(duel.state.player, 18.5, 30.5, duel);
  put(duel.state.computer, 45.5, 30.5, duel);
};

/** The first tram has just come, with everything where `set` has put it. */
function crossed(set: (duel: Duel) => void, vehicle: VehicleId = 'abrams', other: VehicleId = 'abrams') {
  const duel = beforeRun('hongkong', { playerVehicle: vehicle, computerVehicle: other });
  away(duel);
  duel.state.trains[0].direction = 1;
  set(duel);
  const events = nextTurn(duel);
  return { duel, state: duel.state, events, damage: ofType(events, 'damage'), pushed: ofType(events, 'pushed') };
}

/** Full ahead, in each direction, for as long as this takes: how far the player gets. */
function driven(duel: Duel): number {
  const { player } = duel.state;
  const { x, z } = player;
  player.brokenDown = false;
  for (const way of [{ x: 1, z: 0 }, { x: 0, z: 1 }, { x: -1, z: 0 }]) {
    for (let i = 0; i < 20; i++) duel.step(1 / 60, { player: way, computer: { x: 0, z: 0 } });
  }
  return Math.abs(player.x - x) + Math.abs(player.z - z);
}

/** The player, whom the tram has just hit, stays put in the move that has begun, and drives in the one after it. */
function isHeld(duel: Duel): void {
  const { state } = duel;
  expect([state.turn, state.phase, state.player.pushed, state.player.energy > 50]).toEqual(['player', 'move', true, true]);
  expect(driven(duel)).toBe(0);
  nextTurn(duel);
  nextTurn(duel);
  expect([state.turn, state.phase, state.player.pushed]).toEqual(['player', 'move', false]);
  expect(driven(duel)).toBeGreaterThan(0.2);
}

describe('the tram of Hong Kong', () => {
  it('runs along the street from edge to edge, every 3 to 4 rounds', () => {
    const { tracks } = generateMap('hongkong', mulberry32(1));
    expect(tracks).toEqual([TRAM]);
    expect([TRAM.along, TRAM.lanes, TRAM.rounds]).toEqual(['x', [19, 20], [3, 4]]);
    const gaps = new Set<number>();
    const ways = new Set<number>();
    for (let seed = 1; seed <= 6; seed++) {
      const duel = beforeRun('hongkong', { seed });
      let last = 0;
      for (let n = 0; n < 16; n++) {
        away(duel);
        for (const { direction, kind } of ofType(nextTurn(duel), 'trainPassed')) {
          expect(kind).toBe('tram');
          ways.add(direction);
          if (last) gaps.add(duel.state.turnNumber - last);
          last = duel.state.turnNumber;
        }
      }
    }
    expect([[...gaps].sort(), [...ways].sort()]).toEqual([[6, 8], [-1, 1]]);
  });

  it('rings a round ahead on easy, on hard and between two players, and comes unheard on hell', () => {
    const how = (difficulty: Difficulty, pvp = false) => runningIn([TRAM], { difficulty, pvp }).map(({ hidden }) => hidden);
    expect([how('easy'), how('hard'), how('hell'), how('easy', true)]).toEqual([[false], [false], [true], [false]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const { events } = playScript({ seed: 1, map: 'hongkong', playerVehicle: 'tiger2', computerVehicle: 'tiger2', difficulty });
      const told = ofType(events, 'trainAnnounced');
      expect(ofType(events, 'trainPassed').length, difficulty).toBeGreaterThan(0);
      if (difficulty === 'hell') expect(told).toEqual([]);
      else expect(told[0]).toEqual({ type: 'trainAnnounced', track: 'tram', direction: expect.any(Number), turns: 2, kind: 'tram' });
    }
  });

  it.each<VehicleId>(['abrams', 'tiger2', 'mortar', 'quarryback'])('takes 500 off a %s and shoves it 3 blocks on, so that it cannot drive in its next move', (vehicle) => {
    const { duel, damage, pushed, state: { player } } = crossed((duel) => put(duel.state.player, 28.5, 20.5, duel), vehicle);
    expect(damage).toEqual([{
      type: 'damage', side: 'player', amount: 500, cause: 'tram', part: null, crit: false, halved: false, hpAfter: player.maxHp - 500, by: 'field',
    }]);
    expect(pushed).toEqual([{ type: 'pushed', side: 'player', from: { x: 28.5, y: 3, z: 20.5 }, to: { x: 31.5, y: 3, z: 20.5 } }]);
    expect([player.x, player.pushed]).toEqual([31.5, true]);
    isHeld(duel);
  });

  it.each<[string, VehicleId, number, number, number]>([
    ['at the edge of the field', 'abrams', 61.5, 1, 62.375],
    ['at the other edge', 'abrams', 2.5, -1, 1.625],
    ['with no way at all left to that', 'abrams', 64 - VEHICLES.abrams.radius, 1, 64 - VEHICLES.abrams.radius],
    ['between two cells', 'tiger2', 28.8125, 1, 31.8125],
  ])('shoves one %s only as far as there is room, and holds it back all the same', (_, vehicle, x, direction, to) => {
    const { duel, damage, pushed, state: { player } } = crossed((of) => {
      of.state.trains[0].direction = direction as 1 | -1;
      put(of.state.player, x, 19.75, of);
    }, vehicle);
    expect(damage.map(({ amount }) => amount)).toEqual([500]);
    expect(pushed).toEqual([{ type: 'pushed', side: 'player', from: { x, y: 3, z: 19.75 }, to: { x: to, y: 3, z: 19.75 } }]);
    expect([player.x, player.z, player.pushed]).toEqual([to, 19.75, true]);
    isHeld(duel);
  });

  it.each<[string, (duel: Duel) => void]>([
    ['a wall', ({ state: { terrain } }) => void (terrain.height[cellOf(32, 20)] = 8)],
    ['water', ({ state: { terrain } }) => void Object.assign(terrain.kind, { [cellOf(32, 20)]: Block.Water })],
    ['a tree, which it only fells afterwards', ({ state: { terrain } }) => {
      terrain.height[cellOf(32, 20)] = 6;
      terrain.kind[cellOf(32, 20)] = Block.Leaf;
    }],
  ])('stops a shove before %s, and looks for no place behind that', (_, block) => {
    const { duel, state: { player } } = crossed((of) => {
      put(of.state.player, 28.5, 20.5, of);
      block(of);
    });
    expect(player.x).toBeLessThanOrEqual(32 - VEHICLES.abrams.radius);
    expect(player.x).toBeGreaterThan(32 - VEHICLES.abrams.radius - 0.125);
    isHeld(duel);
  });

  it.each([1, -1] as const)('shoves the first of two only up to the other one, and that one on, way %i', (direction) => {
    const { state: { player, computer }, pushed } = crossed((of) => {
      of.state.trains[0].direction = direction;
      put(of.state.player, 32 - 2 * direction, 20.5, of);
      put(of.state.computer, 32 + 2 * direction, 20.5, of);
    });
    expect(pushed.map(({ side }) => side)).toEqual(['player', 'computer']);
    const way = direction * (player.x - (32 - 2 * direction));
    expect(way).toBeGreaterThan(4 - 2 * VEHICLES.abrams.radius - 0.125);
    expect(way).toBeLessThanOrEqual(4 - 2 * VEHICLES.abrams.radius);
    expect(computer.x).toBe(32 + 5 * direction);
    expect([player.pushed, computer.pushed]).toEqual([true, true]);
  });

  /** The fallen sign of column 31 in rows 21 and 22, two blocks high. */
  const SOUTH = SIGNS[5];
  const fell = ({ state: { terrain } }: Duel) => {
    for (const z of SOUTH.lies) {
      terrain.height[cellOf(SOUTH.x, z)] = 5;
      terrain.kind[cellOf(SOUTH.x, z)] = Block.Metal;
    }
  };

  it.each([1, -1] as const)('leaves no part of a hull over a fallen sign beside the track, though a drive may, way %i', (direction) => {
    const { radius } = VEHICLES.abrams;
    const from = SOUTH.x + 0.5 - 3 * direction;
    const { state: { player, computer, terrain } } = crossed((of) => {
      of.state.trains[0].direction = direction;
      put(of.state.player, from, 20, of);
      fell(of);
    });
    expect(distanceToCell(player.x, player.z, SOUTH.x, SOUTH.lies[0])).toBeGreaterThanOrEqual(radius);
    expect(player.x).toBe(from + 1.25 * direction); // and no step short of that
    expect(canStand(player, computer, terrain, [], player.x + 0.125 * direction, player.z)).toBe(true);
    expect(player.pushed).toBe(true);
  });

  it.each([[0.5, 3], [-1, 0]])('takes a hull that a drive has brought over a fallen sign off that, and no farther over it: from %f, by %f', (at, by) => {
    const { state: { player } } = crossed((of) => {
      put(of.state.player, SOUTH.x + 0.5 + at, 20, of);
      fell(of);
    });
    expect([player.x, player.z, player.pushed]).toEqual([SOUTH.x + 0.5 + at + by, 20, true]);
  });

  it('stops short of a crater in which rubble beside it would be in its hull, though that comes no nearer', () => {
    const { state: { player } } = crossed((of) => {
      const { height, kind, crater } = of.state.terrain;
      put(of.state.player, 30.0625, 19.05, of); // the last of its steps is from 32.9375 to 33.0625
      Object.assign(height, { [cellOf(32, 17)]: 4 });
      Object.assign(kind, { [cellOf(32, 17)]: Block.Rubble });
      for (const z of TRAM_LANES) for (const x of [33, 34, 35]) height[cellOf(x, z)] = 2, crater[cellOf(x, z)] = 1;
    });
    expect([player.x, player.y, player.pushed]).toEqual([32.9375, 3, true]);
  });

  it('is stopped by a hull that it would brush between two steps', () => {
    const { state: { player, computer } } = crossed((of) => {
      put(of.state.player, 30, 19.1, of);
      put(of.state.computer, 30.08, 20.8998, of);
    }, 'mortar', 'mortar');
    expect([computer.x, player.x]).toEqual([33.08, 30]);
    const { state } = crossed((of) => { // a hundredth of a block farther aside
      put(of.state.player, 30, 19.1, of);
      put(of.state.computer, 30.08, 20.91, of);
    }, 'mortar', 'mortar');
    expect(state.player.x).toBe(33);
  });

  it('hits whose middle is on rows 19 and 20 alone', () => {
    for (const [z, hits] of [[18.99, 0], [19, 1], [20.99, 1], [21, 0]]) {
      expect(crossed((duel) => put(duel.state.player, 28.5, z, duel)).damage.length, `${z}`).toBe(hits);
    }
  });

  it('passes under all twelve signs, which hang on, and leaves whom it hits under one unhurt by that', () => {
    const { x } = SIGNS[4];
    const { duel, events, damage, state } = crossed((of) => put(of.state.player, x + 0.5, 20.5, of));
    expect(ofType(events, 'trainPassed').length).toBe(1);
    expect(events.filter(({ type }) => ['slabHit', 'slabFell', 'dropStage', 'terrainChanged'].includes(type))).toEqual([]);
    expect(damage.map(({ cause }) => cause)).toEqual(['tram']);
    const { roof, height } = state.terrain;
    expect(roof!.slabs).toEqual(generateMap('hongkong', mulberry32(1)).terrain.roof!.slabs);
    for (const sign of SIGNS) {
      for (const z of TRAM_LANES) expect([roof!.bottom[cellOf(sign.x, z)], height[cellOf(sign.x, z)]]).toEqual([SIGN_BOTTOM, 3]);
    }
    expect(roof!.drops!.map(({ stage }) => stage)).toEqual(SIGNS.map(() => 0));
    expect(duel.save().lost.every((points) => points === 0)).toBe(true);
  });

  it('does as the train to what is on its track: it breaks a sword and a tank and fells a tree; rubble and a building stay', () => {
    const on = { sword: cellOf(30, 19), tree: cellOf(33, 20), tank: cellOf(35, 19), rubble: cellOf(37, 19), wall: cellOf(39, 20) };
    const { state, events } = crossed(({ state: { terrain, obstacles, fuel } }) => {
      obstacles.push({ kind: 'sword', cell: on.sword });
      fuel.push(on.tank);
      for (const [cell, kind, height] of [[on.tree, Block.Leaf, 6], [on.rubble, Block.Rubble, 4], [on.wall, Block.Concrete, 5]]) {
        terrain.kind[cell] = kind;
        terrain.height[cell] = height;
      }
    });
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell: on.sword, cause: 'train' }]);
    expect(ofType(events, 'fuelBroken')).toEqual([{ type: 'fuelBroken', cell: on.tank }]);
    expect(ofType(events, 'terrainChanged').map(({ cells }) => cells)).toEqual([[on.tree]]);
    expect([on.tree, on.rubble, on.wall].map((cell) => state.terrain.height[cell])).toEqual([3, 4, 5]);
  });
});

describe('the maps without either', () => {
  it('have tracks for trains alone', () => {
    for (const map of MAP_IDS.filter((id) => id !== 'hongkong' && id !== 'taipei')) {
      for (const track of generateMap(map, mulberry32(1)).tracks ?? []) expect(Object.keys(track).sort(), map).toEqual(['along', 'id', 'lanes', 'modes', 'rounds']);
    }
  });

  /** The trains of twelve turns with both vehicles on the track of each, and what they do to them. */
  function trace(map: MapId): { told: string[]; hash: string } {
    const { tracks = [] } = generateMap(map, mulberry32(3));
    const duel = beforeRun(map, { seed: 3 });
    const { state } = duel;
    const told: string[] = [];
    const all: SimEvent[] = [];
    for (let n = 0; n < 12; n++) {
      const run = state.trains.find(({ arrives }) => arrives === state.turnNumber + 1);
      if (run) {
        const { along, lanes: [lane] } = tracks.find(({ id }) => id === run.track)!;
        for (const [v, at] of [[state.player, 24.25], [state.computer, 30.5]] as const) {
          put(v, ...(along === 'x' ? [at, lane + 1.25] : [lane + 1.25, at]) as [number, number], duel);
          v.hp = v.maxHp;
        }
      }
      const events = nextTurn(duel);
      all.push(...events);
      for (const e of events) {
        if (e.type === 'trainAnnounced' || e.type === 'trainPassed') told.push(`${state.turnNumber} ${e.type} ${e.track} ${e.direction}`);
        if (e.type === 'damage' && e.cause === 'train') told.push(`${state.turnNumber} ${e.side} -${e.amount}`);
        if (e.type === 'pushed') told.push(`${state.turnNumber} ${e.side} to ${e.to.x}, ${e.to.z}`);
      }
    }
    return { told, hash: digest(all) };
  }

  // As they were before there was any run but a train.
  it.each<[MapId, string[], string]>([
    ['railway', [
      '7 trainPassed cross -1', '7 computer -1000', '7 computer to 31.5, 27.5', '7 player -1000', '7 player to 31.5, 20.5',
      '9 trainAnnounced main -1',
      '11 trainPassed main -1', '11 computer -1000', '11 computer to 27.5, 20.5', '11 player -1000', '11 player to 20.5, 20.5',
      '13 trainAnnounced cross -1',
      '15 trainPassed cross -1', '15 computer -1000', '15 computer to 31.5, 27.5', '15 player -1000', '15 player to 31.5, 20.5',
      '17 trainAnnounced main -1',
    ], '99de0c0c'],
    ['tokyo', [
      '9 trainPassed upper -1', '9 computer -1000', '9 computer to 27.5, 17.5', '9 player -1000', '9 player to 20.5, 17.5',
      '15 trainAnnounced lower -1',
      '17 trainPassed lower -1', '17 computer -1000', '17 computer to 27.5, 22.5', '17 player -1000', '17 player to 20.5, 22.5', '17 trainAnnounced upper -1',
      '19 trainPassed upper -1', '19 computer -1000', '19 computer to 27.5, 17.5', '19 player -1000', '19 player to 20.5, 17.5',
    ], 'b092378c'],
  ])('the trains of %s come, hit and push as they always have', (map, told, hash) => {
    const now = portably(() => trace(map));
    expect(now.told.filter((line) => line.includes('trainPassed')).length).toBeGreaterThan(1);
    expect(now).toEqual({ told, hash });
  });
});

// ---------- both maps ----------

const CROSSINGS = [['hongkong', TRAM, 'tram'], ['taipei', SCOOTERS, 'scooters']] as const;
/** A place on each track, and one from which the player shoots at nothing, far from it. */
const ON: Record<'hongkong' | 'taipei', [x: number, z: number]> = { hongkong: [38.5, 19.5], taipei: [31.5, 25.5] };
const SAFE: typeof ON = { hongkong: [18.5, 30.5], taipei: [7.5, 19.5] };

describe.each(CROSSINGS)('the computer on %s', (map, track, kind) => {
  const sim = (difficulty: Difficulty, seed: number, vehicle: VehicleId = 'abrams') => createSim({
    seed, map, playerVehicle: 'abrams', computerVehicle: vehicle, playerShell: 'lance', difficulty,
  });
  /** Set down on the track as its last turn before the run begins; what the run then does to it. */
  function caught(difficulty: Difficulty, seed: number, change: (state: ReturnType<typeof sim>['state']) => void = () => {}): SimEvent[] {
    const match = sim(difficulty, seed);
    const { state } = match;
    const events: SimEvent[] = [];
    let isSet = false;
    for (let i = 0; i < 60_000; i++) {
      if (state.phase === 'over') throw new Error('over too soon');
      if (state.turn === 'player' && state.phase === 'move') {
        put(state.player, ...SAFE[map], match);
        match.endMove();
        match.setAim(0, 1);
        match.fire();
      }
      const lasts = state.turn === 'player' && state.phase === 'flight' && state.projectiles.length === 0;
      if (!isSet && lasts && state.trains[0]?.arrives === state.turnNumber + 2) {
        isSet = true;
        put(state.computer, ...ON[map], match);
        Object.assign(state.computer, { energy: 100, hp: state.computer.maxHp, paralysis: null });
        Object.assign(state.player, { hp: state.player.maxHp });
        change(state);
      }
      const now = match.step(1 / 60, { x: 0, z: 0 });
      if (isSet) events.push(...now);
      if (ofType(now, 'trainPassed').length > 0) {
        expect(isSet).toBe(true);
        return events;
      }
    }
    throw new Error('never comes');
  }
  const hits = (events: SimEvent[]) => ofType(events, 'damage').filter((e) => e.side === 'computer' && e.cause === kind).length;

  it.each(['hard', 'hell'] as const)('%s leaves the track before the run comes, announced or not', (difficulty) => {
    for (let seed = 1; seed <= 6; seed++) expect(hits(caught(difficulty, seed)), `seed ${seed}`).toBe(0);
  });

  it('hell knows of the one that nobody is told of; hard does not look at one, and is hit when it cannot leave', () => {
    const world = generateMap(map, mulberry32(1));
    const { state } = sim('hell', 1);
    put(state.computer, ...ON[map], { state });
    const inWay = (level: 'hard' | 'hell', hidden: boolean) => {
      state.trains = [{ track: track.id, direction: 1, arrives: 5, hidden }];
      const brain = new Tactician(level, state, mulberry32(3), world.ground, world.tracks);
      return (brain as unknown as { inTrainsWay(v: VehicleState): boolean }).inTrainsWay(state.computer);
    };
    expect([inWay('hell', true), inWay('hell', false), inWay('hard', true), inWay('hard', false)]).toEqual([true, true, false, true]);
    expect(hits(caught('hard', 1, ({ computer }) => (computer.energy = 0)))).toBe(1);
  });

  /** On each lane with one block of way left in it, the player so near that every way out leads nearer: from the side, and from the end of the lane. */
  const CORNERED: Record<typeof map, [its: [x: number, z: number], player: [x: number, z: number]]> = {
    hongkong: [[31.5, 19.25], [31.5, 15.75]], taipei: [[29.25, 19.25], [25.25, 19.25]],
  };

  /** Where its drive leads on its turn from there, with so much energy and a run on its way; null when it stays. */
  function goesTo(
    level: 'hard' | 'hell', its: readonly [x: number, z: number], near: readonly [x: number, z: number], energy: number,
    run: { hidden: boolean } | null, change: (state: ReturnType<typeof sim>['state']) => void = () => {}, vehicle?: VehicleId,
  ): VehicleState | null {
    const { ground, tracks } = generateMap(map, mulberry32(1));
    const { state } = sim(level, 1, vehicle);
    put(state.computer, ...its, { state });
    put(state.player, ...near, { state });
    Object.assign(state, { turn: 'computer', phase: 'move' });
    state.computer.energy = energy;
    state.trains = run ? [{ track: track.id, direction: track.direction ?? 1, arrives: 5, hidden: run.hidden }] : [];
    change(state);
    const way = new Tactician(level, state, mulberry32(3), ground, tracks).planDrive();
    if (!way) return null;
    const there = { ...state.computer };
    follow(there, way, state);
    return there;
  }

  /** As the match drives. */
  function follow(v: VehicleState, way: Drive, { player, terrain }: ReturnType<typeof sim>['state']): void {
    for (let left = way.distance, moved = 1; left > 1e-6 && moved > 0; left -= moved) {
      moved = drive(v, player, terrain, way.x, way.z, Math.min(1 / 60, left / v.speed));
    }
  }

  it.each([true, false])('hell leaves the lane also towards a player who is near (hidden: %s)', (hidden) => {
    const [its, near] = CORNERED[map];
    const there = goesTo('hell', its, near, 1, { hidden });
    expect(there).not.toBeNull();
    expect([isOnTrack(track, { x: its[0], z: its[1] }), isOnTrack(track, there!)]).toEqual([true, false]);
  });

  it('hard leaves the lane of a marked run when it can, and stays there when none is marked', () => {
    const [x, z] = CORNERED[map][0];
    for (const run of [{ hidden: false }, { hidden: true }, null]) {
      const there = goesTo('hard', [x, z], SAFE[map], 1, run) ?? { x, z };
      expect(isOnTrack(track, there), JSON.stringify(run)).toBe(run?.hidden !== false);
    }
  });

  it.each(['hard', 'hell'] as const)('%s keeps the energy for the dodge skill, but not when the run would be its end', (level) => {
    const at = map === 'hongkong' ? [28.5, 19.25] as const : [34.75, 19.5] as const;
    const { damage } = RUNS[kind];
    const run = { hidden: level === 'hell' };
    for (const vehicle of ['howitzer', 'mortar'] as const) {
      const from = (energy: number, hp: number, more: Partial<VehicleState> = {}) => (
        goesTo(level, at, SAFE[map], energy, run, ({ computer }) => void Object.assign(computer, { hp }, more), vehicle)
      );
      for (const [energy, hp, more] of [[14, damage], [1, damage], [14, damage + 200, { burnStacks: 1, burnTurnsLeft: 2 }]] as const) {
        const there = from(energy, hp, more);
        expect(there && isOnTrack(track, there), `${vehicle} ${energy} ${hp}`).toBe(false);
      }
      expect([from(14, damage + 1), from(14, damage + 201, { burnStacks: 1, burnTurnsLeft: 2 })], vehicle).toEqual([null, null]);
      const spared = from(17, damage)!; // with less than that it gets out as well
      expect([isOnTrack(track, spared), spared.energy >= 15], `${vehicle} at ${spared.energy}`).toEqual([false, true]);
    }
  });

  if (map === 'hongkong') {
    const isUnderSign = ({ x, z }: { x: number; z: number }) => SIGNS.some((sign) => (
      Math.floor(x) === sign.x && Math.floor(z) >= SIGN_ROWS[0] && Math.floor(z) <= SIGN_ROWS[1]
    ));

    it.each(['hard', 'hell'] as const)('%s leaves the lane for a place under no sign when it gets to one', (level) => {
      for (const sign of [SIGNS[3], SIGNS[5], SIGNS[6]]) {
        for (const z of [20.25, 20.75]) {
          for (const energy of [1, 1.5, 2, 3, 100]) {
            const there = goesTo(level, [sign.x + 0.5, z], SAFE[map], energy, { hidden: level === 'hell' });
            expect(there && [isOnTrack(track, there), isUnderSign(there)], `${sign.x} ${z} ${energy}: ${there?.x}, ${there?.z}`).toEqual([false, false]);
          }
        }
      }
    });

    it.each(['hard', 'hell'] as const)('%s goes under a sign when that is the only way out, as long as that takes less than the tram', (level) => {
      expect(SIGN_HARM).toBeLessThan(RUNS.tram.damage);
      const from = [SIGNS[5].x + 0.5, 20.25] as const;
      const run = { hidden: level === 'hell' };
      const there = goesTo(level, from, SAFE[map], 0.8, run);
      expect(there && [isOnTrack(track, there), isUnderSign(there)]).toEqual([false, true]);
      const heavy = goesTo(level, from, SAFE[map], 0.8, run, ({ terrain }) => {
        const roof = terrain.roof!;
        terrain.roof = { ...roof, falls: roof.falls.map((fall) => ({ ...fall, harm: RUNS.tram.damage + 1 })) };
      });
      expect(isOnTrack(track, heavy ?? { x: from[0], z: from[1] })).toBe(true);
    });
  }

  /** What the turn of the computer from there takes it, a run on its way: the drive, and from where that ends the shell and the aim. */
  function decides(
    level: 'hard' | 'hell', n: number, vehicle: VehicleId, [along, across]: readonly [number, number], energy: number, change: (state: ReturnType<typeof sim>['state']) => void = () => {},
  ): { ms: number; driven: number; looks: number } {
    const { ground, tracks } = generateMap(map, mulberry32(1));
    let [driven, looks] = [0, 0];
    const ms = bestOf(msLimit(20), () => {
      const { state } = createSim({ seed: 1, map, playerVehicle: SELECTABLE[n % 9], computerVehicle: vehicle, playerShell: 'lance', difficulty: level });
      change(state);
      put(state.computer, ...(track.along === 'x' ? [along, across] : [across, along]) as [number, number], { state });
      put(state.player, ...SAFE[map], { state });
      Object.assign(state, { turn: 'computer', phase: 'move' });
      state.computer.energy = energy;
      state.trains = [{ track: track.id, direction: track.direction ?? 1, arrives: 5, hidden: level === 'hell' }];
      const brain = new Tactician(level, state, mulberry32(n), ground, tracks);
      const closer = vi.spyOn(brain as unknown as { narrowWays(reserve: number): unknown }, 'narrowWays');
      const begun = worked();
      const way = brain.planDrive();
      const planned = worked();
      const { x, z } = state.computer;
      if (way) follow(state.computer, way, state);
      [driven, looks] = [Math.hypot(state.computer.x - x, state.computer.z - z), closer.mock.calls.length];
      const stopped = worked();
      brain.aim(brain.chooseShell());
      return planned - begun + worked() - stopped;
    });
    return { ms, driven, looks };
  }

  it.each(['hard', 'hell'] as const)('%s decides every turn with a run on its way in less than 20 ms', { retry: 2 }, (level) => {
    const slowest = Math.max(...Array.from({ length: 60 }, (_, n) => decides(
      level, n, SELECTABLE[(n * 2) % 9],
      [8 + (n * 7) % (track.along === 'x' ? 48 : 24), track.lanes[0] + 0.5 + (n % (track.lanes[1] - track.lanes[0] + 1))],
      [100, 2, 0.8][n % 3],
    ).ms));
    console.log(`${map}, ${level}: the slowest of 60 turns with a run on its way took ${slowest.toFixed(2)} ms`);
    expect(slowest).toBeLessThan(msLimit(20));
  });

  it.each(['hard', 'hell'] as const)('%s takes less than 20 ms also where it looks longest for a way out: far along a lane that is walled in', { retry: 2 }, (level) => {
    const [first, last] = track.lanes;
    const all = SELECTABLE.flatMap((vehicle, n) => [12.5, 20, 27.5].map((along) => {
      const beside = 1 + Math.max(0, Math.ceil(VEHICLES[vehicle].radius - (last - first + 1) / 2)); // as near as leaves it room
      return decides(level, n, vehicle, [along, (first + last + 1) / 2], 100, ({ terrain: { height }, burning }) => {
        const at = (i: number, lane: number) => (track.along === 'x' ? cellOf(i, lane) : cellOf(lane, i));
        for (let i = 0; i < (track.along === 'x' ? MAP_W : MAP_D); i++) {
          for (const lane of [first - beside, last + beside]) height[at(i, lane)] = 9;
          if (Math.abs(i + 0.5 - along) > 5) continue; // and what is alight around it makes it go on
          for (let lane = first; lane <= last; lane++) burning.push({ cell: at(i, lane), until: 9 });
        }
      });
    }));
    expect(all.map(({ looks }) => looks)).toEqual(all.map(() => 1));
    expect(Math.max(...all.map(({ driven }) => driven))).toBeGreaterThan(5);
    const slowest = Math.max(...all.map(({ ms }) => ms));
    console.log(`${map}, ${level}: the slowest turn in a lane without a way out took ${slowest.toFixed(2)} ms`);
    expect(slowest).toBeLessThan(msLimit(20));
  });

  it.each(['easy', 'hard', 'hell'] as const)('20 matches on %s end with a winner', (difficulty) => {
    let came = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { sim: { state }, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map, seed, difficulty });
      expect([state.phase, state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      if (state.turnNumber > 1) expect(ofType(events, 'fired').filter(({ side }) => side === 'computer').length, `seed ${seed}`).toBeGreaterThan(0);
      came += ofType(events, 'trainPassed').length;
    }
    expect(came).toBeGreaterThan(0);
  }, 240_000);
});

describe.each(CROSSINGS)('two devices on %s', (map, track, kind) => {
  /** True: enough of it. */
  type Seen = (matches: Lockstep[]) => boolean | void;
  /** One match on both, each at frames of its own, until it is settled. */
  function play(setup: MatchSetup, during: Seen = () => {}, scripts = [0, 1].map((i) => createDuelist(setup.seed * 2 + i))) {
    const clock = new Clock();
    const { host, guest } = createLoopback({ delay: () => 40, schedule: clock.after });
    const seats = [host, guest].map((end, i) => {
      const match = new Lockstep(i === 0 ? 'host' : 'guest', 1, setup, (m) => end.send({ v: PROTOCOL, ...m }));
      end.onMessage((data) => {
        const message = readMessage(data);
        if (!message || message === 'version') throw new Error(`refused ${JSON.stringify(data).slice(0, 200)}`);
        match.receive(message as SyncMessage);
      });
      return { match, ms: [1000 / 120, 1000 / 35][i], next: 0, ticks: recordTicks(match), script: scripts[i], events: [] as SimEvent[] };
    });
    const matches = seats.map(({ match }) => match);
    while (!matches.every((m) => m.settled)) {
      if (clock.now > 3_600_000) throw new Error('no end');
      const seat = seats[0].next <= seats[1].next ? seats[0] : seats[1];
      clock.to(seat.next);
      if (during(matches)) break;
      seat.events.push(...seat.match.step(seat.ms / 1000, seat.script(seat.match, seat.ms / 1000)));
      seat.next += seat.ms;
    }
    return { matches, seats };
  }

  const setupOf = (seed = 1): MatchSetup => ({
    seed, map, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' },
  });

  it('have the same match at every tick, for 12 seeds', () => {
    let [came, hurt] = [0, 0];
    for (let seed = 1; seed <= 12; seed++) {
      const { matches: [a, b], seats: [one, two] } = play({ ...randomSetup(seed), map });
      expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
      expect([...two.ticks]).toEqual([...one.ticks]);
      expect(a.rules.hash()).toBe(b.rules.hash());
      const passed = one.events.filter((e) => e.type === 'trainPassed');
      expect(two.events.filter((e) => e.type === 'trainPassed').length).toBe(passed.length);
      came += passed.length;
      hurt += one.events.filter((e) => e.type === 'damage' && e.cause === kind).length;
    }
    expect(came).toBeGreaterThan(8);
    if (map === 'hongkong') expect(hurt).toBeGreaterThan(0); // both start on the track
  }, 120_000);

  it('are alike again after a repair during the warning', () => {
    let taken = 0;
    let done = false;
    const { matches: [host, guest] } = play({ ...randomSetup(5), map }, ([, other]) => {
      const { state } = other.rules;
      if (other.repairs === 1 && taken === 0) taken = state.trains.length;
      if (done || state.trains.length === 0) return;
      done = true;
      state.trains = []; // it has lost sight of it
    });
    expect([host.repairs, guest.repairs, taken]).toEqual([0, 1, 1]);
    expect(guest.rules.hash()).toBe(host.rules.hash());
  }, 60_000);

  it.runIf(map === 'hongkong')('are alike again after a repair across the coming of the tram, with a dodge from the fire of a fuel tank before it', () => {
    const setup = setupOf();
    const start = beforeRun(map);
    const last = start.state.turnNumber; // the turn of 'computer', the guest, before the tram comes
    const tank = cellOf(...TANKS[0]);
    // The guest hits the tank near the host's start from its own: by which pitch?
    const duel = createDuel(duelOf(setup));
    playUntil(duel, ({ state }) => state.turnNumber === last);
    const before = structuredClone(duel.save());
    const { computer } = duel.state;
    const yaw = Math.atan2(TANKS[0][0] + 0.5 - computer.x, TANKS[0][1] + 0.5 - computer.z);
    const breaks = (pitch: number) => {
      duel.load(structuredClone(before));
      duel.endMove('computer');
      duel.setAim('computer', yaw, pitch);
      duel.fire('computer');
      for (let i = 0; i < 600 && duel.state.phase === 'flight' && duel.state.fuel.includes(tank); i++) duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
      return !duel.state.fuel.includes(tank);
    };
    const pitch = Array.from({ length: 300 }, (_, i) => i * 0.005).find(breaks)!;
    expect(pitch).toBeDefined();

    const agreedOf = (match: Lockstep) => (match as unknown as { agreed: { match: Snapshot } }).agreed.match;
    // The guest fires so many ticks after a comparison: after some of these the next one is while the tank's fireballs fly, and that after it past the tram.
    const tried = [0, 10, 20, 30, 40, 50].map((at) => {
      const known: { then?: Snapshot; now?: Snapshot } = {};
      const act = (match: Lockstep, to: number, up: number) => {
        match.endMove();
        match.setAim(to, up);
        match.fire();
        return { x: 0, z: 0 };
      };
      const still = { x: 0, z: 0 };
      const { matches: [host, guest], seats } = play(setup, ([, other]) => {
        const agreed = agreedOf(other);
        if (!known.then && agreed.state.turnNumber === last && agreed.state.projectiles.length > 0 && !agreed.state.fuel.includes(tank)) {
          known.then = structuredClone(agreed);
          other.rules.state.trains = []; // it has lost sight of it
        }
        if (other.repairs > 0) known.now ??= structuredClone(agreed);
        return other.broken || other.state.turnNumber > last + 1;
      }, [
        (sim) => {
          const { state } = sim;
          if (state.turn === 'player') return act(sim as Lockstep, 0, 1);
          return state.turnNumber === last && state.projectiles.length > 0 && !state.fuel.includes(tank) ? { x: 1, z: 0 } : still;
        },
        (sim) => {
          const match = sim as Lockstep;
          if (match.state.turn !== 'player') return still;
          if (match.state.turnNumber !== last) return act(match, 0, 1);
          return match.ticks % HASH_EVERY >= at && match.ticks % HASH_EVERY < at + 5 ? act(match, yaw, pitch) : still;
        },
      ]);
      const common = Math.min(...seats.map(({ ticks }) => Math.max(...ticks.keys())));
      return { ...known, repairs: [host.repairs, guest.repairs], alike: seats[0].ticks.get(common) === seats[1].ticks.get(common) };
    });
    for (const { then, repairs, alike } of tried) expect([repairs, alike]).toEqual([[0, then ? 1 : 0], true]);
    const across = tried.filter(({ now }) => now?.state.turnNumber === last + 1);
    expect(across.length).toBeGreaterThan(0);
    for (const { then, now } of across) {
      expect(now!.state.player.pushed).toBe(true);
      const { direction } = then!.state.trains[0];
      expect(Math.abs(now!.state.player.x - then!.state.player.x - SHOVE_MOST * direction)).toBeGreaterThan(0.2); // it has driven between the two
    }
  }, 60_000);

  it('take an honest copy at every turn, and none of a match in which the run is another one', () => {
    const setup: MatchSetup = {
      seed: 1, map, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' },
    };
    const world = mapOf(setup);
    const fits = (s: Snapshot, then?: Snapshot) => (
      readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null && isCopyOf(s, setup, map, world, then)
    );
    const duel = beforeRun(map);
    put(duel.state.player, ...ON[map], duel);
    const known = [copyOf(duel)];
    expect(known[0].state.trains).toEqual([{ track: track.id, direction: track.direction ?? expect.any(Number), arrives: duel.state.turnNumber + 1, hidden: false }]);
    expect(fits(known[0])).toBe(true);
    const refused = (s: Snapshot, then: Snapshot | undefined, kinds: string[]) => {
      for (const kind of kinds) {
        const t = structuredClone(s);
        TRAIN_TAMPERS[kind](t, world, () => 0.1);
        expect(JSON.stringify(t) === JSON.stringify(s), kind).toBe(false);
        expect(fits(t, then), kind).toBe(false);
      }
    };
    refused(known[0], known[0], [
      'a train less, or one that nobody sent', 'a train the other way', 'a train at another time', 'a train that is a secret, or no longer one',
      'another next train', 'a vehicle that can drive again, or no longer',
    ]);
    refused(known[0], undefined, ['a train at another time', 'a train that is a secret, or no longer one']);
    const turned = structuredClone(known[0]);
    turned.state.trains[0].direction *= -1;
    expect(fits(turned)).toBe(map === 'hongkong'); // scooters run one way only: that is known without the match before

    for (let n = 0; n < 8; n++) {
      nextTurn(duel);
      const s = copyOf(duel);
      expect(fits(s), `${n}`).toBe(true);
      for (const then of known) expect(fits(s, then), `${n}`).toBe(true);
      if (n === 0) expect(s.state.player.pushed).toBe(map === 'hongkong');
      if (n === 0 && map === 'taipei') {
        s.state.player.pushed = true; // no scooter pushes anybody
        expect([fits(s), fits(s, known[0])]).toEqual([false, false]);
      }
      known.push(copyOf(duel));
    }
  }, 60_000);

  it('take no copy with a run drawn before the first turn on which this track can have one, whatever else is known', () => {
    const setup = setupOf();
    const first = Math.max(3, 2 * track.rounds[0] - 1); // the least of its rounds after the start
    const duel = createDuel(duelOf(setup));
    playUntil(duel, ({ state }) => state.turnNumber === 3);
    const honest = copyOf(duel);
    expect(isCopyOf(honest, setup, map)).toBe(true);
    const drawnAt = (turn: number, next: number) => {
      const s = structuredClone(honest);
      s.state.trains = turn === 3 ? [{ track: track.id, direction: track.direction ?? 1, arrives: 5, hidden: false }] : [];
      s.nextTrains = [next];
      return isCopyOf(s, setup, map);
    };
    expect(drawnAt(3, 3 + 2 * track.rounds[0])).toBe(first === 3);
    const start = copyOf(createDuel(duelOf(setup)));
    expect([first - 2, first].map((next) => isCopyOf({ ...start, nextTrains: [next] }, setup, map))).toEqual([false, true]);
  });

  it('take every honest copy, whatever is known, and none with a vehicle that the run has not left there', () => {
    const count = { copies: 0, held: 0, short: 0, forged: 0 };
    for (let seed = 1; seed <= 12; seed++) {
      const setup: MatchSetup = { ...randomSetup(seed), map, host: 'player' };
      const world = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      const dice = mulberry32(seed + 700);
      // More along the lanes than across them, so that some are still there when the run comes.
      const way = () => ({ x: (dice() * 2 - 1) * (track.along === 'x' ? 3 : 0.4), z: (dice() * 2 - 1) * (track.along === 'z' ? 3 : 0.4) });
      if (map === 'taipei') for (const [side, z] of [['player', 15.5], ['computer', 25.5]] as const) put(state[side], 31.5, z, duel);
      const known: Snapshot[] = [copyOf(duel)];
      let ended: Snapshot | null = null; // the last turn that ended with a shot
      let halted: Snapshot | null = null; // and the last one of the computer, as it stopped
      let [turn, acts, ways] = [0, 0, { player: way(), computer: way() }];
      for (let step = 0; state.phase !== 'over' && state.turnNumber <= 18; step++) {
        const isNew = state.turnNumber !== turn;
        if (isNew) [turn, acts, ways] = [state.turnNumber, 25 * dice(), { player: way(), computer: way() }];
        const s = copyOf(duel);
        if (isNew || step % 15 === 0) {
          for (const then of [undefined, known[Math.floor(dice() * known.length)], ended ?? undefined]) {
            if (!isCopyOf(s, setup, map, world, then)) throw new Error(`refused, seed ${seed}, turn ${turn} ${state.phase}, by one of turn ${then?.state.turnNumber}`);
            count.copies++;
          }
        }
        if (isNew && s.state.phase === 'move' && ended?.state.turnNumber === turn - 1) {
          const before = ended;
          if (halted?.state.turnNumber === turn - 1) {
            if (!isCopyOf(s, setup, map, world, halted)) throw new Error(`refused, seed ${seed}, turn ${turn}, by where the computer had stopped`);
            const t = structuredClone(s);
            t.state.computer.pushed = !t.state.computer.pushed;
            if (t.state.computer.hp > 0 && isCopyOf(t, setup, map, world, halted)) throw new Error(`taken: seed ${seed}, turn ${turn}, the computer held back or not`);
          }
          for (const side of ['player', 'computer'] as const) {
            if (!s.state[side].pushed || ended.state[side].pushed) continue;
            count.held++;
            const { x, z } = s.state[side];
            count.short += Number(Math.abs(x - ended.state[side].x) < SHOVE_MOST);
            const forge = (change: (v: VehicleState) => void) => {
              const t = structuredClone(s);
              change(t.state[side]);
              if (isCopyOf(t, setup, map, world, before)) throw new Error(`taken: seed ${seed}, turn ${turn}, ${side} at ${JSON.stringify([x, z, t.state[side].x, t.state[side].z])}`);
              count.forged++;
            };
            for (const far of [-3, -1, -0.125, 0.125, 1, 3, 0.01]) forge((v) => void (v.x += far));
            for (const far of [-0.5, 0.25]) forge((v) => void (v.z += far));
            forge((v) => void (v.pushed = false));
          }
        }
        if (isNew && state.phase === 'move' && map === 'hongkong' && state.trains[0]?.arrives === turn + 1) { // both on its lanes as the turn before it begins, often near each other or the edge
          const x = 2 + dice() * 54;
          put(state.player, x, 19 + dice() * 1.9, duel);
          put(state.computer, x + 3.5 + dice() * 3, 19 + dice() * 1.9, duel);
          ways = { player: { x: dice() * 2 - 1, z: 0 }, computer: { x: dice() * 2 - 1, z: 0 } };
        }
        if (step % 40 === 0) known.unshift(s);
        known.length = Math.min(known.length, 5);
        if (state.phase === 'flight' && state.projectiles.length === 0) ended = s;
        duel.step(1 / 60, ways);
        if (state.turnNumber === turn && state.phase === 'move' && --acts < 0) {
          const { turn: me } = state;
          duel.endMove(me);
          if (me === 'computer') halted = copyOf(duel);
          duel.setAim(me, dice() < 0.8 ? Math.PI : dice() * 6 - 3, 0.1 + dice() * 0.7);
          if (!duel.fire(me)) duel.passTurn(me);
        }
      }
    }
    expect(count.copies).toBeGreaterThan(500);
    if (map === 'taipei') expect(count.held).toBe(0);
    else expect([count.held > 15, count.short > 3, count.forged > 150]).toEqual([true, true, true]);
  }, 120_000);

  it.runIf(map === 'hongkong')('hold a vehicle to where a sign that has fallen beside the track stops it', () => {
    const setup = setupOf();
    const world = mapOf(setup);
    const { turnNumber } = beforeRun(map).state;
    const duel = createDuel(duelOf(setup));
    playUntil(duel, ({ state }) => state.turnNumber === turnNumber);
    const { direction } = duel.state.trains[0];
    const { x } = SIGNS[5];
    const from = x + 0.5 - 3 * direction;
    put(duel.state.player, from, 20, duel);
    throwOnto(duel, 'computer', [{ x: x + 0.5, y: SIGN_BOTTOM + 4, z: 21.5 }]);
    expect(duel.state.terrain.height[cellOf(x, 21)]).toBe(5);
    const ended = copyOf(duel);
    nextTurn(duel);
    const now = copyOf(duel);
    expect([now.state.turnNumber, now.state.player.pushed, now.state.player.x, now.state.player.z]).toEqual([turnNumber + 1, true, from + 1.25 * direction, 20]);
    const takes = (dx: number) => {
      const s = structuredClone(now);
      s.state.player.x += dx;
      return isCopyOf(s, setup, map, world, ended);
    };
    expect(takes(0)).toBe(true);
    for (const dx of [1.75 * direction, 0.125, -0.125, 0.01]) expect(takes(dx), `${dx}`).toBe(false); // the first: as far as a drive gets
  });

  it.runIf(map === 'hongkong')('hold a vehicle to where the tram can have shoved it, by what is known of the turn before', () => {
    const setup = setupOf();
    const world = mapOf(setup);
    const start = beforeRun(map);
    const { turnNumber } = start.state;
    const duel = createDuel(duelOf(setup));
    playUntil(duel, ({ state }) => state.turnNumber === turnNumber); // the turn of 'computer'
    put(duel.state.player, 28.5, 20.5, duel);
    put(duel.state.computer, 40.25, 19.75, duel);
    const moving = copyOf(duel);
    duel.endMove('computer');
    const stopped = copyOf(duel);
    duel.setAim('computer', 0, 1);
    duel.fire('computer');
    playUntil(duel, ({ state }) => state.phase === 'flight' && state.projectiles.length === 0);
    const ended = copyOf(duel);
    nextTurn(duel);
    const now = copyOf(duel);
    const { direction } = moving.state.trains[0];
    expect([now.state.player.x, now.state.computer.x]).toEqual([28.5 + 3 * direction, 40.25 + 3 * direction]);
    const takes = (side: Side, dx: number, dz: number, then?: Snapshot) => {
      const s = structuredClone(now);
      s.state[side].x += dx;
      s.state[side].z += dz;
      return isCopyOf(s, setup, map, world, then);
    };
    for (const then of [undefined, moving, stopped, ended, now]) expect(takes('player', 0, 0, then)).toBe(true);
    for (const side of ['player', 'computer'] as const) {
      for (const then of [undefined, moving, stopped, ended, now]) expect(takes(side, 0, 1.5, then), 'off the track').toBe(false);
      for (const then of [ended, now]) for (const dx of [-0.125, 0.125, 1]) expect(takes(side, dx, 0, then)).toBe(false);
    }
    // Where the computer has stopped it may have been shoved less far, had something been in its way, but not farther or aside.
    expect(takes('computer', -direction, 0, stopped)).toBe(true);
    expect([takes('computer', direction * 0.125, 0, stopped), takes('computer', -direction * 3.125, 0, stopped), takes('computer', 0, 0.125, stopped)]).toEqual([false, false, false]);
  });

  it.runIf(map === 'hongkong')('hold back whoever is known to have stood on the track, and nobody else', () => {
    const setup = setupOf();
    const world = mapOf(setup);
    const { turnNumber } = beforeRun(map).state;
    /** What is known of the turn before, moving and stopped, and the match in the move, the shot and the next turn after the tram. */
    const crossing = (z: number, energy: number) => {
      const duel = createDuel(duelOf(setup));
      playUntil(duel, ({ state }) => state.turnNumber === turnNumber); // the turn of 'computer'
      put(duel.state.player, 28.5, z, duel);
      put(duel.state.computer, 40.25, z, duel);
      duel.state.player.energy = energy;
      const moving = copyOf(duel);
      duel.endMove('computer');
      const stopped = copyOf(duel);
      duel.setAim('computer', 0, 1);
      duel.fire('computer');
      nextTurn(duel);
      const came = [copyOf(duel)];
      playUntil(duel, ({ state }) => state.phase === 'flight');
      came.push(copyOf(duel));
      nextTurn(duel);
      came.push(copyOf(duel));
      return { moving, stopped, came };
    };
    const takes = (s: Snapshot, then: Snapshot, side?: Side) => {
      const t = structuredClone(s);
      if (side) t.state[side].pushed = !t.state[side].pushed;
      return isCopyOf(t, setup, map, world, then);
    };
    for (const [z, energy] of [[19.75, 100], [19.75, 0], [22, 100], [22, 0]]) {
      const { moving, stopped, came } = crossing(z, energy);
      expect(came.map(({ state }) => [state.phase, state.computer.pushed])).toEqual(['move', 'flight', 'move'].map((phase) => [phase, z < 21]));
      for (const s of came) {
        for (const then of [moving, stopped]) expect(takes(s, then), `${z} ${energy} ${s.state.phase}`).toBe(true);
        expect(takes(s, stopped, 'computer'), `${z} ${energy} ${s.state.phase}`).toBe(false);
      }
      // The player may have dodged since, unless it could not drive; and the computer may have gone on.
      if (energy === 0) for (const then of [moving, stopped]) expect(takes(came[0], then, 'player')).toBe(false);
      else if (z < 21) expect([takes(came[0], stopped, 'player'), takes(came[0], moving, 'computer')]).toEqual([true, true]);
    }
  });

  if (map === 'hongkong') it.each(['howitzer', 'abrams'] as const)('take a shove of a %s that ends just where its hull touches what lies beside the track, to the last digit', (vehicle) => {
    const seeds = Array.from({ length: 9 }, (_, i) => setupOf(i + 1));
    const setup = { ...seeds.find(({ seed }) => beforeRun(map, { seed }).state.trains[0].direction === 1)!, player: { vehicle, shell: 'lance' } } satisfies MatchSetup;
    const world = mapOf(setup);
    const { turnNumber } = beforeRun(map, { seed: setup.seed }).state;
    const duel = createDuel(duelOf(setup));
    playUntil(duel, ({ state }) => state.turnNumber === turnNumber);
    const { x, lies } = SIGNS[0];
    const { radius } = VEHICLES[vehicle];
    throwOnto(duel, 'computer', [{ x: x + 0.5, y: SIGN_BOTTOM + 4, z: lies[1] + 0.5 }]);
    expect(duel.state.terrain.height[cellOf(x, lies[1])]).toBe(5);
    const start = duel.save();
    const crossing = (px: number, pz: number) => {
      duel.load(structuredClone(start));
      put(duel.state.player, px, pz, duel);
      const ended = copyOf(duel);
      nextTurn(duel);
      const now = copyOf(duel);
      expect(isCopyOf(now, setup, map, world, ended), `${px}, ${pz}: by ${now.state.player.x - px}`).toBe(true);
      return now.state.player.x - px;
    };
    if (vehicle === 'howitzer') expect(crossing(10.080296987909227, 20.02880859375)).toBeCloseTo(0.125, 12); // 1.3 away, or 1.2999999999999998
    // After so many steps the corner of the sign is a radius away, or by the last digit nearer than that.
    const dice = mulberry32(5);
    const steps = Array.from({ length: 80 }, (_, i) => {
      const z = 19 + Math.floor(dice() * 1.25 * 1024) / 1024;
      const to = 1 + (i % 6);
      return crossing(x - Math.sqrt(radius ** 2 - (z - lies[1] - 1) ** 2) - to * 0.125, z) / 0.125 - to;
    });
    expect(new Set(steps.map(Math.round))).toEqual(new Set([-1, 0]));
  });
});

it('nobody is on both a track and beside it: the lanes are whole cells of the street', () => {
  for (const [map, track] of CROSSINGS) {
    const [first, last] = track.lanes;
    const at = (lane: number) => (track.along === 'x' ? { x: MAP_W / 2, z: lane } : { x: lane, z: 20 });
    expect([first - 0.01, first, last + 0.99, last + 1].map((lane) => isOnTrack(track, at(lane))), map).toEqual([false, true, true, false]);
  }
});
