import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { Difficulty, MapId, ShellId,Sim, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createSim, wheelZone } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import type { Aim } from '../src/sim/computer';
import { createMatch } from '../src/sim/match';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { MAP_IDS } from '../src/sim/terrain';
import { drive, refreshVehicle, steerFor } from '../src/sim/vehicle';
import { bestOf, IDLE, msLimit, ofType, rig, runUntil, worked } from './helpers';
import { recordedIn } from './digests';
import { digest, playScript, portably, SELECTABLE } from './script';

const expectRecorded = recordedIn('difficulty');

/** Every call of drive(), for the referee to repeat. */
const drives = vi.hoisted(() => ({ log: null as null | { v: unknown; x: number; z: number; dt: number }[] }));
vi.mock('../src/sim/vehicle', async (original) => {
  const real = await original<typeof import('../src/sim/vehicle')>();
  return {
    ...real,
    drive: (...args: Parameters<typeof real.drive>) => {
      drives.log?.push({ v: args[0], x: args[3], z: args[4], dt: args[5] });
      return real.drive(...args);
    },
  };
});

const SMART = ['hard', 'hell'] as const;

/**
 * The maps in the order in which the recorded matches drew them, from when there were 18: each keeps its place and so its seeds.
 * The matches of the two that are gone since, City and River, are left out.
 */
const RECORDED: readonly (MapId | null)[] = [
  null, 'downtown', 'battlefield', 'railway', 'highway', 'forest', 'warehouse', null, 'beach',
  'farm', 'airport', 'taipei', 'tokyo', 'london', 'paris', 'dubai', 'shanghai', 'hongkong',
];

describe('the easy computer', () => {
  /**
   * Events and digest of the event log for each seed (fixtures/difficulty.json) under the rules before the
   * modes and the unlimited swaps
   * (commit f4e87d0), in matches in which the computer never held a cooling beam.
   * Seeds 1, 2, 11, 14, 19, 20, 28 and 29 were recorded again for the owner's instant-kill change of
   * 2026-12-25 (Mangonel rooster 10%, Trebuchet boulder 20%); with the old chances all of them matched.
   * Seed 31 was recorded again when both sides began to take all damage of one step: the player's burn tick
   * now follows the lethal one of the computer.
   * All were recorded again, under unchanged rules, when the matches began to be played portably(): the ones
   * before held on arm64 only. Seeds 1, 12, 15, 16, 20 and 30 differed on x64 in the last digits of a few numbers.
   * Seeds 6, 15 and 24, the ones on the highway, were recorded again when it got its traffic.
   * Seeds 11, 20 and 29 (forest) and 31 (city, with its park) were recorded again when shots began to fell trees.
   * 27 of the 30 were recorded again when the computer began to use Mjölnir and the flying sword.
   * Seeds 1, 7, 8, 9, 20, 21, 24, 25, 27 and 28 were recorded again when buildings began to take damage from shells,
   * boulders and the bombs of a Mangonel.
   * Seeds 9, 13, 20, 21, 26 and 27 were recorded again when a shell that hits a vehicle began to damage the buildings
   * in its reach too.
   * All were recorded again, the hard ones below too, when the maps got their fuel tanks: laying them out takes rolls of the
   * match. Without tanks and those rolls all of them matched; with the rolls alone the first difference was always a tank.
   * Seeds 1, 8, 14 and 20 were recorded again when guns could be raised to 90 degrees; with 80 all of them matched.
   * Seeds 26 and 28 were recorded again when any part of a vehicle that touches a fuel tank began to take it.
   */
  const SEEDS = Array.from({ length: 31 }, (_, i) => i + 1).filter((seed) => seed !== 17);

  it('plays the same matches as before there were modes', () => {
    for (const seed of SEEDS) {
      const map = RECORDED[(seed * 2 + 1) % 9];
      if (!map) continue;
      const { sim, events } = portably(() => playScript(
        { playerVehicle: SELECTABLE[seed % 9], map, seed }, { x: Math.sin(seed), z: Math.cos(seed) },
      ));
      expect(sim.state.difficulty).toBe('easy');
      expectRecorded(`easy ${seed}`, [events.length, digest(events)], `seed ${seed}`);
    }
  });
});

describe('the hard computer', () => {
  /**
   * As above, recorded before the hell computer learned to look where a shot comes down and to keep its distance.
   * Seeds 14, 20 and 28 were recorded again when boulders began to damage buildings, and 14 and 21 when they began to
   * do so where they hit a vehicle. Seeds 1, 3, 21 and 33 were recorded again when guns could be raised to 90 degrees.
   * 18 of them were recorded again when any part of a vehicle that touches a fuel tank began to take it.
   */
  const SEEDS = Array.from({ length: 36 }, (_, i) => i + 1);

  it('plays the same matches as before that', () => {
    for (const seed of SEEDS) {
      const map = RECORDED[(seed * 5 + 1) % 18];
      if (!map) continue;
      const { events } = portably(() => playScript(
        { playerVehicle: SELECTABLE[seed % 9], map, seed, difficulty: 'hard' },
        { x: Math.sin(seed), z: Math.cos(seed) },
      ));
      expectRecorded(`hard ${seed}`, [events.length, digest(events)], `seed ${seed}`);
    }
  });
});

interface Decision {
  before: { state: string };
  drives: { x: number; z: number; dt: number }[];
  shell: ShellId;
  aim: Aim;
  after: VehicleState;
}

/** Everything a smart computer decides, and how long it takes over each turn. */
function record() {
  const { planDrive, chooseShell, aim } = Tactician.prototype;
  const decisions: Decision[] = [];
  const times: number[] = [];
  const stateOf = (t: Tactician) => (t as unknown as { state: Sim['state'] }).state;
  function timed<T>(run: () => T): T {
    const start = worked();
    const result = run();
    times[times.length - 1] += worked() - start;
    return result;
  }
  const freeze = ({ terrain, ...rest }: Sim['state']) => JSON.stringify({
    ...rest, terrain: { height: [...terrain.height], kind: [...terrain.kind], crater: [...terrain.crater] },
  });
  let current: Decision | null = null;
  let keep = false;
  const spies = [
    vi.spyOn(Tactician.prototype, 'planDrive').mockImplementation(function (this: Tactician) {
      if (keep) current = { before: { state: freeze(stateOf(this)) } } as Decision;
      times.push(0);
      const plan = timed(() => planDrive.call(this));
      if (keep) drives.log = [];
      return plan;
    }),
    vi.spyOn(Tactician.prototype, 'chooseShell').mockImplementation(function (this: Tactician) {
      const { computer } = stateOf(this);
      if (current && drives.log) current.drives = drives.log.filter((d) => d.v === computer);
      drives.log = null;
      const shell = timed(() => chooseShell.call(this));
      if (current) Object.assign(current, { shell, after: { ...computer } });
      return shell;
    }),
    vi.spyOn(Tactician.prototype, 'aim').mockImplementation(function (this: Tactician, shell) {
      const result = timed(() => aim.call(this, shell));
      if (current) decisions.push(Object.assign(current, { aim: result }));
      current = null;
      return result;
    }),
  ];
  return {
    decisions, times,
    keep: (on: boolean) => void (keep = on),
    stop: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

interface Tally { wins: number; turns: number }

/** Matches against the scripted player: 30 on each map against hard and hell, and against easy the 200 that measure the strength (22 or 23 a map). */
const MATCHES = 270;
const STRENGTH = 200;
const LONGEST_TURN = 25; // s

const setup = (seed: number, difficulty: Difficulty) => ({
  playerVehicle: SELECTABLE[(seed + Math.floor(seed / 9)) % 9], map: MAP_IDS[seed % 9], seed, difficulty,
});

describe('matches against the scripted player', () => {
  const tally = {} as Record<Difficulty, Tally>;
  const recorded = {} as Record<(typeof SMART)[number], ReturnType<typeof record>>;

  beforeAll(() => {
    for (const mode of ['easy', ...SMART] as const) {
      tally[mode] = { wins: 0, turns: 0 };
      const book = record();
      if (mode !== 'easy') recorded[mode] = book;
      for (let seed = 0; seed < (mode === 'easy' ? STRENGTH : MATCHES); seed++) {
        book.keep(Math.floor(seed / 9) % 15 === 0); // two matches on each map
        let turn = 0;
        let time = 0;
        let beamTurn = -2; // counted in the computer's own turns
        let turns = 0;
        const { sim } = playScript(setup(seed, mode), IDLE, ({ state }, events) => {
          time = state.turnNumber === turn ? time + 1 / 30 : 0;
          turn = state.turnNumber;
          if (time > LONGEST_TURN) throw new Error(`${mode} ${seed}: turn ${turn} is stuck`);
          for (const e of events) {
            if (e.type === 'passed' && e.side === 'computer') throw new Error(`${mode} ${seed}: a pass`);
            if (e.type === 'fired' && e.side === 'computer') {
              turns += 1;
              if (e.shell !== 'beam') continue;
              if (turns === beamTurn + 1) throw new Error(`${mode} ${seed}: a cooling beam`);
              beamTurn = turns;
            }
            if (mode !== 'easy' && e.type === 'beam' && e.side === 'computer' && e.result === 'reflected') {
              throw new Error(`${mode} ${seed}: a beam into ready shields`);
            }
          }
        });
        if (sim.state.phase !== 'over' || !sim.state.winner) throw new Error(`${mode} ${seed}: no winner`);
        if (sim.state.turnNumber > 1 && turns === 0) throw new Error(`${mode} ${seed}: the computer never fired`);
        if (seed >= STRENGTH) continue;
        tally[mode].turns += sim.state.turnNumber / STRENGTH;
        if (sim.state.winner === 'computer') tally[mode].wins += 1 / STRENGTH;
      }
      book.stop();
    }
  }, 480_000);
  afterAll(() => vi.restoreAllMocks());

  // That every match ends, with the computer firing in it if it reaches turn 2, without a stuck turn, a pass or a forbidden beam, is checked while they are played.
  it('each mode wins clearly more often than the one below, and hard can be beaten', () => {
    expect(tally.hard.wins - tally.easy.wins).toBeGreaterThan(0.2);
    expect(tally.hell.wins - tally.hard.wins).toBeGreaterThan(0.2);
    expect(tally.hard.wins).toBeLessThan(0.85);
  });

  it.each(SMART)('%s decides a turn in less than 20 ms', (mode) => {
    // Not the slowest one: that is the machine being busy as often as not.
    const slow = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)];
    const again = () => {
      const book = record();
      for (let seed = 0; seed < MATCHES; seed++) playScript(setup(seed, mode));
      book.stop();
      return slow(book.times);
    };
    expect(bestOf(msLimit(20), (pass) => (pass === 0 ? slow(recorded[mode].times) : again()))).toBeLessThan(msLimit(20));
  }, 300_000);

  it.each(SMART)('a referee lets the player do everything that %s did', (mode) => {
    const { decisions } = recorded[mode];
    expect(decisions.length).toBeGreaterThan(80);
    let driven = 0;
    let swapped = 0;
    for (const { before, drives: inputs, shell, aim, after } of decisions) {
      const { terrain, player: foe, computer: me, beamCooldown, fuel } = JSON.parse(before.state);
      const sim = createSim({ playerVehicle: me.id, computerVehicle: foe.id, playerShell: 'shell', seed: 1, map: 'battlefield' });
      const { state } = sim;
      for (const layer of ['height', 'kind', 'crater'] as const) state.terrain[layer].set(terrain[layer]);
      Object.assign(state.player, me, { side: 'player' });
      Object.assign(state.computer, foe, { side: 'computer' });
      state.beamCooldown.player = beamCooldown.computer;
      state.fuel = fuel;
      for (const { x, z, dt } of inputs) sim.step(dt, { x, z });
      if (inputs.length > 0) driven += 1;
      for (const key of ['x', 'y', 'z', 'energy', 'heading'] as const) expect(state.player[key]).toBeCloseTo(after[key], 6);
      expect(sim.endMove()).toBe(true);
      if (shell !== 'shell') {
        swapped += 1;
        expect(sim.changeShell(shell)).toBe(true);
      }
      sim.setAim(aim.yaw, aim.pitch);
      expect([state.player.yaw, state.player.pitch]).toEqual([aim.yaw, aim.pitch]);
      sim.step(0, IDLE);
      expect(sim.fire()).toBe(true);
      for (const e of ofType(sim.step(0, IDLE), 'beam')) expect(e.result).not.toBe('reflected');
    }
    expect(driven).toBeGreaterThan(10);
    expect(swapped).toBeGreaterThan(10);
  });
});

it.each(['easy', ...SMART] as const)('%s plays the same match again from the same seed', (mode) => {
  const logs = [11, 12, 13].map((seed) => digest(playScript(setup(seed, mode)).events));
  expect([11, 12, 13].map((seed) => digest(playScript(setup(seed, mode)).events))).toEqual(logs);
  expect(new Set(logs).size).toBe(3);
});

/** Flat open ground with a seeded random sequence. */
function field(seed: number, difficulty: Difficulty, computerVehicle: VehicleId, playerVehicle: VehicleId = 'quarryback'): Sim {
  const sim = createMatch(
    { playerVehicle, computerVehicle, playerShell: 'shell', seed, map: 'forest', difficulty }, mulberry32(seed),
  );
  const { terrain, player, computer } = sim.state;
  terrain.height.fill(3);
  terrain.kind.fill(Block.Grass);
  terrain.crater.fill(0);
  for (const v of [player, computer]) refreshVehicle(v, terrain);
  return sim;
}

/** The player shoots at the sky, driving as told before it and during the computer's flight; whether it was hit. */
function exchange(sim: Sim, move = 0, dodge = 0): { hit: boolean; part: string | null; events: SimEvent[] } {
  const { state } = sim;
  const drivePlayer = (z: number, blocks: number, on: () => boolean) => {
    const from = state.player.z;
    const events: SimEvent[] = [];
    while (on() && Math.abs(state.player.z - from) < blocks) events.push(...sim.step(1 / 60, { x: 0, z }));
    return events;
  };
  drivePlayer(Math.sign(move), Math.abs(move), () => state.phase === 'move');
  sim.endMove();
  sim.setAim(-Math.PI / 2, 1.3);
  sim.fire();
  const events = runUntil(sim, () => state.turn === 'computer' && state.phase === 'flight');
  events.push(...drivePlayer(Math.sign(dodge), Math.abs(dodge), () => state.projectiles.length > 0));
  events.push(...runUntil(sim, () => state.turn === 'player'));
  const [direct] = ofType(events, 'damage').filter((e) => e.side === 'player' && e.cause === 'direct');
  state.player.hp = state.player.maxHp;
  state.player.energy = 100;
  return { hit: !!direct, part: direct?.part ?? null, events };
}

describe('aim on open ground', () => {
  const SHOTS = 100;
  const guns: VehicleId[] = ['howitzer', 'tiger2', 'abrams', 'runner'];

  function rates(mode: Difficulty) {
    let first = 0;
    let within3 = 0;
    let moved = 0;
    let barrels = 0;
    for (let seed = 1; seed <= SHOTS; seed++) {
      const still = field(seed, mode, guns[seed % 4]);
      const shots = [0, 1, 2].map(() => exchange(still));
      if (shots[0].hit) first += 1 / SHOTS;
      if (shots.some((s) => s.hit)) within3 += 1 / SHOTS;
      if (shots[0].part === 'barrel') barrels += 1 / SHOTS;
      const moving = field(seed, mode, guns[seed % 4]);
      exchange(moving);
      if (exchange(moving, seed % 2 ? 6 : -6).hit) moved += 1 / SHOTS;
    }
    return { first, within3, moved, barrels };
  }

  it('hard hits a target that stands still within 3 shots, but often not with the first', () => {
    const { first, within3, moved } = rates('hard');
    expect(within3).toBeGreaterThanOrEqual(0.8);
    expect(first).toBeLessThan(0.8);
  });

  it('hell hits with nearly every shot, also after the target has moved, and goes for the barrel', () => {
    const { first, moved, barrels } = rates('hell');
    expect(first).toBeGreaterThan(0.9);
    expect(moved).toBeGreaterThan(0.9);
    expect(barrels).toBeGreaterThan(0.3);
  }, 120_000);

  it('hell leads a player who always dodges the same way; changing ways stays a defence', () => {
    let same = 0;
    let varied = 0;
    for (let seed = 1; seed <= 30; seed++) {
      for (const vary of [false, true]) {
        const sim = field(seed, 'hell', guns[seed % 4], 'ballista'); // with shields, so no beam
        // The dodge is undone in the own turn that follows it.
        const hits = [5, 5, vary ? -5 : 5].map((way, i) => exchange(sim, i === 0 ? 0 : -5, way).hit);
        if (hits[2]) vary ? (varied += 1 / 30) : (same += 1 / 30);
      }
    }
    expect(same).toBeGreaterThan(0.6);
    expect(varied).toBeLessThan(0.3);
  });
});

describe('what a smart computer knows', () => {
  /** Runs to the computer's shot, `change` being made just before it decides. */
  function shot(mode: Difficulty, seed: number, change: (sim: Sim) => void) {
    const sim = createSim({ playerVehicle: 'abrams', playerShell: 'shell', seed, map: MAP_IDS[seed % 9], difficulty: mode });
    sim.endMove();
    sim.setAim(Math.PI / 2, 0.3);
    sim.fire();
    change(sim);
    runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight');
    const { yaw, pitch, x, z } = sim.state.computer;
    return { sim, seen: { yaw, pitch, x, z, shell: sim.state.computerShell } };
  }

  it.each(SMART)('%s does not use what the player alone knows', (mode) => {
    for (let seed = 1; seed <= 18; seed++) {
      const plain = shot(mode, seed, () => {}).seen;
      const other = shot(mode, seed, ({ state }) => {
        state.player.energy = 3;
        if (state.map !== 'highway') state.shellChangesLeft = 0; // there it asks whether the player can bring down a deck: isWeak()
        state.playerShell = 'beam';
        state.beamCooldown.player = 1;
      }).seen;
      expect(other, `seed ${seed}`).toEqual(plain);
    }
  });

  it.each(SMART)('%s does not use how many shells the player may still change on the highway either, where that brings down no deck', (mode) => {
    let decks = 0;
    for (const seed of [3, 12, 21, 30, 39, 48]) { // of the highway
      /** Both on the road in the north, under open sky and far from the bridges; whether it is asked what the player can bring down. */
      const decided = (left: number) => {
        const { sim, seen } = shot(mode, seed, ({ state }) => {
          expect(state.map).toBe('highway');
          Object.assign(state.player, { x: 12.5, z: 2.5, deck: undefined });
          Object.assign(state.computer, { x: 50.5, z: 2.5, deck: undefined });
          for (let z = 0; z < 5; z++) for (let x = 10; x < 54; x++) state.terrain.height[z * MAP_W + x] = 3; // no traffic
          for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
          state.shellChangesLeft = left;
        });
        expect(sim.state.shellChangesLeft).toBe(left);
        decks += Number(sim.state.computer.deck !== undefined);
        return seen;
      };
      expect(decided(0), `seed ${seed}`).toEqual(decided(5));
    }
    expect(decks).toBe(0);
  });

  it.each(SMART)('%s does not follow a dodge after it has fired', (mode) => {
    for (let seed = 1; seed <= 18; seed++) {
      const paths = [IDLE, { x: 0, z: 1 }].map((input) => {
        const { sim, seen } = shot(mode, seed, () => {});
        const path = [];
        for (let i = 0; i < 30; i++) {
          sim.step(1 / 60, input);
          path.push(sim.state.projectiles.map((p) => ({ ...p.pos })), sim.state.computer.yaw, sim.state.computer.pitch);
        }
        return { seen, path };
      });
      expect(paths[1], `seed ${seed}`).toEqual(paths[0]);
    }
  });
});

describe('driving of a smart computer', () => {
  it.each(SMART)('%s leaves the open for cover after a hit, and can still shoot from there', (mode) => {
    const sim = field(3, mode, 'abrams', 'ballista');
    const { state } = sim;
    for (let z = 26; z < 34; z++) state.terrain.height[z * MAP_W + 47] = 7;
    const brain = new Tactician(mode, state, mulberry32(1));
    brain.watch({ type: 'damage', side: 'computer', amount: 1, cause: 'direct', part: 'body', crit: false, halved: false, hpAfter: 1, by: 'player' });
    const plan = brain.planDrive();
    expect(plan).not.toBeNull();
    const covered = drive(state.computer, state.player, state.terrain, plan!.x, plan!.z, plan!.distance / state.computer.speed);
    expect(covered).toBeCloseTo(plan!.distance, 6);
    // Behind the wall as the player sees it, 37 blocks away from it.
    const { x, z } = state.computer;
    const atWall = 20 + ((z - 20) * (47.5 - 10)) / (x - 10);
    expect(atWall).toBeGreaterThan(26);
    expect(atWall).toBeLessThan(34);
  });

  it('keeps energy for the dodge skill', () => {
    for (const [id, energy, moves] of [
      ['mortar', 15, false], ['howitzer', 15, false], ['abrams', 15, true], ['mortar', 30, true], ['howitzer', 30, true],
    ] as const) {
      const sim = field(3, 'hell', id);
      const { player, computer, terrain } = sim.state;
      computer.energy = energy;
      const { x, z } = computer;
      sim.endMove();
      const { yaw, pitch } = exactAim(player, computer, 'shell', terrain);
      sim.setAim(yaw, pitch);
      sim.fire();
      runUntil(sim, () => sim.state.projectiles.length === 0);
      expect(computer.x !== x || computer.z !== z, `${id} with ${energy}`).toBe(moves);
    }
  });

  it('makes good the pull of a damaged side; the easy computer does not', () => {
    const { state } = rig('abrams', 'quarryback').sim;
    const { computer: v, player, terrain } = state;
    v.wheelsHit = v.wheelsHit.map((_, i) => wheelZone(v.id, i).side === 'left');
    for (const yaw of [0, 2, -1.8]) {
      for (const straight of [true, false]) {
        const [x, z] = [32, 20];
        Object.assign(v, { x, z, energy: 100 });
        const input = straight ? steerFor(v, yaw) : { x: Math.sin(yaw), z: Math.cos(yaw) };
        drive(v, player, terrain, input.x, input.z, 1);
        const off = Math.atan2(v.x - x, v.z - z) - yaw;
        if (straight) expect(off).toBeCloseTo(0, 6);
        else expect(Math.abs(off)).toBeGreaterThan(0.1);
      }
    }
  });
});
