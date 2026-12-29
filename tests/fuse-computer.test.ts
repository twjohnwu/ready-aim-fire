// The computer and its own 1910 shell: it throws none that it has not seen go off away from itself, and is quick about it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MUZZLE_SPEED, PITCH_MAX } from '../src/contract';
import type { MapId, SimEvent, Vec3, VehicleId } from '../src/contract';
import { createSim } from '../src/sim';
import { direction, launchPoint, scale, TICK } from '../src/sim/ballistics';
import { landBomb, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, msLimit, ofType, stepWhile } from './helpers';
import { cellOf, RANGE, range, roof } from './range';
import { SELECTABLE } from './script';

afterEach(() => void vi.restoreAllMocks());

/** One round that nobody times goes before the others, and all of it is done as often as this, whatever the times are: the middle one of its times is that of a decision. */
const WARM_UP = 1;
const SAMPLES = 5;
const TURNS = 4;
const MAPS = ['downtown', 'hongkong', 'shanghai', 'farm', 'airport'] as const satisfies readonly MapId[];
/** Milliseconds of work of this thread alone, so that the tests which run beside it do not count. */
const worked = (): number => {
  const { user, system } = (globalThis as unknown as { process: { threadCpuUsage(): { user: number; system: number } } }).process.threadCpuUsage();
  return (user + system) / 1000;
};
const middle = (times: readonly number[]): number => [...times].sort((a, b) => a - b)[times.length >> 1];

/** Milliseconds that the work of slowness() takes on a machine that does nothing else, and on which a decision has the 20 ms. */
const YARDSTICK = 3.5;
/** How many times as long as that it takes now, with all cores busy with other tests; nothing of the game is in it, so a slow rule stays one. */
function slowness(): number {
  const start = worked();
  const all = Array.from({ length: 30_000 }, (_, i) => ({ at: Math.sin(i * 12.9898), i }));
  all.sort((a, b) => a.at - b.at);
  if (all.length !== 30_000) throw new Error('nothing was sorted');
  return Math.max(1, (worked() - start) / YARDSTICK);
}

/** All that a match asks of it in one of its turns, but for what goes along with a shot. */
const ASKED = ['retreat', 'planDrive', 'chooseShell', 'aim', 'mayFire', 'instead', 'atLaunch'] as const;

/** Times those calls themselves, whatever step they come in; one within another is part of that. It weighs its shells as ever, and then takes the 1910 shell. */
function timed() {
  const made = { ms: 0, calls: new Map<string, number>() };
  let depth = 0;
  for (const name of ASKED) {
    const real = Tactician.prototype[name] as (...args: unknown[]) => unknown;
    vi.spyOn(Tactician.prototype, name).mockImplementation(function (this: Tactician, ...args: unknown[]) {
      if (depth === 0) made.calls.set(name, (made.calls.get(name) ?? 0) + 1);
      const start = worked();
      depth++;
      try {
        const answer = real.apply(this, args);
        return name === 'chooseShell' ? 'bomb1910' : answer;
      } finally {
        if (--depth === 0) made.ms += worked() - start;
      }
    } as never);
  }
  return made;
}

/**
 * A match in which nobody loses anything, the player shoots at nothing and drives about while the computer's shot flies: how long the slowest step of each decision
 * took, as on a machine that does nothing else, and what came of it.
 */
function play(level: 'hard' | 'hell', map: MapId, seed: number, id: VehicleId, made: ReturnType<typeof timed>) {
  const sim = createSim({ seed, map, playerVehicle: SELECTABLE[(3 * seed) % SELECTABLE.length], computerVehicle: id, playerShell: 'lance', difficulty: level });
  const { state } = sim;
  const times = Array<number>(TURNS).fill(0);
  let loaded = '';
  const seen = { bombs: 0, others: 0, passed: 0, hurt: 0 };
  made.calls.clear();
  const before = slowness();
  stepWhile(() => state.turnNumber <= 2 * TURNS && state.phase !== 'over', () => {
    for (const v of [state.player, state.computer]) v.hp = v.maxHp;
    if (state.turn === 'player' && state.phase === 'move') {
      sim.endMove();
      sim.setAim(state.turnNumber * 2.3 + seed, 0.3);
      sim.fire();
    }
    const way = state.turnNumber * 1.7 + seed;
    made.ms = 0;
    const events = sim.step(TICK, state.turn === 'computer' && state.phase === 'flight' ? { x: Math.sin(way), z: Math.cos(way) } : IDLE);
    if (made.ms > 0) times[Math.ceil(state.turnNumber / 2) - 1] = Math.max(times[Math.ceil(state.turnNumber / 2) - 1], made.ms); // the step that begins its turn is of that
    for (const { side, shell } of ofType(events, 'fired')) {
      if (side === 'computer') seen[(loaded = shell) === 'bomb1910' ? 'bombs' : 'others']++;
    }
    seen.passed += ofType(events, 'passed').filter(({ side }) => side === 'computer').length;
    if (state.turn === 'computer' && loaded === 'bomb1910') seen.hurt += ofType(events, 'damage').filter(({ side, cause }) => side === 'computer' && cause === 'blast').length;
  }, 'no end of the match', 60_000);
  const slow = middle([before, slowness(), slowness()]);
  return { times: times.map((ms) => ms / slow), seen, calls: Object.fromEntries(made.calls) as Partial<Record<(typeof ASKED)[number], number>> };
}

/** A Mangonel of the computer on the range among such columns, `[x, z, how many of them, height]`, with the player far off, and what it thinks with these rolls to come. */
function among(at: { x: number; z: number }, columns: readonly (readonly number[])[], seed: number) {
  range([], undefined, [], [], undefined, roof({ points: 9 }));
  const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'mangonel', playerShell: 'molotov', difficulty: 'hell' });
  const { player, computer, terrain } = state;
  Object.assign(player, { x: 50.5, z: 8.5 });
  Object.assign(computer, { ...at, energy: 0 });
  Object.assign(state, { fuel: [], scenery: [] });
  for (const [x, z, n, height] of columns) for (let i = 0; i < n; i++) terrain.height[cellOf(x, z + i)] = height;
  for (const v of [player, computer]) refreshVehicle(v, terrain);
  const world = generateMap(RANGE, mulberry32(1));
  const rng = mulberry32(seed);
  const events: SimEvent[] = [];
  const shots = new Projectiles({ state, world: { ...world, terrain }, rng, emit: (e) => void events.push(e) }, world.buildings, 1);
  const tactician = new Tactician('hell', state, rng, null, [], (aim, isPassed) => shots.rehearse('computer', 'bomb1910', aim, TICK, isPassed));
  return { state, rng, shots, tactician, events };
}

describe('the 1910 shells of a Mangonel of the computer', () => {
  /** Between those of 25 angles all over the spread, each alone on the ground as it is, that go off away from it: past a column, and on a floor that one before has taken away. */
  const CASES = [
    ['past a column', { x: 14.5, z: 26.5 }, [[18, 26, 1, 20], [15, 33, 1, 12]], 2, { yaw: 0.05754673347808421, pitch: 0.36769100600387905 }, false],
    ['where those before have dug', { x: 14.5, z: 26.5 }, [[17, 20, 3, 18], [17, 26, 6, 22], [10, 26, 3, 15]], 5, { yaw: 1.8481494064070285, pitch: 0.287619030601345 }, true],
  ] as const;

  it.each(CASES)('are flown as they would be thrown, for one goes off next to it %s, though no sample of its angles does', (_, at, columns, seed, aim, isDug) => {
    const { state, rng, shots, tactician } = among(at, columns, seed);
    const { player, computer, terrain } = state;
    const from = launchPoint({ ...computer, ...aim }, player, terrain);
    for (const a of [-1, -0.5, 0, 0.5, 1]) {
      for (const b of [-1, -0.5, 0, 0.5, 1]) {
        const vel = scale(direction(aim.yaw + (a * Math.PI) / 60, aim.pitch + (b * Math.PI) / 90), MUZZLE_SPEED);
        const { pos, isDud } = landBomb(from, vel, player, terrain, [], undefined, { own: { ...computer, ...aim } });
        expect(isDud || !blastReaches(terrain, computer, pos, 5), `${a} ${b}`).toBe(true);
      }
    }
    const before = rng.state;
    const now = JSON.stringify(state);
    const near = shots.rehearse('computer', 'bomb1910', aim, TICK)!.impacts.filter(({ land, pos, radius }) => blastReaches(land, computer, pos, radius));
    expect([near.length > 0, near.some(({ pos }) => pos.y < 3)]).toEqual([true, isDug]);
    expect(tactician.mayFire('bomb1910', aim)).toBe(false);
    const other = tactician.instead('bomb1910', aim)!;
    expect([other.shell === 'bomb1910', tactician.mayFire(other.shell, other.aim)]).toEqual([false, true]);
    // The rolls to come are those that they were, and nothing has changed in the match.
    expect([rng.state, JSON.stringify(state) === now]).toEqual([before, true]);
  });

  it('are not thrown where the player may drive into their way and throw them back, and are where it cannot', () => {
    const { state, tactician } = among({ x: 14.5, z: 14.5 }, [], 1);
    const { player, terrain } = state;
    const over = { yaw: Math.PI / 2, pitch: 0.05 };
    Object.assign(player, { x: 20.5, z: 18.5 });
    refreshVehicle(player, terrain);
    const may = (energy: number) => {
      player.energy = energy;
      (tactician as unknown as { blasts: Map<string, boolean> }).blasts.clear();
      return tactician.mayFire('bomb1910', over);
    };
    expect([may(60), may(0)]).toEqual([false, true]);
  });

  it('are given up in less than 20 ms where no angles are safe, under a wide roof with the player beside it, and after the one throw that it flies', () => {
    const { state, shots, tactician } = among({ x: 23, z: 26.5 }, [], 1);
    Object.assign(state.player, { x: 26.5, z: 26.5 });
    refreshVehicle(state.player, state.terrain);
    const up = { yaw: -Math.PI / 2, pitch: PITCH_MAX };
    vi.spyOn(tactician as unknown as { sparingRoof(): unknown }, 'sparingRoof').mockReturnValue(up); // its error has turned it there
    const thrown = vi.spyOn(shots, 'rehearse');
    const single = vi.spyOn(tactician as unknown as { landBomb(): unknown }, 'landBomb');
    let other: ReturnType<Tactician['instead']> = null;
    const pass = () => {
      (tactician as unknown as { blasts: Map<string, boolean> }).blasts.clear();
      for (const spy of [thrown, single]) spy.mockClear();
      const start = worked();
      other = tactician.instead('bomb1910', tactician.aim('bomb1910'));
      return (worked() - start) / slowness();
    };
    for (let i = 0; i < WARM_UP; i++) pass();
    const times = Array.from({ length: SAMPLES }, pass);
    expect(times).toHaveLength(SAMPLES);
    expect(middle(times)).toBeLessThan(msLimit(20));
    // With the player there, and at most once more without it: no other angles, and none one by one.
    expect(thrown.mock.calls.length).toBeLessThanOrEqual(2);
    expect(single).not.toHaveBeenCalled();
    expect(other).not.toBeNull();
    expect(other!.shell).not.toBe('bomb1910');
  });

  it('are asked for again as they are thrown, by the rolls of that moment: others may have been taken since it chose them', () => {
    const [, at, columns, , aim] = CASES[0];
    let changed = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { rng, tactician } = among(at, columns, seed);
      if (!tactician.mayFire('bomb1910', aim)) continue;
      expect(tactician.atLaunch('bomb1910', aim)).toEqual({ shell: 'bomb1910', aim });
      rng(); // as a fireball does that breaks a fuel tank
      const shot = tactician.atLaunch('bomb1910', aim)!;
      expect(shot, `${seed}`).not.toBeNull();
      if (shot.shell !== 'bomb1910') changed++;
      expect(among(at, columns, seed).tactician.mayFire(shot.shell, shot.aim)).toBe(shot.shell !== 'bomb1910' || shot.aim === aim);
    }
    expect(changed).toBeGreaterThan(0);
  });

  it.each(['hard', 'hell'] as const)('are not thrown by %s at what has come into their way while it aimed: it throws something else, and does not pass', (level) => {
    range([]);
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'mangonel', playerShell: 'molotov', difficulty: level });
    const { state } = sim;
    Object.assign(state.player, { x: 50.5, z: 8.5 });
    Object.assign(state.computer, { x: 14.5, z: 14.5, energy: 0 });
    Object.assign(state, { fuel: [], scenery: [] });
    for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
    vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('bomb1910');
    vi.spyOn(Tactician.prototype, 'aim').mockReturnValue({ yaw: Math.PI / 2, pitch: 0.05 });
    sim.endMove();
    sim.setAim(Math.PI, 0.3);
    sim.fire();
    const events: SimEvent[] = [];
    const isAiming = () => state.turn === 'computer' && state.phase === 'aim';
    stepWhile(() => !isAiming(), () => events.push(...sim.step(TICK, IDLE)));
    for (let i = 0; i < 5; i++) events.push(...sim.step(TICK, IDLE));
    expect([isAiming(), state.computerShell]).toEqual([true, 'bomb1910']);
    for (let z = 10; z < 20; z++) state.terrain.height[cellOf(18, z)] = 20;
    stepWhile(() => state.turnNumber < 3 && state.phase !== 'over', () => events.push(...sim.step(TICK, IDLE)));
    const fired = ofType(events, 'fired').filter(({ side }) => side === 'computer');
    expect([fired.length, fired.some(({ shell }) => shell === 'bomb1910'), ofType(events, 'passed')]).toEqual([1, false, []]);
  });

  it('are flown with the fireballs that are in the air, which break what would light them, and that changes nothing in the match', () => {
    const place = (step: number, { x, y, z }: Vec3) => [step, ...[x, y, z].map((n) => Number(n.toFixed(6)))];
    const aim = { yaw: Math.PI / 2, pitch: 1.4 };
    let broken = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { state, rng, shots, events } = among({ x: 10.5, z: 20.5 }, [], seed);
      const { computer } = state;
      for (let x = 14; x < 56; x++) for (let z = 10; z < 32; z++) if ((x + z) % 2 === 0) state.fuel.push(cellOf(x, z));
      state.fuel.sort((a, b) => a - b);
      const dice = mulberry32(100 + seed);
      const still = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 40; i++) {
        const pos = { x: 14 + dice() * 42, y: 10 + dice() * 55, z: 10 + dice() * 22 };
        (shots as unknown as { add(p: object, payload: object): void }).add(
          { owner: 'player', shell: 'molotov', pos, vel: still, proc: false, fuse: 0, rolling: false, fragment: true }, { damage: 0, affected: new Set(), struck: new Set() },
        );
      }
      const [before, now, tanks] = [rng.state, JSON.stringify(state), state.fuel.length];
      const told = shots.rehearse('computer', 'bomb1910', aim, TICK)!.impacts.filter(({ radius }) => radius === 5).map(({ step, pos }) => place(step, pos));
      expect([rng.state, JSON.stringify(state) === now]).toEqual([before, true]);
      Object.assign(computer, aim);
      shots.fire(computer, 'bomb1910');
      const live: number[][] = [];
      for (let step = 0; state.projectiles.some(({ fragment }) => !fragment); step++) {
        const seen = events.length;
        shots.step(TICK);
        for (const { pos, shell } of ofType(events.slice(seen), 'impact')) if (shell === 'bomb1910') live.push(place(step, pos));
      }
      expect(live.length, `${seed}`).toBeGreaterThan(0);
      expect(told, `${seed}`).toEqual(live);
      broken += tanks - state.fuel.length;
    }
    expect(broken).toBeGreaterThan(50);
  });

  it('are not thrown when it cannot be told how they fly', () => {
    const { state } = among({ x: 14.5, z: 14.5 }, [], 1);
    expect(new Tactician('hell', state, mulberry32(1)).mayFire('bomb1910', { yaw: Math.PI / 2, pitch: 0.4 })).toBe(false);
  });
});

describe('a computer that is to throw a 1910 shell in every turn', () => {
  it.each(['hard', 'hell'] as const)('%s decides each of them in less than 20 ms, on five maps and also with a Mangonel, never hurts itself, and never passes', (level) => {
    const made = timed();
    const total = { bombs: 0, others: 0, passed: 0, hurt: 0 };
    const matches = MAPS.flatMap((map, i) => ([SELECTABLE[i % SELECTABLE.length], 'mangonel', 'mangonel'] as const).map((id, n) => ({ map, id, n })));
    const round = () => matches.map(({ map, id, n }) => play(level, map, n + 1, id, made));
    for (let i = 0; i < WARM_UP; i++) round();
    const rounds = Array.from({ length: SAMPLES }, round);
    const decided = matches.flatMap(({ map, id, n }, i) => {
      const { seen, calls } = rounds[0][i];
      for (const key of ['bombs', 'others', 'passed', 'hurt'] as const) total[key] += seen[key];
      // Each of its turns has been timed from its beginning to the shot, in every round.
      for (const { calls: { retreat, planDrive, chooseShell, aim, atLaunch } } of rounds.map((all) => all[i])) {
        expect([retreat, planDrive, chooseShell, aim, atLaunch], `${map} ${n}`).toEqual(Array(5).fill(TURNS));
      }
      expect(calls).toEqual(rounds[1][i].calls);
      return Array.from({ length: TURNS }, (_, turn) => ({ ms: middle(rounds.map((all) => all[i].times[turn])), where: `${map} ${id} ${n} turn ${turn}` }));
    });
    expect(decided).toHaveLength(MAPS.length * 3 * TURNS);
    expect(decided.filter(({ ms }) => !(ms > 0 && ms < msLimit(20)))).toEqual([]);
    expect([total.passed, total.hurt]).toEqual([0, 0]);
    expect(total.bombs + total.others).toBe(decided.length);
    expect(total.bombs).toBeGreaterThan(decided.length / 3);
  }, 240_000);
});
