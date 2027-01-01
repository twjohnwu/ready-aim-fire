// The drawbridge of a map: when it opens, who slides off it and what falls, what its raised halves stop, how it closes, and
// what the computer makes of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { Difficulty, MatchConfig, ShellId, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createDuel, createSim, VEHICLES, type Duel } from '../src/sim';
import { ROUND_TURNS } from '../src/sim/barrage';
import { OPEN_ROUNDS, OPEN_TURNS } from '../src/sim/bridgeplan';
import { traceShot } from '../src/sim/ballistics';
import { exactAim } from '../src/sim/computer';
import { isOnMiddle, isOpen, openWater } from '../src/sim/drawbridge';
import { Builder, type DrawbridgeStyle } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { Tactician, type Drive } from '../src/sim/tactics';
import { generateMap, standing } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, throwOnto } from './helpers';
import { cellOf, drawbridge, guns, line, MIDDLE, ON_HIGH, ON_LOW, RANGE, range, shortDrawbridge } from './range';

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI;
const OPENS = 9; // the turn as which begins the first opening of drawbridge(), told of as turn 7 begins
const CLOSES = OPENS + OPEN_TURNS;
const WALL = 3 + 3; // the deck, and the half that stands on its hinge

afterEach(() => void vi.restoreAllMocks());

type Laid = Parameters<typeof drawbridge>[0];
interface Field { laid?: Laid; more?: (b: Builder) => void; fuel?: number[]; floor?: Block }

function field(config: Partial<MatchConfig> = {}, { laid, more = () => {}, fuel = [], floor = Block.Wood }: Field = {}): Duel {
  range([], undefined, fuel, [], floor, (b) => (drawbridge(laid)(b), more(b)));
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}

/** Plays on, both sides shooting at nothing, until this turn has begun or the match is over. */
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  for (let i = 0; state.turnNumber < turn && state.phase !== 'over'; i++) {
    if (i > 60_000) throw new Error('no such turn');
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, AWAY, 0.3);
      if (!duel.fire(state.turn)) duel.passTurn(state.turn);
    }
    events.push(...duel.step(1 / 60, STILL));
  }
  return events;
}

const put = (v: VehicleState, at: { x: number; z: number }) => void Object.assign(v, at);

/** The first opening has just begun, with everything where `set` has put it as the turn before began. */
function opened(set: (duel: Duel) => void = () => {}, config: Partial<MatchConfig> = {}, laid: Field = {}) {
  const duel = field(config, laid);
  until(duel, OPENS - 1);
  set(duel);
  const events = until(duel, OPENS);
  const { player, computer } = duel.state;
  return { duel, state: duel.state, player, computer, events };
}
const kindAt = ({ state: { terrain } }: Duel, x: number, z: number) => [terrain.height[cellOf(x, z)], terrain.kind[cellOf(x, z)]];

describe('when a drawbridge opens', () => {
  it('it is told of two turns before, and is open for two rounds, every so many rounds', () => {
    const duel = field();
    const log: [turn: number, what: string][] = [];
    for (let turn = 1; turn <= 22; turn++) {
      const events = turn === 1 ? duel.step(0, STILL) : until(duel, turn);
      for (const e of events) if (e.type.startsWith('bridge')) log.push([turn, e.type]);
      expect(isOpen(duel.state), `turn ${turn}`).toBe([9, 10, 11, 12, 17, 18, 19, 20].includes(turn));
    }
    expect(log).toEqual([
      [7, 'bridgeAnnounced'], [9, 'bridgeOpened'], [13, 'bridgeClosed'],
      [15, 'bridgeAnnounced'], [17, 'bridgeOpened'], [21, 'bridgeClosed'],
    ]);
    expect(OPEN_TURNS).toBe(OPEN_ROUNDS * ROUND_TURNS);
  });

  it('it says when in the announcement, which is not made when it is hidden', () => {
    const told = (modes?: DrawbridgeStyle['modes']) => {
      const duel = field({}, { laid: modes && { modes } });
      const events = until(duel, OPENS);
      expect(ofType(events, 'bridgeOpened').length).toBe(1);
      return ofType(events, 'bridgeAnnounced');
    };
    expect(told()).toEqual([{ type: 'bridgeAnnounced', turns: 2 }]);
    vi.restoreAllMocks();
    expect(told({ pvp: 'hidden' })).toEqual([]);
  });

  it('the rounds between two are drawn from the least to the most, from the seed alone', () => {
    const gaps = new Set<number>();
    const play = (seed: number) => {
      const duel = field({ seed }, { laid: { rounds: [4, 6] } });
      const turns: number[] = [];
      for (let turn = 2; turn <= 29; turn++) if (ofType(until(duel, turn), 'bridgeOpened').length > 0) turns.push(turn);
      turns.forEach((turn, i) => gaps.add(turn - (turns[i - 1] ?? 1)));
      return { turns, hash: duel.hash() };
    };
    const runs = [1, 2, 3, 4, 5, 6, 7, 8].map(play);
    expect([...gaps].sort((a, b) => a - b)).toEqual([8, 10, 12]);
    expect(play(3)).toEqual(runs[2]);
  });

  it('it does nothing, and uses no roll, in a match that it is left out of', () => {
    const silent = field({}, { laid: { modes: { hell: 'marked' } } });
    expect([silent.state.drawbridge, silent.state.passage, silent.save().nextOpening]).toEqual([undefined, undefined, undefined]);
    range([], undefined, [], [], Block.Wood, (b) => {
      b.deepWater(43, 48, 0, 39);
      b.span(43, 48, 14, 18, { kind: Block.Stone });
    });
    const plain = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    expect(silent.save().rng).toBe(plain.save().rng);
  });

  it('its middle part is water with a wall on each hinge, and what it was before once it is closed', () => {
    const duel = field();
    const before = structuredClone(duel.state.terrain);
    until(duel, OPENS);
    for (let z = MIDDLE.z0; z <= MIDDLE.z1; z++) {
      expect([43, 48].map((x) => kindAt(duel, x, z))).toEqual([[WALL, Block.Metal], [WALL, Block.Metal]]);
      expect([44, 45, 46, 47].map((x) => kindAt(duel, x, z)), `row ${z}`).toEqual(Array(4).fill([2, Block.Water]));
      expect([42, 49].map((x) => kindAt(duel, x, z))).toEqual([[3, Block.Wood], [3, Block.Wood]]);
    }
    until(duel, CLOSES);
    expect(duel.state.terrain).toEqual(before);
  });

  it('nobody drives onto it while it is open, and everybody does once it is closed', () => {
    const { duel, state } = opened();
    const cross = () => {
      const v = { ...state.player, x: 40.5, z: ON_LOW.z, energy: 100 };
      for (let i = 0; i < 300; i++) drive(v, state.computer, state.terrain, 1, 0, 1 / 60);
      return v.x;
    };
    expect(cross()).toBeLessThan(MIDDLE.x0);
    until(duel, CLOSES);
    expect(cross()).toBeGreaterThan(MIDDLE.x0 + 3);
  });
});

describe('a raised wall that is a single block higher than the road beside it', () => {
  it('is climbed by no vehicle, from either side, and stops a shot as high as it is', () => {
    range([], undefined, [], [], Block.Wood, shortDrawbridge);
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'mortar', computerVehicle: 'howitzer', playerShell: 'lance', pvp: { computerShell: 'shell' } });
    until(duel, OPENS);
    const { state } = duel;
    expect([43, 44, 45, 46, 47, 48].map((x) => state.terrain.height[cellOf(x, 16)])).toEqual([4, 5, 2, 2, 5, 4]);
    const { x: first, z } = state.player;
    state.player.z = 16.5;
    // The hull of a Mortar is just so small that its middle can be over the edge of the wall without that touching the water beyond.
    for (const [start, way] of [[41.5, 1], [50.5, -1]] as const) {
      for (let i = 0; i < 10; i++) {
        const from = start + i / 100;
        Object.assign(state.player, { x: from, energy: 100 });
        refreshVehicle(state.player, state.terrain);
        for (let n = 0; n < 90; n++) duel.step(1 / 60, { ...STILL, player: { x: way, z: 0 } });
        expect(way * (state.player.x - from), `from ${from}`).toBeGreaterThan(0.5);
        expect(isOnMiddle(state.drawbridge!, state.spans!, state.player), `from ${from} to ${state.player.x}`).toBe(false);
      }
    }
    Object.assign(state.player, { x: first, z });
    const flat = { x: 40.5, y: 4.5, z: 16.5 };
    const shot = traceShot(flat, { x: 40, y: 0, z: 0 }, state.terrain, null);
    expect([shot.hit, shot.pos.x > 43.9 && shot.pos.x < 44.3]).toEqual(['terrain', true]);
  });
});

describe('who is on the middle part as it opens', () => {
  it.each<[string, number, number]>([['the lower half', 44.5, 41.5], ['the higher half', 47.5, 50.5], ['the lower half, by a little', 45.9, 41.5]])(
    'slides back to the nearer side from %s, to the nearest cell where it fits', (_name, x, to) => {
      const { player, state, events } = opened((duel) => put(duel.state.player, { x, z: 16.5 }));
      expect([player.x, player.y, player.z]).toEqual([to, 3, 16.5]);
      expect(ofType(events, 'slid')).toEqual([{ type: 'slid', side: 'player', from: { x, y: 3, z: 16.5 }, to: { x: to, y: 3, z: 16.5 } }]);
      expect(state.terrain.kind[cellOf(Math.floor(to), 16)]).toBe(Block.Wood);
    },
  );

  it('goes to the side of its own start from the very middle', () => {
    for (const [side, x] of [['player', 41.5], ['computer', 50.5]] as const) {
      expect(opened((duel) => put(duel.state[side], { x: 46, z: 16.5 })).state[side].x, side).toBe(x);
      vi.restoreAllMocks();
    }
  });

  it.each<[VehicleId]>([['howitzer'], ['tiger2'], ['quarryback'], ['abrams'], ['mortar'], ['ballista']])('a %s loses 1000, whatever it has against shots', (playerVehicle) => {
    const { player, events } = opened((duel) => put(duel.state.player, ON_LOW), { playerVehicle });
    expect(ofType(events, 'damage')).toEqual([
      { type: 'damage', side: 'player', amount: 1000, cause: 'bridge', part: null, crit: false, halved: false, hpAfter: player.maxHp - 1000, by: 'field' },
    ]);
    expect(events.filter((e) => ['dodged', 'blocked', 'shield', 'wheelHit'].includes(e.type))).toEqual([]);
  });

  it.each([[1001, 1], [1000, 1], [300, 1], [1, 1], [0.5, 0.5]])('with %f hit points left it keeps %f', (hp, left) => {
    const { player, state } = opened((duel) => (put(duel.state.player, ON_LOW), duel.state.player.hp = hp));
    expect([player.hp, state.winner, player.id]).toEqual([left, null, 'howitzer']);
  });

  it('both slide, each to its own side, or one behind the other', () => {
    const apart = opened(({ state }) => (put(state.player, ON_LOW), put(state.computer, ON_HIGH))).state;
    expect([apart.player.x, apart.computer.x]).toEqual([41.5, 50.5]);
    vi.restoreAllMocks();
    const { player, computer } = opened(({ state }) => (put(state.player, { x: 43.4, z: 16.5 }), put(state.computer, { x: 45.7, z: 16.5 }))).state;
    expect([computer.x < 43, player.x < 43]).toEqual([true, true]);
    expect(Math.hypot(player.x - computer.x, player.z - computer.z)).toBeGreaterThan(2);
  });

  it('it goes past what stands beside the bridge, to the other side when its own has no room, and then anywhere on land', () => {
    /** Walls on these columns of the rows from 10 to 22, or of all rows. */
    const wall = (columns: (x: number) => boolean, all = false) => ({ state: { terrain, player } }: Duel) => {
      put(player, ON_LOW);
      for (let z = all ? 0 : 10; z <= (all ? 39 : 22); z++) for (let x = 0; x < MAP_W; x++) if (columns(x)) terrain.height[cellOf(x, z)] = 7 + (x + z) % 2 * 9;
    };
    expect(opened(wall((x) => x === 41 || x === 42, true)).player.x).toBeLessThan(40);
    vi.restoreAllMocks();
    const over = opened(wall((x) => x <= 42, true));
    expect([over.player.x, over.player.z, over.player.hp]).toEqual([50.5, 16.5, over.player.maxHp - 1000]);
    vi.restoreAllMocks();
    const { player, state } = opened(wall((x) => x <= 42 || x >= 49));
    expect([player.x < 43 || player.x > 49, player.z < 10 || player.z > 23]).toEqual([true, true]);
    expect(standing(state.terrain, VEHICLES.howitzer.radius)(Math.floor(player.x), Math.floor(player.z))).toBe(true);
  });

  it('it stays closed when one of them has no place on the whole map, no boat comes, and it opens the next time', () => {
    for (const both of [false, true]) {
      const { duel, state, player, events } = opened(({ state: s }) => {
        put(s.player, ON_LOW);
        if (both) put(s.computer, ON_HIGH);
        for (let cell = 0; cell < s.terrain.height.length; cell++) {
          const [x, z] = [cell % MAP_W, Math.floor(cell / MAP_W)];
          const isRoom = both && x >= 49 && x <= 51 && z >= 15 && z <= 17; // enough for one
          if ((x <= 42 || x >= 49) && !isRoom) s.terrain.height[cell] = 7 + (x + z) % 2 * 9;
        }
      }, {}, { fuel: [cellOf(46, 17)] });
      expect([player.x, player.z, player.hp]).toEqual([ON_LOW.x, ON_LOW.z, player.maxHp]);
      expect(events.filter((e) => ['slid', 'bridgeOpened', 'fuelLost'].includes(e.type) || (e.type === 'damage' && e.cause === 'bridge'))).toEqual([]);
      expect([kindAt(duel, 45, 16), isOpen(state), state.passage, state.fuel.length]).toEqual([[3, Block.Stone], false, { openings: [], boat: null, sunk: 0 }, 1]);
      expect(ofType(events, 'bridgeSkipped')).toEqual([{ type: 'bridgeSkipped' }]);
      const { skipped, nextOpening } = duel.save();
      expect([skipped, nextOpening]).toEqual([OPENS, OPENS + 6]);
      put(player, { x: 10.5, z: 20.5 });
      put(state.computer, { x: 54.5, z: 20.5 });
      expect(ofType(until(duel, OPENS + 8), 'bridgeOpened').length).toBe(1);
      expect([isOpen(state), duel.save().skipped]).toEqual([true, OPENS]);
      vi.restoreAllMocks();
    }
  });

  it.each<[string, Partial<Track>, (at: VehicleState) => boolean]>([
    ['its own side', { lanes: [15, 17] }, ({ x, z }) => x < 43 && z > 13 && z < 19],
    ['the other side, when all of its own is on it', { along: 'z', lanes: [0, 42] }, ({ x, z }) => x > 49 && z > 13 && z < 19],
    ['anywhere on land, when the whole road is on it', { lanes: [13, 19] }, ({ x, z }) => (x < 43 || x > 49) && (z < 13 || z > 20)],
  ])('it comes to rest off a track on which a train comes with that turn: on %s', (_name, track, isThere) => {
    range([], { first: { x: 6.5, z: 32.5 }, second: { x: 57.5, z: 32.5 } }, [], [line({ rounds: [4, 4], ...track })], Block.Wood, drawbridge());
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    until(duel, OPENS - 1);
    put(duel.state.player, ON_LOW);
    const events = until(duel, OPENS);
    const { player } = duel.state;
    expect([ofType(events, 'slid').length, ofType(events, 'trainPassed').length]).toEqual([1, 1]);
    expect(ofType(events, 'damage').filter(({ side }) => side === 'player').map(({ cause }) => cause)).toEqual(['bridge']);
    expect(isThere(player), `${player.x}, ${player.z}`).toBe(true);
  });

  it('it never comes to stand in a raised wall or the other vehicle, when its own side is a single column wide', () => {
    for (const foe of [{ x: 58.5, z: 30.5 }, { x: 50.5, z: 16.5 }]) {
      const { player, computer, state, events } = opened(({ state: s }) => {
        put(s.player, ON_LOW);
        put(s.computer, foe);
        for (let z = MIDDLE.z0; z <= MIDDLE.z1; z++) {
          for (let x = 0; x < 42; x++) [s.terrain.height[cellOf(x, z)], s.terrain.kind[cellOf(x, z)]] = [2, Block.Water];
        }
      });
      expect(ofType(events, 'slid').length).toBe(1);
      expect(player.x).toBeGreaterThan(49);
      expect(standing(state.terrain, VEHICLES.howitzer.radius)(Math.floor(player.x), Math.floor(player.z))).toBe(true);
      expect(Math.hypot(player.x - computer.x, player.z - computer.z)).toBeGreaterThanOrEqual(2 * VEHICLES.howitzer.radius);
      vi.restoreAllMocks();
    }
  });

  it('whose middle is beside it is not touched, and can drive away from the wall', () => {
    const { player, events, state } = opened((duel) => put(duel.state.player, { x: 42.8, z: 16.5 }));
    expect([player.x, player.hp, ofType(events, 'slid')]).toEqual([42.8, player.maxHp, []]);
    expect(drive(player, state.computer, state.terrain, -1, 0, 0.5)).toBeGreaterThan(0.5);
  });

  it('it takes the tank that it slides onto, and keeps clear of a sword', () => {
    const tank = cellOf(41, 16);
    const { player, events } = opened(({ state }) => (put(state.player, ON_LOW), state.player.energy = 50), {}, { fuel: [tank] });
    expect([player.energy, ofType(events, 'fuelTaken').map(({ cell }) => cell)]).toEqual([60, [tank]]);
    vi.restoreAllMocks();
    const beside = opened(({ state }) => (put(state.player, ON_LOW), state.obstacles.push({ kind: 'sword', cell: tank })));
    expect([Math.hypot(beside.player.x - 41.5, beside.player.z - 16.5) > 1, beside.state.obstacles.length, beside.player.wheelsHit.includes(true)]).toEqual([true, 1, false]);
  });
});

describe('what lies on the middle part as it opens', () => {
  it('is lost: a tank without a fire, a sword, a piece of scenery, and the fire on it; what is beside it stays', () => {
    const on = [cellOf(44, 15), cellOf(46, 17), cellOf(47, 14), cellOf(45, 18)];
    const beside = [cellOf(40, 15), cellOf(41, 17), cellOf(40, 14)];
    const { state, events } = opened(({ state: s }) => {
      s.obstacles.push({ kind: 'sword', cell: beside[1] }, { kind: 'sword', cell: on[1] });
      s.burning.push({ cell: on[3], until: OPENS + 1 });
    }, {}, {
      floor: Block.Grass, fuel: [on[0], beside[0]], laid: { kind: Block.Grass },
      more: (b) => b.scenery.push({ kind: 'bush', cell: on[2] }, { kind: 'bush', cell: beside[2] }),
    });
    expect(ofType(events, 'fuelLost')).toEqual([{ type: 'fuelLost', cell: on[0] }]);
    expect([ofType(events, 'fuelBroken'), ofType(events, 'groundLit'), state.projectiles]).toEqual([[], [], []]);
    expect(ofType(events, 'swordBroken')).toEqual([{ type: 'swordBroken', cell: on[1], cause: 'crater' }]);
    expect(ofType(events, 'sceneryBroken')).toEqual([{ type: 'sceneryBroken', cell: on[2], kind: 'bush', cause: 'crater' }]);
    expect(ofType(events, 'groundOut').map(({ cells }) => cells)).toEqual([[on[3]]]);
    expect([state.fuel, state.obstacles.map(({ cell }) => cell), state.scenery.map(({ cell }) => cell), state.burning]).toEqual([[beside[0]], [beside[1]], [beside[2]], []]);
  });
});

describe('the raised halves', () => {
  /** What a shot straight across the bridge at the other vehicle comes to. */
  function across(shell: ShellId, isOpened: boolean) {
    const duel = field({ playerShell: shell, computerVehicle: 'tiger2' }); // it neither dodges nor throws the beam back
    until(duel, isOpened ? OPENS : OPENS - 2);
    const { state } = duel;
    state.beamCooldown.player = 0;
    put(state.player, { x: 40.5, z: 16.5 });
    put(state.computer, { x: 52.5, z: 16.5 });
    const { hp } = state.computer;
    const flat = { ...state.terrain, height: new Uint8Array(40 * MAP_W).fill(3) };
    const aim = exactAim(state.player, state.computer, shell, flat);
    duel.endMove('player');
    duel.setAim('player', aim.yaw, aim.pitch);
    duel.fire('player');
    const events = duel.step(0, STILL);
    while (state.projectiles.length > 0) events.push(...duel.step(1 / 60, STILL));
    return { hurt: hp - state.computer.hp > 400, events, spans: duel.save().spans };
  }
  it('stop a flat shot and the beam, which reach the other side while it is closed', () => {
    for (const shell of ['lance', 'beam'] as const) {
      expect([across(shell, false).hurt, across(shell, true).hurt], shell).toEqual([true, false]);
      vi.restoreAllMocks();
    }
    const { events } = across('lance', true);
    const [{ pos }] = ofType(events, 'impact');
    expect([pos.x > 42.5, pos.x <= 43.01]).toEqual([true, true]);
  });

  it('take no points from a shell that goes off on them', () => {
    const { events, spans } = across('shell', true);
    expect(ofType(events, 'impact').length).toBe(1);
    expect([spans, ofType(events, 'spanHit')]).toEqual([[0, 0], []]);
  });

  it('the aim line ends at them for both sides', () => {
    for (const side of ['player', 'computer'] as const) {
      const duel = field({ playerVehicle: 'trebuchet', computerVehicle: 'trebuchet', playerShell: 'lance', pvp: { computerShell: 'lance' } });
      until(duel, side === 'player' ? OPENS : OPENS + 1);
      const { state } = duel;
      put(state.player, { x: 40.5, z: 14.5 });
      put(state.computer, { x: 52.5, z: 14.5 });
      duel.endMove(side);
      duel.setAim(side, side === 'player' ? Math.PI / 2 : -Math.PI / 2, -0.15);
      const { landing } = duel.preview(side);
      expect(Math.abs(landing!.x - (side === 'player' ? 43 : 49)), side).toBeLessThan(0.3);
      vi.restoreAllMocks();
    }
  });

  it('a shot that comes over them lands on the other side', () => {
    const duel = field({ playerShell: 'lance', computerVehicle: 'tiger2' });
    until(duel, OPENS);
    const { state } = duel;
    put(state.player, { x: 10.5, z: 14.5 });
    put(state.computer, { x: 53.5, z: 16.5 });
    const { hp } = state.computer;
    const aim = exactAim(state.player, state.computer, 'lance', state.terrain);
    duel.endMove('player');
    duel.setAim('player', aim.yaw, aim.pitch);
    duel.fire('player');
    const events: SimEvent[] = [];
    while (state.projectiles.length > 0) events.push(...duel.step(1 / 60, STILL));
    expect(ofType(events, 'impact').map(({ on }) => on)).toEqual(['vehicle']);
    expect(hp - state.computer.hp).toBeGreaterThan(400);
  });
});

describe('a drawbridge that has been shot at', () => {
  it('has the points that it had once it is closed', () => {
    const duel = field();
    throwOnto(duel, 'player', [{ ...ON_LOW, x: 43.5, y: 3.6 }]);
    expect(duel.save().spans).toEqual([1, 0]);
    until(duel, OPENS);
    const events = throwOnto(duel, 'player', [{ x: 43.5, y: 7, z: 16.5 }]);
    expect(ofType(events, 'spanHit')).toEqual([]);
    until(duel, CLOSES);
    expect(duel.save().spans).toEqual([1, 0]);
    throwOnto(duel, 'player', [{ ...ON_LOW, x: 43.5, y: 3.6 }]);
    expect(duel.save().spans).toEqual([2, 0]);
  });

  it('has no half where one has fallen, open or closed', () => {
    const duel = field({}, { laid: { points: 1 } });
    throwOnto(duel, 'player', [{ ...ON_LOW, x: 43.5, y: 3.6 }]);
    expect(duel.save().spans).toEqual([1, 0]);
    for (const turn of [OPENS, CLOSES]) {
      until(duel, turn);
      expect([43, 44].map((x) => kindAt(duel, x, 16)), `${turn}`).toEqual([[2, Block.Water], [2, Block.Water]]);
      expect(kindAt(duel, 48, 16)).toEqual(turn === OPENS ? [WALL, Block.Metal] : [3, Block.Stone]);
    }
  });
});

describe('the map', () => {
  const lay = (declare: (b: Builder) => void) => () => {
    range([], undefined, [], [], Block.Wood, declare);
    return generateMap(RANGE, mulberry32(1));
  };
  it.each<[string, (b: Builder) => void, RegExp]>([
    ['two of them', (b) => (drawbridge()(b), drawbridge()(b)), /one drawbridge/],
    ['halves of two lengths', (b) => (b.deepWater(43, 47, 0, 39), b.drawbridge(43, 47, 14, 18, { kind: Block.Stone, along: 'x', rounds: [4, 6], modes: {}, boat: { lane: [45, 45], from: 0, to: 39 } })), /one length/],
    ['an opening before the last is over', drawbridge({ rounds: [1, 6] }), /opens again/],
    ['a tree on it', (b) => (drawbridge()(b), b.fill(45, 45, 16, 16, 8, Block.Leaf)), /built on its middle/],
    ['no road beside it', (b) => (drawbridge()(b), b.land(42, 42, 14, 14, 2, Block.Water)), /no road/],
    ['a lane under a hinge', drawbridge({ boat: { lane: [43, 44], from: 2, to: 36 } }), /between its raised halves/],
    ['a lane that ends before it', drawbridge({ boat: { lane: [45, 46], from: 20, to: 39 } }), /lead through/],
    ['a lane on land', (b) => (drawbridge()(b), b.land(47, 47, 30, 30, 3, Block.Wood)), /not all water/],
    ['a lane too short', drawbridge({ boat: { lane: [45, 46], from: 14, to: 21 } }), /too short/],
    ['boats without points', drawbridge({ boat: { lane: [45, 46], from: 2, to: 36, points: 0 } }), /0 points/],
  ])('is refused with %s', (_name, declare, why) => {
    expect(lay(declare)).toThrow(why);
  });

  it('may have it along the other axis', () => {
    const world = lay((b) => {
      b.deepWater(0, 63, 30, 35);
      b.drawbridge(28, 32, 30, 35, { kind: Block.Stone, along: 'z', rounds: [4, 6], modes: { pvp: 'marked' }, boat: { lane: [32, 33], from: 60, to: 3 } });
    })();
    const { halves, boat } = world.drawbridge!.bridge;
    expect(halves.map(({ hinge }) => hinge)).toEqual([30, 35].map((z) => [28, 29, 30, 31, 32].map((x) => cellOf(x, z))));
    expect([boat.direction, boat.places.length, Math.max(...boat.places[0].map((cell) => cell % MAP_W))]).toEqual([-1, 4, 60]);
  });

  it('is drawn without the walls and the boat, which are models', () => {
    const { state } = opened().duel;
    const cells = [cellOf(43, 16), cellOf(45, 4), cellOf(44, 16), cellOf(30, 18)];
    const of = (layer: 'height' | 'kind' | 'crater') => cells.map((cell) => state.terrain[layer][cell]);
    expect(openWater(state, { cells, height: of('height'), kind: of('kind'), crater: of('crater') })).toEqual({
      height: [2, 2, 2, 8], kind: [Block.Water, Block.Water, Block.Water, Block.Brick], crater: [0, 0, 0, 0],
    });
  });
});

describe('the computer', () => {
  type Level = Exclude<Difficulty, 'easy'>;
  /** Its turn after the opening was drawn, itself on the middle part. */
  function mind(level: Level, how: 'marked' | 'hidden', at = ON_HIGH) {
    const duel = field({}, { laid: { modes: { pvp: how }, unbreakable: true } });
    until(duel, OPENS - 1);
    const { state } = duel;
    put(state.computer, at);
    put(state.player, { x: 20.5, z: 16.5 });
    return { state, tactician: new Tactician(level, state, () => 0.5) };
  }
  /** Where the computer is at the end of this drive. */
  function ended(state: Duel['state'], plan: Drive | null): VehicleState {
    const v = { ...state.computer };
    for (let left = plan?.distance ?? 0; plan && left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  }
  const isLeft = ({ state, tactician }: ReturnType<typeof mind>) => !isOnMiddle(state.drawbridge!, state.spans!, ended(state, tactician.planDrive()));

  it('leaves the middle part when an opening is told of, on hard and on hell, and on hell when none is told of too', () => {
    expect([isLeft(mind('hard', 'marked')), isLeft(mind('hell', 'marked')), isLeft(mind('hell', 'hidden'))]).toEqual([true, true, true]);
    expect(isLeft(mind('hard', 'hidden'))).toBe(false);
  });

  it('does not drive onto it then either, and stays on it when none is coming', () => {
    for (const level of ['hard', 'hell'] as const) {
      const near = mind(level, 'marked', { x: 50.5, z: 16.5 });
      expect(isLeft(near), level).toBe(true);
      const calm = mind(level, 'marked');
      calm.state.passage!.openings = [];
      expect(isLeft(calm), `${level}, calm`).toBe(false);
    }
  });

  it('on easy it does not look at it: it stays there and slides', () => {
    range([], undefined, [], [], Block.Wood, drawbridge({ unbreakable: true }));
    const sim = createSim({ seed: 3, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell' });
    const { state } = sim;
    const events: SimEvent[] = [];
    for (let i = 0; state.turnNumber < OPENS; i++) {
      if (i > 60_000 || state.phase === 'over') throw new Error('no such turn');
      state.player.hp = state.player.maxHp;
      if (state.turnNumber === OPENS - 1) put(state.computer, ON_HIGH);
      if (state.turn === 'player' && state.phase === 'move') sim.endMove(), sim.setAim(AWAY, 0.3), sim.fire();
      events.push(...sim.step(1 / 60, IDLE));
    }
    expect(ofType(events, 'bridgeAnnounced').length).toBe(1);
    expect(ofType(events, 'slid').map(({ side }) => side)).toEqual(['computer']);
  });

  it('on hell it does not back away from the player onto it, as it does when no opening is coming', () => {
    const back = (isComing: boolean) => {
      const { state, tactician } = mind('hell', 'hidden', { x: 50.5, z: 16.5 });
      put(state.player, { x: 54, z: 16.5 });
      if (!isComing) state.passage!.openings = [];
      const way = tactician.retreat();
      return way !== null && isOnMiddle(state.drawbridge!, state.spans!, ended(state, way));
    };
    expect([back(false), back(true)]).toEqual([true, false]);
  });
});

it('a salvo as it opens finds it open', () => {
  range([guns([cellOf(43, 16)], { rounds: [4, 4] })], undefined, [], [], Block.Wood, drawbridge());
  const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
  const events = until(duel, OPENS);
  expect(events.map(({ type }) => type).filter((type) => ['bridgeOpened', 'salvoLanded', 'spanHit'].includes(type))).toEqual(['bridgeOpened', 'salvoLanded']);
});
