// The fountain show of Dubai: when it rises, what its water takes and what gets past it, what the computer makes of it, and what a device
// takes for true.
import { describe, expect, it } from 'vitest';
import { type Difficulty, MUZZLE_SPEED, type ShellId, type SimEvent, type VehicleState } from '../src/contract';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { direction, launchPoint, scale, solvePitch, traceShot, traceTicks } from '../src/sim/ballistics';
import { runningIn } from '../src/sim/barrage';
import { FOUNTAIN_HEIGHT, isInFountain } from '../src/sim/fountain';
import { FOUNTAIN, LAKE } from '../src/sim/maps/dubai';
import { mulberry32 } from '../src/sim/rng';
import { isOn } from '../src/sim/spells';
import { Tactician } from '../src/sim/tactics';
import { generateMap, MAP_IDS } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { randomSetup } from './duelists';
import { honest, isTaken, playTwo } from './events';
import { ofType } from './helpers';
import { nextTurn, playUntil } from './range';
import { playScript, SELECTABLE } from './script';

const world = generateMap('dubai', mulberry32(1));
const STILL = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
const shows = (events: SimEvent[]) => ofType(events, 'spell').filter(({ kind }) => kind === 'fountain');
const put = (v: VehicleState, x: number, z: number, { state }: Pick<Duel, 'state'>) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, state.terrain);
};
/** Two who face each other over the middle of the lake, on its walks; with the water up in the turn of 'player', or not. */
function over(shell: ShellId, isUp: boolean, vehicle: 'abrams' | 'trebuchet' | 'mangonel' = 'abrams'): Duel {
  const duel = createDuel({
    seed: 1, map: 'dubai', playerVehicle: vehicle, computerVehicle: 'abrams', playerShell: shell, pvp: { computerShell: 'lance' },
  });
  put(duel.state.player, 22.5, 20.5, duel);
  put(duel.state.computer, 41.5, 20.5, duel);
  if (isUp) {
    duel.state.fountain = { begins: 1, hidden: false };
    duel.state.terrain.fountain = FOUNTAIN;
  }
  duel.endMove('player');
  return duel;
}
/** Fires over the lake, flat or on the high arc, and tells what comes of it. */
function shoot(duel: Duel, isHigh: boolean): SimEvent[] {
  const { player, computer } = duel.state;
  const goal = { x: computer.x, y: computer.y + 0.6, z: computer.z };
  duel.setAim('player', Math.atan2(goal.x - player.x, goal.z - player.z), solvePitch(player, goal, isHigh));
  expect(duel.fire('player')).toBe(true);
  const events: SimEvent[] = [];
  for (let i = 0; i < 1200 && duel.state.turnNumber === 1 && duel.state.phase !== 'over'; i++) events.push(...duel.step(1 / 60, STILL));
  return events;
}
const done = (events: SimEvent[]) => events.filter(({ type }) => ['impact', 'damage', 'terrainChanged', 'groundLit', 'swordLanded', 'shock'].includes(type));

describe('the fountain show of Dubai', () => {
  it('rises every 2 to 3 rounds for one, and never in the first two', () => {
    expect(world.fountain!.rounds).toEqual([2, 3]);
    const gaps = new Set<number>();
    for (let seed = 1; seed <= 6; seed++) {
      const duel = createDuel({ seed, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
      const { state } = duel;
      let [told, begun] = [0, 0];
      for (let n = 0; n < 30; n++) {
        for (const e of shows(nextTurn(duel))) {
          if (e.stage === 'announced') told = state.turnNumber;
          else if (e.stage === 'over') expect(state.turnNumber - begun).toBe(2);
          else {
            expect([state.turnNumber - told, state.turnNumber > 4]).toEqual([2, true]);
            if (begun) gaps.add(state.turnNumber - begun);
            begun = state.turnNumber;
          }
        }
        expect(state.terrain.fountain).toEqual(isOn(state.fountain, state) ? FOUNTAIN : undefined);
      }
    }
    expect([...gaps].sort()).toEqual([4, 6]);
  });

  it('is told of a round ahead on easy, on hard and between two players, and not on hell', () => {
    const how = (difficulty: Difficulty, pvp = false) => runningIn([world.fountain!], { difficulty, pvp }).map(({ hidden }) => hidden);
    expect([how('easy'), how('hard'), how('hell'), how('hell', true)]).toEqual([[false], [false], [true], [false]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const all = [1, 2].flatMap((seed) => shows(playScript({ seed, map: 'dubai', playerVehicle: 'tiger2', computerVehicle: 'tiger2', difficulty }).events));
      expect(all.some(({ stage }) => stage === 'begun'), difficulty).toBe(true);
      expect(all.some(({ stage }) => stage === 'announced'), difficulty).toBe(difficulty !== 'hell');
    }
  });

  it('is on no other map', () => {
    for (const map of MAP_IDS.filter((id) => id !== 'dubai')) expect(generateMap(map, mulberry32(1)).fountain, map).toBeUndefined();
  });

  it('is a wall across the lake from bank to bank, 10 blocks high over the water, where nobody can stand', () => {
    expect([FOUNTAIN.z0, FOUNTAIN.z1]).toEqual([LAKE[2], LAKE[3]]);
    expect(FOUNTAIN.x0).toBeGreaterThan(LAKE[0] + 2);
    expect(FOUNTAIN.x1).toBeLessThan(LAKE[1] - 2);
    const water = world.terrain.height[FOUNTAIN.z0 * 64 + FOUNTAIN.x0];
    expect([FOUNTAIN_HEIGHT, FOUNTAIN.top - water]).toEqual([10, 10]);
    const terrain = { ...world.terrain, fountain: FOUNTAIN };
    const inside = (x: number, y: number, z: number) => isInFountain(terrain, { x, y, z });
    expect([inside(31, 5, 20), inside(32.99, 11.99, 13), inside(32, 2, 26.99)]).toEqual([true, true, true]);
    expect([inside(30.99, 5, 20), inside(33, 5, 20), inside(32, 12, 20), inside(32, 5, 12.99), inside(32, 5, 27)]).toEqual([false, false, false, false, false]);
    expect(isInFountain(world.terrain, { x: 32, y: 5, z: 20 })).toBe(false);
  });

  it.each(['shell', 'lance', 'boulder', 'rooster', 'sword', 'molotov', 'mjolnir', 'bomb1910'] as const)('takes a flat %s, which does nothing at all then', (shell) => {
    expect(done(shoot(over(shell, false), false)).length).toBeGreaterThan(0);
    const events = shoot(over(shell, true), false);
    const lost = ofType(events, 'shotLost');
    expect(lost.length).toBeGreaterThan(0);
    for (const { pos, shell: its } of lost) expect([its, isInFountain({ ...world.terrain, fountain: FOUNTAIN }, pos)]).toEqual([shell, true]);
    expect(done(events)).toEqual([]);
  });

  it('takes the shells of a Mangonel one by one', () => {
    const events = shoot(over('shell', true, 'mangonel'), false);
    expect(ofType(events, 'shotLost').length).toBeGreaterThan(1);
    expect(done(events)).toEqual([]);
  });

  it('lets a high arc go over it, which comes down as without it', () => {
    const [calm, up] = [over('shell', false), over('shell', true)].map((duel) => shoot(duel, true));
    expect(ofType(up, 'shotLost')).toEqual([]);
    expect(ofType(up, 'impact')).toEqual(ofType(calm, 'impact'));
    expect(ofType(up, 'impact').length).toBeGreaterThan(0);
  });

  it('lets the beam pass', () => {
    const [calm, up] = [over('beam', false), over('beam', true)].map((duel) => shoot(duel, false));
    expect(ofType(up, 'beam').map(({ result }) => result)).toEqual(['vehicle']);
    expect([ofType(up, 'beam'), ofType(up, 'damage')]).toEqual([ofType(calm, 'beam'), ofType(calm, 'damage')]);
  });

  it('takes nothing that goes beside the lake, nor once it is down again', () => {
    const duel = over('shell', true);
    put(duel.state.player, 22.5, 10.5, duel);
    put(duel.state.computer, 41.5, 10.5, duel);
    expect(ofType(shoot(duel, false), 'shotLost')).toEqual([]);
    const later = over('shell', true);
    later.state.fountain = { begins: -1, hidden: false };
    shoot(later, true);
    playUntil(later, ({ state }) => state.turnNumber === 3);
    expect(later.state.terrain.fountain).toBeUndefined();
  });

  it('ends the aim line where the shot would be lost, for every way in which that is reckoned, and not before it has risen', () => {
    for (const shell of ['shell', 'bomb1910', 'sword'] as const) {
      const ends = (isUp: boolean) => {
        const duel = over(shell, isUp, 'trebuchet');
        const { player, computer } = duel.state;
        duel.setAim('player', Math.PI / 2, solvePitch(player, { x: computer.x, y: computer.y + 0.6, z: computer.z }, false));
        return duel.preview('player').landing!.x;
      };
      expect(ends(true), shell).toBeGreaterThanOrEqual(FOUNTAIN.x0);
      expect(ends(true), shell).toBeLessThan(FOUNTAIN.x0 + 0.3);
      expect(ends(false), shell).toBeGreaterThan(FOUNTAIN.x1 + 2);
    }
    const duel = over('shell', false, 'trebuchet');
    duel.setAim('player', Math.PI / 2, 0.15);
    const before = duel.preview('player');
    duel.state.fountain = { begins: 3, hidden: true };
    expect(duel.preview('player')).toEqual(before);
  });

  it('ends a shot alike by both ways of tracing one, on many arcs', () => {
    const { player, computer, obstacles } = over('shell', true).state;
    const terrain = { ...world.terrain, fountain: FOUNTAIN };
    let lost = 0;
    for (let pitch = 0; pitch < 1.4; pitch += 0.05) {
      const aim = { ...player, yaw: Math.PI / 2, pitch };
      const [from, vel] = [launchPoint(aim, computer, terrain, []), scale(direction(aim.yaw, pitch), MUZZLE_SPEED)];
      const [a, b] = [traceShot(from, vel, terrain, computer), traceTicks(from, vel, computer, 60, { terrain, obstacles }, false)];
      const [wet, drenched] = [a, b].map(({ pos }) => isInFountain(terrain, pos));
      expect(wet, `${pitch}`).toBe(drenched);
      if (wet) {
        expect([a.hit, b.hit]).toEqual(['fountain', 'fountain']);
        lost++;
      }
    }
    expect(lost).toBeGreaterThan(2);
  });
});

describe('the computer and the fountain', () => {
  const facing = (difficulty: 'hard' | 'hell', isUp: boolean, vehicle: 'abrams' | 'howitzer' = 'abrams') => {
    const sim = createSim({ seed: 3, map: 'dubai', playerVehicle: 'abrams', computerVehicle: vehicle, playerShell: 'lance', difficulty });
    const { state } = sim;
    // So far apart that a high arc reaches: nearer than 28 blocks none comes down on the other one.
    put(state.player, 10.5, 20.5, sim);
    put(state.computer, 53.5, 20.5, sim);
    Object.assign(state, { turn: 'computer', phase: 'move' });
    if (isUp) state.terrain.fountain = FOUNTAIN;
    return { state, brain: new Tactician(difficulty, state, mulberry32(3), world.ground, world.tracks) };
  };

  it.each(['hard', 'hell'] as const)('%s throws over it or fires the beam through it, and never opens a way through it with a 1910 shell', (difficulty) => {
    for (const isCooling of [false, true]) {
      const { state, brain } = facing(difficulty, true);
      if (isCooling) state.beamCooldown.computer = 1;
      const shell = brain.chooseShell();
      const aim = brain.aim(shell);
      expect(shell).not.toBe('bomb1910');
      if (shell !== 'beam') expect(aim.pitch, shell).toBeGreaterThan(0.6);
      expect(brain.mayFire(shell, aim)).toBe(true);
    }
  });

  it('that no arc is left to passes, and does not think of the 1910 shell', () => {
    const { state, brain } = facing('hard', true);
    state.terrain.fountain = { ...FOUNTAIN, top: 200 };
    state.beamCooldown.computer = 1;
    const shell = brain.chooseShell();
    expect(shell).not.toBe('bomb1910');
    expect(brain.mayFire(shell, brain.aim(shell))).toBe(false);
  });

  it('learns nothing from a shot that the water has taken', () => {
    const { brain } = facing('hard', true);
    brain.aim('shell');
    const meant = () => (brain as unknown as { meant: unknown }).meant;
    expect(meant()).not.toBeNull();
    brain.watch({ type: 'shotLost', pos: { x: 32, y: 5, z: 20 }, shell: 'shell', fragment: false, fountain: true });
    expect(meant()).toBeNull();
  });

  it('aims the next shot as if it had not fired the one that the water took, fireballs apart', () => {
    const { state, brain } = facing('hard', false);
    const untold = facing('hard', false).brain; // the same rolls, but it is not told what becomes of its shot
    const first = brain.aim('shell');
    expect(untold.aim('shell')).toEqual(first);
    const duel = over('shell', true);
    for (const side of ['player', 'computer'] as const) Object.assign(duel.state[side], structuredClone(state[side]));
    Object.assign(duel.state, { turn: 'computer', phase: 'aim', computerShell: 'shell' });
    duel.setAim('computer', first.yaw, first.pitch);
    expect(duel.fire('computer')).toBe(true);
    const events: SimEvent[] = [];
    while (duel.state.projectiles.length > 0) {
      const now = duel.step(1 / 60, STILL);
      for (const event of now) brain.watch(event);
      brain.track(duel.state.projectiles);
      events.push(...now);
    }
    expect(ofType(events, 'shotLost').map(({ fragment, fountain }) => [fragment, fountain])).toEqual([[false, true]]);
    expect(brain.aim('shell')).toEqual(untold.aim('shell'));
    const meant = () => (brain as unknown as { meant: unknown }).meant;
    brain.watch({ type: 'shotLost', pos: { x: 32, y: 5, z: 20 }, shell: 'molotov', fragment: true, fountain: true });
    expect(meant()).not.toBeNull();
  });

  it.each(['easy', 'hard', 'hell'] as const)('20 matches on %s end with a winner, with shows in them, and nobody passes for ever', (difficulty) => {
    let [came, passed, turns] = [0, 0, 0];
    for (let seed = 1; seed <= 20; seed++) {
      const { sim: { state }, events } = playScript({ playerVehicle: SELECTABLE[(seed + 4) % SELECTABLE.length], map: 'dubai', seed: seed + 100, difficulty });
      expect([state.phase, state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      came += shows(events).filter(({ stage }) => stage === 'begun').length;
      passed += ofType(events, 'passed').filter(({ side }) => side === 'computer').length;
      turns += state.turnNumber;
    }
    expect(came).toBeGreaterThan(10);
    expect(passed).toBeLessThan(turns / 20);
  }, 240_000);
});

describe('two devices at the fountain', () => {
  it('have the same match at every tick, for 8 seeds', () => {
    let [came, lost] = [0, 0];
    for (let seed = 1; seed <= 8; seed++) {
      const { matches: [a, b], seats: [one, two] } = playTwo({ ...randomSetup(seed + 20), map: 'dubai' });
      expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
      expect([...two.ticks]).toEqual([...one.ticks]);
      came += shows(one.events).filter(({ stage }) => stage === 'begun').length;
      lost += ofType(one.events, 'shotLost').length;
    }
    expect([came > 4, lost > 0]).toEqual([true, true]);
  }, 120_000);

  it.each(['before it rises', 'while it stands'])('are alike again after a repair %s, the wall in the terrain too', (when) => {
    const isLate = when === 'while it stands';
    let [done, taken] = [false, false];
    const { matches: [host, guest] } = playTwo({ ...randomSetup(5), map: 'dubai' }, ([, other]) => {
      const { state } = other.rules;
      if (other.repairs === 1 && !taken && state.fountain) taken = (state.terrain.fountain !== undefined) === isOn(state.fountain, state);
      if (done || !state.fountain || isOn(state.fountain, state) !== isLate) return;
      done = true;
      state.fountain = null; // it has lost sight of it
      delete state.terrain.fountain;
    });
    expect([host.repairs, guest.repairs, taken]).toEqual([0, 1, true]);
    expect(guest.rules.hash()).toBe(host.rules.hash());
  }, 60_000);

  it('stand it up, or take it down, with a copy that is taken over', () => {
    const [calm, up] = [over('shell', false), over('shell', true)];
    const [without, withIt] = [calm, up].map((duel) => structuredClone(duel.save()));
    calm.load(withIt);
    up.load(without);
    expect([calm.state.terrain.fountain, up.state.terrain.fountain]).toEqual([FOUNTAIN, undefined]);
  });

  it('take none for no show only when the last one that can have been drawn is over', () => {
    let tried = 0;
    honest('dubai', 6, 9, ({ copy, setup, world: its, known }) => {
      if (tried > 30 || copy.state.turnNumber !== 9) return;
      tried++;
      const without = (first: number) => {
        const [then, t] = [structuredClone(known[0]), structuredClone(copy)];
        [then.nextFountain, t.nextFountain, t.state.fountain] = [first, 11, null];
        return isTaken(t, { setup, world: its }, then);
      };
      expect([without(5), without(3)], `${setup.seed}`).toEqual([true, false]); // after 3 there was 7, whose wall stands in 9 and 10
    });
    expect(tried).toBeGreaterThan(5);
  }, 60_000);

  it('take every honest copy, whatever is known, and no other show', () => {
    let forged = 0;
    const FORGERIES: Record<string, { change: (s: Snapshot) => void; always?: true; without?: true }> = {
      'at another time': { change: ({ state: { fountain } }) => void (fountain!.begins += 2) },
      'as the turn of the computer begins': { change: ({ state: { fountain } }) => void (fountain!.begins -= 1), always: true },
      'that is a secret': { change: ({ state: { fountain } }) => void (fountain!.hidden = true), always: true },
      'that nobody has seen': { change: ({ state }) => void (state.fountain = null) },
      'with a wall of its own': { change: ({ state: { fountain } }) => void Object.assign(fountain!, { top: 90 }), always: true },
      'of no record': { change: ({ state }) => void delete state.fountain, always: true },
      'with another one after it': { change: (s) => void (s.nextFountain! += 2) },
      'with one drawn too late': { change: (s) => void (s.nextFountain! += 8), always: true },
      'with none after it': { change: (s) => void delete s.nextFountain, always: true },
      'where none is': { change: ({ state }) => void (state.fountain = { begins: state.turnNumber + (state.turnNumber % 2 ? 2 : 1), hidden: false }), without: true },
      'in the terrain itself': { change: (s) => void Object.assign(s.terrain, { fountain: FOUNTAIN }), always: true },
    };
    const copies = honest('dubai', 10, 16, ({ copy, setup, world: its, known, dice }) => {
      const then = known.find(({ state }) => state.turnNumber === copy.state.turnNumber) ?? copy;
      for (const [name, { change, always, without }] of Object.entries(FORGERIES)) {
        if ((copy.state.fountain === null) !== (without === true) || dice() < 0.7) continue;
        const t = structuredClone(copy);
        change(t);
        for (const of of always ? [then, undefined] : [then]) {
          if (isTaken(t, { setup, world: its }, of)) throw new Error(`taken: ${name}, seed ${setup.seed}, turn ${copy.state.turnNumber}`);
          forged++;
        }
      }
    });
    expect([copies > 500, forged > 200]).toEqual([true, true]);
  }, 180_000);
});
