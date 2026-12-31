// The sandstorm of Dubai: when it comes, what it hides and from whom, what it does to the computer's aim, and what a device takes for true.
import { describe, expect, it, vi } from 'vitest';
import type { Difficulty, SimEvent } from '../src/contract';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { runningIn } from '../src/sim/barrage';
import { createMatch } from '../src/sim/match';
import { mulberry32, type SeededRng } from '../src/sim/rng';
import { blownAside, isStormy, STORM_PITCH, STORM_YAW, windIn } from '../src/sim/sandstorm';
import { Tactician } from '../src/sim/tactics';
import { generateMap, MAP_IDS } from '../src/sim/terrain';
import { randomSetup } from './duelists';
import { honest, isTaken, playTwo } from './events';
import { ofType } from './helpers';
import { nextTurn } from './range';
import { playScript, SELECTABLE } from './script';

const { storm: STORM } = generateMap('dubai', mulberry32(1));
const duelOn = (seed = 1): Duel => createDuel({
  seed, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' },
});
const spells = (events: SimEvent[]) => ofType(events, 'spell').filter(({ kind }) => kind === 'storm');

describe('the sandstorm of Dubai', () => {
  it('comes every 3 to 5 rounds, lasts one, and never in the first two', () => {
    expect(STORM!.rounds).toEqual([3, 5]);
    const gaps = new Set<number>();
    for (let seed = 1; seed <= 8; seed++) {
      const duel = duelOn(seed);
      let [told, begun] = [0, 0];
      for (let n = 0; n < 36; n++) {
        for (const e of spells(nextTurn(duel))) {
          const { turnNumber } = duel.state;
          if (e.stage === 'announced') {
            expect(e.turns).toBe(2);
            told = turnNumber;
          } else if (e.stage === 'begun') {
            expect([turnNumber - told, turnNumber > 4]).toEqual([2, true]);
            if (begun) gaps.add(turnNumber - begun);
            begun = turnNumber;
          } else expect(turnNumber - begun).toBe(2);
        }
        expect(isStormy(duel.state)).toBe(begun > 0 && duel.state.turnNumber < begun + 2);
      }
    }
    expect([...gaps].sort((a, b) => a - b)).toEqual([6, 8, 10]);
  });

  it('is told of a round ahead on easy, on hard and between two players, and not on hell', () => {
    const how = (difficulty: Difficulty, pvp = false) => runningIn([STORM!], { difficulty, pvp }).map(({ hidden }) => hidden);
    expect([how('easy'), how('hard'), how('hell'), how('hell', true)]).toEqual([[false], [false], [true], [false]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const all = [1, 2, 3].flatMap((seed) => spells(playScript({ seed, map: 'dubai', playerVehicle: 'tiger2', computerVehicle: 'tiger2', difficulty }).events));
      expect(all.some(({ stage }) => stage === 'begun'), difficulty).toBe(true);
      expect(all.some(({ stage }) => stage === 'announced'), difficulty).toBe(difficulty !== 'hell');
    }
  });

  it('comes on no other map', () => {
    for (const map of MAP_IDS.filter((id) => id !== 'dubai')) expect(generateMap(map, mulberry32(1)).storm, map).toBeUndefined();
    const { state } = createSim({ seed: 1, map: 'farm', playerVehicle: 'abrams', playerShell: 'shell' });
    expect('storm' in state).toBe(false);
  });

  it.each(['shell', 'beam', 'sword', 'bomb1910'] as const)('hides the whole aim line of a %s from either side while it lasts, and no longer', (shell) => {
    const duel = createDuel({
      seed: 1, map: 'dubai', playerVehicle: 'trebuchet', computerVehicle: 'trebuchet', playerShell: shell, pvp: { computerShell: shell },
    });
    const { state } = duel;
    const shown = () => (['player', 'computer'] as const).map((side) => {
      const { points, landing } = duel.preview(side);
      return points.length > 0 && landing !== null;
    });
    expect(shown()).toEqual([true, true]);
    state.storm = { begins: 3, hidden: false };
    for (const [turnNumber, isShown] of [[1, true], [2, true], [3, false], [4, false], [5, true]] as const) {
      state.turnNumber = turnNumber;
      expect(shown(), `turn ${turnNumber}`).toEqual([isShown, isShown]);
    }
  });

  it('turns an aim aside by no more than its share, both ways, and on average not at all', () => {
    const rng = mulberry32(5);
    const all = Array.from({ length: 4000 }, () => blownAside({ yaw: 1, pitch: 0.5 }, rng));
    const [yaws, pitches] = [all.map(({ yaw }) => yaw - 1), all.map(({ pitch }) => pitch - 0.5)];
    for (const [of, most] of [[yaws, STORM_YAW], [pitches, STORM_PITCH]] as const) {
      expect(Math.max(...of.map(Math.abs))).toBeLessThanOrEqual(most);
      expect(Math.max(...of)).toBeGreaterThan(most * 0.9);
      expect(Math.min(...of)).toBeLessThan(-most * 0.9);
      expect(Math.abs(of.reduce((sum, n) => sum + n, 0) / of.length)).toBeLessThan(most * 0.03);
    }
  });
});

describe('the computer in the sandstorm', () => {
  /** The angles that it takes on its first turn, with a storm or without one: how far off those of an unhurried shot at just the same place. */
  function aimed(difficulty: Difficulty, seed: number, isStorm: boolean) {
    const sim = createSim({ seed, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
    const { state } = sim;
    let aim: { yaw: number; pitch: number } | null = null;
    if (isStorm) state.storm = { begins: 2, hidden: false };
    for (let i = 0; i < 20_000 && !aim; i++) {
      if (state.turn === 'player' && state.phase === 'move') sim.endMove();
      if (state.turn === 'player' && state.phase === 'aim') {
        sim.setAim(0, 1);
        sim.fire();
      }
      const fired = ofType(sim.step(1 / 60, { x: 0, z: 0 }), 'fired').some(({ side }) => side === 'computer');
      if (fired) aim = { yaw: state.computer.yaw, pitch: state.computer.pitch };
    }
    return aim!;
  }

  it.each(['easy', 'hard', 'hell'] as const)('%s aims less exactly, by no more than the storm turns it aside', (difficulty) => {
    let most = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const [calm, blown] = [aimed(difficulty, seed, false), aimed(difficulty, seed, true)];
      const [yaw, pitch] = [Math.abs(blown.yaw - calm.yaw), Math.abs(blown.pitch - calm.pitch)];
      expect(yaw).toBeLessThanOrEqual(STORM_YAW + 1e-9);
      expect(pitch).toBeLessThanOrEqual(STORM_PITCH + 1e-9);
      most = Math.max(most, yaw);
    }
    expect(most).toBeGreaterThan(STORM_YAW / 4);
  });

  it.each(['easy', 'hard', 'hell'] as const)('%s takes none of the rolls of the match for that, and the wind of a turn is always the same', (difficulty) => {
    const rolled = (isStorm: boolean) => {
      const rng: SeededRng = mulberry32(4);
      const sim = createMatch({ seed: 4, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty }, rng);
      const { state } = sim;
      if (isStorm) state.storm = { begins: 2, hidden: false };
      sim.endMove();
      sim.setAim(0, 1);
      sim.fire();
      for (let i = 0; i < 20_000 && !(state.turn === 'computer' && state.phase === 'aim'); i++) sim.step(1 / 60, { x: 0, z: 0 });
      return rng.state;
    };
    expect(rolled(true)).toBe(rolled(false));
    expect(aimed(difficulty, 4, true)).toEqual(aimed(difficulty, 4, true));
    const winds = [[1, 2], [1, 4], [2, 2]].map(([seed, turn]) => blownAside({ yaw: 0, pitch: 0.5 }, windIn(seed, turn)).yaw);
    expect(new Set(winds).size).toBe(3);
  });

  it.each(['hard', 'hell'] as const)('%s learns nothing from where such a shot came down', (difficulty) => {
    const { state } = createSim({ seed: 1, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
    const world = generateMap('dubai', mulberry32(1));
    const learns = (isStorm: boolean) => {
      state.storm = isStorm ? { begins: state.turnNumber, hidden: false } : null;
      const brain = new Tactician(difficulty, state, mulberry32(3), world.ground, world.tracks);
      brain.aim('shell');
      return (brain as unknown as { meant: unknown }).meant !== null;
    };
    expect([learns(false), learns(true)]).toEqual([true, false]);
  });

  it('keeps the aim that it had when the other one would bring something down on itself', () => {
    const mayFire = vi.spyOn(Tactician.prototype, 'mayFire').mockImplementation(() => mayFire.mock.calls.length % 2 === 1); // the second time it is asked: no
    try {
      expect(aimed('hard', 2, true)).toEqual(aimed('hard', 2, false));
    } finally {
      mayFire.mockRestore();
    }
  });

  it.each(['easy', 'hard', 'hell'] as const)('20 matches on %s end with a winner, with storms in them', (difficulty) => {
    let came = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { sim: { state }, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'dubai', seed, difficulty });
      expect([state.phase, state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      if (state.turnNumber > 1) expect(ofType(events, 'fired').filter(({ side }) => side === 'computer').length, `seed ${seed}`).toBeGreaterThan(0);
      came += spells(events).filter(({ stage }) => stage === 'begun').length;
    }
    expect(came).toBeGreaterThan(5);
  }, 240_000);
});

describe('two devices in the sandstorm', () => {
  it('have the same match at every tick, for 8 seeds', () => {
    let came = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const { matches: [a, b], seats: [one, two] } = playTwo({ ...randomSetup(seed), map: 'dubai' });
      expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
      expect([...two.ticks]).toEqual([...one.ticks]);
      came += spells(one.events).filter(({ stage }) => stage === 'begun').length;
    }
    expect(came).toBeGreaterThan(2);
  }, 120_000);

  it.each(['before it comes', 'in the middle of it'])('are alike again after a repair %s', (when) => {
    let [done, taken] = [false, false];
    const { matches: [host, guest] } = playTwo({ ...randomSetup(5), map: 'dubai' }, ([, other]) => {
      const { state } = other.rules;
      if (other.repairs === 1 && state.storm) taken = true;
      if (done || !state.storm || isStormy(state) !== (when === 'in the middle of it')) return;
      done = true;
      state.storm = null; // it has lost sight of it
    });
    expect([host.repairs, guest.repairs, taken]).toEqual([0, 1, true]);
    expect(guest.rules.hash()).toBe(host.rules.hash());
  }, 60_000);

  it('take every honest copy, whatever is known, and no other storm', () => {
    let forged = 0;
    /** Without anything known of before, only what no match can have is refused: marked with `always`. */
    const FORGERIES: Record<string, { change: (s: Snapshot) => void; always?: true; without?: true }> = {
      'at another time': { change: ({ state: { storm } }) => void (storm!.begins += 2) },
      'as the turn of the computer begins': { change: ({ state: { storm } }) => void (storm!.begins += 1), always: true },
      'that is a secret': { change: ({ state: { storm } }) => void (storm!.hidden = true), always: true },
      'that nobody has seen': { change: ({ state }) => void (state.storm = null) },
      'that is long over': { change: ({ state: { storm } }) => void (storm!.begins -= 4), always: true },
      'with more to it': { change: ({ state: { storm } }) => void Object.assign(storm!, { harm: 1 }), always: true },
      'of no record': { change: ({ state }) => void delete state.storm, always: true },
      'with another one after it': { change: (s) => void (s.nextStorm! += 2) },
      'with none after it': { change: (s) => void delete s.nextStorm, always: true },
      'where none is': { change: ({ state }) => void (state.storm = { begins: state.turnNumber + (state.turnNumber % 2 ? 2 : 1), hidden: false }), without: true },
    };
    const copies = honest('dubai', 10, 20, ({ copy, setup, world, known, dice }) => {
      const then = known.find(({ state }) => state.turnNumber === copy.state.turnNumber) ?? copy;
      for (const [name, { change, always, without }] of Object.entries(FORGERIES)) {
        if ((copy.state.storm === null) !== (without === true) || dice() < 0.7) continue;
        const t = structuredClone(copy);
        change(t);
        for (const of of always ? [then, undefined] : [then]) {
          if (isTaken(t, { setup, world }, of)) throw new Error(`taken: ${name}, seed ${setup.seed}, turn ${copy.state.turnNumber}`);
          forged++;
        }
      }
    });
    expect([copies > 500, forged > 200]).toEqual([true, true]);
  }, 180_000);

  it('take none on a map that has no storms', () => {
    let forged = 0;
    honest('farm', 1, 6, ({ copy, setup, world }) => {
      expect('storm' in copy.state || 'nextStorm' in copy).toBe(false);
      for (const change of [
        (s: Snapshot) => void (s.state.storm = { begins: s.state.turnNumber, hidden: false }), (s: Snapshot) => void (s.state.storm = null), (s: Snapshot) => void (s.nextStorm = 21),
      ]) {
        const t = structuredClone(copy);
        change(t);
        expect(isTaken(t, { setup, world }, copy)).toBe(false);
        forged++;
      }
    });
    expect(forged).toBeGreaterThan(20);
  });
});
