// The fireworks of Paris: when they come, what they light and what they leave alone, who gets to know, and what a device takes for true.
import { describe, expect, it } from 'vitest';
import { Block, type Difficulty, MAP_D, MAP_W } from '../src/contract';
import { fireworksCheck, isByFireworks } from '../src/net/fireworks';
import { duelOf, isCopyOf, mapOf } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { runningIn, targetsOf } from '../src/sim/barrage';
import { BURNING_TURNS, isGrass } from '../src/sim/burning';
import { litBy } from '../src/sim/fireworks';
import { ARC, FIREWORK_CELLS, LAWN } from '../src/sim/maps/paris';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { refreshVehicle } from '../src/sim/vehicle';
import { randomSetup } from './duelists';
import { honest, isTaken, playTwo } from './events';
import { ofType } from './helpers';
import { cellOf, nextTurn, playUntil } from './range';
import { playScript, SELECTABLE } from './script';
import { copyOf } from './tamper';

const world = generateMap('paris', mulberry32(1));
const [FIREWORKS] = world.barrages!;
const put = (duel: Duel, side: 'player' | 'computer', x: number, z: number) => {
  Object.assign(duel.state[side], { x, z });
  refreshVehicle(duel.state[side], duel.state.terrain);
};
/** Both beside the lawn, shooting off the field. */
const away = (duel: Duel) => {
  put(duel, 'player', 6.5, 3.5);
  put(duel, 'computer', 57.5, 3.5);
};
const duelOn = (seed = 1): Duel => {
  const duel = createDuel({
    seed, map: 'paris', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' },
  });
  away(duel);
  return duel;
};
/** At the end of the turn before the first ones come down. */
const beforeLanding = (seed = 1): Duel => {
  const duel = duelOn(seed);
  playUntil(duel, ({ state }) => state.salvos[0]?.lands === state.turnNumber + 1 && state.phase === 'flight' && state.projectiles.length === 0);
  return duel;
};

describe('the fireworks of Paris', () => {
  it('are three at once, every 2 to 4 rounds, on the lawn beside the arch and none in the first two rounds', () => {
    expect([FIREWORKS.shells, FIREWORKS.rounds, world.barrages!.length]).toEqual([3, [2, 4], 1]);
    const inside = (cell: number, [x0, x1, z0, z1]: readonly number[]) => (
      cell % MAP_W >= x0 && cell % MAP_W <= x1 && Math.floor(cell / MAP_W) >= z0 && Math.floor(cell / MAP_W) <= z1
    );
    expect(FIREWORK_CELLS.length).toBe((LAWN[1] - LAWN[0] + 1) * (LAWN[3] - LAWN[2] + 1) - (ARC[1] - ARC[0] + 1) * (ARC[3] - ARC[2] + 1));
    const gaps = new Set<number>();
    for (let seed = 1; seed <= 8; seed++) {
      const duel = duelOn(seed);
      let last = 0;
      for (let n = 0; n < 24; n++) {
        for (const { cells } of ofType(nextTurn(duel), 'salvoLanded')) {
          const { turnNumber } = duel.state;
          expect(turnNumber).toBeGreaterThan(4); // two rounds are four turns
          if (last) gaps.add(turnNumber - last);
          last = turnNumber;
          expect(new Set(cells).size).toBe(3);
          for (const cell of cells) expect([inside(cell, LAWN), inside(cell, ARC)]).toEqual([true, false]);
        }
      }
    }
    expect([...gaps].sort()).toEqual([4, 6, 8]);
  });

  it('are told of a round ahead with their marks on easy, on hard and between two players, and not on hell', () => {
    const how = (difficulty: Difficulty, pvp = false) => runningIn([FIREWORKS], { difficulty, pvp }).map(({ hidden }) => hidden);
    expect([how('easy'), how('hard'), how('hell'), how('hell', true)]).toEqual([[false], [false], [true], [false]]);
    for (const difficulty of ['easy', 'hard', 'hell'] as const) {
      const { events } = playScript({ seed: 1, map: 'paris', playerVehicle: 'tiger2', computerVehicle: 'tiger2', difficulty });
      const told = ofType(events, 'salvoAnnounced');
      expect(ofType(events, 'salvoLanded').length, difficulty).toBeGreaterThan(0);
      if (difficulty === 'hell') expect(told).toEqual([]);
      else expect(told[0]).toEqual({ type: 'salvoAnnounced', barrage: 'fireworks', cells: [expect.any(Number), expect.any(Number), expect.any(Number)], turns: 2, fires: true });
    }
  });

  it('light the grass on which they come down and right beside it, for the turns that grass burns', () => {
    const duel = beforeLanding();
    const { cells } = duel.state.salvos[0];
    const wanted = [...new Set(cells.flatMap(litBy))].filter((cell) => isGrass(duel.state.terrain, cell)).sort((a, b) => a - b);
    expect(wanted.length).toBeGreaterThan(5);
    const events = nextTurn(duel);
    expect(ofType(events, 'salvoLanded')).toEqual([{ type: 'salvoLanded', barrage: 'fireworks', cells, fires: true }]);
    const { turnNumber } = duel.state;
    expect(duel.state.burning.map(({ cell }) => cell).sort((a, b) => a - b)).toEqual(wanted);
    for (const lit of duel.state.burning) expect(lit).toEqual({ cell: lit.cell, until: turnNumber + BURNING_TURNS }); // nobody's
  });

  it('light a cell and the four beside it, and nothing over the edge of the map', () => {
    expect(litBy(cellOf(10, 10))).toEqual([[10, 10], [10, 9], [9, 10], [11, 10], [10, 11]].map(([x, z]) => cellOf(x, z)));
    expect(litBy(0)).toEqual([0, 1, MAP_W]);
    expect(litBy(MAP_W * MAP_D - 1)).toEqual([MAP_W * MAP_D - 1, MAP_W * MAP_D - 1 - MAP_W, MAP_W * MAP_D - 2]);
  });

  it('light no other ground', () => {
    const duel = beforeLanding();
    const { salvos: [salvo], terrain } = duel.state;
    terrain.kind[salvo.cells[0]] = Block.Scorched;
    nextTurn(duel);
    const lit = duel.state.burning.map(({ cell }) => cell);
    expect(lit).not.toContain(salvo.cells[0]);
    expect(lit).toContain(salvo.cells[1]);
  });

  it('do nobody and nothing any harm by themselves: no damage, no crater, no blast, and the arch keeps its points', () => {
    const duel = beforeLanding();
    const { state } = duel;
    const [at] = state.salvos[0].cells;
    put(duel, 'player', (at % MAP_W) + 0.5, Math.floor(at / MAP_W) + 0.5);
    state.fuel = [state.salvos[0].cells[1]];
    const before = structuredClone(duel.save());
    const events = nextTurn(duel);
    expect(state.turn).toBe('player');
    expect(events.map(({ type }) => type).filter((type) => ['damage', 'impact', 'explosion', 'fuelBroken', 'terrainChanged', 'slabHit', 'buildingHit', 'burn'].includes(type))).toEqual([]);
    expect([state.player.hp, state.player.burnStacks]).toEqual([before.state.player.hp, 0]);
    expect(state.fuel).toEqual([state.burning.find(({ cell }) => cell === before.state.salvos[0].cells[1])!.cell]);
    expect(duel.save().lost).toEqual(before.lost);
  });

  it('leave whoever stands there one turn to drive off, and set alight who stays', () => {
    const at = (leaves: boolean) => {
      const duel = beforeLanding();
      const { state } = duel;
      const [cell] = state.salvos[0].cells;
      put(duel, 'player', (cell % MAP_W) + 0.5, Math.floor(cell / MAP_W) + 0.5);
      nextTurn(duel);
      if (leaves) away(duel);
      nextTurn(duel); // its own, in which it stays there
      expect(state.player.burnStacks).toBe(0);
      nextTurn(duel);
      return state.player.burnStacks;
    };
    expect([at(true), at(false)]).toEqual([0, 1]);
  });
});

describe('the computer and the fireworks', () => {
  const isInFire = (level: 'hard' | 'hell', hidden: boolean, fires = true) => {
    const { state } = createSim({ seed: 1, map: 'paris', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty: level });
    const { x, z } = state.computer;
    state.salvos = [{ barrage: 'fireworks', cells: [cellOf(Math.floor(x) + 1, Math.floor(z))], lands: 5, hidden, ...(fires && { fires: true as const }) }];
    const brain = new Tactician(level, state, mulberry32(3), world.ground, world.tracks) as unknown as {
      isInFire(v: typeof state.computer): boolean; inMarkedBlast(v: typeof state.computer): boolean;
    };
    return [brain.isInFire(state.computer), brain.inMarkedBlast(state.computer)];
  };

  it('hell knows of hidden ones, hard only of marked ones, and neither takes them for a blast', () => {
    expect([isInFire('hell', true), isInFire('hell', false), isInFire('hard', true), isInFire('hard', false)])
      .toEqual([[true, false], [true, false], [false, false], [true, false]]);
    expect(isInFire('hard', false, false)).toEqual([false, true]);
  });

  it.each(['hard', 'hell'] as const)('%s drives off the grass that they are about to light', (difficulty) => {
    let left = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const sim = createSim({ seed, map: 'paris', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
      const { state } = sim;
      Object.assign(state, { turn: 'computer', phase: 'move' });
      const { x, z } = state.computer;
      state.salvos = [{ barrage: 'fireworks', cells: [cellOf(Math.floor(x), Math.floor(z))], lands: 5, hidden: difficulty === 'hell', fires: true }];
      const way = new Tactician(difficulty, state, mulberry32(seed), world.ground, world.tracks).planDrive();
      if (way && way.distance > 0.5) left++;
    }
    expect(left).toBe(6);
  });

  it.each(['easy', 'hard', 'hell'] as const)('20 matches on %s end with a winner, with fireworks in them', (difficulty) => {
    let came = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { sim: { state }, events } = playScript({ playerVehicle: SELECTABLE[seed % SELECTABLE.length], map: 'paris', seed, difficulty });
      expect([state.phase, state.winner !== null], `seed ${seed}`).toEqual(['over', true]);
      if (state.turnNumber > 1) expect(ofType(events, 'fired').filter(({ side }) => side === 'computer').length, `seed ${seed}`).toBeGreaterThan(0);
      came += ofType(events, 'salvoLanded').length;
    }
    expect(came).toBeGreaterThan(10);
  }, 240_000);
});

describe('two devices under the fireworks', () => {
  it('take none that come before the first ones can have been drawn, also when nothing is known of before', () => {
    const setup = { ...randomSetup(3), map: 'paris' as const, host: 'player' as const };
    const its = mapOf(setup);
    const copy = copyOf(createDuel(duelOf(setup)));
    const takes = (lands: number | null, next: number) => {
      const t = structuredClone(copy);
      t.nextSalvos = [next, ...copy.nextSalvos.slice(1)];
      if (lands !== null) t.state.salvos = [{ barrage: 'fireworks', cells: targetsOf(its, its.barrages![0], lands).slice(-3), lands, hidden: false, fires: true }];
      return isTaken(t, { setup, world: its });
    };
    expect(copy.state.turnNumber).toBe(1);
    expect([takes(null, 3), takes(null, 5), takes(null, 7)]).toEqual([true, true, true]);
    expect(takes(3, 5)).toBe(false);
  });

  it('have the same match at every tick, for 8 seeds', () => {
    let came = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const { matches: [a, b], seats: [one, two] } = playTwo({ ...randomSetup(seed), map: 'paris' });
      expect([a.mismatches, b.mismatches, a.repairs, b.repairs]).toEqual([0, 0, 0, 0]);
      expect([...two.ticks]).toEqual([...one.ticks]);
      came += ofType(one.events, 'salvoLanded').length;
    }
    expect(came).toBeGreaterThan(4);
  }, 120_000);

  it.each(['before they land', 'while the grass burns'])('are alike again after a repair %s', (when) => {
    const early = when === 'before they land';
    let [done, taken] = [false, 0];
    const { matches: [host, guest] } = playTwo({ ...randomSetup(5), map: 'paris' }, ([, other]) => {
      const { state } = other.rules;
      const its = early ? state.salvos : state.burning.filter(({ by }) => by === undefined);
      if (other.repairs === 1 && taken === 0) taken = its.length;
      if (done || its.length === 0) return;
      done = true;
      if (early) state.salvos = [];
      else state.burning = [];
    });
    expect([host.repairs, guest.repairs, taken > 0]).toEqual([0, 1, true]);
    expect(guest.rules.hash()).toBe(host.rules.hash());
  }, 60_000);

  it('take every honest copy, whatever is known, and no other fireworks', () => {
    const forged = { copies: 0 };
    const FORGERIES: Record<string, (s: Snapshot) => void> = {
      'on another place': ({ state: { salvos: [one] } }) => void (one.cells = one.cells.map((c) => FIREWORK_CELLS[(FIREWORK_CELLS.indexOf(c) + 7) % FIREWORK_CELLS.length]).sort((a, b) => a - b)),
      'at another time': ({ state: { salvos: [one] } }) => void (one.lands += 2),
      'that are a secret': ({ state: { salvos: [one] } }) => void (one.hidden = !one.hidden),
      'that are shells': ({ state: { salvos: [one] } }) => void delete one.fires,
      'that are fewer': ({ state: { salvos: [one] } }) => void one.cells.pop(),
      'of which nobody knows': ({ state }) => void (state.salvos = []),
      'with something more to them': ({ state: { salvos: [one] } }) => void Object.assign(one, { harm: 5 }),
      'that are true in another way': ({ state: { salvos: [one] } }) => void Object.assign(one, { fires: 1 }),
    };
    const copies = honest('paris', 10, 16, ({ copy, setup, world: its, known, dice }) => {
      if (copy.state.salvos.length === 0) return;
      const then = known.find(({ state }) => state.turnNumber === copy.state.turnNumber && state.salvos.length > 0) ?? copy;
      for (const [name, change] of Object.entries(FORGERIES)) {
        if (dice() < 0.7) continue;
        const t = structuredClone(copy);
        change(t);
        // Without anything known of before, another place, another time and none at all can be true.
        for (const of of ['on another place', 'at another time', 'of which nobody knows'].includes(name) ? [then] : [then, undefined]) {
          if (isTaken(t, { setup, world: its }, of)) throw new Error(`taken: ${name}, seed ${setup.seed}, turn ${copy.state.turnNumber}`);
          forged.copies++;
        }
      }
    });
    expect([copies > 500, forged.copies > 100]).toEqual([true, true]);
  }, 180_000);

  it('take the fire that they have lit, and no more of it, no less, no longer and none of it elsewhere', () => {
    const setup = { ...randomSetup(3), map: 'paris' as const, host: 'player' as const };
    const its = mapOf(setup);
    const duel = createDuel({ ...{ seed: 3, map: 'paris', playerVehicle: setup.player.vehicle, computerVehicle: setup.computer.vehicle, playerShell: setup.player.shell, pvp: { computerShell: setup.computer.shell } } } as Parameters<typeof createDuel>[0]);
    away(duel);
    const start = copyOf(createDuel({ seed: 3, map: 'paris', playerVehicle: setup.player.vehicle, computerVehicle: setup.computer.vehicle, playerShell: setup.player.shell, pvp: { computerShell: setup.computer.shell } }));
    playUntil(duel, ({ state }) => state.salvos.length > 0 && state.phase === 'flight' && state.salvos[0].lands === state.turnNumber + 1);
    const before = copyOf(duel);
    nextTurn(duel);
    const now = copyOf(duel);
    const lit = now.state.burning.length;
    expect(lit).toBeGreaterThan(5);
    const takes = (change: (s: Snapshot) => void, then: Snapshot) => {
      const t = structuredClone(now);
      change(t);
      return isCopyOf(t, setup, 'paris', its, then);
    };
    expect([takes(() => {}, before), takes(() => {}, start)]).toEqual([true, true]);
    const until = now.state.turnNumber + BURNING_TURNS;
    const free = FIREWORK_CELLS.find((cell) => !before.state.salvos[0].cells.some((at) => litBy(at).includes(cell)) && isGrass(duel.state.terrain, cell))!;
    const sorted = (s: Snapshot) => s.state.burning.sort((a, b) => a.cell - b.cell);
    expect(takes((s) => void (s.state.burning.push({ cell: free, until }), sorted(s)), before)).toBe(false);
    expect(takes((s) => void s.state.burning.shift(), before)).toBe(false);
    expect(takes((s) => void (s.state.burning = []), before)).toBe(false);
    expect(takes((s) => void (s.state.burning[0].until -= 1), before)).toBe(false);
    expect(takes((s) => void (s.state.burning[0].until += 1), before)).toBe(false);
    expect(takes((s) => void (s.state.burning[0].by = 'player'), before)).toBe(false);
    // And when nothing is known of where they came down: three can light grass on three places, and not on four, and all that is beside each.
    const spread = FIREWORK_CELLS.filter((cell) => isGrass(duel.state.terrain, cell)).reduce<number[]>((all, cell) => (
      all.every((one) => Math.abs((one % MAP_W) - (cell % MAP_W)) + Math.abs(Math.floor(one / MAP_W) - Math.floor(cell / MAP_W)) > 4) ? [...all, cell] : all
    ), []);
    const lights = (cells: readonly number[]) => takes((s) => void (s.state.burning = cells.map((cell) => ({ cell, until })), sorted(s)), start);
    const around = (count: number) => spread.slice(0, count).flatMap(litBy).filter((cell) => isGrass(duel.state.terrain, cell));
    expect(spread.length).toBeGreaterThan(3);
    expect([lights(around(3)), lights(around(4))]).toEqual([true, false]);
    expect([lights(spread.slice(0, 3)), lights(spread.slice(0, 1)), lights(around(3).slice(1))]).toEqual([false, false, false]);
    expect(lights(around(1)), 'the other two came down where no grass is to light').toBe(false);
    // More than three can light, on one place or many.
    expect(takes((s) => {
      s.state.burning = FIREWORK_CELLS.filter((cell) => isGrass(duel.state.terrain, cell)).slice(0, 16).map((cell) => ({ cell, until }));
    }, start)).toBe(false);
  });

  it('refuse the whole lawn alight without looking for where the fireworks came down', () => {
    const setup = { ...randomSetup(3), map: 'paris' as const, host: 'player' as const };
    const its = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    away(duel);
    const start = copyOf(duel);
    playUntil(duel, ({ state }) => state.salvos.length > 0 && state.phase === 'flight' && state.salvos[0].lands === state.turnNumber + 1);
    nextTurn(duel);
    const copy = copyOf(duel);
    const until = copy.state.turnNumber + BURNING_TURNS;
    const lawn = FIREWORK_CELLS.filter((cell) => isGrass(duel.state.terrain, cell)).sort((a, b) => a - b).map((cell) => ({ cell, until }));
    expect(lawn.length).toBeGreaterThan(1000);
    let reads = 0;
    const counted = new Proxy(lawn, {
      get: (all, key) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(all, key) as unknown;
      },
    });
    const known = { turnNumber: start.state.turnNumber, salvos: start.state.salvos, nextSalvos: start.nextSalvos };
    const state = { ...copy.state, burning: counted };
    expect(isByFireworks(its, duel.state.terrain, lawn[0], { ...copy, state }, known)).toBe(false);
    expect(reads).toBeLessThanOrEqual(2 * lawn.length); // once through to see how many are alight, and not once for each place
    copy.state.burning = lawn;
    expect(isTaken(copy, { setup, world: its }, start)).toBe(false);
  }, 60_000);

  it('look at the lawn once in all, however many of its places are asked about', () => {
    const setup = { ...randomSetup(3), map: 'paris' as const, host: 'player' as const };
    const its = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    away(duel);
    const start = copyOf(duel);
    playUntil(duel, ({ state }) => state.salvos.length > 0 && state.phase === 'flight' && state.salvos[0].lands === state.turnNumber + 1);
    nextTurn(duel);
    const copy = copyOf(duel);
    const until = copy.state.turnNumber + BURNING_TURNS;
    const lawn = FIREWORK_CELLS.filter((cell) => isGrass(duel.state.terrain, cell)).sort((a, b) => a - b).map((cell) => ({ cell, until }));
    let reads = 0;
    const counted = new Proxy(lawn, {
      get: (all, key) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(all, key) as unknown;
      },
    });
    const known = { turnNumber: start.state.turnNumber, salvos: start.state.salvos, nextSalvos: start.nextSalvos };
    const snapshot = { ...copy, state: { ...copy.state, burning: counted } };
    const isLit = fireworksCheck(its, duel.state.terrain, snapshot, known);
    expect(lawn.filter((lit) => isLit(lit))).toEqual([]);
    expect(reads).toBeLessThanOrEqual(2 * lawn.length);
  }, 60_000);

  /** Three whole footprints apart from each other on the lawn, as if the first fireworks had lit them; nothing else burns. */
  const threeAlight = () => {
    const setup = { ...randomSetup(3), map: 'paris' as const, host: 'player' as const };
    const its = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    away(duel);
    const start = copyOf(duel);
    playUntil(duel, ({ state }) => state.salvos.length > 0 && state.phase === 'flight' && state.salvos[0].lands === state.turnNumber + 1);
    nextTurn(duel);
    const copy = copyOf(duel);
    const now = duel.state.terrain;
    const until = copy.state.turnNumber + BURNING_TURNS;
    const apart = (a: number, b: number) => Math.abs((a % MAP_W) - (b % MAP_W)) + Math.abs(Math.floor(a / MAP_W) - Math.floor(b / MAP_W)) > 4;
    const centres = targetsOf(its, its.barrages![0], copy.state.turnNumber)
      .filter((at) => litBy(at).length === 5 && litBy(at).every((cell) => isGrass(now, cell)))
      .reduce<number[]>((all, at) => (all.length < 3 && all.every((one) => apart(one, at)) ? [...all, at] : all), []);
    const burning = centres.flatMap(litBy).map((cell) => ({ cell, until }));
    expect(burning.length).toBe(15);
    const snapshot = { ...copy, state: { ...copy.state, burning } };
    const known = { turnNumber: start.state.turnNumber, salvos: start.state.salvos, nextSalvos: start.nextSalvos };
    return { its, now, snapshot, known, burning };
  };

  it('look once for where they came down, in one check, for all the cells that it is asked about', () => {
    const { its, now, snapshot, known, burning } = threeAlight();
    let reads = 0; // of the ground, which only the search for those places looks at
    const kind = new Proxy(now.kind, {
      get: (all, key) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(all, key) as unknown;
      },
    });
    const isLit = fireworksCheck(its, { ...now, kind }, snapshot, known);
    expect(isLit(burning[0])).toBe(true);
    const forOne = reads;
    expect(forOne).toBeGreaterThan(100);
    expect(burning.filter((lit) => isLit(lit))).toEqual(burning);
    expect(reads).toBe(forOne);
  }, 60_000);

  it('answer by the lawn as it is at each call, not as it was at an earlier one', () => {
    const { its, now, snapshot, known, burning } = threeAlight();
    expect(isByFireworks(its, now, burning[0], snapshot, known)).toBe(true);
    burning.splice(6, 1); // one beside the second place
    expect(isByFireworks(its, now, burning[0], snapshot, known), 'after the splice').toBe(false);
  }, 60_000);

  it('answer by the map that is asked about, not by one with a barrage of the same name', () => {
    const { its, now, snapshot, known, burning } = threeAlight();
    expect(isByFireworks(its, now, burning[0], snapshot, known)).toBe(true);
    const elsewhere = { ...its, barrages: [{ ...its.barrages![0], area: { cells: [0, 1, 2] } }] };
    expect(isByFireworks(elsewhere, now, burning[0], snapshot, known), 'other world').toBe(false);
  }, 60_000);

  it('take no notice of a second record of a cell whose turn is no number', () => {
    const { its, now, snapshot, known, burning } = threeAlight();
    burning.push({ cell: burning[1].cell, until: NaN });
    expect(isByFireworks(its, now, burning[0], snapshot, known)).toBe(true);
  }, 60_000);

  it('take fire only from a draw that can have come after the one that was known, and before the next one', () => {
    let tried = 0;
    honest('paris', 12, 9, ({ copy, setup, world: its, known }) => {
      const { turnNumber, burning } = copy.state;
      const lit = turnNumber + (turnNumber % 2) - 1;
      if (tried > 40 || lit !== 7 || !burning.some(({ until, by }) => until === lit + BURNING_TURNS && by === undefined)) return;
      tried++;
      const by = (first: number, next = copy.nextSalvos[0]) => {
        const [then, t] = [structuredClone(known[0]), structuredClone(copy)];
        then.nextSalvos[0] = first;
        t.nextSalvos[0] = next;
        return isTaken(t, { setup, world: its }, then);
      };
      expect([by(5), by(3)], `${setup.seed}`).toEqual([true, false]); // two rounds from one to the next are the least
      if (turnNumber === 7) expect([by(5, 9), by(5, 11), by(5, 13), by(5, 15)]).toEqual([true, true, true, false]); // and four the most
    });
    expect(tried).toBeGreaterThan(5);
  }, 60_000);
});
