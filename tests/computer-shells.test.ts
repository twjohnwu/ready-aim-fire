import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED, PITCH_MIN } from '../src/contract';
import type { MatchState, Obstacle, ShellId, Sim, SimEvent, Vec3, VehicleId, VehicleState } from '../src/contract';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createDuel } from '../src/sim';
import { comesNear, direction, flightAt, landingOf, launchPoint, MAX_TIME, scale, solvePitch, traceShot, traceSword, traceTicks } from '../src/sim/ballistics';
import { drawShell, exactAim, reaches } from '../src/sim/computer';
import { SHOCK_RADIUS, shockRadius } from '../src/sim/damage';
import { distanceToHull, hitPart } from '../src/sim/hit';
import type { PartHit } from '../src/sim/hit';
import { HOVER } from '../src/sim/hover';
import { MAPS } from '../src/sim/maps';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { createMatch } from '../src/sim/match';
import { hitBefore, trample } from '../src/sim/obstacles';
import { armsOf, Projectiles } from '../src/sim/projectile';
import type { Forecast } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { Tactician } from '../src/sim/tactics';
import type { Drive } from '../src/sim/tactics';
import { generateMap, MAP_IDS } from '../src/sim/terrain';
import { createVehicle, drive, refreshVehicle } from '../src/sim/vehicle';
import { bestOf, flyFirst, IDLE, msLimit, NEVER, ofType, rig, runUntil, worked } from './helpers';
import { oldForest } from './oldfield';
import { SELECTABLE } from './script';

beforeEach(() => void oldForest()); // rig() stood on the first Forest, which had no animals to stop a shot
afterEach(() => vi.restoreAllMocks());

const SMART = ['hard', 'hell'] as const;
const EAST = Math.PI / 2; // from the player towards the computer
const cellOf = (x: number, z: number) => Math.floor(z) * MAP_W + Math.floor(x);
/** The map's ground under the flat field that the tests here make. */
const FLAT = new Uint8Array(MAP_W * MAP_D).fill(OPEN_GROUND);

/** Stands swords on these cells, in the order of the cells as the rules keep them. */
function plant(sim: Sim, ...cells: number[]): void {
  const added: Obstacle[] = [...new Set(cells)].map((cell) => ({ kind: 'sword', cell }));
  sim.state.obstacles = [...sim.state.obstacles, ...added].sort((a, b) => a.cell - b.cell);
}

/** A sword on every cell of this x near the line between the two, on ground so high: a flat shot meets one. */
function fence(sim: Sim, x: number, ground = 3): void {
  const cells = [17, 18, 19, 20, 21, 22].map((z) => cellOf(x, z));
  for (const cell of cells) sim.state.terrain.height[cell] = ground;
  plant(sim, ...cells);
}

/** On flat open ground, the computer so many blocks from the player. */
function face(mode: 'easy' | (typeof SMART)[number], blocks: number, player: VehicleId = 'ballista', computer: VehicleId = 'abrams', shell: ShellId = 'shell') {
  const r = rig(player, computer, shell, { difficulty: mode });
  Object.assign(r.sim.state.player, { x: 10.5, z: 20.5 });
  Object.assign(r.sim.state.computer, { x: 10.5 + blocks, z: 20.5 });
  return r;
}

const brainOf = (mode: (typeof SMART)[number], sim: Sim) => new Tactician(mode, sim.state, () => 0.5);

describe('the computer picks the hammer and the flying sword', () => {
  it('on easy, by its draw', () => {
    const drawn = new Set(Array.from({ length: 200 }, (_, seed) => drawShell(mulberry32(seed))));
    expect([...drawn]).toEqual(expect.arrayContaining(['mjolnir', 'sword']));
  });

  it.each(SMART)('on %s, by what they are worth in the last turns of a match', (mode) => {
    const picked = new Set<ShellId>();
    for (let seed = 1; seed <= 400; seed++) {
      const roll = mulberry32(seed);
      const sim = createMatch({
        playerVehicle: SELECTABLE[seed % 9], playerShell: 'shell', seed, map: MAP_IDS[Math.floor(seed / 9) % MAP_IDS.length], difficulty: mode,
      }, roll);
      sim.state.player.hp = Math.ceil(roll() * 1000);
      sim.state.beamCooldown.computer = Math.floor(roll() * 2);
      sim.state.player.paralysis = roll() < 0.3 ? 'immune' : null;
      picked.add(brainOf(mode, sim).chooseShell());
    }
    expect([...picked]).toEqual(expect.arrayContaining(['mjolnir', 'sword']));
  });
});

describe('the worth of the hammer', () => {
  /** Shields that are ready and a full fire on the player: neither the beam nor a Molotov is worth much. */
  function choice(mode: (typeof SMART)[number], blocks: number, change: (state: Sim['state']) => void = () => {}, player: VehicleId = 'ballista') {
    const { sim } = face(mode, blocks, player);
    Object.assign(sim.state.player, { burnStacks: 3, burnTurnsLeft: 4 });
    sim.state.beamCooldown.computer = 1;
    change(sim.state);
    return brainOf(mode, sim).chooseShell();
  }

  it.each(SMART)('%s throws it from afar, but not at a player who cannot be paralysed', (mode) => {
    expect(choice(mode, 30)).toBe('mjolnir');
    for (const paralysis of ['immune', 'paralysed'] as const) {
      expect(choice(mode, 30, ({ player }) => (player.paralysis = paralysis)), paralysis).not.toBe('mjolnir');
    }
  });

  it('hard throws it so close that it is shocked too only when it is immune', () => {
    expect(choice('hard', 6)).not.toBe('mjolnir');
    expect(choice('hard', 6, ({ computer }) => (computer.paralysis = 'immune'))).toBe('mjolnir');
  });

  it('hell never throws it into a shock that reaches itself, unless that wins the match', () => {
    // Immune, so that the worth alone would speak for it.
    const near = (hp: number, player?: VehicleId) => choice('hell', 6, (state) => {
      state.computer.paralysis = 'immune';
      state.player.hp = hp;
    }, player);
    expect(near(5000)).not.toBe('mjolnir');
    expect(near(1001)).not.toBe('mjolnir');
    expect(near(150)).toBe('mjolnir');
    expect(near(150, 'runner')).not.toBe('mjolnir'); // it goes on as a motorbike
  });

  it('hell counts on no hit to win that the player may dodge or stop, nor on one that something is in the way of', () => {
    const throws = (change: (state: Sim['state']) => void, player: VehicleId = 'ballista') => choice('hell', 6, (state) => {
      state.computer.paralysis = 'immune';
      state.player.hp = 150;
      change(state);
    }, player) === 'mjolnir';
    expect(throws(() => {})).toBe(true);
    for (const id of ['howitzer', 'abrams'] as const) expect(throws(() => {}, id), id).toBe(false);
    expect(throws(({ terrain }) => { // up to the edge of the field
      for (let z = 0; z < MAP_D; z++) for (const x of [13, 14]) terrain.height[cellOf(x, z)] = 60;
    }), 'a wall').toBe(false);
  });

  describe('before a bank so near that it is shocked by what goes off there', () => {
    const STUCK = [{ brokenDown: true }, { paralysis: 'paralysed' }] as const;

    /** The player has little left, and a bank right behind it and to both sides. */
    function before(more: Partial<VehicleState>, computer: VehicleId = 'abrams') {
      const { sim } = face('hell', 3.5, 'tiger2', computer);
      const { state } = sim;
      Object.assign(state.player, { hp: 500, heading: EAST, burnStacks: 3, burnTurnsLeft: 4 }, more);
      state.computer.paralysis = 'immune'; // so that the worth alone would speak for it
      state.beamCooldown.computer = 1;
      for (let z = 0; z < MAP_D; z++) for (let x = 6; x < 13; x++) if (x < 8 || z < 18 || z > 22) state.terrain.height[cellOf(x, z)] = 30;
      return sim;
    }
    /** Where the match would have a hammer go at these angles. */
    const flies = ({ state: { computer, player, terrain } }: Sim, aim: { yaw: number; pitch: number }) => {
      const end = traceTicks(launchPoint({ ...computer, ...aim }, player, terrain), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), player, MAX_TIME, { terrain, obstacles: [] }, false);
      return { strikes: end.hit === 'vehicle', shocks: blastReaches(terrain, computer, landingOf(end), shockRadius(computer.id)) };
    };
    /** All that it may be off by, with a wild gun: some of it has the hammer pass the player. */
    const ERRORS = [-48, -36, -24, -12, 0, 12, 24, 36, 48].flatMap((yaw) => [-30, -20, -10, 0, 10, 20, 30].map((pitch) => ({ yaw: (yaw * Math.PI) / 180, pitch: (pitch * Math.PI) / 180 })));
    /** Angles at which one passes the player, and shocks its own side. */
    const passingOf = (sim: Sim) => ERRORS.map(({ yaw, pitch }) => ({ yaw: yaw - EAST, pitch: pitch + 0.2 })).find((aim) => {
      const { strikes, shocks } = flies(sim, aim);
      return !strikes && shocks;
    })!;

    it.each<VehicleId>(['abrams', 'howitzer'])('of a %s: none is thrown that wins as it is meant, but passes a player who cannot get away as it is aimed', (id) => {
      const seen = { chosen: 0, passing: 0, thrown: 0 };
      for (const more of STUCK) {
        for (const error of ERRORS) {
          const sim = before(more, id);
          const { computer, player } = sim.state;
          const brain = brainOf('hell', sim);
          brain.load({ ...brain.save(), error, lastOffset: { x: player.x - computer.x, z: player.z - computer.z } }, { terrain: sim.state.terrain, ground: sim.state.terrain.height } as Parameters<Tactician['load']>[1], []);
          const chosen = brain.chooseShell();
          seen.chosen += Number(chosen === 'mjolnir');
          const { aim: meant } = (brain as unknown as { intended(s: ShellId): { aim: { yaw: number; pitch: number } } }).intended('mjolnir');
          const off = { yaw: meant.yaw + error.yaw, pitch: Math.max(PITCH_MIN, meant.pitch + error.pitch) };
          const [as, is] = [flies(sim, meant), flies(sim, off)];
          expect([as, meant.pitch < 1]).toEqual([{ strikes: true, shocks: true }, true]);
          const isPassing = !is.strikes && is.shocks;
          seen.passing += Number(isPassing);
          const label = `${JSON.stringify(more)} ${JSON.stringify(error)}`;
          expect(brain.mayFire('mjolnir', off), label).toBe(!isPassing);

          const aim = brain.aim('mjolnir');
          if (!isPassing) expect(aim, label).toEqual(off);
          const shot = brain.atLaunch('mjolnir', aim)!;
          expect(brain.mayFire(shot.shell, shot.aim), label).toBe(true);
          if (shot.shell === 'mjolnir') {
            const { strikes, shocks } = flies(sim, shot.aim);
            expect(strikes || !shocks, label).toBe(true);
            seen.thrown += Number(isPassing);
          }
        }
      }
      expect(Math.min(seen.chosen, seen.passing, seen.thrown), JSON.stringify(seen)).toBeGreaterThan(5);
    });

    it('has another shot for one that the wind or an error leaves passing the player, in a match, and always comes to the end of its turn', () => {
      for (const more of STUCK) {
        const sim = before(more);
        const { state } = sim;
        const passing = passingOf(sim);
        const other = brainOf('hell', sim).atLaunch('mjolnir', passing)!; // as what it stood before has changed since
        expect(other).not.toEqual({ shell: 'mjolnir', aim: passing });
        vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('mjolnir');
        vi.spyOn(Tactician.prototype, 'aim').mockReturnValue(passing);
        vi.spyOn(Tactician.prototype, 'planDrive').mockReturnValue(null);
        state.computer.energy = 0;
        sim.endMove();
        sim.setAim(EAST, 1.2);
        sim.fire();
        const events = runUntil(sim, () => state.phase === 'over' || (state.turn === 'player' && state.phase === 'move'));
        const own = ofType(events, 'fired').filter(({ side }) => side === 'computer');
        expect([own.length, ofType(events, 'passed'), own[0]?.shell === 'mjolnir', state.computer.paralysis === 'paralysed']).toEqual([1, [], false, false]);
        vi.restoreAllMocks();
        oldForest();
      }
    });

    it('a Mangonel keeps to the one in the middle, by which it has chosen', () => {
      const sim = before({ brokenDown: true, hp: 80 }, 'mangonel');
      const brain = brainOf('hell', sim);
      const aim = { yaw: -EAST, pitch: 0.1 };
      expect([flies(sim, aim), brain.mayFire('mjolnir', aim)]).toEqual([{ strikes: true, shocks: true }, true]);
      expect(brain.mayFire('mjolnir', passingOf(sim))).toBe(false);
    });
  });

  it('hell counts on one piece alone of a Mangonel\'s hammer to win', () => {
    const wins = (computer: VehicleId, hp: number) => {
      const { sim } = face('hell', 4, 'ballista', computer);
      return (brainOf('hell', sim) as unknown as { mjolnirWins(o: { hp: number }): boolean }).mjolnirWins({ hp });
    };
    expect(wins('abrams', 1000)).toBe(true);
    expect(wins('mangonel', 1000)).toBe(false);
    expect(wins('mangonel', 167)).toBe(false);
    expect(wins('mangonel', 166)).toBe(true); // the least piece is a sixth
  });

  it('hell\'s own hammers go off out of its reach', () => {
    let thrown = 0;
    for (let blocks = 4; blocks <= 16; blocks += 0.5) {
      const { sim } = face('hell', blocks);
      const { state } = sim;
      Object.assign(state.player, { burnStacks: 3, burnTurnsLeft: 8, energy: 0 });
      state.beamCooldown.computer = 2;
      sim.endMove();
      sim.setAim(-EAST, 1.3);
      sim.fire();
      const events = runUntil(sim, () => state.turnNumber === 3);
      for (const { pos } of ofType(events, 'shock')) {
        thrown += 1;
        expect(distanceToHull(state.computer, pos), `${blocks}`).toBeGreaterThan(SHOCK_RADIUS);
      }
    }
    expect(thrown).toBeGreaterThan(5);
  });
});

describe('trial shots and standing swords', () => {
  it('end where the real shot does', () => {
    const { sim } = face('hard', 30, 'ballista', 'abrams', 'lance');
    const { player, computer, terrain, obstacles: none } = sim.state;
    const aim = exactAim(player, computer, 'lance', terrain);
    fence(sim, 37);
    const { obstacles } = sim.state;
    expect([reaches(player, aim, computer, terrain, none), reaches(player, aim, computer, terrain, obstacles)]).toEqual([true, false]);
    const from = launchPoint({ ...player, ...aim }, computer, terrain);
    const trial = traceShot(from, scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED), terrain, computer, undefined, obstacles);
    sim.endMove();
    sim.setAim(aim.yaw, aim.pitch);
    sim.fire();
    const [impact] = ofType(runUntil(sim, () => sim.state.projectiles.length === 0), 'impact');
    expect(impact.on).toBe('ground');
    expect(Math.hypot(trial.pos.x - impact.pos.x, trial.pos.y - impact.pos.y)).toBeLessThan(0.3);
  });

  it('end exactly where the real one does, for a flying sword and each of those it splits into', () => {
    const met = { vehicle: 0, terrain: 0, fountain: 0, none: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      const roll = mulberry32(seed);
      const { sim } = face('hard', 12 + Math.floor(roll() * 30), 'ballista', 'abrams', 'sword');
      const { player, computer, terrain } = sim.state;
      player.z = computer.z = 20; // along the face between two rows
      plant(sim, ...Array.from({ length: 40 }, () => cellOf(14 + roll() * 40, 17 + roll() * 6)));
      const obstacles = [...sim.state.obstacles]; // as they stand before the shot
      const pitch = roll() < 0.5 ? exactAim(player, computer, 'sword', terrain).pitch : roll() * 1.3;
      const from = launchPoint({ ...player, yaw: EAST, pitch }, computer, terrain, obstacles);
      const middle = traceSword(from, scale(direction(EAST, pitch), MUZZLE_SPEED), terrain, computer, obstacles);
      const kept = seed % 5; // which of them; the others are taken out, for they break swords too
      sim.endMove();
      sim.setAim(EAST, pitch);
      sim.fire();
      let [shot] = sim.state.projectiles;
      let split = false;
      runUntil(sim, () => {
        const { projectiles } = sim.state;
        if (projectiles.length > 1) {
          split = true;
          shot = projectiles.find(({ id }) => id === shot.id + kept) ?? shot; // the middle one may be down already
          projectiles.splice(0, 5, ...projectiles.filter((p) => p === shot));
        }
        return !projectiles.includes(shot);
      });
      expect(middle.split !== undefined, `${seed}`).toBe(split);
      const trial = middle.split && kept > 0
        ? traceShot(middle.split.pos, armsOf('ballista', middle.split, terrain)[kept - 1], terrain, computer, undefined, obstacles)
        : middle;
      expect(trial.pos, `${seed}`).toEqual(shot.pos);
      met[trial.hit] += 1;
    }
    expect(met.vehicle).toBeGreaterThan(10);
    expect(met.terrain).toBeGreaterThan(100);
  });

  it('count the swords of a throw that hit, those that go where another one cleared the way too', () => {
    let changed = 0; // throws of which as many would not hit if each flew by itself
    const throwers = SELECTABLE.filter((id) => id !== 'mangonel');
    for (let seed = 1; seed <= 1200; seed++) {
      const roll = mulberry32(seed);
      const thrower = throwers[seed % throwers.length];
      const { sim } = face('hard', 15 + Math.floor(roll() * 25), thrower, 'howitzer', 'sword');
      const { state } = sim;
      const { player, computer, terrain } = state;
      computer.hp = 1e6;
      // Trees that the swords can fell, and on some fields no sword yet: those of the throw are the first to stand.
      for (let i = 0; i < 8; i++) {
        const cell = cellOf(computer.x - 3 - roll() * 7, 18 + roll() * 5);
        terrain.kind[cell] = Block.Leaf;
        terrain.height[cell] = OPEN_GROUND + 2;
      }
      plant(sim, ...Array.from({ length: seed % 4 && 12 }, () => cellOf(computer.x - 1 - roll() * 7, 18 + roll() * 5)));
      // The one that thinks is on the side that fires.
      const brain = new Tactician('hard', { ...state, player: computer, computer: player }, () => 0.5, FLAT) as unknown as {
        onArc: { aim: { yaw: number; pitch: number } }; tryOut(): { pieces: number[] };
      };
      const { pieces } = brain.tryOut();
      const { yaw, pitch } = brain.onArc.aim;
      const from = launchPoint({ ...player, yaw, pitch }, computer, terrain, state.obstacles);
      const { hit, split } = traceSword(from, scale(direction(yaw, pitch), MUZZLE_SPEED), terrain, computer, state.obstacles);
      const arms = split ? armsOf(thrower, split, terrain) : [];
      const alone = [hit, ...arms.map((arm) => traceShot(split!.pos, arm, terrain, computer, undefined, state.obstacles).hit)];
      sim.endMove();
      sim.setAim(yaw, pitch);
      sim.fire();
      const hits = ofType(runUntil(sim, () => state.projectiles.length === 0), 'impact').filter(({ on }) => on === 'vehicle');
      expect(pieces.length, `${seed}`).toBe(hits.length);
      if (alone.filter((end) => end === 'vehicle').length !== hits.length) changed += 1;
    }
    expect(changed).toBeGreaterThan(5);
  });

  /** On Railway, so far apart that a blade of the throw lands on the rail bed in the way of another. */
  function railway() {
    const roll = () => 0.999999;
    const sim = createMatch({
      playerVehicle: 'ballista', computerVehicle: 'trebuchet', playerShell: 'sword', seed: 21909, map: 'railway', difficulty: 'hard',
    }, roll);
    const { player, computer, terrain } = sim.state;
    computer.x = player.x + 16.5;
    player.brokenDown = false;
    refreshVehicle(player, terrain);
    refreshVehicle(computer, terrain);
    sim.step(0, IDLE);
    plant(sim, cellOf(62, 1)); // out of the way
    return { sim, ground: generateMap('railway', roll).ground };
  }

  it.each([
    ['on open ground with no sword standing', () => ({ sim: face('hard', 24, 'ballista', 'howitzer', 'sword').sim, ground: FLAT })],
    ['on Railway with one standing out of the way', railway],
  ])('count a sword of the throw as stopped by another that has just come down to stand, %s', (_, field) => {
    const { sim, ground } = field();
    const { state } = sim;
    const { player, computer, terrain } = state;
    computer.hp = 1e6;
    const rng = vi.fn(() => 0.5);
    const brain = new Tactician('hard', { ...state, player: computer, computer: player }, rng, ground) as unknown as {
      onArc: { aim: { yaw: number; pitch: number } }; tryOut(): { pieces: number[] };
    };
    const real = () => ({ obstacles: state.obstacles, height: terrain.height, kind: terrain.kind });
    const before = structuredClone(real());
    const { pieces } = brain.tryOut();
    expect(real()).toEqual(before);
    expect(rng).not.toHaveBeenCalled();
    sim.endMove();
    sim.setAim(brain.onArc.aim.yaw, brain.onArc.aim.pitch);
    sim.fire();
    const events = runUntil(sim, () => state.projectiles.length === 0);
    const hits = ofType(events, 'impact').filter(({ on }) => on === 'vehicle');
    expect(ofType(events, 'swordLanded').length).toBeGreaterThan(0);
    expect(pieces.length).toBe(hits.length);
  });

  it.each(['easy', ...SMART] as const)('%s fires over a sword that is in the way of the flat arc', (mode) => {
    const pitch = (fenced: boolean) => {
      const { sim } = face(mode, 30);
      fence(sim, 13, 4);
      if (!fenced) sim.state.obstacles = [];
      sim.state.computer.energy = 0; // it stays where it is
      sim.endMove();
      sim.setAim(-EAST, 1.3);
      sim.fire();
      const { projectiles } = sim.state;
      runUntil(sim, () => sim.state.turn === 'computer' && sim.state.phase === 'flight' && projectiles.length === 1);
      return Math.atan2(projectiles[0].vel.y, Math.hypot(projectiles[0].vel.x, projectiles[0].vel.z));
    };
    expect(pitch(false)).toBeLessThan(0.7);
    expect(pitch(true)).toBeGreaterThan(0.9);
  });

  it('hell stays behind a sword that stops the shot, however close', () => {
    for (let blocks = 30; blocks < 31; blocks += 0.05) {
      for (const fenced of [false, true]) {
        const { sim } = face('hell', blocks, 'ballista', 'abrams', 'lance');
        const { player, computer, terrain } = sim.state;
        computer.yaw = 0; // the barrel out of the way
        const { x, z } = computer;
        const aim = exactAim(player, computer, 'lance', terrain);
        if (fenced) fence(sim, Math.floor(x - 1.85) - 1); // the last cell before its hull
        sim.endMove();
        sim.setAim(aim.yaw, aim.pitch);
        sim.fire();
        const events = runUntil(sim, () => sim.state.projectiles.length === 0);
        expect(ofType(events, 'damage'), `${blocks}`).toEqual([]);
        expect(computer.x === x && computer.z === z, `${blocks}`).toBe(fenced);
      }
    }
  });
});

describe('the forecast by which hell dodges and standing swords', () => {
  /** The forecast of the shots now in the air, whenever it is called: the computer stays where it is. */
  function foresee(): () => Forecast {
    let forecast: (() => Forecast) | null = null;
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation((_, ahead) => {
      forecast = ahead;
      return null;
    });
    return () => forecast!();
  }

  interface Hit { step: number; id: number; part: PartHit }

  /** Every shot that would hit the vehicle, with the step and the part. */
  function hitsTold({ passes }: Forecast, target: VehicleState): Hit[] {
    const hits = new Map<number, Hit>();
    passes.forEach((looks, step) => looks.forEach(({ id, pos, met }) => {
      const part = hitBefore(met, target, pos);
      if (part && !hits.has(id)) hits.set(id, { step, id, part });
    }));
    return [...hits.values()];
  }

  /**
   * Flies the shots to their end, and lists what was told of each tick and what came of it. A forecast is of shots
   * that hit no vehicle, so it holds until one does, or until a crater lowers the target: from there on a new one is
   * asked for. What a Molotov scatters is taken out: it is not foreseen.
   */
  function follow(shots: Projectiles, { projectiles, computer }: MatchState, events: SimEvent[]) {
    const bombs = projectiles[0]?.shell === 'bomb1910'; // they bounce off a vehicle instead of hitting it
    const told: object[] = [];
    const real: object[] = [];
    let hits = 0;
    let unlike = 0; // ticks with a hit and another one after it that was told wrong
    let ahead: { hits: Hit[]; impacts: Forecast['impacts'] } | null = null;
    let made = 0;
    for (let step = 0; projectiles.length > 0; step++) {
      if (!ahead) {
        const seen = shots.forecast(1 / 60);
        ahead = { hits: hitsTold(seen, computer), impacts: seen.impacts };
        made = step;
      }
      const due = ahead.hits.filter((hit) => hit.step === step - made).map(({ id, part }) => ({ step, id, part }));
      const downs = ahead.impacts.filter((impact) => impact.step === step - made).map(({ pos }) => ({ step, pos }));
      const target = { ...computer };
      const flying = [...projectiles];
      events.length = 0;
      shots.step(1 / 60);
      const impacts = ofType(events, 'impact');
      projectiles.splice(0, Infinity, ...projectiles.filter((p) => !p.fragment));
      const struck = impacts.filter(({ on }) => on === 'vehicle')
        .map(({ pos }) => ({ step, id: flying.find((p) => p.pos === pos)!.id, part: hitPart(target, pos) }));
      if (due.length > 0 || struck.length > 0 || computer.y !== target.y) ahead = null;
      if (computer.y !== target.y) continue; // in the middle of this tick
      if (!bombs) {
        // A shot that has hit is told of as flying on, in the rest of this tick too: there it can meet or leave a sword.
        told.push(...due.slice(0, 1));
        real.push(...struck.slice(0, 1));
        if (JSON.stringify(due) !== JSON.stringify(struck)) unlike += 1;
      }
      hits += struck.length;
      if (due.length > 0 || struck.length > 0) continue;
      told.push(...downs);
      real.push(...impacts.map(({ pos }) => ({ step, pos })));
    }
    return { told, real, hits, unlike };
  }

  it.each([
    { x: 29.5, z: 19.5, pitch: 0.024, cells: [[27, 20]], rolls: [0.58, 0.73, 0.14, 0.38, 0.41, 0.77, 0.58, 0.43, 0.59, 0.72, 0.09] },
    { x: 40.75, z: 21, pitch: 0.146, cells: [[36, 22]], rolls: [0.174, 0.374, 0.982, 0.173, 0.949, 0.593, 0.016, 0.486, 0.071] },
    { x: 38.75, z: 19.75, pitch: 0.085, cells: [[35, 18], [37, 20]], rolls: [0.6, 0.79, 0.06, 0.8, 0.06, 0.74, 0.65, 0.35, 0.76, 0.86, 0.6] },
  ])('sees a blade go where an earlier one of the same tick broke the sword, at $x, $z', ({ x, z, pitch, cells, rolls }) => {
    const throwAt = (energy: number) => {
      const { sim, force } = rig('mangonel', 'trebuchet', 'sword', { difficulty: 'hell' });
      const { player, computer, terrain } = sim.state;
      Object.assign(player, { x: 10.5, z: 20.5 });
      Object.assign(computer, { x, z, energy });
      plant(sim, ...cells.map(([cx, cz]) => cellOf(cx, cz)));
      sim.endMove();
      sim.setAim(exactAim(player, computer, 'sword', terrain).yaw, pitch);
      force(...rolls); // how many it throws, and how each of them strays
      sim.fire();
      return sim;
    };
    const told = foresee();
    const still = throwAt(0);
    const [first] = hitsTold(told(), still.state.computer);
    let events: SimEvent[] = [];
    while (ofType(events, 'damage').length === 0) events = still.step(1 / 60, IDLE);
    const order = events.map(({ type }) => type);
    expect(order.indexOf('swordBroken')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('swordBroken')).toBeLessThan(order.indexOf('damage'));
    expect(first?.part.role, 'the part foreseen to be hit').toBe(ofType(events, 'damage')[0].part);

    vi.restoreAllMocks();
    oldForest(); // the line above took the stage away with the spies
    const awake = throwAt(100);
    expect(ofType(runUntil(awake, () => awake.state.projectiles.length === 0), 'damage')).toEqual([]);
    expect(awake.state.computer.energy).toBeLessThan(100);
  });

  it('tells what every shot in the air will hit, and changes nothing', () => {
    const { state } = rig('mangonel', 'trebuchet').sim;
    const { terrain } = state;
    const flat = structuredClone(terrain);
    const others: ShellId[] = ['sword', 'lance', 'boulder', 'rooster', 'shell', 'molotov', 'mjolnir', 'bomb1910'];
    const wrong: string[] = [];
    let [hits, downs, unlike] = [0, 0, 0];
    for (let seed = 1; seed <= 4000; seed++) {
      const roll = mulberry32(seed);
      // Mostly the throw of which one blade can clear the way of another in the same tick.
      const shell = seed % 4 ? 'sword' : others[(seed / 4) % 8];
      const thrower = seed % 4 || seed % 8 ? 'mangonel' : SELECTABLE[(seed / 8) % 9];
      for (const layer of ['height', 'kind', 'crater'] as const) terrain[layer].set(flat[layer]);
      Object.assign(state, { phase: 'flight', projectiles: [], obstacles: [] });
      state.player = createVehicle('player', thrower, terrain);
      state.computer = createVehicle('computer', SELECTABLE[seed % 9], terrain);
      const { player, computer } = state;
      Object.assign(player, { x: 10.5, z: 20.5 });
      Object.assign(computer, { x: 26 + roll() * 15, z: 19 + roll() * 3, energy: 0, hp: 1e6, maxHp: 1e6 });
      const { yaw, pitch } = exactAim(player, computer, shell, terrain);
      Object.assign(player, { yaw: yaw + (roll() - 0.5) * 0.03, pitch: pitch + (roll() - 0.6) * 0.08 });
      const field = { state } as Sim;
      plant(field, ...Array.from({ length: 1 + (seed % 5) * 2 }, () => cellOf(computer.x - 1.2 - roll() * 3, computer.z - 2 + roll() * 4)));

      // Its own rolls for the throw, then none that goes the computer's way.
      const rng = vi.fn(roll);
      const events: SimEvent[] = [];
      const shots = new Projectiles({ state, world: { terrain, ground: FLAT }, rng, emit: (e) => events.push(e) }, [], seed);
      shots.fire(player, shell);
      rng.mockImplementation(() => NEVER);
      for (const p of state.projectiles) p.proc = false;
      const ticks = (seed % 3) * 15; // at once, or on the way
      for (let i = 0; i < ticks; i++) shots.step(1 / 60);
      state.projectiles.splice(0, Infinity, ...state.projectiles.filter((p) => !p.fragment));

      const before = seed % 10 ? null : structuredClone({ state, shots: shots.save() });
      rng.mockClear();
      events.length = 0;
      shots.forecast(1 / 60);
      expect(rng, `${seed}`).not.toHaveBeenCalled();
      expect(events, `${seed}`).toEqual([]);
      if (before) expect({ state, shots: shots.save() }, `${seed}`).toEqual(before);

      const flight = follow(shots, state, events);
      const [told, real] = [flight.told, flight.real].map((list) => JSON.stringify(list));
      if (told !== real) wrong.push(`${seed} ${shell}: ${told}, not ${real}`);
      hits += flight.hits;
      downs += flight.real.filter((entry) => 'pos' in entry).length;
      unlike += flight.unlike;
    }
    expect(wrong).toEqual([]);
    expect(hits).toBeGreaterThan(2000);
    expect(downs).toBeGreaterThan(5000);
    expect(unlike).toBeLessThan(hits / 500);
  }, 180_000);
});

describe('driving among standing swords', () => {
  const lost = ({ wheelsHit }: VehicleState) => wheelsHit.filter(Boolean).length;

  /** Drives a copy of the computer along the plan as the match does; how many wheels that costs it. */
  function follow({ state }: Sim, plan: Drive): number {
    const v = structuredClone(state.computer);
    const stage = { state: { ...state, obstacles: [...state.obstacles] }, emit: () => {} };
    for (let left = plan.distance; left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      trample(stage, v);
      left -= moved;
    }
    return lost(v) - lost(state.computer);
  }

  /** A cell on which one sword alone costs the computer a wheel on this way. */
  function trap(make: () => Sim, plan: Drive): number {
    const { x, z } = make().state.computer;
    for (let dz = -5; dz <= 5; dz++) {
      for (let dx = -5; dx <= 5; dx++) {
        if (Math.hypot(dx, dz) < 2.9) continue; // not under it already
        const sim = make();
        plant(sim, cellOf(x + dx, z + dz));
        if (follow(sim, plan) > 0) return cellOf(x + dx, z + dz);
      }
    }
    throw new Error('no such cell');
  }

  /** In a crater of one cell, on open ground: every way out of it is as good as any other. */
  const inCrater = (mode: (typeof SMART)[number]) => () => {
    const { sim } = face(mode, 30, 'ballista', 'howitzer');
    const { computer, terrain } = sim.state;
    terrain.crater[cellOf(computer.x, computer.z)] = 1;
    refreshVehicle(computer, terrain);
    return sim;
  };

  it.each(SMART)('%s takes another way as short when one costs a wheel', (mode) => {
    const make = inCrater(mode);
    const free = brainOf(mode, make()).planDrive()!;
    const sim = make();
    plant(sim, trap(make, free));
    expect(follow(sim, free)).toBeGreaterThan(0);
    const before = structuredClone(sim.state);
    const plan = brainOf(mode, sim).planDrive()!;
    expect(sim.state).toEqual(before); // it breaks none by looking
    expect(follow(sim, plan)).toBe(0);
    expect(plan.distance).toBeCloseTo(free.distance, 6);
  });

  it.each(SMART)('%s drives through them when every way out does', (mode) => {
    // A lane that leads towards the player, and no other way.
    const make = () => {
      const sim = inCrater(mode)();
      const { terrain, computer } = sim.state;
      for (let i = 0; i < terrain.height.length; i++) {
        if (Math.abs(Math.floor(i / MAP_W) - 20) > 1 || i % MAP_W > computer.x + 1) terrain.height[i] = 9;
      }
      return sim;
    };
    const sim = make();
    let plan = brainOf(mode, sim).planDrive();
    let swords = 0;
    // Another sword on every way that it finds past those before.
    for (; plan && follow(sim, plan) === 0; plan = brainOf(mode, sim).planDrive()) {
      plant(sim, trap(make, plan));
      swords += 1;
    }
    expect(plan).not.toBeNull();
    expect(swords).toBeGreaterThan(0);
  });

  it('hell dodges to the side without a sword', () => {
    const make = () => face('hell', 30, 'ballista', 'howitzer', 'lance').sim;
    const plans: Drive[] = [];
    const { evasion } = Tactician.prototype;
    vi.spyOn(Tactician.prototype, 'evasion').mockImplementation(function (this: Tactician, ...args) {
      const plan = evasion.apply(this, args);
      plans.push({ ...plan! }); // the match counts the distance down
      return plan;
    });
    const dodge = (sim: Sim) => {
      const { player, computer, terrain, projectiles } = sim.state;
      const aim = exactAim(player, computer, 'lance', terrain);
      sim.endMove();
      sim.setAim(aim.yaw, aim.pitch);
      sim.fire();
      const events = runUntil(sim, () => projectiles.length === 0);
      expect(ofType(events, 'damage')).toEqual([]);
      return plans.at(-1)!;
    };
    const free = dodge(make());
    // Against its side already, so that the shortest drive is enough to run into it.
    const cells = [-4, -3, -2, 2, 3, 4].flatMap((dz) => [-3, -2, -1, 0, 1, 2, 3].map((dx) => cellOf(40.5 + dx, 20.5 + dz)));
    const costly = cells.filter((cell) => {
      const sim = make();
      plant(sim, cell);
      return follow(sim, free) > 0;
    });
    expect(costly.length).toBeGreaterThan(0);
    for (const cell of costly) {
      const sim = make();
      plant(sim, cell);
      const plan = dodge(sim);
      expect(plan.distance, `${cell}`).toBe(free.distance);
      expect(lost(sim.state.computer), `${cell}`).toBe(0);
    }
  });

  it('easy does not look: it drives as it would without them', () => {
    const paths = [false, true].map((planted) => {
      const { sim, force } = face('easy', 30, 'ballista', 'howitzer');
      const { computer, projectiles } = sim.state;
      computer.hp = 100; // hurt, so that it may evade
      if (planted) plant(sim, ...[-4, 4].map((dz) => cellOf(computer.x, computer.z + dz)));
      force(0, 0); // it does, and to which side
      sim.endMove();
      sim.setAim(-EAST, 0.7);
      sim.fire();
      const path: number[] = [];
      for (let i = 0; i < 10; i++) {
        sim.step(1 / 60, IDLE);
        path.push(computer.x, computer.z);
      }
      const broken = ofType(runUntil(sim, () => projectiles.length === 0), 'swordBroken').length;
      return { path, broken };
    });
    expect(paths[1].path).toEqual(paths[0].path);
    expect(paths.map(({ broken }) => broken)).toEqual([0, expect.any(Number)]);
    expect(paths[1].broken).toBeGreaterThan(0);
  });

  it.each(SMART)('%s still decides a turn in less than 20 ms on a field with 100 swords', (mode) => {
    const median = () => {
      const times: number[] = [];
      for (let seed = 1; seed <= 40; seed++) {
        const { sim } = face(mode, 30, SELECTABLE[seed % 9], SELECTABLE[(seed * 2) % 9]);
        const roll = mulberry32(seed);
        plant(sim, ...Array.from({ length: 100 }, () => cellOf(roll() * MAP_W, roll() * 40)));
        const brain = brainOf(mode, sim);
        const start = worked();
        brain.planDrive();
        brain.aim(brain.chooseShell());
        times.push(worked() - start);
      }
      return times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
    };
    expect(bestOf(msLimit(20), median)).toBeLessThan(msLimit(20));
  });

  // Hell reckons with the fall in the call that fires, and hard, which foresees nothing, in the step in which the match has it.
  it.each(SMART)('%s decides a turn in which a roof falls in less than 10 ms, the fall and all', (mode) => {
    const { make } = MAPS[TEST_RANGE];
    installTestRange('marked');
    const whole = MAPS[TEST_RANGE].make!;
    MAPS[TEST_RANGE].make = (rng) => {
      const b = whole(rng);
      b.slabs[0].points = 1; // the tunnel
      return b;
    };
    const slowest = () => {
      const times: number[] = [];
      for (let seed = 1; seed <= 80; seed++) {
        const roll = mulberry32(seed * 7);
        const pick = <T>(of: readonly T[]) => of[Math.floor(roll() * of.length)];
        const sim = createMatch({
          seed, map: TEST_RANGE, playerVehicle: pick(SELECTABLE), computerVehicle: pick(SELECTABLE), playerShell: pick(['shell', 'bomb1910', 'boulder'] as const), difficulty: mode,
        }, mulberry32(seed));
        const { state } = sim;
        const { player, computer, terrain } = state;
        Object.assign(computer, { x: 17 + roll() * 10, z: seed % 2 ? 4.8 + roll() * 3.4 : 12 + roll() * 4 }); // under it, or to the south of it
        Object.assign(player, { x: 6 + roll() * 5, z: 4.8 + roll() * 3.4 }); // to the west of it, with its side in sight
        for (const v of [player, computer]) refreshVehicle(v, terrain);
        const goal = { x: 16, y: OPEN_GROUND + 4.5, z: 5 + roll() * 3 };
        sim.endMove();
        sim.setAim(Math.atan2(goal.x - player.x, goal.z - player.z), solvePitch(player, goal, false));
        let most = 0;
        const timed = <T>(act: () => T): T => {
          const start = worked();
          const done = act();
          most = Math.max(most, worked() - start);
          return done;
        };
        timed(() => sim.fire());
        let fell = false;
        for (let i = 0; i < 900 && state.phase !== 'over' && !(state.turn === 'computer' && state.phase === 'flight'); i++) {
          fell = ofType(timed(() => sim.step(1 / 60, IDLE)), 'slabFell').length > 0 || fell;
        }
        if (fell) times.push(most);
      }
      expect(times.length).toBeGreaterThan(15);
      times.sort((a, b) => a - b);
      const at = (share: number) => times[Math.floor(times.length * share)];
      return Math.max(at(0.9), 2 * at(0.5)); // the slowest ones are the machine being busy as often as not; a slow fall slows down all of them
    };
    try {
      expect(bestOf(msLimit(10), slowest)).toBeLessThan(msLimit(10));
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });

  // On the raised road of the test range and under it, in all ways that the two can be there: also one from which the other can be dropped.
  it.each(SMART)('%s decides a turn on a deck, under one and beside it in less than 10 ms, the fall and all', (mode) => {
    const { make } = MAPS[TEST_RANGE];
    installTestRange('marked');
    const whole = MAPS[TEST_RANGE].make!;
    MAPS[TEST_RANGE].make = (rng) => {
      const b = whole(rng);
      b.slabs.find(({ deck }) => deck)!.points = 1;
      return b;
    };
    const slowest = () => {
      const times: number[] = [];
      const seen = { on: 0, under: 0, fell: 0 };
      for (let seed = 1; seed <= 120; seed++) {
        const roll = mulberry32(seed * 7);
        const pick = <T>(of: readonly T[]) => of[Math.floor(roll() * of.length)];
        const sim = createMatch({
          seed, map: TEST_RANGE, playerVehicle: pick(SELECTABLE), computerVehicle: pick(SELECTABLE), playerShell: pick(['shell', 'bomb1910', 'boulder'] as const), difficulty: mode,
        }, mulberry32(seed));
        const { state } = sim;
        const { terrain } = state;
        const deck = terrain.roof!.decks!.of.find((of) => of >= 0)!;
        // On it between the car and the truck, on the road under it, on a ramp, or in the open beside it.
        const spots = [{ x: 5.8, z: 30 + roll() * 2, deck, y: 8 }, { x: 4.5 + roll() * 3, z: 31, y: OPEN_GROUND }, { x: 5.8, z: 25 + roll() * 2, y: 6 }, { x: 14 + roll() * 6, z: 22 + roll() * 9, y: OPEN_GROUND }];
        const [mine, other] = [seed % 4, (seed + 1 + Math.floor(seed / 4) % 3) % 4];
        for (const [v, spot] of [[state.computer, spots[mine]], [state.player, spots[other]]] as const) {
          Object.assign(v, spot);
          refreshVehicle(v, terrain);
        }
        seen.on += Number(state.computer.deck === deck);
        seen.under += Number(mine === 1);
        const goal = { x: 5.5, y: OPEN_GROUND + 5, z: 30.5 };
        sim.endMove();
        sim.setAim(Math.atan2(goal.x - state.player.x, goal.z - state.player.z), solvePitch(state.player, goal, seed % 3 === 0));
        let most = 0;
        const timed = <T>(act: () => T): T => {
          const start = worked();
          const done = act();
          most = Math.max(most, worked() - start);
          return done;
        };
        timed(() => sim.fire());
        for (let i = 0; i < 900 && state.phase !== 'over' && !(state.turn === 'computer' && state.phase === 'flight'); i++) {
          seen.fell += ofType(timed(() => sim.step(1 / 60, IDLE)), 'slabFell').filter(({ deckOf }) => deckOf !== undefined).length;
        }
        times.push(most);
      }
      expect(Object.entries(seen).filter(([, n]) => n < 10), JSON.stringify(seen)).toEqual([]);
      times.sort((a, b) => a - b);
      const at = (share: number) => times[Math.floor(times.length * share)];
      return Math.max(at(0.9), 2 * at(0.5));
    };
    try {
      expect(bestOf(msLimit(10), slowest)).toBeLessThan(msLimit(10));
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });

  // The slowest of six hundred such turns: up between the car and the truck, with the player on the only ramp and a deck that any shot drops.
  it.each(SMART)('%s takes less than 20 ms for each step of the slowest turns on a deck, up to its shot', { retry: 2 }, (mode) => {
    const { make } = MAPS[TEST_RANGE];
    installTestRange('marked');
    const whole = MAPS[TEST_RANGE].make!;
    MAPS[TEST_RANGE].make = (rng) => {
      const b = whole(rng);
      b.slabs.find(({ deck }) => deck)!.points = 1;
      return b;
    };
    const SCENES = [
      [352, 'ballista', 'trebuchet', 'shell', 30.7, 25.42], [400, 'mortar', 'quarryback', 'shell', 31.27, 25.55], [100, 'mangonel', 'howitzer', 'bomb1910', 30.92, 25.02],
    ] as const;
    const WARM = 3;
    const slowestOf = ([seed, playerVehicle, computerVehicle, playerShell, z, ramp]: (typeof SCENES)[number]) => {
      const sim = createMatch({ seed: 5, map: TEST_RANGE, playerVehicle, computerVehicle, playerShell, difficulty: mode }, mulberry32(seed));
      const { state } = sim;
      const { player, computer, terrain } = state;
      Object.assign(computer, { x: 5.8, z, deck: terrain.roof!.decks!.of.find((of) => of >= 0)!, y: 8 });
      Object.assign(player, { x: 5.8, z: ramp, y: 7 });
      for (const v of [player, computer]) refreshVehicle(v, terrain);
      expect([computer.deck !== undefined, player.y]).toEqual([true, 7]);
      let most = 0;
      const timed = <T>(act: () => T): T => {
        const start = worked();
        const done = act();
        most = Math.max(most, worked() - start);
        return done;
      };
      const goal = { x: 5.5, y: OPEN_GROUND + 5, z: 30.5 };
      sim.endMove();
      sim.setAim(Math.atan2(goal.x - player.x, goal.z - player.z), solvePitch(player, goal, false));
      timed(() => sim.fire());
      const told: SimEvent[] = [];
      const isDone = () => state.phase === 'over' || told.some((e) => (e.type === 'fired' || e.type === 'passed') && e.side === 'computer');
      for (let i = 0; i < 1200 && !isDone(); i++) told.push(...timed(() => sim.step(1 / 60, IDLE)));
      expect([seed, isDone(), state.phase === 'over']).toEqual([seed, true, false]);
      return most;
    };
    try {
      for (let i = 0; i < WARM; i++) SCENES.forEach(slowestOf); // at first, code that is still being compiled takes its own time
      // The slowest of a set of runs stays under this when nothing else runs, but not beside the other tests, which slow down every one of them.
      expect(Math.max(...SCENES.map((scene) => bestOf(msLimit(20), () => slowestOf(scene), 20)))).toBeLessThan(msLimit(20));
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });

  it.each(SMART)('%s decides a turn in which a ship comes down in its stages in less than 10 ms, one stage of it or all', (mode) => {
    const { make } = MAPS[TEST_RANGE];
    installTestRange('marked');
    const slowest = () => {
      const times: number[] = [];
      for (let seed = 1; seed <= 80; seed++) {
        const roll = mulberry32(seed * 7);
        const pick = <T>(of: readonly T[]) => of[Math.floor(roll() * of.length)];
        const playerShell = pick(['shell', 'bomb1910', 'bomb1910', 'boulder'] as const);
        const sim = createMatch({
          seed, map: TEST_RANGE, playerVehicle: pick(SELECTABLE), computerVehicle: pick(SELECTABLE), playerShell, difficulty: mode,
        }, mulberry32(seed));
        const { state } = sim;
        const { player, computer, terrain, obstacles } = state;
        Object.assign(computer, seed % 2 ? { x: 15 + roll() * 11, z: 33.8 + roll() * 3 } : { x: 15 + roll() * 11, z: 26 + roll() * 4 }); // under it, or to the north of it
        Object.assign(player, { x: 34 + roll() * 6, z: 33.8 + roll() * 3 });
        for (const v of [player, computer]) refreshVehicle(v, terrain);
        const goal = { x: 17 + roll() * 7, y: 11, z: 34 + roll() * 3 };
        const under = exactAim(player, { ...computer, x: goal.x, z: goal.z }, 'bomb1910', terrain, obstacles);
        sim.endMove();
        if (playerShell === 'bomb1910') sim.setAim(under.yaw, under.pitch);
        else sim.setAim(Math.atan2(goal.x - player.x, goal.z - player.z), solvePitch(player, goal, false));
        let most = 0;
        const timed = <T>(act: () => T): T => {
          const start = worked();
          const done = act();
          most = Math.max(most, worked() - start);
          return done;
        };
        timed(() => sim.fire());
        let fell = false;
        for (let i = 0; i < 900 && state.phase !== 'over' && !(state.turn === 'computer' && state.phase === 'flight'); i++) {
          fell = ofType(timed(() => sim.step(1 / 60, IDLE)), 'dropStage').length > 0 || fell;
        }
        if (fell) times.push(most);
      }
      expect(times.length).toBeGreaterThan(15);
      times.sort((a, b) => a - b);
      const at = (share: number) => times[Math.floor(times.length * share)];
      return Math.max(at(0.9), 2 * at(0.5)); // as for the roof
    };
    try {
      expect(bestOf(msLimit(10), slowest)).toBeLessThan(msLimit(10));
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });

  it('hell decides a turn in which it lets the ship fall on the player with a 1910 that rolls under it in less than 10 ms', () => {
    const { make } = MAPS[TEST_RANGE];
    installTestRange('marked');
    type Inside = { bombAt(...of: unknown[]): { pos: Vec3 } | null; aimAtDrop(direct: number): { shell: ShellId } | null };
    const inside = Tactician.prototype as unknown as Inside;
    const { bombAt, aimAtDrop } = inside;
    let end: { pos: Vec3 } | null = null; // of the last 1910 that was tried: of those for the ship, the one that it has taken
    let rolled = false;
    let bottom = 0; // of the ship as it chose
    vi.spyOn(inside, 'bombAt').mockImplementation(function (this: Inside, ...of) {
      return (end = bombAt.apply(this, of));
    });
    vi.spyOn(inside, 'aimAtDrop').mockImplementation(function (this: Inside, direct) {
      const meant = aimAtDrop.call(this, direct);
      const { roof } = (this as unknown as { state: MatchState }).state.terrain;
      if (meant?.shell === 'bomb1910' && end) [rolled, bottom] = [end.pos.y < roof!.bottom[cellOf(end.pos.x, end.pos.z)], roof!.slabs[0].bottom];
      return meant;
    });
    const slowest = () => {
      const times: number[] = [];
      for (let seed = 1; seed <= 60; seed++) {
        const roll = mulberry32(seed * 11);
        const pick = <T>(of: readonly T[]) => of[Math.floor(roll() * of.length)];
        const sim = createMatch({
          seed, map: TEST_RANGE, playerVehicle: pick(SELECTABLE), computerVehicle: pick(['howitzer', 'abrams', 'trebuchet', 'tiger2'] as const), playerShell: 'lance', difficulty: 'hell',
        }, mulberry32(seed));
        const { state } = sim;
        Object.assign(state.player, { x: 16 + roll() * 10, z: 34 + roll() * 3 }); // under it
        Object.assign(state.computer, { x: 33 + roll() * 10, z: 33.8 + roll() * 3 }); // to the east of it
        for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
        sim.endMove();
        sim.setAim(-EAST, 0.9); // at the ship, off which a lance takes no point
        sim.fire();
        rolled = false;
        let [most, isOnIt] = [0, false];
        for (let i = 0; i < 2400 && !(state.phase === 'over' || (isOnIt && state.turn === 'player')); i++) {
          const start = worked();
          const events = sim.step(1 / 60, IDLE);
          if (state.turn === 'computer') most = Math.max(most, worked() - start);
          isOnIt ||= state.turn === 'computer';
          if (rolled && state.computerShell === 'bomb1910' && ofType(events, 'dropStage').length > 0) {
            expect(ofType(events, 'impact')[0].pos.y, `${seed}`).toBeLessThan(bottom); // it did go off lower than what then still hung
            times.push(most);
            break;
          }
        }
      }
      expect(times.length).toBeGreaterThan(15);
      times.sort((a, b) => a - b);
      const at = (share: number) => times[Math.floor(times.length * share)];
      return Math.max(at(0.9), 2 * at(0.5)); // as for the roof
    };
    try {
      expect(bestOf(msLimit(10), slowest)).toBeLessThan(msLimit(10));
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });
});

describe('a turn of the computer', () => {
  it('leaves out only shots that never come near the target, and most of them', () => {
    const roll = mulberry32(5);
    const field = { height: FLAT.map(() => 1), kind: FLAT, crater: FLAT };
    let [met, near] = [0, 0];
    const ids: VehicleId[] = ['howitzer', 'mortar', 'trebuchet', 'tiger2', 'ballista'];
    for (let i = 0; i < 6000; i++) {
      const [v, target] = [createVehicle('player', ids[i % 5], field), createVehicle('computer', ids[(i * 3 + 1) % 5], field)];
      Object.assign(v, { x: 20 + roll() * 24, z: 10 + roll() * 20, y: 1 + Math.floor(roll() * 12), heading: roll() * 6, yaw: roll() * 6 });
      Object.assign(target, { x: 5 + roll() * 54, z: 5 + roll() * 30, y: 1 + Math.floor(roll() * 12), heading: roll() * 6, yaw: roll() * 6, pitch: roll() });
      const aim = { yaw: Math.atan2(target.x - v.x, target.z - v.z) + (roll() - 0.5) * 0.3, pitch: -0.3 + roll() * 1.6 };
      const from = launchPoint({ ...v, ...aim }, target, field);
      const vel = scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED);
      const isMet = traceShot(from, vel, field, target).hit === 'vehicle';
      if (isMet) expect(comesNear(from, vel, target, 0), `${i}`).toBe(true);
      expect(reaches(v, aim, target, field, []), `${i}`).toBe(isMet);
      met += Number(isMet);
      near += Number(comesNear(from, vel, target, 0));
    }
    expect([met > 100, near < 6000 / 4], `${met} met, ${near} near`).toEqual([true, true]);
  });

  it('finds a part from as far off as the longest one reaches', () => {
    const roll = mulberry32(6);
    const field = { height: FLAT.map(() => 3), kind: FLAT, crater: FLAT };
    let met = 0;
    for (let i = 0; i < 60_000; i++) {
      const v = createVehicle('player', SELECTABLE[i % SELECTABLE.length], field);
      Object.assign(v, { heading: roll() * 6, yaw: roll() * 6, pitch: roll() * 1.5 - 0.2 });
      const p = { x: v.x + roll() * 10 - 5, y: v.y + roll() * 7 - 1, z: v.z + roll() * 10 - 5 };
      const part = hitPart(v, p, 1e-12); // a margin has it look at every part, however far
      expect(hitPart(v, p), `${i}`).toEqual(part);
      met += Number(part !== null);
    }
    expect(met).toBeGreaterThan(400);
  });

  it('drives to the same place as when every place is looked at in full, for fewer shots', () => {
    type Inner = { worth(v: VehicleState, wasHit: boolean, least?: number): number; hasArc(v: VehicleState): boolean };
    const inner = Tactician.prototype as unknown as Inner;
    const { worth } = inner;
    const arcs = vi.spyOn(inner, 'hasArc');
    const counts = [0, 0];
    for (let seed = 1; seed <= 40; seed++) {
      const { sim } = face('hell', 24, SELECTABLE[seed % 9], SELECTABLE[(seed * 2) % 9]);
      const roll = mulberry32(seed);
      for (let n = 0; n < 60; n++) sim.state.terrain.height[cellOf(16 + roll() * 28, roll() * MAP_D)] = 3 + Math.floor(roll() * 6);
      const plans = [0, 1].map((full) => {
        const spy = full ? vi.spyOn(inner, 'worth').mockImplementation(function (this: Inner, v, wasHit) { return worth.call(this, v, wasHit); }) : null;
        arcs.mockClear();
        const plan = brainOf('hell', sim).planDrive();
        counts[full] += arcs.mock.calls.length;
        spy?.mockRestore();
        return plan;
      });
      expect(plans[0], `${seed}`).toEqual(plans[1]);
    }
    expect(counts[0], `${counts}`).toBeLessThan(0.9 * counts[1]);
  });

  it('follows few of more than 300 shots when none can arrive', () => {
    const { sim } = face('hell', 40, 'howitzer', 'howitzer');
    const { player, computer, terrain } = sim.state;
    for (let z = 0; z < MAP_D; z++) for (const x of [14, 15, 46, 47]) terrain.height[cellOf(x, z)] = 70;
    let followed = 0;
    // The gun is copied with its angles for each shot that is followed.
    const gun = Object.defineProperty({ ...computer }, 'hp', { enumerable: true, get: () => (followed++, computer.hp) });
    const aim = exactAim(gun, player, 'shell', terrain);
    expect(reaches(computer, aim, player, terrain, [])).toBe(false);
    expect([followed > 0, followed < 100], `${followed}`).toEqual([true, true]);
  });
});

describe('the aim preview and standing swords', () => {
  /** The Trebuchet's marker and the place where the shot then comes down, `plan` having planted swords. */
  function compare(shell: ShellId, pitch: number, plan: (sim: Sim) => void, yaw = EAST) {
    const { sim } = rig('trebuchet', 'howitzer', shell);
    plan(sim);
    sim.endMove();
    sim.setAim(yaw, pitch);
    const { points, landing } = sim.preview();
    sim.fire();
    const [shot] = sim.state.projectiles; // the marker is of the middle sword
    runUntil(sim, () => !sim.state.projectiles.includes(shot));
    // None when it leaves the field.
    const { x, y, z } = shot.pos;
    const away = y < 0 ? null : Math.hypot(x - landing!.x, y - landing!.y, z - landing!.z);
    return { landing: landing!, points, away };
  }

  const SHELLS: ShellId[] = ['lance', 'boulder', 'rooster', 'shell', 'molotov', 'mjolnir', 'sword', 'bomb1910'];

  it.each(SHELLS)('%s: the marker is where the shot lands, at a sword on its way or right before the muzzle', (shell) => {
    const free = compare(shell, 0, () => {});
    const muzzle = Math.floor(rig('trebuchet', 'howitzer').sim.state.player.x + 2.9);
    for (const x of [muzzle + 1, muzzle + 4]) {
      // On ground so high that they reach up to its gun.
      const { landing, points, away } = compare(shell, 0, (sim) => fence(sim, x, 4));
      expect(away, `${x}`).toBeLessThan(0.3);
      expect(points[points.length - 1], `${x}`).toEqual(landing);
      if (shell === 'bomb1910') expect(landing.x, `${x}`).toBeLessThan(free.landing.x - 2); // it rolls on
      else expect(Math.abs(landing.x - x), `${x}`).toBeLessThan(0.2);
    }
  });

  it('is on top of a sword that the shot comes down on', () => {
    const free = compare('lance', 1.4, () => {});
    const { landing, away } = compare('lance', 1.4, (sim) => plant(sim, cellOf(free.landing.x, free.landing.z)));
    expect(away).toBeLessThan(0.3);
    expect(landing.y).toBeGreaterThan(free.landing.y + 1);
  });

  it('is right on fields full of swords', () => {
    let [stopped, wrong] = [0, 0];
    for (let seed = 1; seed <= 160; seed++) {
      const roll = mulberry32(seed);
      const [yaw, pitch] = [EAST + roll() - 0.5, roll() * 1.2 - 0.1];
      const free = compare(SHELLS[seed % 8], pitch, () => {}, yaw).landing;
      const { landing, away } = compare(SHELLS[seed % 8], pitch, (sim) => (
        plant(sim, ...Array.from({ length: 900 }, () => cellOf(roll() * MAP_W, roll() * 40)))
      ), yaw);
      if (Math.hypot(landing.x - free.x, landing.y - free.y, landing.z - free.z) > 0.5) stopped += 1;
      if (away !== null && away >= 0.35) wrong += 1;
    }
    expect(stopped).toBeGreaterThan(25);
    // Not even at a corner: both look at the whole way between two steps.
    expect(wrong).toBe(0);
  });

  /** Where the marker is, and the place that the shot tells to have come down in. */
  function ends(shell: ShellId, x: number, z: number, yaw: number, pitch: number, plan: (sim: Sim) => void) {
    const { sim } = rig('trebuchet', 'howitzer', shell);
    Object.assign(sim.state.player, { x, z });
    plan(sim);
    sim.endMove();
    sim.setAim(yaw, pitch);
    const { points, landing } = sim.preview();
    sim.fire();
    const { events, place } = flyFirst(sim.state, () => sim.step(1 / 60, IDLE));
    return { landing, last: points.at(-1), shot: place, broken: ofType(events, 'swordBroken').length };
  }

  it('meets a sword whose face the shot flies along', () => {
    const { landing, shot, broken } = ends('mjolnir', 10, 20, EAST, 0.17, (sim) => plant(sim, cellOf(45, 19)));
    expect(broken).toBe(1);
    expect(shot.x).toBeCloseTo(45.65, 1);
    expect(landing).toEqual(shot);
  });

  it('is exactly where the shot stops, also along the faces and corners of the cells', () => {
    const wrong: string[] = [];
    let struck = 0;
    for (let seed = 1; seed <= 1200; seed++) {
      const roll = mulberry32(seed);
      const shell = SHELLS[seed % 7]; // the 1910 shell rolls on: see below
      const [x, z] = [8 + Math.floor(roll() * 30), 8 + Math.floor(roll() * 24)];
      // Along a face, or from corner to corner; every fourth anywhere.
      const yaw = seed % 4 ? (Math.floor(roll() * 8) * Math.PI) / 4 : roll() * 6;
      const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
      const { landing, last, shot, broken } = ends(shell, x, z, yaw, roll() * 1.2 - 0.1, (sim) => {
        const cells = Array.from({ length: 60 }, () => {
          const [way, side] = [4 + roll() * 36, roll() * 3 - 1.5];
          return [x + sin * way + cos * side, z + cos * way - sin * side];
        }).filter(([cx, cz]) => cx >= 0 && cx < MAP_W && cz >= 0 && cz < MAP_D).map(([cx, cz]) => cellOf(cx, cz));
        for (const cell of cells) if (roll() < 0.2) sim.state.terrain.height[cell] += 1;
        plant(sim, ...cells);
      });
      struck += broken;
      if ([landing, last].some((p) => p!.x !== shot.x || p!.y !== shot.y || p!.z !== shot.z)) wrong.push(`${seed} ${shell}`);
    }
    expect(struck).toBeGreaterThan(400);
    expect(wrong).toEqual([]);
  }, 120_000);

  it('goes past a sword that another one of the same throw breaks first', () => {
    const duel = createDuel({
      playerVehicle: 'trebuchet', computerVehicle: 'ballista', playerShell: 'sword', seed: 1, map: 'battlefield', pvp: { computerShell: 'lance' },
    });
    const { state } = duel;
    const none = { player: IDLE, computer: IDLE };
    const shoot = (side: 'player' | 'computer', yaw: number, pitch: number) => {
      duel.endMove(side);
      duel.setAim(side, yaw, pitch);
      const seen = duel.preview(side);
      duel.fire(side);
      const { events, place } = flyFirst(state, () => duel.step(1 / 60, none));
      while (state.phase === 'flight') events.push(...duel.step(1 / 60, none));
      return { landing: seen.landing, end: place, damage: ofType(events, 'damage').map(({ amount }) => amount) };
    };
    shoot('player', EAST, 0.124);
    shoot('computer', 0, 1.3); // to the side
    expect(state.obstacles.length).toBeGreaterThan(0);
    const { landing, end, damage } = shoot('player', EAST - 0.012, 0.188);
    expect(damage).toContain(200);
    expect(end.x).toBeGreaterThan(50);
    expect(landing).toEqual(end);
  });

  it('is where the middle sword stops, whatever the others do to the field before', () => {
    const wrong: string[] = [];
    let [changed, hovering] = [0, 0];
    for (let seed = 1; seed <= 900; seed++) {
      const roll = mulberry32(seed);
      const id = (['trebuchet', ...SELECTABLE.filter((v) => v !== 'mangonel' && v !== 'trebuchet')] as VehicleId[])[seed % 2 ? 0 : (seed / 2) % 8];
      const seeded = mulberry32(seed);
      let draws = 0;
      const sim = createMatch({
        playerVehicle: id, computerVehicle: 'howitzer', playerShell: 'sword', seed, map: MAP_IDS[seed % MAP_IDS.length],
      }, () => (draws++, seeded()));
      const { state } = sim;
      const { player, computer, terrain } = state;
      const [yaw, pitch] = [EAST + (roll() - 0.5) * 0.4, roll() * 1.1];
      const vel = scale(direction(yaw, pitch), MUZZLE_SPEED);
      const aimed = { ...player, yaw, pitch };
      const free = traceSword(launchPoint(aimed, computer, terrain), vel, terrain, computer, []).pos;
      const cells = Array.from({ length: 25 }, () => [free.x + roll() * 10 - 7, free.z + roll() * 6 - 3])
        .filter(([x, z]) => x >= 0 && x < MAP_W && z >= 0 && z < MAP_D).map(([x, z]) => cellOf(x, z));
      plant(sim, cellOf(1, 1), ...cells);
      const from = launchPoint(aimed, computer, terrain, state.obstacles);
      const alone = traceSword(from, vel, terrain, computer, state.obstacles).pos;
      sim.endMove();
      sim.setAim(yaw, pitch);
      const [before, drawn] = [structuredClone(state), draws];
      const { landing, points } = sim.preview();
      expect(draws).toBe(drawn);
      expect(state).toEqual(before);
      sim.fire();
      const [shot] = state.projectiles;
      const { place: told } = flyFirst(state, () => sim.step(1 / 60, IDLE));
      const end = shot.pos;
      if (Math.hypot(end.x - alone.x, end.y - alone.y, end.z - alone.z) > 0.1) changed += 1;
      // The other vehicles see the first half of the way, by its time.
      const half = flightAt(from, vel, (end.x - from.x) / vel.x / 2);
      const last = points.at(-1)!;
      const isOnHelicopter = before.helicopters !== undefined && told.y > HOVER - 1e-6; // nothing else ends one so high: every vehicle sees all of that
      if (isOnHelicopter) hovering += 1;
      const right = id === 'trebuchet' || isOnHelicopter
        ? [id === 'trebuchet' ? landing! : last, last].every((p) => p.x === told.x && p.y === told.y && p.z === told.z)
        : landing === null && Math.hypot(last.x - half.x, last.y - half.y, last.z - half.z) < 1e-6; // the side of a slab is told as far off as that
      if (!right) wrong.push(`${seed} ${id}`);
    }
    expect(changed).toBeGreaterThan(20);
    expect(hovering).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  }, 120_000);

  it('has every tick of a 1910 shell as it will be', () => {
    let struck = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const roll = mulberry32(seed);
      const duel = createDuel({
        playerVehicle: 'trebuchet', computerVehicle: 'howitzer', playerShell: 'bomb1910', seed, map: 'forest', pvp: { computerShell: 'shell' },
      });
      const { player, terrain } = duel.state;
      terrain.height.fill(3);
      duel.state.fuel = [];
      Object.assign(player, { x: 10, y: 3, z: 20 });
      duel.state.obstacles = Array.from({ length: 30 }, (_, i): Obstacle => ({ kind: 'sword', cell: cellOf(16 + i, 19 + Math.floor(roll() * 2)) }))
        .sort((a, b) => a.cell - b.cell);
      duel.endMove('player');
      duel.setAim('player', EAST, roll() * 1.2 - 0.1);
      const { points } = duel.preview('player');
      duel.fire('player');
      const { body } = duel.save().shots.payloads[0].track!; // the one that flies, not a copy
      for (let tick = 1; duel.state.projectiles.length > 0; tick++) {
        struck += ofType(duel.step(1 / 60, { player: IDLE, computer: IDLE }), 'swordBroken').length;
        expect(body.pos, `${seed}, tick ${tick}`).toEqual(points[tick]);
      }
    }
    expect(struck).toBeGreaterThan(60);
  });

  it('halves the way to the sword for the other vehicles', () => {
    const { sim } = face('easy', 30, 'abrams');
    fence(sim, 20);
    sim.endMove();
    sim.setAim(EAST, 0);
    const { points, landing } = sim.preview();
    expect(landing).toBeNull();
    expect(points.at(-1)!.x).toBeGreaterThan(14);
    expect(points.at(-1)!.x).toBeLessThan(18);
  });

  it('goes through swords with the beam', () => {
    const [free, fenced] = [false, true].map((planted) => {
      const { sim } = rig('trebuchet', 'howitzer', 'beam');
      if (planted) fence(sim, Math.floor(sim.state.player.x) + 5);
      sim.endMove();
      sim.setAim(EAST, -0.1);
      return sim.preview();
    });
    expect(fenced).toEqual(free);
  });

  it('breaks no sword and draws no random number', () => {
    for (const shell of [...SHELLS, 'beam'] as ShellId[]) {
      let draws = 0;
      const seeded = mulberry32(5);
      const sim = createMatch(
        { playerVehicle: 'trebuchet', computerVehicle: 'tiger2', playerShell: shell, seed: 5, map: 'forest' },
        () => (draws++, seeded()),
      );
      const { x, z } = sim.state.player;
      plant(sim, cellOf(x + 2, z), cellOf(x + 3, z), cellOf(x + 8, z));
      sim.endMove();
      sim.setAim(EAST, 0);
      const before = structuredClone(sim.state);
      const drawn = draws;
      sim.preview();
      expect(draws).toBe(drawn);
      expect(sim.state).toEqual(before);
    }
  });
});
