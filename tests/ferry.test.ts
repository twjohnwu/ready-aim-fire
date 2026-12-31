// The ferry: where it is in each turn, who gets on and off it and how, what it does to all that moves or strikes, and a match that has one on two devices.
import { describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, SUDDEN_DEATH_TURNS, type DriveInput, type ShellId, type Side, type SimEvent, type VehicleId, type VehicleState } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { Perspective } from '../src/net/perspective';
import { distinctWays, duelOf, isCopyOf, mapOf, type MatchSetup, MOST_WAYS, PROTOCOL, readMessage, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { visitAt } from '../src/sim/bargeplan';
import { exactAim } from '../src/sim/computer';
import { otherSide } from '../src/sim/damage';
import { drivesFree, mayBoard, wallsFor } from '../src/sim/ferry';
import { deckAt, isDocked, placeAt, spotAt } from '../src/sim/ferryplan';
import type { Builder } from '../src/sim/maps/builder';
import { takeFuel } from '../src/sim/fuel';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, startsConnected } from '../src/sim/terrain';
import { Tactician } from '../src/sim/tactics';
import { drive as driveOn, isHullOver, refreshVehicle } from '../src/sim/vehicle';
import { bestOf, IDLE, listen, msLimit, ofType, stepWhile, throwOnto, worked } from './helpers';
import { cellOf, RANGE, range } from './range';
import { SELECTABLE } from './script';
import { copyOf, put as putCells } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const NORTH = { x: 0, z: -1 };
const SOUTH = { x: 0, z: 1 };
/** Beside the ferry on the old bank, and on the new one. */
const OLD_BANK = { x: 32.5, z: 26 };
const NEW_BANK = { x: 32.5, z: 13 };
const OLD_SPOT = { x: 32.5, z: 21.5 };
const NEW_SPOT = { x: 32.5, z: 18.5 };

const setupOf = (player: VehicleId = 'howitzer', computer: VehicleId = 'howitzer', shell: ShellId = 'shell', seed = 1): MatchSetup => ({
  seed, map: 'shanghai', host: 'player', delay: 6, player: { vehicle: player, shell }, computer: { vehicle: computer, shell },
});
const match = (...of: Parameters<typeof setupOf>): Duel => createDuel(duelOf(setupOf(...of)));
/** Puts it there with no more energy than who has driven there can have. */
const place = ({ state }: Duel, side: Side, at: { x: number; z: number }) => {
  Object.assign(state[side], at, { energy: Math.min(state[side].energy, 80) });
  refreshVehicle(state[side], state.terrain);
};
const spotOf = ({ x, z }: VehicleState) => ({ x, z });
const drive = (duel: Duel, side: Side, way: DriveInput, seconds = 4): SimEvent[] => {
  const events: SimEvent[] = [];
  for (let i = 0; i < seconds * 60; i++) events.push(...duel.step(1 / 60, { ...STILL, [side]: way }));
  return events;
};

/** Ends the turn with a shot at nothing. */
function next(duel: Duel): SimEvent[] {
  const { state } = duel;
  const { turnNumber, turn } = state;
  const events: SimEvent[] = [];
  if (state.phase === 'move') duel.endMove(turn);
  if (state.phase === 'aim') {
    duel.setAim(turn, Math.PI / 2, 1.2);
    if (!duel.fire(turn)) duel.passTurn(turn);
  }
  stepWhile(() => state.turnNumber === turnNumber && state.phase !== 'over', () => events.push(...duel.step(1 / 60, STILL)));
  return events;
}
function until(duel: Duel, turn: number): Duel {
  while (duel.state.turnNumber < turn) {
    if (duel.state.phase === 'over') throw new Error(`the match is over before turn ${turn}`);
    next(duel);
  }
  return duel;
}
/** The player has boarded in the first turn, whose move that has ended. */
function boarded(...of: Parameters<typeof setupOf>): Duel {
  const duel = match(...of);
  place(duel, 'player', OLD_BANK);
  drive(duel, 'player', NORTH);
  if (duel.state.aboard?.side !== 'player') throw new Error('not aboard');
  return duel;
}

describe('the ferry', () => {
  it('waits one round at a pier, crosses in one round and waits at the other, from the old bank on', () => {
    const duel = match();
    const { state } = duel;
    const ferry = state.ferry!;
    const seen: number[] = [];
    const told: string[] = [];
    for (let turn = 1; turn <= 17; turn++) {
      seen.push(spotAt(ferry, turn).z);
      const deck = deckAt(ferry, turn);
      for (const cell of ferry.lane) expect([turn, cell, state.terrain.kind[cell]]).toEqual([turn, cell, deck.includes(cell) ? Block.Wood : Block.Water]);
      for (const e of ofType(next(duel), 'ferryMoved')) told.push(`${turn + 1}${e.leaves ? ' leaves' : ''}${e.arrives ? ' arrives' : ''}`);
    }
    expect(seen).toEqual([21.5, 21.5, 20.5, 19.5, 18.5, 18.5, 19.5, 20.5, 21.5, 21.5, 20.5, 19.5, 18.5, 18.5, 19.5, 20.5, 21.5]);
    expect(told).toEqual(['3 leaves', '4', '5 arrives', '7 leaves', '8', '9 arrives', '11 leaves', '12', '13 arrives', '15 leaves', '16', '17 arrives']);
  });

  it('ends the move of who boards it, who may still aim and fire', () => {
    const duel = match();
    place(duel, 'player', OLD_BANK);
    const events = drive(duel, 'player', NORTH);
    expect(ofType(events, 'boarded').map(({ side }) => side)).toEqual(['player']);
    const { state } = duel;
    expect([state.phase, state.turn, state.aboard, spotOf(state.player)]).toEqual(['aim', 'player', { side: 'player', since: 1 }, OLD_SPOT]);
    expect(state.player.y).toBe(state.ferry!.height);
    duel.setAim('player', Math.PI, 0.8);
    expect(duel.fire('player')).toBe(true);
  });

  it('carries who is aboard across, who cannot drive on the way but can fire and be hit, and drives off at the other pier', () => {
    const duel = boarded();
    const { state } = duel;
    until(duel, 3);
    expect(spotOf(state.player)).toEqual({ x: 32.5, z: 20.5 });
    const { energy } = state.player;
    drive(duel, 'player', NORTH, 1);
    drive(duel, 'player', SOUTH, 1);
    expect([state.phase, spotOf(state.player), state.player.energy]).toEqual(['move', { x: 32.5, z: 20.5 }, energy]);
    duel.endMove('player');
    expect(duel.fire('player')).toBe(true);
    until(duel, 4);
    const struck = throwOnto(duel, 'computer', [{ x: 32.5, y: state.player.y + 3, z: 19.5 }]);
    expect(ofType(struck, 'damage').map(({ side }) => side)).toContain('player');
    until(duel, 5);
    expect([spotOf(state.player), state.aboard]).toEqual([NEW_SPOT, { side: 'player', since: 1 }]);
    drive(duel, 'player', NORTH);
    expect([state.phase, state.aboard]).toEqual(['move', null]);
    expect(state.player.z).toBeLessThan(15);
  });

  it('goes back with who does not drive off', () => {
    const duel = until(boarded(), 9);
    expect([spotOf(duel.state.player), duel.state.aboard]).toEqual([OLD_SPOT, { side: 'player', since: 1 }]);
  });

  it('cannot be boarded while it is on the water, or at the other pier', () => {
    for (const turn of [3, 5, 7]) {
      const duel = until(match(), turn);
      expect(mayBoard(duel.state, 'player'), `${turn}`).toBe(turn === 5);
      place(duel, 'player', OLD_BANK);
      drive(duel, 'player', NORTH);
      expect([duel.state.aboard, duel.state.phase], `${turn}`).toEqual([null, 'move']);
      expect(duel.state.player.z, `${turn}`).toBeGreaterThan(24);
    }
  });

  it('takes one vehicle at a time, however small', () => {
    const { state } = until(boarded(), 2);
    const away = { ...state, player: { ...state.player, z: 30 } }; // as if the hull itself left room
    expect([mayBoard(away, 'computer'), mayBoard({ ...away, aboard: null }, 'computer'), mayBoard({ ...state, aboard: null }, 'computer')]).toEqual([false, true, false]);
    const duel = until(boarded(), 2);
    place(duel, 'computer', OLD_BANK);
    drive(duel, 'computer', NORTH);
    expect([duel.state.phase, duel.state.aboard]).toEqual(['move', { side: 'player', since: 1 }]);
    expect(duel.state.computer.z).toBeGreaterThan(24);
  });

  it.each(SELECTABLE)('has room for %s, both ways', (id) => {
    const duel = boarded(id, id);
    expect(spotOf(duel.state.player)).toEqual(OLD_SPOT);
    until(duel, 5);
    if (duel.state.phase !== 'move') throw new Error('no move');
    drive(duel, 'player', NORTH, 6);
    expect(duel.state.aboard).toBeNull();
    expect(duel.state.player.z).toBeLessThan(16);
  });

  it('cannot be sunk, damaged or dug up', () => {
    const duel = until(match('mangonel', 'mangonel', 'bomb1910'), 1);
    const { state } = duel;
    const ferry = state.ferry!;
    for (let n = 0; n < 6; n++) {
      const spot = spotAt(ferry, state.turnNumber);
      const events = throwOnto(duel, state.turn, Array.from({ length: 3 }, () => ({ ...spot, y: ferry.height + 0.2 })));
      expect(ofType(events, 'impact').length).toBeGreaterThan(0);
      const { turnNumber } = state;
      for (const cell of deckAt(ferry, turnNumber)) expect([state.terrain.height[cell], state.terrain.kind[cell], state.terrain.crater[cell]]).toEqual([ferry.height, ferry.kind, 0]);
      stepWhile(() => state.turnNumber === turnNumber && state.phase !== 'over', () => void duel.step(1 / 60, STILL));
    }
  });

  it('loses a sword that stands on it as it sails', () => {
    const duel = match('howitzer', 'howitzer', 'sword');
    throwOnto(duel, 'player', [{ x: 31.5, y: 8, z: 20.5 }]);
    const onDeck = () => duel.state.obstacles.filter(({ cell }) => duel.state.ferry!.lane.includes(cell)).length;
    expect(onDeck()).toBeGreaterThan(0);
    until(duel, 2);
    expect(onDeck()).toBeGreaterThan(0);
    until(duel, 3);
    expect(onDeck()).toBe(0);
  });

  /** The computer fires while the player stands here, who then drives this way for as long as the shot is in the air. */
  function dodge(duel: Duel, way: DriveInput, wayAt: (n: number) => DriveInput = () => way): SimEvent[] {
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 1.3);
    duel.fire('computer');
    const events: SimEvent[] = [];
    let n = 0;
    stepWhile(() => duel.state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, { ...STILL, player: wayAt(n++) })));
    return events;
  }

  it('is boarded by a dodge too, which ends there; the next turn it carries on', () => {
    const duel = until(match(), 2);
    place(duel, 'player', OLD_BANK);
    const events = dodge(duel, NORTH);
    expect(ofType(events, 'boarded')).toHaveLength(1);
    expect([spotOf(duel.state.player), duel.state.aboard]).toEqual([OLD_SPOT, { side: 'player', since: 2 }]);
    until(duel, 3);
    expect(spotOf(duel.state.player)).toEqual({ x: 32.5, z: 20.5 });
  });

  it('lets nobody dodge off it on the water, and at a pier it does', () => {
    const crossing = until(boarded(), 4);
    const { energy } = crossing.state.player;
    dodge(crossing, NORTH);
    expect([spotOf(crossing.state.player), crossing.state.player.energy]).toEqual([{ x: 32.5, z: 19.5 }, energy]);
    const docked = until(boarded(), 6);
    dodge(docked, NORTH);
    expect([docked.state.aboard, docked.state.player.z < 16]).toEqual([null, true]);
  });

  it('has who comes over its edge in the middle of its deck at once, and takes nobody back off in that move or dodge', () => {
    const duel = match();
    const { state } = duel;
    place(duel, 'player', { x: 31.5, z: 25.6 });
    const events: SimEvent[] = [];
    stepWhile(() => state.aboard === null, () => events.push(...duel.step(1 / 60, { ...STILL, player: NORTH })));
    expect([state.phase, spotOf(state.player), state.aboard]).toEqual(['aim', OLD_SPOT, { side: 'player', since: 1 }]);
    // It has driven no farther than the edge of the deck.
    const [{ from }] = ofType(events, 'boarded');
    expect(from.z - VEHICLES.howitzer.radius).toBeLessThan(24);
    expect(from.z - VEHICLES.howitzer.radius).toBeGreaterThan(24 - 0.11);
    events.push(...drive(duel, 'player', SOUTH, 1));
    expect([spotOf(state.player), ofType(events, 'boarded').length]).toEqual([OLD_SPOT, 1]);

    // However long it is driven at a time, the first step over the edge is the last one.
    const { state: { player, computer, terrain, ferry } } = match();
    Object.assign(player, { x: 32.5, z: 27 });
    driveOn(player, computer, terrain, 0, -1, 1, undefined, [], deckAt(ferry!, 1));
    expect(player.z).toBeLessThan(24 + VEHICLES.howitzer.radius);
    expect(player.z).toBeGreaterThan(24 + VEHICLES.howitzer.radius - 0.11);

    const dodged = until(match(), 2);
    place(dodged, 'player', { x: 31.5, z: 25.6 });
    const all = dodge(dodged, NORTH, (n) => (n < 20 ? NORTH : SOUTH));
    expect([spotOf(dodged.state.player), dodged.state.aboard, ofType(all, 'boarded').length]).toEqual([OLD_SPOT, { side: 'player', since: 2 }, 1]);
  });

  /** Drives that way until its middle is past this row, over the pier. */
  const driveTo = (duel: Duel, way: DriveInput, isThere: (z: number) => boolean) => (
    stepWhile(() => !isThere(duel.state.player.z), () => void duel.step(1 / 60, { ...STILL, player: way }), 'it does not get there')
  );

  it('keeps who has not got all of its hull off it, and takes that along', () => {
    const duel = until(boarded(), 9);
    const { state } = duel;
    driveTo(duel, SOUTH, (z) => z > 24.2);
    expect([state.phase, state.aboard]).toEqual(['move', { side: 'player', since: 1 }]);
    duel.endMove('player');
    expect([spotOf(state.player), state.aboard]).toEqual([OLD_SPOT, { side: 'player', since: 1 }]);
    until(duel, 11);
    expect(spotOf(state.player)).toEqual({ x: 32.5, z: 20.5 });

    const other = until(boarded(), 10);
    const { z } = OLD_SPOT;
    dodge(other, SOUTH, () => (other.state.player.z < z + 2.8 ? SOUTH : IDLE));
    expect([spotOf(other.state.player), other.state.aboard]).toEqual([OLD_SPOT, { side: 'player', since: 1 }]);

    const off = until(boarded(), 9);
    driveTo(off, SOUTH, (at) => at >= 24 + VEHICLES.howitzer.radius);
    off.endMove('player');
    expect([off.state.aboard, off.state.player.z > 25]).toEqual([null, true]);
  });

  it.each([
    ['howitzer', []], ['howitzer', [0, 1]], ['abrams', [0, 1]], ['abrams', [1]], ['quarryback', [0, 1, 2, 3]], ['tiger2', [0]], ['runner', []],
  ] as const)('lets %s with the wheels %j lost off at both piers with no energy left', (id, lost) => {
    for (const [turn, way, isOff] of [[5, NORTH, (z: number, r: number) => z + r <= 16], [9, SOUTH, (z: number, r: number) => z - r >= 24]] as const) {
      const duel = match(id, 'howitzer');
      const { state } = duel;
      const { player } = state;
      const { radius } = VEHICLES[id];
      place(duel, 'player', { x: 32.5, z: 24 + radius + 0.05 });
      player.energy = 0.1;
      drive(duel, 'player', NORTH, 1);
      expect([state.aboard?.side, player.energy < 0.1]).toEqual(['player', true]);
      player.energy = 0;
      until(duel, turn);
      player.brokenDown = false; // tiger2 may have by a roll
      for (const wheel of lost) player.wheelsHit[wheel] = true;
      refreshVehicle(player, state.terrain);
      drive(duel, 'player', way, 8);
      expect([state.phase, state.aboard, isOff(player.z, radius), player.energy], `turn ${turn}`).toEqual(['move', null, true, 0]);
      expect(Math.abs(player.z - (turn === 5 ? 16 - radius : 24 + radius))).toBeLessThan(0.11); // and no farther
    }
  });

  it('costs who drives off it no energy until it is clear of the deck, and each block after that', () => {
    const duel = until(boarded(), 5);
    const { state: { player } } = duel;
    const { energy } = player;
    const edge = 16 - VEHICLES.howitzer.radius;
    driveTo(duel, NORTH, (z) => z < edge + 0.2);
    expect([player.energy, drivesFree(duel.state, player)]).toEqual([energy, true]);
    drive(duel, 'player', NORTH, 0.5);
    expect([edge - player.z > 1, drivesFree(duel.state, player)]).toEqual([true, false]);
    // The step that takes it over the edge is still free.
    expect(energy - player.energy).toBeLessThanOrEqual(edge - player.z + 1e-6);
    expect(energy - player.energy).toBeGreaterThan(edge - player.z - 0.11);
  });

  it('costs all of the way onto it', () => {
    const duel = match();
    place(duel, 'player', { x: 32.5, z: 28 });
    const { energy } = duel.state.player;
    const from = ofType(drive(duel, 'player', NORTH), 'boarded')[0].from.z;
    expect(energy - duel.state.player.energy).toBeCloseTo(28 - from, 6);
  });

  it('is left by the bike of a runner that breaks apart with its wheels nearly off it', () => {
    const duel = until(boarded('runner'), 10);
    const { state } = duel;
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 1.3);
    duel.fire('computer');
    driveTo(duel, SOUTH, (z) => z > 24 + VEHICLES.runnerBike.radius + 0.1);
    expect([state.aboard?.side, state.projectiles.length > 0]).toEqual(['player', true]);
    const s = copyOf(duel);
    s.state.player.hp = 1;
    Object.assign(s.state.projectiles[0], { pos: { x: state.player.x, y: state.player.y + 1.5, z: state.player.z }, vel: { x: 0, y: 0, z: 0 } });
    duel.load(s);
    const events: SimEvent[] = [];
    stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, STILL)));
    expect([ofType(events, 'transform').length, state.player.id, state.aboard]).toEqual([1, 'runnerBike', null]);
  });

  it('has a hell computer that knows the dodges of the player foresee where one that comes aboard, or not all off, ends', () => {
    const { state } = createSim({ playerVehicle: 'howitzer', playerShell: 'shell', computerVehicle: 'abrams', map: 'shanghai', seed: 3, difficulty: 'hell' });
    const foreseen = (z: number, way: number, aboard: typeof state.aboard = null) => {
      Object.assign(state, { aboard, turnNumber: 2 });
      Object.assign(state.player, { x: 32.5, z, energy: 0 });
      const brain = new Tactician('hell', state, () => 0.5) as unknown as { dodges: object[]; whereItWillBe(): VehicleState };
      brain.dodges = [{ x: 0, z: way }, { x: 0, z: way }];
      const { x, z: to } = brain.whereItWillBe();
      return { x, z: to };
    };
    expect(foreseen(27, -4)).toEqual(OLD_SPOT);
    expect(foreseen(21.5, 3, { side: 'player', since: 1 })).toEqual(OLD_SPOT);
    expect(foreseen(21.5, 6, { side: 'player', since: 1 }).z).toBeGreaterThan(26);
  });

  it('has a hell computer foresee who comes aboard out of a crater at the height of the deck, and as fast as there', () => {
    const { state } = createSim({ playerVehicle: 'howitzer', playerShell: 'shell', computerVehicle: 'abrams', map: 'shanghai', seed: 3, difficulty: 'hell' });
    const { player, terrain } = state;
    const cell = cellOf(32, 25); // where its middle is as it comes to the edge of the deck
    terrain.height[cell] -= 1;
    terrain.crater[cell] = 1;
    Object.assign(state, { turnNumber: 2 });
    Object.assign(player, { x: 32.5, z: 27 });
    const brain = new Tactician('hell', state, () => 0.5) as unknown as { dodges: object[]; whereItWillBe(): VehicleState };
    brain.dodges = [{ x: 0, z: -4 }, { x: 0, z: -4 }];
    const { x, y, z, speed } = brain.whereItWillBe();
    expect({ x, y, z, speed }).toEqual({ ...OLD_SPOT, y: state.ferry!.height, speed: VEHICLES.howitzer.speed });
  });

  it('keeps the motorbike of a runner that breaks apart on it aboard, and carries that on', () => {
    const duel = until(boarded('runner'), 4);
    const { state } = duel;
    state.player.hp = 1;
    const events = throwOnto(duel, 'computer', [{ x: 32.5, y: state.player.y + 3, z: 19.5 }]);
    expect(ofType(events, 'transform')).toHaveLength(1);
    expect([state.player.id, spotOf(state.player), state.aboard?.side]).toEqual(['runnerBike', { x: 32.5, z: 19.5 }, 'player']);
    until(duel, 5);
    expect(spotOf(state.player)).toEqual(NEW_SPOT);
  });

  it('moves nobody by a blast', () => {
    const duel = until(boarded('tiger2'), 4);
    const { state } = duel;
    const events = throwOnto(duel, 'computer', [{ x: 31, y: state.player.y + 3, z: 18.5 }]);
    expect(ofType(events, 'damage').map(({ side }) => side)).toContain('player');
    expect(spotOf(state.player)).toEqual({ x: 32.5, z: 19.5 });
  });

  it('counts as a way between the banks, which are apart without it', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const world = generateMap('shanghai', mulberry32(seed));
      expect(startsConnected(world), `${seed}`).toBe(true);
      expect(startsConnected({ ...world, ferry: undefined }), `${seed}`).toBe(false);
    }
  });

  it('is a wall for the computer, and open for a player', () => {
    const alone = createSim({ playerVehicle: 'howitzer', playerShell: 'shell', computerVehicle: 'abrams', map: 'shanghai', seed: 3, difficulty: 'hell' }).state;
    const deck = [...deckAt(alone.ferry!, 1)];
    expect([wallsFor(alone, 'computer'), wallsFor(alone, 'player')]).toEqual([deck, []]);
    const { state } = match();
    expect([wallsFor(state, 'computer'), wallsFor(state, 'player')]).toEqual([[], []]);
  });

  it('is boarded by no computer, which goes on firing', () => {
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const sim = createSim({ playerVehicle: 'howitzer', playerShell: 'shell', computerVehicle: 'abrams', map: 'shanghai', seed: 3, difficulty });
      let shots = 0;
      for (let i = 0; i < 30_000 && sim.state.turnNumber < 14 && sim.state.phase !== 'over'; i++) {
        if (sim.state.turn === 'player' && sim.state.phase === 'move') {
          Object.assign(sim.state.computer, { hp: sim.state.computer.maxHp });
          Object.assign(sim.state.player, { hp: sim.state.player.maxHp });
          sim.endMove();
          sim.setAim(Math.PI / 2, 1.2);
          sim.fire();
        }
        shots += ofType(sim.step(1 / 60, IDLE), 'fired').filter(({ side }) => side === 'computer').length;
        expect(sim.state.aboard).toBeNull();
      }
      expect(shots, difficulty).toBeGreaterThan(3);
    }
  });

  it('is refused on a map where it cannot go, and goes along the other way too', () => {
    /** A ferry of this deck that goes this far to the right, over a river 8 wide. */
    const lay = (by: number, more: (b: Builder) => void = () => {}, x1 = 44) => {
      range([], undefined, [], [], Block.Grass, (b) => {
        b.deepWater(40, 47, 0, MAP_D - 1);
        b.ferry(40, x1, 8, 12, 'x', by, { kind: Block.Wood });
        more(b);
      });
      try {
        return generateMap(RANGE, mulberry32(1));
      } finally {
        vi.restoreAllMocks();
      }
    };
    const world = lay(3);
    expect([startsConnected(world), startsConnected({ ...world, ferry: undefined })]).toEqual([true, false]);
    expect(world.ferry!.places.map((cells) => cells[0] % MAP_W)).toEqual([40, 41, 42, 43]);
    expect(() => lay(4)).toThrow('cannot go 4 cells');
    expect(() => lay(6)).toThrow('no water for it');
    expect(() => lay(3, () => {}, 42)).toThrow('too small for the widest');
    expect(() => lay(3, (b) => b.land(40, 47, 13, 13, 3, Block.Stone))).toThrow('land beside its lane');
    expect(() => lay(3, (b) => b.land(48, 48, 8, 12, 5, Block.Stone))).toThrow('no pier at an end');
    // Water behind its second pier, and behind the first one: each pier is whole, and nothing leads to it.
    expect(() => lay(3, (b) => b.land(49, 49, 0, MAP_D - 1, 2, Block.Water))).toThrow('no way from each bank');
    expect(() => lay(3, (b) => b.land(38, 38, 0, MAP_D - 1, 2, Block.Water))).toThrow('no way from each bank');
    expect(() => lay(3, (b) => b.span(40, 47, 26, 30, { kind: Block.Stone }))).toThrow('can fall or open');
    expect(() => lay(3, (b) => (b.fuel = [cellOf(42, 10)]))).toThrow('over its lane or on it');
  });

  it('is on no other map, whose matches have no record of it', () => {
    const { state } = createDuel({ ...duelOf(setupOf()), map: 'downtown' });
    expect(['ferry' in state, 'aboard' in state]).toEqual([false, false]);
  });
});

describe('a copy of a match with a ferry', () => {
  const setup = setupOf();
  const world = mapOf(setup);
  const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
  const takes = (s: Snapshot, then?: Snapshot) => isRead(s) && isCopyOf(s, setup, 'shanghai', world, then);
  const forged = (duel: Duel, change: (s: Snapshot) => void): Snapshot => {
    const s = copyOf(duel);
    change(s);
    return s;
  };

  it('is taken in the middle of a crossing, and goes on alike', () => {
    const duel = boarded();
    const then = copyOf(duel);
    until(duel, 4);
    const s = copyOf(duel);
    expect([takes(s), takes(s, then)]).toEqual([true, true]);
    const other = match();
    other.load(s);
    expect(other.hash()).toBe(duel.hash());
    for (let i = 0; i < 6; i++) {
      expect(next(other)).toEqual(next(duel));
      expect(other.hash()).toBe(duel.hash());
    }
  });

  it('is refused with the ferry at the wrong place for the turn', () => {
    const duel = until(match(), 4);
    const ferry = duel.state.ferry!;
    expect(takes(copyOf(duel))).toBe(true);
    for (const turn of [1, 3, 5]) {
      const s = forged(duel, (of) => {
        putCells(of, 'height', ferry.lane, 2);
        putCells(of, 'kind', ferry.lane, Block.Water);
        putCells(of, 'height', deckAt(ferry, turn), ferry.height);
        putCells(of, 'kind', deckAt(ferry, turn), ferry.kind);
      });
      expect(takes(s), `${turn}`).toBe(false);
    }
  });

  it('is refused with a vehicle aboard that could not have boarded', () => {
    const duel = until(match(), 4);
    const then = copyOf(until(match(), 3));
    const ferry = duel.state.ferry!;
    const onto = (since: number) => forged(duel, (s) => {
      Object.assign(s.state.player, spotAt(ferry, 4), { y: ferry.height });
      s.state.aboard = { side: 'player', since };
    });
    expect(takes(onto(4)), 'on the water').toBe(false);
    expect(takes(onto(3)), 'on the water, a turn ago').toBe(false);
    expect(takes(onto(2), then), 'not aboard as last known').toBe(false);
    expect(takes(forged(duel, (s) => void (s.state.aboard = { side: 'player', since: 2 }))), 'on land').toBe(false);
    expect(takes(forged(duel, (s) => void delete s.state.aboard)), 'no record').toBe(false);
    const on = until(boarded(), 4);
    expect([takes(copyOf(on)), takes(forged(on, (s) => void (s.state.aboard = null)))], 'on the deck, and nobody aboard').toEqual([true, false]);
  });

  it('is refused with who boarded at the pier where the ferry was not, or came to the other bank without it', () => {
    const duel = match();
    place(duel, 'player', { x: 32.5, z: 26 });
    until(duel, 4);
    const then = copyOf(duel);
    until(duel, 5);
    const ferry = duel.state.ferry!;
    duel.endMove('player');
    const claim = (z: number, aboard: Snapshot['state']['aboard']) => forged(duel, (s) => {
      Object.assign(s.state.player, { x: 32.5, z, y: ferry.height, energy: 80 });
      s.state.aboard = aboard;
    });
    const onto = claim(18.5, { side: 'player', since: 5 });
    expect([takes(copyOf(duel), then), takes(onto, then)]).toEqual([true, false]);
    expect(takes(claim(13, null), then), 'over the river').toBe(false);
    // From the beginning on there has been time to go across with it, get off and board again; not so by the second turn.
    expect([takes(onto), takes(claim(13, null))]).toEqual([true, true]);
    const early = until(match(), 2);
    expect(takes(forged(early, (s) => void Object.assign(s.state.player, NEW_BANK, { y: ferry.height })))).toBe(false);
    // From the bank where the ferry is, the same is right.
    const near = match();
    place(near, 'player', NEW_BANK);
    until(near, 4);
    const before = copyOf(near);
    until(near, 5);
    drive(near, 'player', SOUTH);
    expect([near.state.aboard, takes(copyOf(near), before)]).toEqual([{ side: 'player', since: 5 }, true]);
  });

  it('is refused with who has just boarded anywhere but in the middle, and with who drives off over the water', () => {
    const duel = until(match(), 2);
    place(duel, 'player', OLD_BANK);
    const then = copyOf(duel);
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 1.3);
    duel.fire('computer');
    stepWhile(() => duel.state.aboard === null, () => void duel.step(1 / 60, { ...STILL, player: NORTH }));
    const at = (of: Duel, z: number) => forged(of, (s) => void Object.assign(s.state.player, { z }));
    expect(takes(copyOf(duel), then)).toBe(true);
    for (const z of [20.5, 22.5, 24.5]) expect([takes(at(duel, z), then), takes(at(duel, z))], `${z}`).toEqual([false, false]);

    const off = until(boarded(), 5);
    const known = copyOf(off);
    drive(off, 'player', NORTH, 0.1);
    expect([off.state.aboard?.side, takes(copyOf(off), known), takes(at(off, 19.6), known)]).toEqual(['player', true, true]); // 19.6: it may go to and fro
    for (const z of [19.8, 20.6, 22]) expect([takes(at(off, z), known), takes(at(off, z))], `${z}`).toEqual([false, false]);
  });

  it('is refused with more energy than the way to the deck has left', () => {
    const duel = match();
    place(duel, 'player', { x: 32.5, z: 30 });
    const then = copyOf(duel);
    drive(duel, 'player', NORTH);
    expect([duel.state.aboard?.side, takes(copyOf(duel), then)]).toEqual(['player', true]);
    const { energy } = duel.state.player;
    expect(energy).toBeLessThan(96);
    for (const more of [0.2, 2, 100 - energy]) expect(takes(forged(duel, (s) => void (s.state.player.energy += more)), then), `${more}`).toBe(false);
    const poor = structuredClone(then);
    poor.state.player.energy = 3; // not enough to get there
    expect(takes(forged(duel, (s) => void (s.state.player.energy = 0)), poor)).toBe(false);
    // On the way across it is as it was.
    const known = copyOf(until(duel, 3));
    until(duel, 4);
    expect([takes(copyOf(duel), known), takes(forged(duel, (s) => void (s.state.player.energy += 1)), known)]).toEqual([true, false]);
    // Not by a tank either, which only the other one can have come over.
    const without = (more: number) => forged(duel, (s) => {
      s.state.fuel.pop();
      s.state.player.energy += more;
    });
    expect([takes(without(0), known), takes(without(1), known)]).toEqual([true, false]);
  });

  it('is taken with somebody driving off that has no energy left', () => {
    const duel = boarded();
    duel.state.player.energy = 0;
    until(duel, 5);
    const then = copyOf(duel);
    drive(duel, 'player', NORTH, 0.2);
    const half = copyOf(duel);
    drive(duel, 'player', NORTH);
    expect([takes(half, then), takes(copyOf(duel), then), takes(copyOf(duel), half), duel.state.aboard]).toEqual([true, true, true, null]);
  });

  describe('with fuel tanks on its piers', () => {
    const [NEAR, OVER, AWAY] = [cellOf(37, 10), cellOf(50, 10), cellOf(54, 10)]; // the deck is 5 long, from 40 on or from 43 on; the piers end at 39 and 48
    const [WEST, EAST] = [{ x: -1, z: 0 }, { x: 1, z: 0 }];
    const setup: MatchSetup = { ...setupOf('abrams', 'howitzer'), map: RANGE };

    const lay = (tanks: readonly number[]) => range([], undefined, tanks, [], Block.Wood, (b) => {
      b.deepWater(40, 47, 0, MAP_D - 1);
      b.ferry(40, 44, 8, 12, 'x', 3, { kind: Block.Wood });
    });
    /** An Abrams that has boarded in the first turn; `then`: from before that. */
    function aboard(tanks: readonly number[] = [NEAR, OVER, AWAY]) {
      lay(tanks);
      try {
        const world = mapOf(setup);
        const duel = createDuel(duelOf(setup));
        const { state } = duel;
        place(duel, 'player', { x: 37.5, z: 5.5 });
        place(duel, 'computer', { x: 60.5, z: 30.5 });
        const then = copyOf(duel);
        stepWhile(() => state.player.x < 41 && !state.aboard, () => void duel.step(1 / 60, { ...STILL, player: { x: 1, z: 1 } }));
        expect([state.aboard, state.fuel]).toEqual([{ side: 'player', since: 1 }, tanks]);
        const taken = (s: Snapshot, from?: Snapshot) => isRead(s) && isCopyOf(s, setup, RANGE, world, from);
        return { duel, state, then, taken };
      } finally {
        vi.restoreAllMocks();
      }
    }
    /** Drives half off until it has the tank there, and rolls back. */
    const reach = (duel: Duel, way: DriveInput) => {
      const { state } = duel;
      const [{ length }, { since }] = [state.fuel, state.aboard!];
      stepWhile(() => state.fuel.length === length, () => void duel.step(1 / 60, { ...STILL, player: way }), 'no tank', 60);
      expect(state.aboard).toEqual({ side: 'player', since });
    };

    it('is taken with the energy that a rider has got from one of them without ever leaving it', () => {
      const { duel, state, then: before, taken } = aboard();
      state.player.energy = 0;
      const boarded = copyOf(duel);
      until(duel, 5);
      const then = copyOf(duel);
      reach(duel, EAST);
      const half = copyOf(duel);
      duel.endMove('player');
      const s = copyOf(duel);
      expect([s.state.aboard, s.state.fuel, s.state.player.x, s.state.player.energy]).toEqual([{ side: 'player', since: 1 }, [NEAR, AWAY], 45.5, 10]);
      expect([taken(half, then), taken(s, then), taken(s, boarded), taken(s, half), taken(s, before), taken(s)]).toEqual(Array(6).fill(true));
      const later = copyOf(until(duel, 7));
      expect([taken(later, then), taken(later, s), taken(later, boarded)]).toEqual([true, true, true]);
      // No more than one tank gives, and nothing from then on.
      const more = forged(duel, (of) => void (of.state.player.energy += 0.1));
      expect([taken(more, then), taken(more, s)]).toEqual([false, false]);
    });

    it('is taken with what it has got in a dodge, back at the first pier too, but not in the turn in which it boarded', () => {
      const { duel, state, taken } = aboard();
      state.player.energy = 0;
      const boarded = copyOf(duel);
      until(duel, 2);
      duel.endMove('computer');
      duel.setAim('computer', Math.PI / 2, 1.3);
      const then = copyOf(duel);
      duel.fire('computer');
      reach(duel, WEST);
      const s = copyOf(duel);
      expect([s.state.fuel, s.state.phase, taken(s, then), taken(s, boarded)]).toEqual([[OVER, AWAY], 'flight', true, true]);
      const early = structuredClone(boarded);
      Object.assign(early.state, { fuel: [OVER, AWAY] });
      early.state.player.energy = 10;
      expect(taken(early, boarded)).toBe(false);
    });

    it('is taken with one from the far pier since before it boarded', () => {
      const { duel, state, then, taken } = aboard();
      const had = state.player.energy;
      until(duel, 5);
      reach(duel, EAST);
      duel.endMove('player');
      expect(state.player.energy).toBeCloseTo(had + 10, 6);
      expect(state.player.energy).toBeGreaterThan(then.state.player.energy);
      expect([taken(copyOf(duel), then)]).toEqual([true]);
    });

    it('is taken at every moment, whoever rides and goes half off it, by who knew any earlier one', () => {
      let gained = 0;
      try {
        lay([37, 38, 50, 51].flatMap((x) => [8, 10, 12].map((z) => cellOf(x, z))));
        for (const [seed, id] of SELECTABLE.entries()) {
          const of: MatchSetup = { ...setup, player: { vehicle: id, shell: 'shell' } };
          const world = mapOf(of);
          const duel = createDuel(duelOf(of));
          const { state } = duel;
          const dice = mulberry32(seed);
          place(duel, 'player', { x: 37.5, z: 5.5 });
          place(duel, 'computer', { x: 60.5, z: 30.5 });
          state.player.energy = 40;
          const known: Snapshot[] = [];
          let way = { x: 1, z: 1 };
          for (let i = 0; state.turnNumber < 11; i++) {
            if (state.phase === 'over') throw new Error('over');
            for (const v of [state.player, state.computer]) v.hp = v.maxHp;
            if (state.phase === 'aim' || (state.phase === 'move' && i % 40 === 39)) {
              duel.endMove(state.turn);
              duel.setAim(state.turn, Math.PI / 2, 1.3);
              if (!duel.fire(state.turn)) duel.passTurn(state.turn);
            }
            if (state.aboard && i % 9 === 0) way = { x: dice() - 0.5, z: (dice() - 0.5) / 2 };
            const { aboard: was, player: { energy } } = state;
            duel.step(1 / 60, { ...STILL, player: way });
            if (was && state.aboard && state.player.energy > energy) gained++;
            if (i % 31) continue;
            const s = copyOf(duel);
            for (const then of [undefined, ...known]) expect(isRead(s) && isCopyOf(s, of, RANGE, world, then), `${id} ${i}`).toBe(true);
            known.unshift(s);
            known.splice(5);
          }
        }
      } finally {
        vi.restoreAllMocks();
      }
      expect(gained).toBeGreaterThan(5);
    }, 120_000);

    it('is refused with that of a tank that no part of it can have got to from there, or not in that time', () => {
      const { duel, state, taken } = aboard();
      state.player.energy = 0;
      const boarded = copyOf(duel);
      const without = (cell: number, more: Partial<VehicleState> = {}) => forged(duel, (s) => {
        s.state.fuel = s.state.fuel.filter((one) => one !== cell);
        Object.assign(s.state.player, { energy: 10 }, more);
      });
      until(duel, 3);
      const sailing = copyOf(duel);
      until(duel, 4);
      expect([NEAR, OVER, AWAY].map((cell) => taken(without(cell), sailing)), 'on the water').toEqual([false, false, false]);
      until(duel, 5);
      const docked = copyOf(duel);
      duel.endMove('player');
      expect([NEAR, OVER, AWAY].map((cell) => taken(without(cell), docked)), 'at the far pier').toEqual([false, true, false]);
      expect([NEAR, OVER, AWAY].map((cell) => taken(without(cell), boarded)), 'at both').toEqual([true, true, false]);
      expect(taken(without(OVER, { brokenDown: true }), docked), 'broken down').toBe(false);
      expect(taken(without(OVER, { energy: 10.1 }), docked), 'too much').toBe(false);
      expect(taken(without(AWAY, { energy: 0 }), docked), 'by the other one').toBe(true);
    });

    it('is refused with that of one just out of the reach of its hull straight ahead, and taken with that of the farthest within it', () => {
      const [FARTHEST, BEYOND] = [cellOf(51, 10), cellOf(52, 10)]; // of the second the near end is 3.95 from the deck; a corner of an Abrams gets 3.92 off it
      const { duel, state, taken } = aboard([FARTHEST, BEYOND]);
      state.player.energy = 0;
      until(duel, 5);
      const docked = copyOf(duel);
      duel.endMove('player');
      const without = (cell: number) => forged(duel, (s) => {
        s.state.fuel = s.state.fuel.filter((one) => one !== cell);
        s.state.player.energy = 10;
      });
      expect([taken(copyOf(duel), docked), taken(without(FARTHEST), docked), taken(without(BEYOND), docked)]).toEqual([true, true, false]);
    });

    it.each(['x', 'z'] as const)('along %s it is taken with every one that any vehicle can touch, however it is headed and wherever it is half off the deck', (along) => {
      const [lane, across] = [[15, 22], [18, 22]]; // the deck is at 15 to 19, or at 18 to 22, and 5 wide
      const at = (a: number, b: number) => (along === 'x' ? { x: a, z: b } : { x: b, z: a });
      const cellAlong = (a: number, b: number) => cellOf(at(a, b).x, at(a, b).z);
      const piers = [...Array.from({ length: 6 }, (_, i) => lane[0] - 1 - i), ...Array.from({ length: 6 }, (_, i) => lane[1] + 1 + i)];
      const tanks = piers.flatMap((a) => Array.from({ length: 13 }, (_, i) => cellAlong(a, across[0] - 4 + i))).sort((a, b) => a - b);
      let found = 0;
      range([], along === 'z' ? { first: { x: 20.5, z: 5.5 }, second: { x: 20.5, z: 33.5 } } : undefined, tanks, [], Block.Wood, (b) => {
        if (along === 'x') b.deepWater(lane[0], lane[1], 0, MAP_D - 1);
        else b.deepWater(0, MAP_W - 1, lane[0], lane[1]);
        const [from, to] = [at(lane[0], across[0]), at(lane[0] + 4, across[1])];
        b.ferry(from.x, to.x, from.z, to.z, along, 3, { kind: Block.Wood });
      });
      try {
        for (const id of SELECTABLE) {
          const of: MatchSetup = { ...setup, player: { vehicle: id, shell: 'shell' } };
          const world = mapOf(of);
          const duel = createDuel(duelOf(of));
          const { state } = duel;
          place(duel, 'player', at(lane[0] - 2.5, across[0] + 2.5));
          place(duel, 'computer', at(lane[1] + 9.5, across[0] + 2.5));
          state.player.brokenDown = false;
          stepWhile(() => !state.aboard, () => void duel.step(1 / 60, { ...STILL, player: at(1, 0) }));
          state.player.energy = 0;
          state.fuel = [...tanks];
          for (const turn of [5, 9]) {
            until(duel, turn);
            state.player.brokenDown = false;
            const docked = copyOf(duel);
            duel.endMove('player');
            const deck = deckAt(state.ferry!, turn);
            const { x, z } = spotAt(state.ferry!, turn);
            const r = VEHICLES[id].radius;
            const touched = new Set<number>();
            for (let degrees = 0; degrees < 360; degrees += 5) {
              for (let a = -1; a <= 1; a += 0.1) {
                for (let b = -1; b <= 1; b += 0.1) {
                  const v = { ...state.player, x: x + a * (2.5 + r - 1e-6), z: z + b * (2.5 + r - 1e-6), heading: (degrees * Math.PI) / 180 };
                  if (!isHullOver(v, deck)) continue;
                  const pier = { terrain: state.terrain, fuel: [...tanks] } as typeof state;
                  takeFuel({ state: pier, emit: () => {} }, v, []);
                  if (pier.fuel.length < tanks.length) for (const cell of tanks) if (!pier.fuel.includes(cell)) touched.add(cell);
                }
              }
            }
            for (const cell of touched) {
              const s = forged(duel, (one) => {
                one.state.fuel = tanks.filter((other) => other !== cell);
                one.state.player.energy = 10;
              });
              expect(isRead(s) && isCopyOf(s, of, RANGE, world, docked), `${id} ${turn} ${cell % MAP_W} ${Math.floor(cell / MAP_W)}`).toBe(true);
            }
            expect(touched.size, id).toBeGreaterThan(5);
            found += touched.size;
          }
        }
      } finally {
        vi.restoreAllMocks();
      }
      expect(found).toBeGreaterThan(200);
    }, 120_000);
  });

  it('is refused with who was aboard gone from it on the water', () => {
    const duel = until(boarded(), 3);
    const then = copyOf(duel);
    until(duel, 4);
    const s = forged(duel, (of) => {
      of.state.aboard = null;
      Object.assign(of.state.player, NEW_BANK, { y: 3 });
    });
    expect([takes(copyOf(duel), then), takes(s, then)]).toEqual([true, false]);
  });

  it('is taken with a Runner that lay half off it and has slipped off as it split, and with nobody else gone from it like that', () => {
    const at = { x: 32.5, z: 25.2 }; // the tank is over the deck there, its bike is not
    const found: { setup: MatchSetup; then: Snapshot; now: Snapshot; later: Snapshot }[] = [];
    for (let seed = 1; seed <= 200 && found.length === 0; seed++) {
      const setup = setupOf('runner', 'mangonel', 'mjolnir', seed);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      place(duel, 'player', OLD_BANK);
      place(duel, 'computer', { x: 60, z: 13.5 }); // far off, so that there is time to get that far
      drive(duel, 'player', NORTH);
      until(duel, 2);
      state.player.hp = 300; // more than one of its hammers takes, less than two
      duel.endMove('computer');
      const { yaw, pitch } = exactAim(state.computer, { ...state.player, ...at }, 'mjolnir', state.terrain);
      duel.setAim('computer', yaw, pitch);
      duel.fire('computer');
      const lying: Snapshot[] = [];
      let split: Snapshot | null = null;
      while (state.phase === 'flight' && state.turnNumber === 2 && !split) {
        duel.step(1 / 60, { ...STILL, player: state.player.z < at.z ? SOUTH : IDLE });
        if (state.player.id === 'runnerBike') split = copyOf(duel);
        else if (state.player.paralysis === 'paralysed' && state.aboard && state.player.z > 25) lying.push(copyOf(duel));
      }
      if (split && lying.length > 0) found.push({ setup, then: lying[0], now: split, later: copyOf(until(duel, 5)) });
    }
    const [{ setup, then, now, later }] = found;
    expect([then.state.aboard, now.state.aboard, now.state.phase]).toEqual([{ side: 'player', since: 1 }, null, 'flight']);
    const mayBe = (s: Snapshot, from?: Snapshot) => isRead(s) && isCopyOf(s, setup, 'shanghai', mapOf(setup), from);
    expect([mayBe(now), mayBe(now, then), mayBe(later, then), mayBe(later, now)]).toEqual([true, true, true, true]);
    // It has not come off where its bike would have been over the deck still, nor without having split.
    const nearer = structuredClone(then);
    nearer.state.player.z = 24.5;
    const whole = structuredClone(now);
    Object.assign(whole.state.player, { ...then.state.player, z: 25.4 });
    expect([mayBe(now, nearer), mayBe(whole, then)]).toEqual([false, false]);
  });

  it('is refused with who has dodged aboard in a turn in which nothing flew, unless a fuel tank may have burst', () => {
    const duelWith = (shell: ShellId) => {
      const duel = createDuel(duelOf(setupOf('howitzer', 'howitzer', shell)));
      place(duel, 'player', OLD_BANK);
      until(duel, 2);
      duel.endMove('computer');
      duel.setAim('computer', Math.PI / 2, 1.3);
      return duel;
    };
    const verdicts = (shell: ShellId) => {
      const [duel, of] = [duelWith(shell), setupOf('howitzer', 'howitzer', shell)];
      const then = copyOf(duel);
      const mayBe = (tanks: number) => {
        const s = copyOf(duel);
        const { turnNumber } = s.state;
        Object.assign(s.state.player, spotAt(duel.state.ferry!, turnNumber), { y: duel.state.ferry!.height, energy: 50 });
        s.state.aboard = { side: 'player', since: 2 };
        s.state.fuel.splice(0, tanks);
        return [undefined, then].map((from) => isRead(s) && isCopyOf(s, of, 'shanghai', world, from));
      };
      duel.fire('computer');
      const now = [mayBe(0), mayBe(1)];
      until(duel, 3);
      return [...now, mayBe(0), mayBe(1)];
    };
    expect(verdicts('shell')).toEqual([[true, true], [true, true], [true, true], [true, true]]);
    expect(verdicts('beam')).toEqual([[false, false], [true, true], [false, false], [true, true]]);
  });

  it('knows which turn was lost when the match ends with that', () => {
    /** The player loses this turn, and with that the match is over. */
    const ended = (duel: Duel, turn: number) => {
      until(duel, turn - 1);
      duel.state.player.paralysis = 'paralysed';
      duel.state.quietTurns = SUDDEN_DEATH_TURNS - 2;
      next(duel);
      expect([duel.state.phase, duel.state.turnNumber, duel.state.player.paralysis]).toEqual(['over', turn, 'immune']);
      return duel;
    };
    // Who boarded two turns before that has.
    const start = match();
    place(start, 'player', OLD_BANK);
    const then = copyOf(start);
    drive(start, 'player', NORTH);
    const aboard = copyOf(ended(start, 3));
    expect([aboard.state.aboard, takes(aboard), takes(aboard, then)]).toEqual([{ side: 'player', since: 1 }, true, true]);
    // Nobody has driven in that turn itself.
    const duel = match();
    place(duel, 'player', NEW_BANK);
    const before = copyOf(duel);
    ended(duel, 5);
    expect(takes(copyOf(duel), before)).toBe(true);
    for (const side of ['player', 'computer'] as const) {
      const onto = (since: number) => forged(duel, (s) => {
        const other = otherSide(side);
        Object.assign(s.state[side], NEW_SPOT, { y: duel.state.ferry!.height, energy: 50 });
        Object.assign(s.state[other], { x: 41.5, z: 6.5, y: duel.state.ferry!.height, energy: 50 });
        s.state.aboard = { side, since };
      });
      expect([takes(onto(5)), takes(onto(5), before)], side).toEqual([false, false]);
    }
  });

  it('is looked at in no time, also one that claims a turn far off', () => {
    const duel = until(boarded(), 3);
    const then = copyOf(duel);
    const s = forged(duel, (of) => {
      Object.assign(of.state, { aboard: null, turnNumber: 999_999_995 }); // the turn is of the same place, on the water
      Object.assign(of.state.player, OLD_BANK, { y: 3 });
    });
    expect(placeAt(s.state.turnNumber)).toBe(placeAt(3));
    expect(bestOf(msLimit(100), () => {
      const from = worked();
      takes(s, then);
      return worked() - from;
    })).toBeLessThan(msLimit(100));
  });

  it('is judged by the turn that it claims, however far off that is', () => {
    const then = copyOf(until(match(), 3));
    const duel = until(match(), 6);
    duel.endMove('computer');
    const far = 6 + 8 * 1000;
    const claim = (since: number | null, more: Partial<VehicleState> = {}) => forged(duel, (s) => {
      s.state.turnNumber = far;
      s.nextSalvos = [far + 1]; // long after sudden death has begun
      Object.assign(s.state.player, since === null ? NEW_BANK : NEW_SPOT, { y: duel.state.ferry!.height, energy: 50 }, more);
      s.state.aboard = since === null ? null : { side: 'player', since };
    });
    const both = (s: Snapshot) => [takes(s), takes(s, then)];
    expect(both(claim(null)), 'across').toEqual([true, true]);
    expect(both(claim(far - 1)), 'aboard').toEqual([true, true]);
    expect(both(claim(far)), 'before the shot').toEqual([false, false]);
    expect(both(claim(far - 1, { paralysis: 'immune' })), 'its turn was lost').toEqual([false, false]);
    expect(both(claim(far - 1, { brokenDown: true })), 'broken down').toEqual([false, false]);
    expect(both(claim(far - 2)), 'on the water').toEqual([false, false]);
  });

  it('is refused with a hull over the water of the lane, beside the pier that the ferry has left', () => {
    const south = until(match(), 5);
    const north = until(match(), 2);
    const { radius } = VEHICLES.howitzer;
    const at = (duel: Duel, side: Side, z: number) => takes(forged(duel, (s) => void Object.assign(s.state[side], { x: 32.5, z, y: duel.state.ferry!.height, energy: 80 })));
    expect([at(south, 'player', 24 + radius), at(north, 'computer', 16 - radius)]).toEqual([true, true]);
    for (const by of [0.01, 0.5, radius - 0.5]) expect([at(south, 'player', 24 + radius - by), at(north, 'computer', 16 - radius + by)], `${by}`).toEqual([false, false]);
  });

  it('is refused with a side across that could only have come there with the ferry while the other one was aboard', () => {
    const duel = until(boarded(), 4);
    const then = copyOf(duel);
    until(duel, 10);
    expect(duel.state.aboard).toEqual({ side: 'player', since: 1 });
    const across = (s: Snapshot) => void Object.assign(s.state.computer, OLD_BANK, { y: duel.state.ferry!.height, energy: 50 });
    expect([takes(copyOf(duel), then), takes(forged(duel, across), then)]).toEqual([true, false]);
    // The two of them may have come across one after the other, if there was time: the player gets off in turn 5, the computer boards as it dodges.
    const off = until(match(), 10);
    const crossed = (of: Snapshot, more: Partial<Snapshot['state']> = {}) => {
      Object.assign(of.state.player, NEW_BANK, { y: duel.state.ferry!.height, energy: 50 });
      across(of);
      Object.assign(of.state, more);
    };
    expect([takes(forged(off, crossed), then), takes(forged(until(match(), 8), crossed), then)]).toEqual([true, false]);
  });

  it('is refused with who boarded in a turn in which it could not drive, however long ago the last known one is', () => {
    const duel = until(match('tiger2'), 21);
    const ferry = duel.state.ferry!;
    const of = setupOf('tiger2');
    const mayBe = (s: Snapshot) => isRead(s) && isCopyOf(s, of, 'shanghai', mapOf(of));
    duel.endMove('player');
    const onto = (since: number, more: Partial<VehicleState> = {}) => forged(duel, (s) => {
      Object.assign(s.state.player, spotAt(ferry, 21), { y: ferry.height, energy: 50, brokenDown: false }, more);
      s.state.aboard = { side: 'player', since };
    });
    expect([mayBe(onto(21)), mayBe(onto(17)), mayBe(onto(17, { brokenDown: true }))]).toEqual([true, true, true]);
    expect(mayBe(onto(21, { brokenDown: true })), 'broken down').toBe(false);
    until(duel, 22);
    duel.endMove('computer');
    expect([mayBe(onto(22)), mayBe(onto(21)), mayBe(onto(21, { brokenDown: true }))], 'before the shot').toEqual([false, true, false]);
    expect(mayBe(onto(21, { paralysis: 'immune' })), 'its turn was lost').toBe(false);
    duel.fire('computer');
    expect([mayBe(onto(22)), mayBe(onto(22, { brokenDown: true }))], 'in a dodge').toEqual([true, false]);
  });

  /** A match in whose turn `turn` the player's own hammer has paralysed it beside the old pier, and the copy of that moment. */
  function shockedItself(turn: number) {
    for (let seed = 1; seed <= 50; seed++) {
      const of = setupOf('howitzer', 'howitzer', 'mjolnir', seed);
      const duel = until(createDuel(duelOf(of)), turn);
      const { state } = duel;
      place(duel, 'player', OLD_BANK);
      duel.endMove('player');
      throwOnto(duel, 'player', [{ x: 34.5, y: 6, z: 28.5 }]);
      if (state.player.paralysis !== 'paralysed') continue;
      const then = copyOf(duel);
      const mayBe = (s: Snapshot, from: Snapshot = then) => isRead(s) && isCopyOf(s, of, 'shanghai', mapOf(of), from);
      /** The match as it is, but for the player, who is aboard since this turn. */
      const onto = (since: number) => forged(duel, (s) => {
        Object.assign(s.state.player, spotAt(state.ferry!, state.turnNumber), { y: state.ferry!.height, energy: 50 });
        s.state.aboard = { side: 'player', since };
      });
      const free = structuredClone(then);
      free.state.player.paralysis = null;
      return { duel, then, free, mayBe, onto };
    }
    throw new Error('never paralysed');
  }

  it('is refused with who has dodged aboard while it was paralysed by its own hammer in the turn before', () => {
    const { duel, then, free, mayBe, onto } = shockedItself(1);
    expect([then.state.phase, then.state.turnNumber, then.state.aboard]).toEqual(['flight', 1, null]);
    until(duel, 2);
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 1.3);
    duel.fire('computer');
    expect([mayBe(copyOf(duel)), mayBe(onto(2)), mayBe(onto(2), free)]).toEqual([true, false, true]);
    until(duel, 4);
    expect([mayBe(copyOf(duel)), mayBe(onto(2)), mayBe(onto(2), free)], 'later').toEqual([true, false, true]);
  });

  it('is refused with who boarded in the turn that it lost by that, and taken with who did as soon as it could drive again', () => {
    const { duel, then, free, mayBe, onto } = shockedItself(7);
    const { state } = duel;
    until(duel, 10);
    expect(state.player.paralysis).toBe('immune');
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 1.3);
    duel.fire('computer');
    stepWhile(() => state.aboard === null && state.phase === 'flight', () => void duel.step(1 / 60, { ...STILL, player: { x: Math.sign(Math.round(32.5 - state.player.x)), z: -1 } }));
    expect(state.aboard).toEqual({ side: 'player', since: 10 });
    expect(mayBe(copyOf(duel), then), 'in the dodge after it').toBe(true);
    until(duel, 12);
    expect(state.player.paralysis).toBe(null); // nothing in the copy itself tells of it any more
    expect([mayBe(copyOf(duel)), mayBe(onto(9)), mayBe(onto(9), free)]).toEqual([true, false, true]);
  });

  it('is refused rather than followed when there are more ways than on any map, of which Shanghai has far fewer', () => {
    const ways = (n: number) => Array.from({ length: 2 * n }, (_, i) => (
      { at: { player: i % n, computer: 0 }, on: null, fresh: false, rode: { player: false, computer: false } }
    ));
    expect([distinctWays(ways(MOST_WAYS))?.length, distinctWays(ways(MOST_WAYS + 1))]).toEqual([MOST_WAYS, null]);

    let most = 0;
    const { values } = Map.prototype;
    vi.spyOn(Map.prototype, 'values').mockImplementation(function (this: Map<unknown, unknown>) {
      const [key] = this.keys();
      if (typeof key === 'string' && key.startsWith('{"at":')) most = Math.max(most, this.size);
      return values.call(this);
    });
    try {
      const duel = until(match(), 3);
      duel.endMove('player');
      const then = copyOf(duel);
      for (let turn = 995; turn < 1003; turn++) takes(forged(duel, (s) => void Object.assign(s.state, { turnNumber: turn, turn: turn % 2 ? 'player' : 'computer', fuel: [] })), then);
    } finally {
      vi.restoreAllMocks();
    }
    expect(most).toBeGreaterThan(10);
    expect(most).toBeLessThan(MOST_WAYS / 10);
  });

  it('is refused with more energy than the way to the deck has left since the beginning, and with who has crossed without any', () => {
    const duel = match();
    const { ferry, player } = duel.state;
    duel.endMove('player');
    const onto = (energy: number, change: (s: Snapshot) => void = () => {}) => forged(duel, (s) => {
      Object.assign(s.state.player, OLD_SPOT, { y: ferry!.height, energy });
      s.state.aboard = { side: 'player', since: 1 };
      change(s);
    });
    const away = Math.hypot(30 - player.x, player.z - 24) - VEHICLES.howitzer.radius;
    expect(away).toBeGreaterThan(10);
    expect([takes(onto(100)), takes(onto(100 - away + 0.1)), takes(onto(100 - away - 0.1))]).toEqual([false, false, true]);
    expect(takes(onto(100, (s) => void s.state.fuel.splice(2, 2))), 'with what the two tanks of its bank gave').toBe(true);
    expect(takes(onto(100, (s) => void s.state.fuel.splice(0, 2))), 'with those of the other bank').toBe(false);

    const poor = match();
    place(poor, 'player', { x: 32.5, z: 30 });
    const later = until(match(), 6);
    const [north, south] = [cellOf(33, 6), cellOf(30, 33)];
    const across = (had: number, energy: number, ...tanks: number[]) => {
      poor.state.player.energy = had;
      return takes(forged(later, (s) => {
        Object.assign(s.state.player, NEW_BANK, { y: ferry!.height, energy });
        s.state.fuel = s.state.fuel.filter((cell) => !tanks.includes(cell));
      }), copyOf(poor));
    };
    expect([across(20, 14), across(20, 16), across(4, 0), across(0, 0)]).toEqual([true, false, false, false]);
    // The tank of its own bank may have brought it there, but not from farther off than it could go to touch it with an end of its hull, half a block;
    // that of the other one only what it had after that.
    expect([across(4, 0, south), across(0.6, 0, south), across(0.4, 0, south), across(4, 0, north), across(0, 0, south), across(0, 0, north)]).toEqual([true, true, false, false, false, false]);
    expect([across(20, 24, north), across(20, 26, north)]).toEqual([true, false]);
    // Nor has one that is aboard for the first time had anything of it.
    const first = match();
    place(first, 'player', { x: 32.5, z: 28 });
    const onDeck = (had: number, energy: number, ...tanks: number[]) => {
      first.state.player.energy = had;
      const then = copyOf(first);
      return takes(forged(duel, (s) => {
        Object.assign(s.state.player, OLD_SPOT, { y: ferry!.height, energy });
        s.state.aboard = { side: 'player', since: 1 };
        s.state.fuel = s.state.fuel.filter((cell) => !tanks.includes(cell));
      }), then);
    };
    expect([onDeck(1, 0, north), onDeck(20, 20, north), onDeck(20, 17, north), onDeck(20, 20, south)]).toEqual([false, false, true, true]);
  });

  it('is refused with a turn of the wrong side, or before the first one', () => {
    const duel = until(match(), 2);
    duel.endMove('computer');
    const onto = (turn: Side) => forged(duel, (s) => {
      Object.assign(s.state.player, OLD_SPOT, { y: duel.state.ferry!.height, energy: 50 });
      Object.assign(s.state, { turn, aboard: { side: 'player', since: 2 } });
    });
    expect([takes(copyOf(duel)), takes(onto('player')), takes(onto('computer'))]).toEqual([true, false, false]);
    expect(takes(forged(duel, (s) => void (s.state.turn = 'player')))).toBe(false);
    expect(takes(forged(match(), (s) => void Object.assign(s.state, { turnNumber: 0, turn: 'computer' })))).toBe(false);
  });

  it('is refused with a vehicle in the lane without the ferry', () => {
    const duel = until(match(), 4);
    const free = duel.state.ferry!.lane.filter((cell) => !deckAt(duel.state.ferry!, 4).includes(cell));
    const z = Math.floor(free[free.length - 1] / 64) + 0.5;
    for (const y of [2, 3]) for (const aboard of [null, { side: 'player' as const, since: 2 }]) {
      expect(takes(forged(duel, (s) => void Object.assign(s.state, { aboard, player: { ...s.state.player, x: 32.5, z, y } }))), `${y}`).toBe(false);
    }
  });
});

describe('matches with a ferry on two devices', () => {
  /** Where a side that wants across goes: onto the ferry, or off it and away; out of the way of who is aboard. */
  const wayOf = ({ state }: Duel, side: Side, dice: () => number): DriveInput => {
    const v = state[side];
    if (state.aboard?.side === side) return placeAt(state.turnNumber) === 0 ? SOUTH : NORTH;
    const onOld = v.z > 20;
    if (state.aboard && dice() < 0.9) return { x: v.x < 32.5 ? -1 : 1, z: onOld ? 0.3 : -0.3 };
    if (Math.abs(v.x - 32.5) > 0.4) return { x: Math.sign(32.5 - v.x), z: dice() < 0.1 ? (onOld ? 1 : -1) : 0 };
    return dice() < 0.9 ? (onOld ? NORTH : SOUTH) : { x: dice() - 0.5, z: dice() - 0.5 };
  };

  const SEEDS = 16;
  it('are taken at every moment, by who knows the beginning alone and by who knew an earlier one', () => {
    const seen = { boarded: 0, crossed: 0, off: 0, back: 0, dodged: 0, kept: 0, split: 0 };
    const ridden = new Set<string>();
    for (let seed = 1; seed <= SEEDS; seed++) {
      const dice = mulberry32(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
      const setup = setupOf(seed % 3 ? pick(SELECTABLE) : 'runner', pick(SELECTABLE), pick(['shell', 'sword', 'molotov', 'boulder', 'mjolnir'] as const), seed);
      const world = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      const isFromStart = seed % 4 === 0; // it has driven all of the way
      if (!isFromStart) for (const [side, x] of [['player', 30], ['computer', 34]] as const) place(duel, side, { x, z: side === 'player' ? 27 : 12.5 });
      for (const side of ['player', 'computer'] as const) {
        if (!isFromStart) state[side].energy = pick([80, 25, 14]);
        if (state[side].id === 'runner') state[side].hp = 5; // it soon comes apart
      }
      const known: Snapshot[] = [];
      let was = state.aboard;
      for (let step = 0; state.turnNumber < 16 && state.phase !== 'over'; step++) {
        const { turn, phase } = state;
        for (const side of ['player', 'computer'] as const) if (state[side].id !== 'runner') state[side].hp = Math.max(state[side].hp, VEHICLES[state[side].id].maxHp);
        if (phase === 'aim' || (phase === 'move' && dice() < 0.01)) {
          duel.endMove(turn);
          const { yaw, pitch } = exactAim(state[turn], state[otherSide(turn)], state.playerShell, state.terrain);
          duel.setAim(turn, ...(dice() < 0.5 ? [yaw, pitch] as const : [dice() * 6 - 3, 0.4 + dice()] as const));
          if (!duel.fire(turn)) duel.passTurn(turn);
        }
        const ways = { player: wayOf(duel, 'player', dice), computer: wayOf(duel, 'computer', dice) };
        for (const e of duel.step(1 / 60, ways)) {
          if (e.type === 'transform') seen.split++;
          if (e.type === 'boarded' && was?.side === e.side) seen.kept++;
          else if (e.type === 'boarded') {
            seen.boarded++;
            if (e.side !== state.turn) seen.dodged++;
            if (ridden.has(`${seed} ${e.side} ${3 - placeAt(state.turnNumber)}`)) seen.back++;
            ridden.add(`${seed} ${e.side} ${placeAt(state.turnNumber)}`);
          }
          if (e.type === 'ferryMoved' && e.arrives && state.aboard) seen.crossed++;
        }
        if (was && !state.aboard) seen.off++;
        was = state.aboard;
        if (step % 23) continue;
        const s = copyOf(duel);
        const isWhole = readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null; // whatever is known
        for (const then of [undefined, ...known]) {
          if (!isWhole || !isCopyOf(s, setup, 'shanghai', world, then)) {
            throw new Error(`refused, seed ${seed}, step ${step}: ${JSON.stringify({ ...s, terrain: null })} THEN ${JSON.stringify({ ...then, terrain: null })}`);
          }
        }
        known.unshift(s);
        known.splice(8);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
  }, 480_000);

  /** Both devices of one match, whose sides go for the ferry; the guest comes to differ in this turn. */
  function played(seed: number, breaks: number | null) {
    const waiting: [to: number, m: SyncMessage][] = [];
    const copies: Snapshot[] = [];
    const setup = setupOf('howitzer', 'abrams', 'shell', seed);
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => {
      waiting.push([1 - i, structuredClone(m)]);
      if (m.t === 'snap') copies.push(m.s);
    }));
    const told = [host, guest].map(listen);
    for (const { rules } of [host, guest]) {
      place(rules, 'player', { x: 30, z: 27 });
      place(rules, 'computer', { x: 34, z: 12.5 });
    }
    const dice = mulberry32(seed);
    let broken = breaks === null;
    const { state } = host.rules;
    for (let i = 0; state.turnNumber < 12 && state.phase !== 'over'; i++) {
      if (i > 30_000) throw new Error('no end');
      const mine = state.turn === 'player' ? host : guest;
      if (state.phase === 'aim' || (state.phase === 'move' && dice() < 0.006)) {
        mine.endMove();
        mine.setAim(dice() * 6 - 3, 1);
        mine.fire();
      }
      host.step(1 / 60, wayOf(host.rules, 'player', dice));
      guest.step(1 / 60, wayOf(guest.rules, 'computer', dice));
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      if (!broken && guest.rules.state.turnNumber === breaks && guest.rules.state.phase === 'flight') {
        guest.rules.state.player.hp -= 1;
        broken = true;
      }
    }
    for (let i = 0; i < 120; i++) {
      host.step(1 / 60, IDLE);
      guest.step(1 / 60, IDLE);
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
    }
    return { host, guest, copies, told: told.map((of) => of()) };
  }

  it('come to the same, with a repair in the middle of a crossing and without one', () => {
    let aboard = 0;
    let crossing = 0;
    for (let seed = 1; seed <= 6; seed++) {
      for (const breaks of [null, 4]) {
        const { host, guest, copies, told } = played(seed, breaks);
        expect([seed, guest.repairs, copies.length]).toEqual([seed, ...(breaks === null ? [0, 0] : [1, 1])]);
        crossing += copies.filter(({ state }) => state.aboard && !isDocked(state.turnNumber)).length;
        expect(guest.rules.hash(), `${seed}`).toBe(host.rules.hash());
        const [mine, theirs] = told.map((events) => ofType(events, 'boarded').map(({ side }) => side));
        expect(theirs, `${seed}`).toEqual(mine.map(otherSide)); // each is told of its own as 'player'
        aboard += mine.length;
      }
    }
    expect(aboard).toBeGreaterThan(5);
    expect(crossing).toBeGreaterThan(0); // taken with somebody aboard, between the piers
  }, 60_000);

  it('roll who stops half off it against the same sword, whatever the last digits of their own functions are', () => {
    const duel = until(boarded('abrams'), 9);
    stepWhile(() => duel.state.player.z < 24.2, () => void duel.step(1 / 60, { ...STILL, player: SOUTH }));
    const s = copyOf(duel);
    const { sin, cos, atan, atan2, hypot } = Math;
    /** Its move ends with this heading, on a device whose functions are off by so much. */
    const ended = (heading: number, off: number) => {
      const other = match('abrams');
      const copy = structuredClone(s);
      copy.state.player.heading = heading;
      copy.state.obstacles = [{ kind: 'sword', cell: cellOf(30, 20) }];
      other.load(copy);
      const by = (f: (...n: number[]) => number) => (...n: number[]) => f(...n) * (1 + off);
      Object.assign(Math, { sin: by(sin), cos: by(cos), atan: by(atan), atan2: by(atan2), hypot: by(hypot) });
      try {
        other.endMove('player');
      } finally {
        Object.assign(Math, { sin, cos, atan, atan2, hypot });
      }
      return { swords: other.state.obstacles.length, hash: other.hash() };
    };
    // The heading at which it only just touches that.
    const steps = Array.from({ length: 200 }, (_, i) => (i * Math.PI) / 200);
    const n = steps.findIndex((heading, i) => i > 0 && ended(heading, 0).swords !== ended(steps[i - 1], 0).swords);
    expect(n).toBeGreaterThan(0);
    let [from, to] = [steps[n - 1], steps[n]];
    for (let i = 0; i < 30; i++) {
      const middle = (from + to) / 2;
      if (ended(middle, 0).swords === ended(from, 0).swords) from = middle;
      else to = middle;
    }
    for (const heading of [from, to]) for (const off of [1e-6, -1e-6]) expect(ended(heading, off), `${heading} ${off}`).toEqual(ended(heading, 0));
  });

  it('sail as ever with barges on both sides of the lane, and take a vehicle across between them', () => {
    const duel = boarded();
    const { state } = duel;
    const ferry = state.ferry!;
    const passed: boolean[] = [];
    for (let turn = 2; turn <= 14; turn++) {
      until(duel, turn);
      const isThere = visitAt(state.barges!, turn) !== null;
      passed.push(isThere);
      expect(state.barges!.cells.every((cell) => (state.terrain.kind[cell] === Block.Metal) === isThere), `${turn}`).toBe(true);
      expect(deckAt(ferry, turn).every((cell) => state.terrain.kind[cell] === ferry.kind), `${turn}`).toBe(true);
      expect([state.aboard?.side, { x: state.player.x, z: state.player.z }], `${turn}`).toEqual(['player', spotAt(ferry, turn)]);
    }
    expect(new Set(passed).size).toBe(2);
  });

  it('show the guest itself aboard, not the other one', () => {
    const setup = setupOf();
    const guest = new Lockstep('guest', 1, setup, () => {});
    guest.rules.state.aboard = { side: 'computer', since: 1 };
    guest.step(1 / 60, IDLE);
    expect(guest.state.aboard).toEqual({ side: 'player', since: 1 });
  });

  it('tell each of them who has sailed with the ferry', () => {
    const duel = boarded();
    const events: SimEvent[] = [];
    while (duel.state.turnNumber < 3) events.push(...next(duel));
    const [sail] = ofType(events, 'ferryMoved');
    expect([sail.aboard, new Perspective(duel.state, 'player').event(sail)]).toEqual(['player', sail]);
    expect(new Perspective(duel.state, 'computer').event(sail)).toEqual({ ...sail, aboard: 'computer' });
    const empty = match();
    until(empty, 2);
    expect(ofType(next(empty), 'ferryMoved').map((e) => 'aboard' in e)).toEqual([false]);
  });
});
