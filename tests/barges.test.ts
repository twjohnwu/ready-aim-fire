// The barge convoy of Shanghai: when it is there, what it stops, what each stack takes, who knows of it, and a match that has one on two devices.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, MUZZLE_SPEED, PITCH_MAX, type Difficulty, type DriveInput, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage, type SyncMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot, VEHICLES } from '../src/sim';
import { direction, launchPoint, scale, solvePitch, traceBeam, traceShot } from '../src/sim/ballistics';
import { STAY_TURNS, visitAt } from '../src/sim/bargeplan';
import { riderAhead, terrainAhead } from '../src/sim/barges';
import { pointsOf, pointsTaken } from '../src/sim/collapse';
import { exactAim } from '../src/sim/computer';
import { BLAST_RADIUS, otherSide } from '../src/sim/damage';
import { deckAt, placeAt, spotAt } from '../src/sim/ferryplan';
import { bodyCentre } from '../src/sim/hit';
import { OPEN_GROUND, type Builder } from '../src/sim/maps/builder';
import { BARGES, PEARL, PEARL_POINTS, PEARL_TOP, PIERS, RIVER, STACK_HEIGHT, STACKS } from '../src/sim/maps/shanghai';
import { BOMB_FUSE, type Forecast, predictBomb, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { isHullOver, refreshVehicle } from '../src/sim/vehicle';
import { bestOf, IDLE, listen, msLimit, ofType, stepWhile, throwAt, throwOnto, worked } from './helpers';
import { cellOf, RANGE, range } from './range';
import { playScript, SELECTABLE } from './script';
import { at, copyOf, put as putCells } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
const TOP = OPEN_GROUND + STACK_HEIGHT;
/** Over the Pearl Tower, in the middle of it. */
const TOWER = { x: (PEARL[0] + PEARL[1] + 1) / 2, y: OPEN_GROUND + PEARL_TOP + 0.6, z: (PEARL[2] + PEARL[3] + 1) / 2 };
const xOf = (cell: number) => cell % MAP_W;
const zOf = (cell: number) => Math.floor(cell / MAP_W);

const setupOf = (player: VehicleId = 'howitzer', computer: VehicleId = 'howitzer', shell: ShellId = 'shell', seed = 1): MatchSetup => ({
  seed, map: 'shanghai', host: 'player', delay: 6, player: { vehicle: player, shell }, computer: { vehicle: computer, shell },
});
const match = (...of: Parameters<typeof setupOf>): Duel => createDuel(duelOf(setupOf(...of)));
const place = ({ state }: Duel, side: Side, spot: { x: number; z: number }) => {
  Object.assign(state[side], spot, { energy: Math.min(state[side].energy, 80) });
  refreshVehicle(state[side], state.terrain);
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
    duel.state.quietTurns = 0; // nobody is hurt for so long
    next(duel);
  }
  return duel;
}
/** The turn as which the first visit begins. */
const firstOf = ({ state: { barges } }: Duel): number => [5, 7].find((turn) => visitAt(barges!, turn) === turn)!;
const visited = (...of: Parameters<typeof setupOf>): Duel => {
  const duel = match(...of);
  return until(duel, firstOf(duel));
};
/** Right over the middle of a stack. */
const over = (stack: number, y = TOP + 0.6) => ({ x: STACKS[stack][0] + 2, y, z: 20 });
const seenOn = ({ state: { terrain } }: Duel, cells: readonly number[]) => [...new Set(cells.map((cell) => `${Block[terrain.kind[cell]]} ${terrain.height[cell]} ${terrain.crater[cell]}`))];

afterEach(() => void vi.restoreAllMocks());

describe('the barge convoy', () => {
  it('comes every 2 to 3 rounds for one round, by the seed, and never in the first two rounds', () => {
    const firsts = new Set<number>();
    const gaps = new Set<number>();
    for (const seed of SEEDS) {
      const { barges } = createDuel(duelOf(setupOf(undefined, undefined, undefined, seed))).state;
      const comes = Array.from({ length: 200 }, (_, i) => i + 1).filter((turn) => visitAt(barges!, turn) === turn);
      firsts.add(comes[0]);
      comes.slice(1).forEach((turn, i) => gaps.add(turn - comes[i]));
      for (let turn = 1; turn <= 196; turn++) {
        expect(visitAt(barges!, turn), `${seed}: ${turn}`).toBe(comes.find((from) => from <= turn && turn < from + STAY_TURNS) ?? null);
      }
    }
    expect([[...firsts].sort(), [...gaps].sort(), STAY_TURNS]).toEqual([[5, 7], [4, 6], 2]);
    const orders = SEEDS.map((seed) => {
      const { barges } = match(undefined, undefined, undefined, seed).state;
      return Array.from({ length: 40 }, (_, i) => Number(visitAt(barges!, i + 1) !== null)).join('');
    });
    expect(new Set(orders).size).toBeGreaterThan(10);
  });

  it('lies in the middle of the river then, clear of the banks, the piers and the lane of the ferry, and leaves water behind', () => {
    const duel = match();
    const first = firstOf(duel);
    const { ferry, barges } = duel.state;
    const stacked = barges!.stacks.flat();
    for (const cell of barges!.cells) {
      expect(zOf(cell) > RIVER[0] + 1 && zOf(cell) < RIVER[1] - 1, `${cell}`).toBe(true);
      expect(xOf(cell) < PIERS[0][0] - 1 || xOf(cell) > PIERS[0][1] + 1, `${cell}`).toBe(true);
      for (const by of [0, 1, -1]) expect(ferry!.lane.includes(cell + by)).toBe(false);
    }
    expect([barges!.hulls.length, barges!.stacks.length]).toEqual([BARGES.length, STACKS.length]);
    for (let turn = 1; turn < first + 8; turn++) {
      until(duel, turn);
      const isThere = visitAt(barges!, turn) !== null;
      expect(seenOn(duel, stacked), `${turn}`).toEqual([isThere ? `Metal ${TOP} 0` : 'Water 2 0']);
      expect(seenOn(duel, barges!.cells.filter((cell) => !stacked.includes(cell))), `${turn}`).toEqual([isThere ? `Metal ${OPEN_GROUND} 0` : 'Water 2 0']);
      // And the ferry goes on as ever.
      expect(seenOn(duel, deckAt(ferry!, turn)), `${turn}`).toEqual([`Wood ${OPEN_GROUND} 0`]);
    }
  });

  it.each([
    ['easy', true], ['hard', true], ['hell', false], ['pvp', true],
  ] as const)('is told of by the horn two turns ahead in a match of %s: %s', (mode, isTold) => {
    const told: string[] = [];
    let turn = 0;
    const note = (now: number, events: SimEvent[]) => {
      for (const { type } of events) if (type.startsWith('barges')) told.push(`${now} ${type}`);
      turn = now;
    };
    if (mode === 'pvp') {
      const duel = match();
      while (turn < 12) note(duel.state.turnNumber + 1, next(duel));
    } else {
      const sim = createSim({ playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', map: 'shanghai', seed: 1, difficulty: mode as Difficulty });
      while (turn < 12) {
        for (const v of [sim.state.player, sim.state.computer]) v.hp = v.maxHp;
        if (sim.state.turn === 'player' && sim.state.phase === 'move') {
          sim.endMove();
          sim.setAim(Math.PI / 2, 1.2);
          sim.fire();
        }
        const events = sim.step(1 / 60, IDLE);
        note(sim.state.turnNumber, events);
      }
    }
    const { barges } = match().state;
    const came = [5, 6, 7, 8, 9, 10, 11, 12].filter((now) => visitAt(barges!, now) === now);
    expect(came.length).toBeGreaterThan(0);
    expect(told.filter((line) => line.endsWith('bargesCame')).slice(0, came.length)).toEqual(came.map((now) => `${now} bargesCame`));
    const announced = told.filter((line) => line.endsWith('bargesAnnounced')).slice(0, came.length);
    expect(announced).toEqual(isTold ? came.map((now) => `${now - 2} bargesAnnounced`) : []);
  });

  it.each(SELECTABLE)('stops a flat shot and a beam of %s from bank to bank, and a high arc goes over', (id) => {
    const duel = visited(id, id);
    const { state } = duel;
    const { terrain, barges } = state;
    for (const [x, near, far] of [[8, 36, 5], [20, 36, 4], [44, 37, 5], [56, 36, 5]]) {
      for (const [side, z, other] of [['player', near, far], ['computer', far, near]] as const) {
        const me = { ...state[side], x: x + 0.5, z, y: OPEN_GROUND };
        const foe = { ...state[otherSide(side)], x: x + 0.5, z: other, y: OPEN_GROUND };
        const yaw = Math.atan2(foe.x - me.x, foe.z - me.z);
        const open = { ...terrain, height: terrain.height.map(() => OPEN_GROUND) }; // the city out of the way
        for (const cell of barges!.cells) open.height[cell] = terrain.height[cell];
        const end = (high: boolean, on = open) => {
          const aim = { yaw, pitch: solvePitch(me, bodyCentre(foe), high) };
          expect(aim.pitch, 'as high as a gun gets').toBeLessThanOrEqual(PITCH_MAX);
          return traceShot(launchPoint({ ...me, ...aim }, foe, on), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), on, foe);
        };
        const where = `${side} at ${x}`;
        const flat = end(false);
        expect([flat.hit, barges!.stacks.flat().includes(cellOf(Math.floor(flat.pos.x), Math.floor(flat.pos.z)))], where).toEqual(['terrain', true]);
        expect(end(true).hit, where).toBe('vehicle');
        expect(end(false, { ...open, height: open.height.map(() => OPEN_GROUND) }).hit, `${where}, without them`).toBe('vehicle');
        const beam = exactAim(me, foe, 'beam', open);
        expect(traceBeam(launchPoint({ ...me, ...beam }, foe, open), direction(beam.yaw, beam.pitch), open, foe).hit, where).toBe('terrain');
      }
    }
  });

  it.each([
    ['howitzer', 'shell', 1], ['howitzer', 'boulder', 1], ['howitzer', 'bomb1910', 3], ['mangonel', 'bomb1910', 2],
    ['howitzer', 'lance', 0], ['howitzer', 'rooster', 0], ['howitzer', 'molotov', 0], ['howitzer', 'mjolnir', 0], ['howitzer', 'sword', 0],
  ] as const)('loses to a throw of %s with %s so many points of a stack as of a building of 3: %i', (id, shell, takes) => {
    const duel = visited(id, id, shell);
    const { state } = duel;
    const own = state.barges!.stacks[1];
    expect([state.barges!.points, takes]).toEqual([pointsOf({}), pointsTaken(id, shell)]);
    let lost = 0;
    for (const side of ['player', 'computer'] as const) { // both turns of the visit
      const events = throwOnto(duel, side, [shell === 'bomb1910' ? { ...over(1), y: TOP } : over(1)]);
      const [before, now] = [lost, Math.min(3, lost + takes)];
      lost = now;
      expect(state.stacks![1], side).toBe(now);
      expect(ofType(events, 'stackHit').filter(({ stack }) => stack === 1).map(({ left }) => left)).toEqual(now > before && now < 3 ? [3 - now] : []);
      expect(ofType(events, 'stackGone').filter(({ stack }) => stack === 1)).toHaveLength(now > before && now === 3 ? 1 : 0);
      expect(seenOn(duel, own)).toEqual([`Metal ${now === 3 ? OPEN_GROUND : TOP} 0`]);
      expect(state.terrain.crater.some((dug, cell) => dug === 1 && zOf(cell) >= RIVER[0] && zOf(cell) <= RIVER[1])).toBe(false);
    }
  });

  it('keeps the barge under a stack that is gone, over which a flat shot gets then, and has all of them back the next time', () => {
    const duel = visited('howitzer', 'howitzer', 'bomb1910');
    const { state } = duel;
    const [own, others] = [state.barges!.stacks[7], state.barges!.stacks[1]];
    const events = throwOnto(duel, state.turn, [{ ...over(7), y: TOP }]);
    expect(ofType(events, 'stackGone').map(({ stack }) => stack)).toContain(7);
    expect([seenOn(duel, own), seenOn(duel, others)]).toEqual([[`Metal ${OPEN_GROUND} 0`], [`Metal ${TOP} 0`]]);
    const { x } = over(7);
    const flat = traceShot({ x, y: OPEN_GROUND + 2, z: 26 }, { x: 0, y: 0, z: -MUZZLE_SPEED }, state.terrain, null);
    expect(flat.pos.z).toBeLessThan(RIVER[0]);
    until(duel, state.turnNumber + 1);
    expect(state.stacks![7]).toBe(3); // it is still the same visit
    const again = [4, 6].map((by) => firstOf(duel) + by).find((turn) => visitAt(state.barges!, turn) === turn)!;
    until(duel, again - 1);
    expect(state.stacks!.every((lost) => lost === 0)).toBe(true);
    until(duel, again);
    expect([state.stacks!.some((lost) => lost > 0), seenOn(duel, own)]).toEqual([false, [`Metal ${TOP} 0`]]);
  });

  it('takes a point off a stack once for a whole throw, and off each one that is near enough', () => {
    const duel = visited('mangonel');
    if (duel.state.turn !== 'player') throw new Error('not its turn');
    throwOnto(duel, 'player', [over(3), over(3), { ...over(3), x: STACKS[3][1] + 0.9 }]);
    expect(duel.state.stacks!.slice(2, 6)).toEqual([0, 1, 1, 0]);
  });

  it.each<[string, goal: [x: number, y: number, z: number], from: [x: number, z: number], stack: number]>([
    ['on its near deck', [8, OPEN_GROUND, 21.6], [8, 30.5], 1], ['on its far deck', [44, OPEN_GROUND, 18.4], [44, 8], 7],
    ['against the side of a stack, high over the deck', [44, TOP - 0.4, 21], [44, 31], 7], ['on top of a stack', [54, TOP, 20], [30, 33], 9],
  ])('sets off a 1910 shell with fuse left as it comes down %s, just where the preview has it', (_, [x, y, z], [fromX, fromZ], stack) => {
    const duel = visited('trebuchet', 'trebuchet', 'bomb1910');
    const { state } = duel;
    if (state.turn !== 'player') throw new Error('not its turn');
    place(duel, 'player', { x: fromX, z: fromZ });
    const goal = { x, y, z };
    duel.endMove('player');
    duel.setAim('player', Math.atan2(x - state.player.x, z - state.player.z), solvePitch(state.player, goal, false));
    const { landing, points } = duel.preview('player');
    const { barges } = state;
    const { yaw, pitch } = state.player;
    const from = launchPoint(state.player, state.computer, state.terrain);
    const path = predictBomb(from, scale(direction(yaw, pitch), MUZZLE_SPEED), state.computer, state.terrain, [], barges);
    expect(duel.fire('player')).toBe(true);
    let fuse = BOMB_FUSE;
    const events: SimEvent[] = [];
    stepWhile(() => state.projectiles.length > 0, () => {
      ({ fuse } = state.projectiles[0]);
      events.push(...duel.step(1 / 60, STILL));
    });
    expect(fuse).toBeGreaterThan(1);
    const impacts = ofType(events, 'impact');
    expect(impacts.map(({ pos }) => pos)).toEqual([landing]);
    for (const axis of ['x', 'y', 'z'] as const) expect(path.at(-1)![axis]).toBeCloseTo(landing![axis], 9);
    expect(points).toHaveLength(path.length);
    expect(Math.hypot(landing!.x - x, landing!.z - z)).toBeLessThan(1);
    expect([state.stacks![stack], ofType(events, 'stackGone').map((e) => e.stack).includes(stack)]).toEqual([3, true]);
    expect(state.terrain.crater.every((dug) => dug === 0)).toBe(true);
  });

  it('sets off a 1910 shell from the ferry right where that meets the side of a stack: who is out of the blast from there is not hurt', () => {
    const duel = visited('trebuchet', 'howitzer', 'bomb1910');
    const { state } = duel;
    if (state.turn !== 'player') throw new Error('not its turn');
    const [face] = STACKS[6];
    place(duel, 'player', spotAt(state.ferry!, state.turnNumber));
    place(duel, 'computer', { x: 30, z: 13 });
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, 0.1);
    const contact = duel.preview('player').landing!;
    expect([contact.x, contact.y > OPEN_GROUND && contact.y < TOP, zOf(cellOf(face, Math.floor(contact.z)))]).toEqual([face, true, Math.floor(contact.z)]);
    // On the pier, as near as it can be without being reached from the stack, so that a tenth of a block nearer would do.
    const radius = BLAST_RADIUS.bomb1910;
    const reaches = (by = 0) => blastReaches(state.terrain, state.computer, { ...contact, x: contact.x - by }, radius);
    for (let x = 34; ; x -= 0.01) {
      place(duel, 'computer', { x, z: 15.5 });
      if (!reaches()) break;
    }
    expect(reaches(0.05)).toBe(true);
    const hp = state.computer.hp;
    expect(duel.preview('player').landing).toEqual(contact);
    expect(duel.fire('player')).toBe(true);
    const events: SimEvent[] = [];
    stepWhile(() => state.projectiles.length > 0, () => events.push(...duel.step(1 / 60, STILL)));
    expect(ofType(events, 'impact').map(({ pos }) => pos)).toEqual([contact]);
    expect([state.computer.hp, state.stacks![6]]).toEqual([hp, 3]);
  });

  it.each([
    ['north-western', 3, 16, 19, 1, -1], ['south-western', 3, 16, 21, 1, 1], ['north-eastern', 5, 28, 19, -1, -1], ['south-eastern', 5, 28, 21, -1, 1],
  ])('sets off a 1910 shell that cuts off the %s corner of a stack within one step, on the face that it meets first', (_, stack, x, z, dx, dz) => {
    const [x0, x1, z0, z1] = STACKS[stack];
    expect([x, z]).toEqual([dx > 0 ? x0 : x1 + 1, dz < 0 ? z0 : z1 + 1]);
    const duel = visited('howitzer', 'howitzer', 'bomb1910');
    const { state } = duel;
    const steps = (aside: number) => {
      const from = { x: x - 0.04 * dx, y: TOP - 2, z: z - (0.06 - aside) * dz };
      const vel = { x: 14 * dx, y: 0, z: 14 * dz };
      return { from, vel, path: predictBomb(from, vel, state.player, state.terrain, [], state.barges) };
    };
    const { from, vel, path } = steps(0);
    const contact = path.at(-1)!;
    expect([path.length, contact.x]).toEqual([2, x]);
    expect((contact.z - z) * dz, 'before it is past the corner').toBeCloseTo(-0.02, 6);
    // One that passes beside the corner flies on.
    expect(steps(0.03).path.length).toBeGreaterThan(5);
    const events = throwOnto(duel, 'player', [{ ...from, vel }]);
    expect(ofType(events, 'impact').map(({ pos }) => pos)).toEqual([contact]);
    expect(state.stacks![stack]).toBe(3);
  });

  it.each<[ShellId, takes: number]>([
    ['boulder', 1], ['shell', 1], ['rooster', 0], ['lance', 0], ['mjolnir', 0], ['sword', 0], ['molotov', 0], ['bomb1910', 3],
  ])('ends the way of a %s where it first strikes a deck or a stack: none rolls, bounces or slides on', (shell, takes) => {
    for (const id of ['howitzer', 'mangonel'] as const) {
      // Onto the deck beside a stack, and against the side of that, each on its way north.
      for (const [y, z] of [[OPEN_GROUND + 0.5, 21.8], [TOP - 1, 21.6]]) {
        const duel = visited(id, id, shell);
        const { state } = duel;
        const events = throwOnto(duel, 'player', [{ x: over(1).x, y, z, vel: { x: 0, y: -12, z: -14 } }]);
        const [{ pos }] = ofType(events, 'impact');
        expect([pos.z > 20.9 && pos.z < 22, pos.y >= OPEN_GROUND], `${id} ${pos.y} ${pos.z}`).toEqual([true, true]);
        const all = id === 'mangonel' && shell === 'bomb1910' ? 2 : takes;
        // A sword splits, and one of its blades may come to stand on the bank.
        const left = [...state.obstacles, ...state.burning].filter(({ cell }) => state.barges!.cells.includes(cell));
        expect([state.stacks![1], left], id).toEqual([all, []]);
        expect(seenOn(duel, [cellOf(8, 21)]), id).toEqual([`Metal ${OPEN_GROUND} 0`]);
      }
    }
  });

  it('has shells go off on its low decks as on ground, breaking nothing there, and burns nowhere', () => {
    const duel = visited('howitzer', 'howitzer', 'molotov');
    const { state } = duel;
    const deck = { x: BARGES[0][0] + 0.5, y: OPEN_GROUND + 1.5, z: 18.5 };
    const events = throwOnto(duel, state.turn, [deck]);
    const [impact] = ofType(events, 'impact');
    expect(impact.on).toBe('ground');
    expect(impact.pos.y).toBeGreaterThanOrEqual(OPEN_GROUND);
    expect([ofType(events, 'groundLit'), state.burning]).toEqual([[], []]);

    const shelled = visited('howitzer', 'howitzer', 'bomb1910');
    // The second one finds no stack left within its reach.
    for (const side of ['player', 'computer'] as const) {
      const hit = throwOnto(shelled, side, [{ x: BARGES[2][1] + 0.6, y: OPEN_GROUND, z: 18.4 }]);
      expect([ofType(hit, 'impact').length, ofType(hit, 'stackGone').length > 0], side).toEqual([1, side === 'player']);
      for (const cell of shelled.state.barges!.cells) expect(shelled.state.terrain.crater[cell], `${side} ${cell}`).toBe(0);
      expect(seenOn(shelled, [cellOf(BARGES[2][1], 18), cellOf(BARGES[3][0], 18)]), side).toEqual([`Metal ${OPEN_GROUND} 0`]);
    }

    const swords = visited('howitzer', 'howitzer', 'sword');
    throwOnto(swords, swords.state.turn, [{ ...deck, y: OPEN_GROUND + 4 }]);
    expect(swords.state.obstacles.filter(({ cell }) => swords.state.barges!.cells.includes(cell))).toEqual([]);
  });

  it.each(SELECTABLE)('is touched by no hull of %s, however it drives', (id) => {
    const duel = visited(id, id);
    const { state } = duel;
    const dice = mulberry32(3);
    for (let n = 0; n < 40; n++) {
      place(duel, 'player', { x: 3 + dice() * 58, z: 27 });
      if (state.phase !== 'move') break;
      const way = { x: dice() - 0.5, z: -1 };
      for (let i = 0; i < 40; i++) duel.step(1 / 60, { ...STILL, player: way });
      expect(isHullOver(state.player, state.barges!.cells)).toBe(false);
      state.player.energy = 80;
    }
  });

  it('gives cover in the turn to come to the computer that knows of it, and none any more in the turn as which it goes', () => {
    const { state } = match();
    const { barges, terrain } = state;
    const first = firstOf(match());
    const [cell] = barges!.stacks[0];
    const top = (turnNumber: number, hidden: boolean, knows: boolean) => terrainAhead({ barges: { ...barges!, hidden }, turnNumber, terrain }, knows).height[cell];
    expect([top(first - 1, false, false), top(first - 1, true, false), top(first - 1, true, true), top(first - 2, true, true)]).toEqual([TOP, 2, TOP, 2]);
    const there = visited();
    const now = { barges: there.state.barges, terrain: there.state.terrain };
    expect(terrainAhead({ ...now, turnNumber: first }, true)).toBe(now.terrain);
    expect(terrainAhead({ ...now, turnNumber: first + 1 }, false).height[cell]).toBe(2);
    expect(now.terrain.height[cell]).toBe(TOP);
  });

  it('lets hell count on its beam in each turn that it plans for just when no convoy is across the line by then', () => {
    const seen = new Set<string>();
    const plan = vi.spyOn(Tactician.prototype as unknown as { plan: (now: unknown, reaches: readonly boolean[]) => unknown }, 'plan');
    for (const seed of [1, 2, 3, 4]) {
      const duel = match('abrams', 'howitzer', 'shell', seed);
      const { state } = duel;
      for (let turn = 2; turn <= 24; turn += 2) {
        until(duel, turn);
        place(duel, 'player', { x: 18.5, z: 27 });
        place(duel, 'computer', { x: 18.5, z: 12.5 });
        const { barges } = state;
        const hell = { ...state, difficulty: 'hell' as const, barges: { ...barges!, hidden: true } };
        const terrain = state.terrain.height.slice();
        plan.mockClear();
        const tactician = new Tactician('hell', hell, mulberry32(1));
        tactician.chooseShell();
        const isOpen = [0, 2, 4].map((ahead) => visitAt(barges!, turn + ahead) === null);
        expect((tactician as unknown as { beamsAhead: (now: boolean) => boolean[] }).beamsAhead(isOpen[0]), `${seed}: ${turn}`).toEqual(isOpen);
        // With a stack in the way it may have a shot that is none of its plan.
        if (plan.mock.calls.length > 0) expect(plan.mock.calls[0][1], `${seed}: ${turn}`).toEqual(isOpen);
        else expect(isOpen[0]).toBe(false);
        seen.add(isOpen.join());
        expect(state.terrain.height).toEqual(terrain);
      }
    }
    expect(seen.has('true,false,true') || seen.has('true,false,false'), [...seen].join(' ')).toBe(true);
    expect([...seen].some((one) => one.startsWith('false,true')), [...seen].join(' ')).toBe(true);
  });

  it('reckons with where the ferry has taken the player by each turn that hell plans for, as with the barges', () => {
    const seed = SEEDS.find((one) => {
      const { barges } = match(undefined, undefined, undefined, one).state;
      return visitAt(barges!, 8) === null && visitAt(barges!, 9) === 9;
    })!;
    const duel = until(match('abrams', 'howitzer', 'shell', seed), 8);
    const { state } = duel;
    const { ferry } = state;
    expect([8, 10].map((turn) => spotAt(ferry!, turn))).toEqual([{ x: 32.5, z: 20.5 }, { x: 32.5, z: 21.5 }]);
    place(duel, 'player', spotAt(ferry!, 8));
    place(duel, 'computer', { x: 57.5, z: 11.5 });
    state.aboard = { side: 'player', since: 1 };
    const beams = () => (new Tactician('hell', { ...state, difficulty: 'hell' }, mulberry32(1)) as unknown as { beamsAhead: (now: boolean) => boolean[] }).beamsAhead(true);
    expect(beams().slice(0, 2)).toEqual([true, false]);
    // Not for one who has stayed ashore at that place, whom nothing takes along.
    state.aboard = null;
    expect(beams()[1]).toBe(true);
    const aboard = { ferry, aboard: { side: 'player', since: 1 }, turnNumber: 8 } as const;
    expect([riderAhead(aboard, state.player).z, riderAhead(aboard, state.player, 2).z]).toEqual([spotAt(ferry!, 9).z, 21.5]);
    expect(riderAhead(aboard, state.computer)).toBe(state.computer);
    const ahead = terrainAhead({ ferry, turnNumber: 8, terrain: state.terrain }, true, 2);
    expect([20, 23].map((z) => [state.terrain, ahead].map(({ kind }) => Block[kind[cellOf(32, z)]]))).toEqual([['Wood', 'Wood'], ['Water', 'Wood']]);
  });

  it('is in the way of the shots that the computer aims: it throws over it', () => {
    const duel = visited();
    const { state } = duel;
    place(duel, 'player', { x: 18.5, z: 34 });
    place(duel, 'computer', { x: 17.5, z: 5 });
    const { computer, player } = state;
    const aim = exactAim(computer, player, 'shell', state.terrain);
    const open = { ...state.terrain, height: state.terrain.height.slice() };
    for (const cell of state.barges!.cells) open.height[cell] = 2;
    expect([aim.pitch > 1, exactAim(computer, player, 'shell', open).pitch < 0.5]).toEqual([true, true]);
  });

  const plan = (b: Builder, hulls = [[1, 6, 18, 21]] as const, stacks = [[2, 5, 19, 20]] as const, more = {}) => {
    b.barges(hulls, stacks, { top: 8, rounds: [2, 3], modes: { pvp: 'marked' }, ...more });
  };
  it.each<[string, (b: Builder) => void, RegExp | null]>([
    ['in water of their own', (b) => plan(b), null],
    ['beside a bank', (b) => plan(b, [[1, 6, 15, 18]] as never, [[2, 5, 16, 17]] as never), /touch land/],
    ['on land', (b) => plan(b, [[1, 6, 28, 30]] as never, [[2, 5, 29, 29]] as never), /touch land/],
    ['with a stack beside its barge', (b) => plan(b, undefined, [[5, 8, 19, 20]] as never), /not all on one/],
    ['with a stack on two of them', (b) => plan(b, [[1, 6, 18, 21], [7, 12, 18, 21]] as never, [[5, 8, 19, 20]] as never), /not all on one/],
    ['every round', (b) => plan(b, undefined, undefined, { rounds: [1, 2] }), /before they are gone/],
    ['as low as the water', (b) => plan(b, undefined, undefined, { deck: 2 }), /lower than the water/],
    ['with flat stacks', (b) => plan(b, undefined, undefined, { top: 3 }), /lower than their decks/],
    ['with guns beside them', (b) => { plan(b); b.barrages.push({ id: 'g', rounds: [1, 1], modes: { pvp: 'marked' }, area: { cells: [5] }, shells: 1 }); }, /guns/],
  ])('may lie %s, or the map is refused', (_, more, why) => {
    const water = (b: Builder) => {
      b.deepWater(0, 12, 15, 24);
      more(b);
    };
    const make = () => {
      range([], { first: { x: 18.5, z: 33.5 }, second: { x: 54, z: 20 } }, [], [], undefined, water);
      return generateMap(RANGE, mulberry32(1));
    };
    if (why) expect(make).toThrow(why);
    else expect(make().barges?.layout.cells).toHaveLength(24);
  });
});

const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null;
const world = mapOf(setupOf());
const takes = (s: Snapshot, then?: Snapshot, setup = setupOf()): boolean => isRead(s) && isCopyOf(s, setup, 'shanghai', world, then);
const forged = (duel: Duel, change: (s: Snapshot) => void): Snapshot => {
  const s = copyOf(duel);
  change(s);
  return s;
};

describe('a copy of a match with barges', () => {
  it('has what each stack has lost, and none of what the map and the seed say', () => {
    const duel = visited();
    expect([copyOf(duel).state.stacks, 'barges' in copyOf(duel).state]).toEqual([Array(12).fill(0), false]);
    const before = duel.hash();
    const s = copyOf(duel);
    throwOnto(duel, duel.state.turn, [over(4)]);
    expect(duel.state.stacks![4]).toBe(1);
    const other = match();
    other.load(copyOf(duel));
    expect([other.hash(), other.state.stacks![4]]).toEqual([duel.hash(), 1]);
    const more = forged(duel, (of) => void (of.state.stacks = Array(12).fill(0)));
    other.load(more);
    expect(other.hash()).not.toBe(duel.hash());
    other.load(s);
    expect(other.hash()).toBe(before);
    const farm = createDuel({ ...duelOf(setupOf()), map: 'farm' });
    expect(['stacks' in farm.state, 'barges' in farm.state, 'stacksBefore' in farm.save()]).toEqual([false, false, false]);
  });

  it('is refused with a convoy on a wrong turn, or none on a right one', () => {
    const duel = visited();
    const { state } = duel;
    const first = state.turnNumber;
    const barges = state.barges!;
    expect(takes(copyOf(duel))).toBe(true);
    const drain = (s: Snapshot) => {
      putCells(s, 'height', barges.cells, 2);
      putCells(s, 'kind', barges.cells, Block.Water);
    };
    const fill = (s: Snapshot) => {
      putCells(s, 'height', barges.cells, OPEN_GROUND);
      putCells(s, 'height', barges.stacks.flat(), TOP);
      putCells(s, 'kind', barges.cells, Block.Metal);
    };
    expect(takes(forged(duel, drain))).toBe(false);
    const early = until(match(), first - 1);
    expect([takes(copyOf(early)), takes(forged(early, fill))]).toEqual([true, false]);
    until(duel, first + 2);
    expect([takes(copyOf(duel)), takes(forged(duel, fill)), takes(forged(duel, (s) => void (s.state.stacks = [1, ...Array(11).fill(0)])))]).toEqual([true, false, false]);
    // By another seed it comes in another round.
    const seed = SEEDS.find((one) => firstOf(match(undefined, undefined, undefined, one)) !== first)!;
    expect(takes(copyOf(visited()), undefined, setupOf(undefined, undefined, undefined, seed))).toBe(false);
  });

  it('is refused with stacks that have more points than the visit allows, or fewer', () => {
    const duel = visited();
    const { state } = duel;
    const fresh = copyOf(duel);
    throwOnto(duel, 'player', [over(4)]);
    const struck = copyOf(duel);
    const lose = (i: number, lost: number, before = lost) => (s: Snapshot) => {
      s.state.stacks = s.state.stacks!.map((n, k) => (k === i ? lost : n));
      s.stacksBefore = s.stacksBefore!.map((n, k) => (k === i ? before : n));
      if (lost >= 3) putCells(s, 'height', state.barges!.stacks[i], OPEN_GROUND);
    };
    expect([takes(struck), takes(struck, fresh)]).toEqual([true, true]);
    expect(takes(forged(duel, lose(4, 0, 0)), struck), 'whole again').toBe(false);
    expect(takes(forged(duel, lose(4, 1, 1))), 'lost before it came').toBe(false);
    expect(takes(forged(duel, lose(4, 2, 0))), 'two of one shell').toBe(false);
    until(duel, state.turnNumber + 1);
    expect([takes(copyOf(duel)), takes(copyOf(duel), fresh), takes(copyOf(duel), struck)]).toEqual([true, true, true]);
    expect(takes(forged(duel, lose(4, 0)), struck), 'whole again').toBe(false);
    expect(takes(forged(duel, lose(5, 1)), struck), 'struck after the shot').toBe(false);
    expect([takes(forged(duel, lose(4, 2))), takes(forged(duel, lose(4, 3)))], 'by one shell').toEqual([false, false]);
    expect(takes(forged(duel, lose(4, 4))), 'more than it has').toBe(false);
    expect(takes(forged(duel, (s) => void s.state.stacks!.slice(1))), 'as it is').toBe(true);
    expect(takes(forged(duel, (s) => void (s.state.stacks = s.state.stacks!.slice(1)))), 'eleven of them').toBe(false);
    expect(takes(forged(duel, (s) => { delete s.state.stacks; delete s.stacksBefore; })), 'without them').toBe(false);
    expect(takes(forged(duel, (s) => putCells(s, 'height', state.barges!.stacks[2], OPEN_GROUND))), 'gone with no loss').toBe(false);
    expect(takes(forged(duel, (s) => putCells(s, 'crater', [state.barges!.cells[0]], 1))), 'dug').toBe(false);
  });

  it('is refused with stacks lost in a turn that fire has ended before anybody threw, and taken with those that a throw took', () => {
    const setup = setupOf('howitzer', 'howitzer', 'bomb1910');
    const duel = match('howitzer', 'howitzer', 'bomb1910');
    const { state } = duel;
    const first = firstOf(duel);
    until(duel, first - 1);
    Object.assign(state.player, { hp: 1, burnStacks: 1, burnTurnsLeft: 2 });
    duel.load(forged(duel, ({ shots }) => void (shots.fires = { player: 'computer' })));
    const before = copyOf(duel);
    next(duel);
    expect([state.phase, state.turnNumber, state.winner, state.player.hp]).toEqual(['over', first, 'computer', 0]);
    expect([undefined, before].map((then) => takes(copyOf(duel), then, setup))).toEqual([true, true]);
    const bare = forged(duel, (s) => {
      s.state.stacks = s.state.stacks!.map((n, i) => (i === 4 ? 3 : n));
      putCells(s, 'height', state.barges!.stacks[4], OPEN_GROUND);
    });
    expect([undefined, before].map((then) => takes(bare, then, setup))).toEqual([false, false]);

    const shot = visited('howitzer', 'howitzer', 'bomb1910');
    place(shot, 'computer', { x: over(7).x, z: 13.5 });
    shot.state.computer.hp = 1;
    throwOnto(shot, 'player', [{ x: over(7).x, y: OPEN_GROUND, z: 18.2 }]);
    expect([shot.state.phase, shot.state.winner, shot.state.stacks![7]]).toEqual(['over', 'player', 3]);
    expect(takes(copyOf(shot), undefined, setup)).toBe(true);
  });

  it('is taken with some bombs of a Mangonel gone off on barges and the others in the air, but not when those have reached a building', () => {
    const setup = setupOf('mangonel', 'mangonel', 'bomb1910');
    const duel = visited('mangonel', 'mangonel', 'bomb1910');
    const { state } = duel;
    const building = world.buildings.findIndex(({ slabs, rises }) => !slabs && !rises);
    throwAt(duel, 'player', [{ ...over(4), y: TOP + 0.01 }, ...Array.from({ length: 5 }, () => ({ x: 25, y: 30, z: 30 }))], 0.2);
    stepWhile(() => state.stacks![4] === 0, () => duel.step(1 / 60, STILL));
    expect([state.stacks![4], state.projectiles.length > 2]).toEqual([2, true]);
    expect(takes(copyOf(duel), undefined, setup)).toBe(true);
    const more = forged(duel, (s) => {
      s.lost[building] += 2;
      s.shots.struck[0] = [building, ...s.shots.struck[0]];
    });
    expect(takes(more, undefined, setup)).toBe(false);
    expect(takes(forged(duel, (s) => void (s.shots.struck[0] = [])), undefined, setup)).toBe(false);
  });

  it('is refused with more stacks lost than the shots of a throw that have come down can have reached', () => {
    const setup = setupOf('mangonel', 'mangonel', 'bomb1910');
    const duel = visited('mangonel', 'mangonel', 'bomb1910');
    const { state } = duel;
    const { stacks } = state.barges!;
    throwAt(duel, 'player', [{ ...over(1), y: TOP + 0.01 }, ...Array.from({ length: 5 }, () => ({ x: 25, y: 30, z: 30 }))], 0.2);
    const thrown = state.projectiles.length;
    stepWhile(() => state.projectiles.length === thrown, () => duel.step(1 / 60, STILL));
    expect([state.projectiles.length, state.stacks!.slice(0, 4)]).toEqual([thrown - 1, [2, 2, 2, 0]]);
    const struck = (which: readonly number[], fuse?: number) => forged(duel, (s) => {
      const first = world.buildings.length + (world.spans ?? []).length + 1;
      s.state.stacks = stacks.map((_, i) => (which.includes(i) ? 2 : 0));
      s.shots.struck[0] = which.map((i) => first + i);
      if (fuse === undefined) return;
      for (const p of s.state.projectiles) p.fuse = fuse;
      for (const { track } of s.shots.payloads) track!.body.fuse = fuse;
    });
    const isTaken = (s: Snapshot) => takes(s, undefined, setup);
    expect([copyOf(duel), struck([0, 1, 2]), struck([10, 11])].map(isTaken)).toEqual([true, true, true]);
    expect(isTaken(struck([0, 11])), 'both ends by one bomb').toBe(false);
    expect(isTaken(struck([0, 1, 2, 3])), 'one more than it reaches').toBe(false);
    // Each fuse burns from the first touch of its own bomb: those of the others do not tell how long one that has gone off was on its way.
    expect(isTaken(struck([10, 11], BOMB_FUSE - 0.1)), 'with fuses that have only just begun to burn').toBe(true);
    // Nor by the single shell of any other vehicle, which is gone by then.
    const single = visited('howitzer', 'howitzer', 'shell');
    throwOnto(single, 'player', [over(0)]);
    single.state.stacks!.forEach((lost, i) => expect(lost, `${i}`).toBe(i === 0 ? 1 : 0));
    const both = forged(single, (s) => void (s.state.stacks = s.state.stacks!.map((n, i) => (i === 11 ? 1 : n))));
    expect([takes(copyOf(single)), single.state.phase, takes(both)]).toEqual([true, 'flight', false]);
  });

  it.each([
    ['howitzer', 'shell', [0, 11], [2, 3]], ['howitzer', 'boulder', [3, 7], [7, 8]], ['howitzer', 'bomb1910', [0, 11], [0, 1, 2]], ['mangonel', 'bomb1910', null, [0, 11]],
  ] as const)('is refused in the second turn of a visit with more stacks lost than the first throw, one of a %s with %s, can have struck', (id, shell, tooFar, near) => {
    const setup = setupOf(id, 'howitzer', shell);
    const duel = visited(id, 'howitzer', shell);
    const { state } = duel;
    const first = copyOf(duel);
    const early = copyOf(until(match(id, 'howitzer', shell), firstOf(duel) - 1));
    throwOnto(duel, 'player', [{ ...over(4), y: shell === 'bomb1910' ? TOP : over(4).y }]);
    until(duel, state.turnNumber + 1);
    const points = pointsTaken(id, shell);
    const lost = (which: readonly number[]) => forged(duel, (s) => {
      s.state.stacks = s.state.stacks!.map((_, i) => (which.includes(i) ? points : 0));
      s.stacksBefore = [...s.state.stacks];
      state.barges!.stacks.forEach((cells, i) => putCells(s, 'height', cells, which.includes(i) && points === 3 ? OPEN_GROUND : TOP));
    });
    for (const then of [undefined, early, first]) {
      expect(takes(copyOf(duel), then, setup)).toBe(true);
      expect(takes(lost(near), then, setup), 'near enough to each other').toBe(true);
      if (tooFar) expect(takes(lost(tooFar), then, setup), 'too far apart').toBe(false);
    }
  });

  it('is refused, not stumbled over, with more stacks than the map has and one of those struck', () => {
    const setup = setupOf('mangonel', 'mangonel', 'shell');
    const duel = visited('mangonel', 'mangonel', 'shell');
    const { state } = duel;
    place(duel, 'player', { x: over(4).x, z: 33 });
    state.player.yaw = Math.PI;
    throwAt(duel, 'player', [over(4), ...Array.from({ length: 5 }, () => ({ x: 25, y: 60, z: 30 }))]);
    stepWhile(() => state.stacks![4] === 0, () => duel.step(1 / 60, STILL));
    expect([state.projectiles.length > 2, takes(copyOf(duel), undefined, setup)]).toEqual([true, true]);
    const more = forged(duel, (s) => {
      s.state.stacks = [...s.state.stacks!, 1];
      s.stacksBefore = [...s.stacksBefore!, 0];
      s.shots.struck[0].push(world.buildings.length + (world.spans ?? []).length + 1 + state.barges!.stacks.length);
    });
    expect(isRead(more)).toBe(true);
    expect(takes(more, undefined, setup)).toBe(false);
  });

  it('is refused with barges in the lane of the ferry, anywhere else on the river, or with somebody on one', () => {
    const duel = visited();
    const { ferry, barges } = duel.state;
    const free = ferry!.lane.filter((cell) => !deckAt(ferry!, duel.state.turnNumber).includes(cell));
    for (const cells of [free, [cellOf(29, 19)], [cellOf(35, 19)], [cellOf(5, 16)], [cellOf(5, 23)]]) {
      const s = forged(duel, (of) => {
        putCells(of, 'height', cells, OPEN_GROUND);
        putCells(of, 'kind', cells, Block.Metal);
      });
      expect(at(s, 'kind', cells[0])).toBe(Block.Metal);
      expect(takes(s), `${cells[0]}`).toBe(false);
    }
    const [cell] = barges!.cells;
    const on = forged(duel, (s) => void Object.assign(s.state.player, { x: xOf(cell) + 3, z: zOf(cell) + 0.5, y: OPEN_GROUND, energy: 50 }));
    expect(takes(on)).toBe(false);
    // Nor on the middle of one whose stacks are gone, with no water under the hull.
    const setup = setupOf('howitzer', 'howitzer', 'bomb1910');
    const bare = visited('howitzer', 'howitzer', 'bomb1910');
    throwOnto(bare, 'player', [{ ...over(1), y: TOP }]);
    expect(bare.state.stacks!.slice(0, 3)).toEqual([3, 3, 3]);
    until(bare, bare.state.turnNumber + 1);
    const spot = { x: 8, z: 20, y: OPEN_GROUND, energy: 50 };
    expect([takes(copyOf(bare), undefined, setup), takes(forged(bare, (s) => void Object.assign(s.state.player, spot)), undefined, setup)]).toEqual([true, false]);
  });
});

describe('matches with barges and the ferry on two devices', () => {
  const PASSES = { x: 32.5 };
  /** Where a side that wants across goes: onto the ferry, or off it and away. */
  const wayOf = ({ state }: Duel, side: Side, dice: () => number): DriveInput => {
    const v = state[side];
    const [north, south] = [{ x: 0, z: -1 }, { x: 0, z: 1 }];
    if (state.aboard?.side === side) return placeAt(state.turnNumber) === 0 ? south : north;
    const onOld = v.z > 20;
    if (state.aboard && dice() < 0.9) return { x: v.x < PASSES.x ? -1 : 1, z: onOld ? 0.3 : -0.3 };
    if (Math.abs(v.x - PASSES.x) > 0.4) return { x: Math.sign(PASSES.x - v.x), z: 0 };
    return dice() < 0.9 ? (onOld ? north : south) : { x: dice() - 0.5, z: dice() - 0.5 };
  };
  /** The angles at which a shell strikes the Pearl Tower, if any does. */
  const atTower = ({ state }: Duel, side: Side): [yaw: number, pitch: number] | null => {
    const v = structuredClone(state[side]);
    v.yaw = Math.atan2(TOWER.x - v.x, TOWER.z - v.z);
    for (v.pitch = 0; v.pitch < PITCH_MAX; v.pitch += 0.02) {
      const from = launchPoint(v, state[otherSide(side)], state.terrain);
      if (traceShot(from, scale(direction(v.yaw, v.pitch), MUZZLE_SPEED), state.terrain, null).slab) return [v.yaw, v.pitch];
    }
    return null;
  };
  /** The angles at a stack, near enough, or so often at the tower. */
  const atTarget = (duel: Duel, side: Side, dice: () => number, tower = 0): [yaw: number, pitch: number] => {
    const { state } = duel;
    const [x0, , z0] = STACKS[Math.floor(dice() * STACKS.length)];
    const goal = { x: x0 + 2, y: TOP - 1, z: z0 + 1 };
    const high = dice() < 0.5;
    const angles = tower > 0 && dice() < tower ? atTower(duel, side) : null;
    return angles ?? [Math.atan2(goal.x - state[side].x, goal.z - state[side].z), solvePitch(state[side], goal, high)];
  };

  it('are taken at every moment, by who knows the beginning alone and by who knew an earlier one', () => {
    const seen = { struck: 0, gone: 0, there: 0, boarded: 0, both: 0, midway: 0, fell: 0, crushed: 0, bikes: 0 };
    for (let seed = 1; seed <= 24; seed++) {
      const dice = mulberry32(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(dice() * of.length)];
      // In some of them the computer stays in the gap between the two pieces of the tower to come.
      const isInGap = seed % 4 === 0;
      const setup = setupOf(seed % 3 ? pick(SELECTABLE) : 'mangonel', seed % 8 ? pick(SELECTABLE) : 'runner', isInGap ? 'shell' : seed % 2 ? 'bomb1910' : pick(['shell', 'boulder', 'sword', 'molotov'] as const), seed);
      const map = mapOf(setup);
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      place(duel, 'player', { x: 30, z: 27 });
      place(duel, 'computer', isInGap ? { x: 31.5, z: 8.5 } : { x: 34, z: 12.5 });
      const known: Snapshot[] = [];
      for (let step = 0; state.turnNumber < 16 && state.phase !== 'over'; step++) {
        const { turn, phase } = state;
        for (const side of ['player', 'computer'] as const) if (state[side].id !== 'runner') state[side].hp = Math.max(state[side].hp, VEHICLES[state[side].id].maxHp);
        if (phase === 'aim' || (phase === 'move' && dice() < 0.01)) {
          duel.endMove(turn);
          duel.setAim(turn, ...(isInGap || dice() < 0.7 ? atTarget(duel, turn, dice, isInGap ? 0.9 : 0.4) : [dice() * 6 - 3, 0.4 + dice()] as const));
          if (!duel.fire(turn)) duel.passTurn(turn);
        }
        for (const e of duel.step(1 / 60, { player: wayOf(duel, 'player', dice), computer: isInGap ? IDLE : wayOf(duel, 'computer', dice) })) {
          if (e.type === 'stackHit') seen.struck++;
          if (e.type === 'stackGone') seen.gone++;
          if (e.type === 'boarded') seen.boarded++;
          if (e.type === 'slabFell') seen.fell++;
          if (e.type === 'damage' && e.cause === 'crushed') seen.crushed++;
          if (e.type === 'damage' && e.cause === 'crushed' && state[e.side].id === 'runnerBike') seen.bikes++;
        }
        const isThere = visitAt(state.barges!, state.turnNumber) !== null;
        // Often while shots strike, or else now and then.
        if (step % 47 && !(isThere && state.projectiles.length > 0 && step % 11 === 0)) continue;
        const s = copyOf(duel);
        if (isThere) seen.there++;
        if (isThere && state.aboard) seen.both++;
        if (state.projectiles.some(({ shell }) => shell === 'bomb1910') && s.state.stacks!.some((lost, i) => lost > s.stacksBefore![i])) seen.midway++;
        const isWhole = isRead(s); // whatever is known
        for (const then of [undefined, ...known]) {
          if (!isWhole || !isCopyOf(s, setup, 'shanghai', map, then)) {
            throw new Error(`refused, seed ${seed}, step ${step}: ${JSON.stringify({ ...s, terrain: null })} THEN ${JSON.stringify({ ...then, terrain: null })}`);
          }
        }
        known.unshift(s);
        known.splice(5);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
  }, 300_000);

  /** Both devices of one match, whose sides go for the ferry and shoot at stacks; the guest comes to differ in the first flight from this turn on. */
  function played(seed: number, breaks: number | null) {
    const waiting: [to: number, m: SyncMessage][] = [];
    const copies: Snapshot[] = [];
    // In some of them a Runner waits in the gap between the two pieces of the tower to come.
    const isInGap = seed % 3 === 0;
    const setup = setupOf('mangonel', isInGap ? 'runner' : 'howitzer', isInGap || seed % 2 ? 'shell' : 'bomb1910', seed);
    const [host, guest] = (['host', 'guest'] as const).map((role, i) => new Lockstep(role, 1, setup, (m) => {
      waiting.push([1 - i, structuredClone(m)]);
      if (m.t === 'snap') copies.push(m.s);
    }));
    const told = [host, guest].map(listen);
    for (const { rules } of [host, guest]) {
      place(rules, 'player', { x: 30, z: 27 });
      place(rules, 'computer', isInGap ? { x: 31.5, z: 8.5 } : { x: 34, z: 12.5 });
      for (const side of ['player', 'computer'] as const) rules.state[side].hp = rules.state[side].maxHp;
    }
    const dice = mulberry32(seed);
    let broken = breaks === null;
    const { state } = host.rules;
    for (let i = 0; state.turnNumber < 15 && state.phase !== 'over'; i++) {
      if (i > 30_000) throw new Error('no end');
      const mine = state.turn === 'player' ? host : guest;
      if (state.phase === 'aim' || (state.phase === 'move' && dice() < 0.006)) {
        mine.endMove();
        mine.setAim(...atTarget(host.rules, state.turn, dice, isInGap || seed % 2 ? 0.8 : 0));
        mine.fire();
      }
      host.step(1 / 60, wayOf(host.rules, 'player', dice));
      guest.step(1 / 60, isInGap ? IDLE : wayOf(guest.rules, 'computer', dice));
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
      const { rules } = guest;
      if (!broken && rules.state.turnNumber >= breaks! && rules.state.phase === 'flight' && visitAt(rules.state.barges!, rules.state.turnNumber) !== null) {
        rules.state.player.hp -= 1;
        broken = true;
      }
    }
    for (let i = 0; i < 120; i++) {
      host.step(1 / 60, IDLE);
      guest.step(1 / 60, IDLE);
      for (const [to, m] of waiting.splice(0)) [host, guest][to].receive(m);
    }
    return { host, guest, copies, broken, told: told.map((of) => of()) };
  }

  it('come to the same, with a repair while the barges are there and without one', () => {
    const seen = { came: 0, struck: 0, boarded: 0, repaired: 0, arriving: 0, leaving: 0, fell: 0, bikes: 0 };
    for (let seed = 1; seed <= 6; seed++) {
      for (const breaks of [null, 5, 6, 8]) {
        const { host, guest, copies, broken, told: [mine, theirs] } = played(seed, breaks);
        expect([seed, guest.repairs, copies.length]).toEqual([seed, ...(breaks === null || !broken ? [0, 0] : [1, 1])]);
        expect(guest.rules.hash(), `${seed}`).toBe(host.rules.hash());
        for (const type of ['bargesAnnounced', 'bargesCame', 'bargesLeft', 'stackHit', 'stackGone', 'slabFell'] as const) expect(ofType(theirs, type), `${seed} ${type}`).toEqual(ofType(mine, type));
        seen.came += ofType(mine, 'bargesCame').length;
        seen.struck += ofType(mine, 'stackHit').length + ofType(mine, 'stackGone').length;
        seen.boarded += ofType(mine, 'boarded').length;
        seen.fell += ofType(mine, 'slabFell').length;
        if (ofType(mine, 'damage').some(({ side, cause, hpAfter }) => side === 'computer' && cause === 'crushed' && hpAfter === 0) && host.rules.state.computer.id === 'runnerBike') seen.bikes++;
        for (const { state } of copies) {
          const comes = visitAt(host.rules.state.barges!, state.turnNumber);
          if (comes !== null) seen[comes === state.turnNumber ? 'arriving' : 'leaving']++;
        }
        seen.repaired += copies.filter(({ state }) => visitAt(host.rules.state.barges!, state.turnNumber) !== null).length;
        expect([...guest.state.stacks!]).toEqual([...host.state.stacks!]);
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n < 3), JSON.stringify(seen)).toEqual([]);
  }, 120_000);
});

describe('the time that the computer takes beside the river', () => {
  type Convoy = 'there' | 'arriving' | 'left' | 'away';
  /** How long each of its turns took to decide, by what the barges do: they are there, which is always their last turn, come with the next one, or have gone since its last one. */
  function timesOf(mode: 'hard' | 'hell', seeds: readonly number[]): Record<Convoy, number[]> {
    const times: Record<Convoy, number[]> = { there: [], arriving: [], left: [], away: [] };
    const METHODS = ['retreat', 'planDrive', 'chooseShell', 'aim', 'mayFire'] as const;
    let turn = 0;
    let of: number[] = [];
    const spies = METHODS.map((name) => {
      const plain = Tactician.prototype[name] as (...args: unknown[]) => unknown;
      return vi.spyOn(Tactician.prototype as unknown as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(function (this: unknown, ...args) {
        const { turnNumber, barges } = (this as { state: { turnNumber: number; barges: NonNullable<Duel['state']['barges']> } }).state;
        if (turnNumber !== turn) {
          turn = turnNumber;
          const [now, next, last] = [0, 1, -2].map((by) => visitAt(barges, turnNumber + by) !== null);
          of = times[now ? 'there' : next ? 'arriving' : last ? 'left' : 'away'];
          of.push(0);
        }
        const start = worked();
        const result = plain.apply(this, args);
        of[of.length - 1] += worked() - start;
        return result;
      });
    });
    for (const seed of seeds) {
      turn = 0;
      playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'shanghai', seed, difficulty: mode });
    }
    spies.forEach((spy) => spy.mockRestore());
    return times;
  }

  it.each(['hard', 'hell'] as const)('is less than 20 ms a turn on %s with the convoy there and about to leave, arriving, and just gone', { retry: 2, timeout: 120_000 }, (mode) => {
    // Not the slowest one, as in difficulty.test.ts: that is the machine being busy as often as not.
    const slow = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)];
    const seeds = Array.from({ length: 18 }, (_, i) => i + 1);
    const worst = bestOf(msLimit(20), () => {
      const { away: _, ...times } = timesOf(mode, seeds);
      for (const [name, all] of Object.entries(times)) expect(all.length, name).toBeGreaterThan(10);
      return Math.max(...Object.values(times).map(slow));
    });
    expect(worst).toBeLessThan(msLimit(20));
  });

  /** How long hell took to decide how to dodge a volley, one of each seed: all of it comes down on the convoy, or on the tower, which has its last point left. */
  function evasionsOf(goal: 'convoy' | 'tower', seeds: readonly number[]): number[] {
    const isTower = goal === 'tower';
    return seeds.map((seed) => {
      const world = mapOf(setupOf(undefined, undefined, undefined, seed));
      const duel = visited('mangonel', SELECTABLE[seed % SELECTABLE.length], isTower && seed % 2 ? 'shell' : 'bomb1910', seed);
      const { state } = duel;
      // On the edge of the bank before the stacks, or under the tower.
      place(duel, 'computer', isTower ? { x: 23.8, z: 9 } : { x: over(7).x, z: 13.2 });
      const at = isTower ? { ...TOWER, y: TOWER.y + 25 } : { x: over(7).x, y: TOP + 20, z: 18.4 };
      throwAt(duel, 'player', Array.from({ length: 6 }, (_, i) => ({ ...at, x: at.x + i / 10, y: at.y + i })));
      const s = copyOf(duel);
      if (isTower) s.lost[world.buildings.findIndex(({ drop }) => drop)] = PEARL_POINTS - 1;
      for (const p of s.state.projectiles) if (p.shell === 'bomb1910') p.fuse = 4;
      for (const { track } of s.shots.payloads) if (track) track.body.fuse = 4;
      duel.load(s);
      const hell = new Tactician('hell', { ...state, difficulty: 'hell' }, mulberry32(1), world.ground);
      const { step } = Projectiles.prototype;
      let [time, isDodged] = [0, false];
      let shot: Forecast | undefined;
      const spy = vi.spyOn(Projectiles.prototype, 'step').mockImplementationOnce(function (this: Projectiles, dt) {
        const start = worked();
        isDodged = hell.evasion(null, (held, wrecks, at) => this.forecast(1 / 60, held, wrecks, at)) !== null;
        time = worked() - start;
        shot = this.forecast(1 / 60);
        step.call(this, dt);
      });
      duel.step(1 / 60, STILL);
      spy.mockRestore();
      expect(isDodged, `${goal}, seed ${seed}`).toBe(true);
      if (isTower) expect(shot!.falls.map(({ lands }) => lands), `seed ${seed}`).toEqual([true]);
      else for (const { pos } of shot!.impacts) expect(state.barges!.cells, `seed ${seed}`).toContain(cellOf(Math.floor(pos.x), Math.floor(pos.z)));
      expect(shot!.impacts.length, `seed ${seed}`).toBeGreaterThan(3);
      return time;
    });
  }

  it.each(['convoy', 'tower'] as const)('is less than 20 ms for hell to dodge a volley at the %s', { retry: 2, timeout: 60_000 }, (goal) => {
    const seeds = Array.from({ length: 18 }, (_, i) => i + 1);
    // Each seed keeps its best time over the passes, so one busy moment of the machine is not taken for a slow forecast.
    const best = seeds.map(() => Infinity);
    const worst = bestOf(msLimit(20), () => {
      [...evasionsOf(goal, seeds)].forEach((time, i) => { best[i] = Math.min(best[i], time); });
      return Math.max(...best);
    });
    expect(best.every(Number.isFinite)).toBe(true);
    expect(worst).toBeLessThan(msLimit(20));
  });
});
