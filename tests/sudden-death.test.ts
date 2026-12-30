// From round 30 on every map is shelled, each shell aimed at one side or the other; and the round that the HUD shows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, MAP_W } from '../src/contract';
import type { Difficulty, HudView, MapId, MatchState, Salvo, SimEvent, UiHandlers, VehicleId, VehicleState } from '../src/contract';
import { setLang, t, type Lang } from '../src/i18n';
import { Perspective } from '../src/net/perspective';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { TICK } from '../src/sim/ballistics';
import { landedIn, ROUND_TURNS, roundOf, SALVO_TURNS } from '../src/sim/barrage';
import { distanceToHull } from '../src/sim/hit';
import { BLAST_RADIUS } from '../src/sim/damage';
import { mulberry32 } from '../src/sim/rng';
import { blastReaches } from '../src/sim/roof';
import { SHELLING, SUDDEN_DEATH_ROUND, withSuddenDeath } from '../src/sim/shelling';
import { type Drive, Tactician } from '../src/sim/tactics';
import { cellAt, generateMap, MAP_IDS } from '../src/sim/terrain';
import { drive, refreshVehicle } from '../src/sim/vehicle';
import { createHud } from '../src/ui/hud';
import { install } from './fakedom';
import { IDLE, ofType, runUntil } from './helpers';
import { cellOf, ON_SPAN, RANGE, range, ROOF, roof, strip } from './range';
import { sheet } from './sheet';
import { copyOf } from './tamper';

const STILL = { player: IDLE, computer: IDLE };
/** The turn as which sudden death begins, and the one as which its first salvo is drawn. */
const BEGINS = ROUND_TURNS * (SUDDEN_DEATH_ROUND - 1) + 1;
const DRAWN = BEGINS - SALVO_TURNS;

afterEach(() => void vi.restoreAllMocks());

const setupOf = (map: MapId, seed = 1): MatchSetup => ({
  seed, map, host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'shell' }, computer: { vehicle: 'mangonel', shell: 'shell' },
});

/** Both shoot at nothing, and lose nothing, until this turn has begun. */
function until(duel: Duel, turn: number, each: (events: SimEvent[]) => void = () => {}): SimEvent[] {
  const { state } = duel;
  const all: SimEvent[] = [];
  for (let i = 0; state.turnNumber < turn; i++) {
    if (i > 200_000 || state.phase === 'over') throw new Error(`no turn ${turn}`);
    state.quietTurns = 0;
    for (const v of [state.player, state.computer]) v.hp = v.maxHp;
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, state.turn === 'player' ? -Math.PI / 2 : Math.PI / 2, 0.9);
      if (!duel.fire(state.turn)) duel.passTurn(state.turn);
    }
    const events = duel.step(1 / 20, STILL);
    all.push(...events);
    each(events);
  }
  return all;
}

const isAimedAt = ({ cells }: Pick<Salvo, 'cells'>, { state }: Duel) => (
  cells.every((cell) => [state.player, state.computer].some(({ x, z }) => cellAt(x, z) === cell))
);

describe('the shelling of sudden death', () => {
  it('begins with round 30, whose first turn is the 59th', () => {
    expect([SUDDEN_DEATH_ROUND, BEGINS, DRAWN]).toEqual([30, 59, 57]);
    expect([1, 2, 3, 58, 59, 60, 61].map(roundOf)).toEqual([1, 1, 2, 29, 30, 30, 31]);
  });

  it('is on every map, once, in every kind of match, with five shells', () => {
    for (const map of MAP_IDS) {
      const all = withSuddenDeath(generateMap(map, mulberry32(1)).barrages);
      const aimed = all.filter(({ aimedFrom }) => aimedFrom !== undefined);
      expect(aimed.map(({ aimedFrom, shells, rounds }) => [aimedFrom, shells, rounds]), map).toEqual([[30, 5, [2, 4]]]);
      expect(aimed[0].modes, map).toEqual({ easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' });
      expect([aimed[0].id, aimed[0].first], map).toEqual(['suddenDeath', 30]);
    }
  });

  it.each<MapId>(['farm', 'forest'])('sends none on %s before that, then five shells at a time, each at a side', (map) => {
    const duel = createDuel(duelOf(setupOf(map)));
    const { state } = duel;
    const early = until(duel, DRAWN - 1);
    expect([ofType(early, 'salvoAnnounced'), ofType(early, 'salvoLanded'), state.salvos]).toEqual([[], [], []]);
    until(duel, DRAWN);
    expect(state.salvos).toMatchObject([{ lands: BEGINS, hidden: false, aimed: true }]);
    expect([state.salvos[0].cells.length, isAimedAt(state.salvos[0], duel)]).toEqual([5, true]);
    const turns: number[] = [];
    const shells: number[] = [];
    until(duel, BEGINS + 30, (events) => {
      for (const { cells } of ofType(events, 'salvoAnnounced')) {
        shells.push(cells.length);
        expect(isAimedAt({ cells }, duel)).toBe(true);
      }
      for (const _ of ofType(events, 'salvoLanded')) turns.push(state.turnNumber);
    });
    expect(turns[0]).toBe(BEGINS);
    turns.slice(1).forEach((turn, i) => expect([4, 6, 8]).toContain(turn - turns[i]));
    expect(new Set(shells)).toEqual(new Set([5]));
  });

  it('comes beside the shelling of Battlefield, which goes on at random places: marked in round 29 and landed in round 30, whatever that had rolled', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const duel = createDuel(duelOf(setupOf('battlefield', seed)));
      const landed: Record<string, number[]> = { shelling: [], suddenDeath: [] };
      until(duel, BEGINS + 12, (events) => {
        for (const { barrage } of ofType(events, 'salvoLanded')) landed[barrage].push(duel.state.turnNumber);
        if (ofType(events, 'salvoAnnounced').length === 0) return;
        for (const salvo of duel.state.salvos.filter(({ lands }) => lands === duel.state.turnNumber + SALVO_TURNS)) {
          expect([salvo.cells.length, salvo.aimed === true]).toEqual([5, salvo.barrage === 'suddenDeath']);
          if (salvo.aimed) expect(isAimedAt(salvo, duel)).toBe(true);
          else expect(new Set(salvo.cells).size).toBe(5);
        }
      });
      expect(landed.suddenDeath[0], `seed ${seed}`).toBe(BEGINS);
      expect(landed.shelling.filter((turn) => turn < BEGINS).length).toBeGreaterThan(5);
      expect(landed.shelling.some((turn) => turn >= BEGINS)).toBe(true);
    }
  });

  it('has each shell pick its side by itself, both as often as the other', () => {
    const counts = new Map<number, number>();
    for (let seed = 1; seed <= 150; seed++) {
      const duel = createDuel(duelOf(setupOf('farm', seed)));
      const copy = structuredClone(duel.save());
      copy.state.turnNumber = DRAWN - 1; // just before that round, at the end of the turn of the second side
      copy.state.turn = 'computer';
      duel.load(copy);
      until(duel, DRAWN);
      const at = cellAt(duel.state.player.x, duel.state.player.z);
      const mine = duel.state.salvos.find(({ aimed }) => aimed)!.cells.filter((cell) => cell === at).length;
      counts.set(mine, (counts.get(mine) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    const mean = [...counts].reduce((sum, [n, times]) => sum + n * times, 0) / 150;
    expect(Math.abs(mean - 2.5)).toBeLessThan(0.3);
  });

  it('lands on a vehicle that has not moved, with all shells that were for it', () => {
    const duel = createDuel(duelOf(setupOf('farm')));
    until(duel, DRAWN);
    const { cells } = duel.state.salvos[0];
    const at = cellAt(duel.state.player.x, duel.state.player.z);
    const events = until(duel, BEGINS);
    const struck = ofType(events, 'impact').filter((e) => e.barrage);
    expect(struck).toHaveLength(5);
    expect(struck.filter(({ pos }) => cellAt(pos.x, pos.z) === at)).toHaveLength(cells.filter((cell) => cell === at).length);
  });

  it.each<[Difficulty, boolean]>([['easy', true], ['hard', true], ['hell', false]])('is announced on %s: %s', (difficulty, isShown) => {
    const [running] = landedIn(generateMap('farm', mulberry32(1)).barrages, { difficulty, turnNumber: BEGINS });
    expect(running.hidden).toBe(!isShown);
    expect(landedIn([{ ...SHELLING, first: 30 }], { difficulty, turnNumber: BEGINS - 1 })).toEqual([]);
  });
});

describe('a salvo that destroys both', () => {
  /** Both with one hit point and a shell on its way to each, as it lands. */
  function both(seed: number) {
    const setup = setupOf('farm', seed);
    const duel = createDuel(duelOf(setup));
    until(duel, DRAWN + 1);
    const { state } = duel;
    state.salvos = [{ barrage: 'suddenDeath', cells: [state.player, state.computer].flatMap(({ x, z }) => [cellAt(x, z), cellAt(x, z)]).sort((a, b) => a - b).slice(0, 4), lands: BEGINS, hidden: false, aimed: true }];
    state.salvos[0].cells.splice(1, 0, state.salvos[0].cells[0]);
    duel.endMove('computer');
    duel.setAim('computer', Math.PI / 2, 0.9);
    duel.fire('computer');
    state.player.hp = state.computer.hp = 1;
    const before = copyOf(duel);
    const events: SimEvent[] = [];
    let rolls = 0; // where those stand as the step begins in which it is decided
    for (let i = 0; state.phase !== 'over'; i++) {
      if (i > 2000) throw new Error('nobody is hit');
      rolls = duel.save().rng;
      events.push(...duel.step(1 / 60, STILL));
    }
    return { duel, setup, before, events, rolls };
  }

  it('is won by the side on which the lot falls, by one roll of the match, each as often, and says so', () => {
    const wins = { player: 0, computer: 0 };
    for (let seed = 1; seed <= 60; seed++) {
      const { duel, events, rolls } = both(seed);
      const { state } = duel;
      expect([state.player.hp, state.computer.hp, state.turn, state.turnNumber]).toEqual([0, 0, 'player', BEGINS]);
      expect(ofType(events, 'over')).toEqual([{ type: 'over', winner: state.winner, lots: true }]);
      // Nothing else rolls as those shells come down: it is the next roll there was, and the only one.
      const dice = mulberry32(rolls);
      expect([state.winner, duel.save().rng], `seed ${seed}`).toEqual([dice() < 0.5 ? 'player' : 'computer', dice.state]);
      wins[state.winner!]++;
    }
    expect(Math.min(wins.player, wins.computer)).toBeGreaterThan(15);
  });

  it('is the same one from the other seat, where it is told of the lots too', () => {
    const seat = new Perspective(createDuel(duelOf(setupOf('farm', 1))).state, 'computer');
    expect(seat.event({ type: 'over', winner: 'player', lots: true })).toEqual({ type: 'over', winner: 'computer', lots: true });
  });

  it('comes to the same winner on a device that reckons it again, and its copy is taken with either', () => {
    const winners = new Set<string | null>();
    for (let seed = 1; seed <= 12; seed++) {
      const { duel, setup, before } = both(seed);
      const again = createDuel(duelOf(setup));
      again.load(structuredClone(before));
      while (again.state.phase !== 'over') again.step(1 / 60, STILL);
      expect(again.save()).toEqual(duel.save());
      const s = copyOf(duel);
      winners.add(s.state.winner);
      expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }), `seed ${seed}`).not.toBeNull();
      expect(isCopyOf(s, setup, 'farm')).toBe(true);
      // By a shot of the side on turn there are no lots: it is that side that has won.
      s.settleLeft = 0.5;
      expect(readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s }) !== null).toBe(s.state.winner === s.state.turn);
    }
    expect(winners).toEqual(new Set(['player', 'computer']));
  });

  it('is told as such in both languages, and names only that rule sudden death', () => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      expect(t('toast.bothDestroyed')).toMatch(lang === 'en-US' ? /both destroyed.*lots/i : /雙方.*擊毀.*抽籤/);
      for (const text of [t('toast.suddenDeath'), t('hud.countdown', { turns: 3 }), t('hud.countdownLast', { turns: 1 })]) {
        expect(text).toMatch(lang === 'en-US' ? /^HP verdict/ : /^血量判定/);
        expect(text).not.toMatch(/sudden death|驟死/i);
      }
      const body = t('guide.case.suddenDeath.body', { round: 30, shells: 5 });
      expect(body).toMatch(lang === 'en-US' ? /From round 30 on.*every few rounds, 5 shells.*if able.*start of a turn destroys both.*lots.*marked beforehand/s : /從第 30 輪起.*每隔幾輪.*5 發.*還能動.*回合開始時的傷害.*雙方.*抽籤.*事先標出落點/s);
    }
    setLang('en-US');
  });

  it('and the texts on shelling give no numbers but the round in which it begins and how many shells there are', () => {
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      const numbers = (text: string) => [...text.matchAll(/\{?\w*\d+\w*\}?|\{\w+\}/g)].map(([found]) => found).sort();
      expect(numbers(t('guide.case.suddenDeath.body', { round: 30, shells: 5 })), lang).toEqual(['30', '5']);
      expect(numbers(t('guide.case.salvo.battlefield', { shells: 5 })), lang).toEqual(['5']);
    }
    setLang('en-US');
  });
});

describe('what the computer does about a shell that is aimed at it', () => {
  /** How often it is still where one hurts it when it has had its turn. */
  function stays(difficulty: Difficulty, aimed: boolean): number {
    let hurt = 0;
    for (let seed = 1; seed <= 24; seed++) {
      const sim = createSim({ seed, map: 'farm', playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', difficulty });
      const { state } = sim;
      const cell = cellAt(state.computer.x, state.computer.z);
      state.salvos = [{ barrage: 'suddenDeath', cells: [cell, cell, cell], lands: 3, hidden: difficulty === 'hell', ...(aimed && { aimed: true }) }];
      sim.endMove();
      sim.setAim(-Math.PI / 2, 1);
      sim.fire();
      runUntil(sim, () => state.turn === 'computer' && state.phase === 'flight');
      const pos = { x: (cell % MAP_W) + 0.5, y: state.terrain.height[cell], z: Math.floor(cell / MAP_W) + 0.5 };
      if (distanceToHull(state.computer, pos) <= BLAST_RADIUS.shell) hurt++;
    }
    return hurt;
  }

  it('hell gets out of the way, though nobody is told', () => {
    expect(stays('hell', true)).toBeLessThanOrEqual(1);
    expect(stays('hell', false)).toBeGreaterThan(3); // one at random it knows nothing of
  }, 60_000);

  it('hard gets out of the way of a marked one', () => expect(stays('hard', true)).toBeLessThanOrEqual(2), 60_000);

  /** One in the open on flat ground with a shell aimed at it, and the drive that it plans. */
  function marked(level: 'hard' | 'hell', id: VehicleId, energy: number, playerAt = { x: 50.5, z: 34.5 }, at = { x: 50.5, z: 10.5 }, from = { x: 50.5, z: 10.5 }) {
    range([]);
    const { state } = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { computer, player, terrain } = state;
    Object.assign(player, playerAt);
    Object.assign(computer, { ...from, energy });
    for (const v of [player, computer]) refreshVehicle(v, terrain);
    state.turn = 'computer';
    state.salvos = [{ barrage: 'suddenDeath', cells: Array(5).fill(cellAt(at.x, at.z)), lands: 3, hidden: level === 'hell', aimed: true }];
    const tactician = new Tactician(level, { ...state, difficulty: level, pvp: undefined }, mulberry32(1));
    const isHit = (v: VehicleState) => distanceToHull(v, { x: Math.floor(at.x) + 0.5, y: 3, z: Math.floor(at.z) + 0.5 }) <= BLAST_RADIUS.shell;
    const after = (way: Drive | null) => {
      const v = { ...computer };
      if (way) for (let left = way.distance; left > 1e-6;) {
        const moved = drive(v, player, terrain, way.x, way.z, Math.min(TICK, left / v.speed));
        if (moved === 0) break;
        left -= moved;
      }
      return v;
    };
    return { tactician, isHit, after, computer };
  }

  it.each([['hard', 'howitzer'], ['hard', 'mortar'], ['hell', 'howitzer'], ['hell', 'mortar']] as const)('%s, a %s, gives up the energy of its dodge skill to get out, but only when it has to', (level, id) => {
    const poor = marked(level, id, 14);
    const v = poor.after(poor.tactician.planDrive());
    expect([poor.isHit(poor.computer), poor.isHit(v)]).toEqual([true, false]);
    const rich = marked(level, id, 60);
    const there = rich.after(rich.tactician.planDrive());
    expect([rich.isHit(there), there.energy >= 15]).toEqual([false, true]);
  });

  it.each(['hard', 'hell'] as const)('%s gives up the energy of its dodge skill for a place where nothing threatens it, rather than stop on burning ground to keep that', (level) => {
    // As far as it can go and keep that it is out of the blast, but all of the ground there burns, and no more of it farther on.
    const spare = 60;
    const { tactician, isHit, after, computer } = marked(level, 'howitzer', spare);
    const state = (tactician as unknown as { state: MatchState }).state;
    const bestPlace = vi.spyOn(tactician as unknown as { bestPlace(): Drive | null }, 'bestPlace').mockReturnValue(null);
    const [short] = [after(tactician.planDrive())];
    const out = Math.hypot(short.x - computer.x, short.z - computer.z);
    computer.energy = 15 + (spare - short.energy) + 1; // to there, and a little farther
    state.burning = Array.from({ length: MAP_W * MAP_D }, (_, cell) => cell)
      .filter((cell) => Math.hypot((cell % MAP_W) + 0.5 - computer.x, Math.floor(cell / MAP_W) + 0.5 - computer.z) < out + 2)
      .map((cell) => ({ cell, until: 9 }));
    const v = after(tactician.planDrive());
    expect([isHit(v), state.burning.some(({ cell }) => cell === cellAt(v.x, v.z)), v.energy < 15]).toEqual([false, false, true]);
    expect(bestPlace).toHaveBeenCalled();
  });

  it.each(['hard', 'hell'] as const)('%s goes no more for the best place there is than for one where nothing threatens it', (level) => {
    const { tactician, isHit, after, computer } = marked(level, 'abrams', 60);
    const state = (tactician as unknown as { state: MatchState }).state;
    const isOut = (v: VehicleState) => !isHit(v) && !state.burning.some(({ cell }) => cell === cellAt(v.x, v.z));
    // What bestPlace() has found is under that shell still, or on burning ground.
    for (const [distance, burning] of [[1, []], [6, [cellAt(computer.x + 6, computer.z)]]] as const) {
      state.burning = burning.map((cell) => ({ cell, until: 9 }));
      vi.spyOn(tactician as unknown as { bestPlace(): Drive | null }, 'bestPlace').mockReturnValue({ x: 1, z: 0, distance, time: 9 });
      expect(isOut(after({ x: 1, z: 0, distance, time: 9 }))).toBe(false);
      expect(isOut(after(tactician.planDrive()))).toBe(true);
    }
  });

  /** A match on the range that the computer has to get out of the way in, as the player has shot at nothing: where it is as it has fired, and what the salvo did to it. */
  function flees(level: 'hard' | 'hell', id: VehicleId, at: { x: number; z: number }, cells: number[], set: (state: MatchState) => void = () => {}, salvosOf: (state: MatchState) => Salvo[] = ({ salvos }) => salvos) {
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'shell', difficulty: level });
    const { state } = sim;
    Object.assign(state.player, { x: 10.5, z: 12.5 });
    Object.assign(state.computer, at);
    set(state);
    for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
    state.salvos = [{ barrage: 'suddenDeath', cells: [...cells].sort((a, b) => a - b), lands: 3, hidden: level === 'hell', aimed: true }];
    state.salvos = salvosOf(state);
    sim.endMove();
    sim.setAim(-Math.PI / 2, 1);
    sim.fire();
    runUntil(sim, () => state.turn === 'computer' && state.phase === 'flight');
    const { x, z, energy } = state.computer;
    const events = runUntil(sim, () => state.phase === 'over' || (state.turn === 'player' && state.phase === 'move'));
    return { x, z, energy, hurt: ofType(events, 'damage').filter(({ side, cause }) => side === 'computer' && cause !== 'burn') };
  }

  it.each(['hard', 'hell'] as const)('%s drives around a corner to get out from between walls, where no straight way leads out', (level) => {
    range([]);
    // A shaft with one bend: along the ones in the west, and north through the ones in the east.
    const OPEN = [[48, 49, 10, 14], [48, 52, 13, 14], [51, 52, 4, 14]];
    const { x, z, energy, hurt } = flees(level, 'mortar', { x: 49, z: 11 }, [cellOf(49, 11), cellOf(49, 11), cellOf(49, 11), cellOf(51, 13), cellOf(51, 13)], ({ terrain }) => {
      for (let i = 46; i < 56; i++) for (let j = 2; j < 18; j++) if (!OPEN.some(([x0, x1, z0, z1]) => i >= x0 && i <= x1 && j >= z0 && j <= z1)) terrain.height[cellOf(i, j)] = 6;
    });
    expect([x > 51, z < 11, energy > 0, hurt]).toEqual([true, true, true, []]);
  });

  it.each(['hard', 'hell'] as const)('%s does not trust a roof with one point left, which the first of those shells takes away from over the next', (level) => {
    range([], undefined, [], [], undefined, roof({ points: 1 }));
    const beside = { x: ROOF.x1 + 2.3, z: 26.5 };
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty: level });
    Object.assign(state.computer, beside);
    refreshVehicle(state.computer, state.terrain);
    const edge = cellOf(ROOF.x1, 26);
    // Not one of them would hurt it there if they all came down on the roof as it is.
    expect(blastReaches(state.terrain, state.computer, { x: ROOF.x1 + 0.5, y: ROOF.top, z: 26.5 }, BLAST_RADIUS.shell)).toBe(false);
    expect(flees(level, 'howitzer', beside, Array(5).fill(edge)).hurt).toEqual([]);
  });

  /** One salvo that everyone sees coming and one that is aimed at the sides, both on this cell and with the same turn, in either order; the computer has just the energy of its dodge skill left. */
  function together(level: 'hard' | 'hell', at: { x: number; z: number }, cell: number, isFirst: boolean) {
    const map = { barrage: 'bombs', cells: [cell], lands: 3, hidden: false };
    return flees(level, 'howitzer', at, [cell], (state) => void (state.computer.energy = 15), ({ salvos: [aimed] }) => (isFirst ? [map, aimed] : [aimed, map]));
  }

  it.each([['hard', true], ['hard', false], ['hell', true], ['hell', false]] as const)('%s does not stay under a roof whose last two points another salvo of that turn and those shells take together (that one first: %s)', (level, isFirst) => {
    range([], undefined, [], [], undefined, roof({ points: 2 }));
    const under = { x: ROOF.x0 + 1.5, z: 26.5 };
    const far = cellOf(ROOF.x1, 26); // no blast there reaches it
    const { hurt, x, z } = together(level, under, far, isFirst);
    expect([hurt, x >= ROOF.x0 && x < ROOF.x1 + 1 && z >= ROOF.z0 && z < ROOF.z1 + 1]).toEqual([[], false]);
  });

  it.each(['hard', 'hell'] as const)('%s does not stay on a span over deep water that they take away together', (level) => {
    range([], undefined, [], [], undefined, strip({ points: 2 }));
    const { hurt } = together(level, { x: ON_SPAN.x - 1.5, z: ON_SPAN.z }, cellOf(48, 12), true);
    expect(hurt).toEqual([]);
  });

  it('hell backs away from the player, but not to a place under it, also when that is the farthest one', () => {
    let seen = 0;
    for (let way = 0; way < 16; way++) {
      const [dx, dz] = [Math.sin((way * Math.PI) / 8), Math.cos((way * Math.PI) / 8)];
      const playerAt = { x: 50.5 - 4 * dx, z: 20.5 - 4 * dz };
      for (let energy = 1; energy <= 30; energy++) { // with little of it no way gets out of the player's reach, and one leads farther than the others
        const free = marked('hell', 'abrams', energy, playerAt, { x: 5.5, z: 5.5 }, { x: 50.5, z: 20.5 });
        const { x, z } = free.after(free.tactician.retreat());
        const { tactician, isHit, after, computer } = marked('hell', 'abrams', energy, playerAt, { x: x + 2.5 * dx, z: z + 2.5 * dz }, { x: 50.5, z: 20.5 }); // reaches where it would go
        if (isHit(computer) || !isHit({ ...computer, x, z })) continue;
        seen++;
        expect(isHit(after(tactician.retreat())), `${way} ${energy}`).toBe(false);
      }
    }
    expect(seen).toBeGreaterThan(50);
  });
});

describe('a copy of a match in sudden death', () => {
  const setup = setupOf('farm', 4);
  const world = mapOf(setup);
  const taken = (s: Snapshot, then?: Snapshot) => (
    readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null && isCopyOf(s, setup, 'farm', world, then)
  );
  const at = (turn: number) => {
    const duel = createDuel(duelOf(setup));
    until(duel, turn);
    return copyOf(duel);
  };
  const somewhere = 20 * MAP_W + 32;

  it.each<[string, number, (s: Snapshot) => void]>([
    ['six shells', DRAWN, ({ state: { salvos: [of] } }) => of.cells.push(of.cells[4])],
    ['four', DRAWN, ({ state: { salvos: [of] } }) => of.cells.pop()],
    ['shells in three places', DRAWN, ({ state: { salvos: [of] } }) => (of.cells = [1, 1, 1, 2, 3].map((n) => somewhere + n))],
    ['shells in two places where nobody is', DRAWN, ({ state: { salvos: [of] } }) => (of.cells = [1, 1, 1, 2, 2].map((n) => somewhere + n))],
    ['shells that nobody has aimed', DRAWN, ({ state: { salvos: [of] } }) => delete of.aimed],
    ['shells that nobody is told of', DRAWN, ({ state: { salvos: [of] } }) => (of.hidden = true)],
    ['a salvo two rounds early', DRAWN - 4, (s) => {
      s.state.salvos = [{ barrage: 'suddenDeath', cells: [1, 1, 1, 1, 1].map((n) => somewhere + n), lands: DRAWN - 2, hidden: false, aimed: true }];
    }],
    ['a first draw two rounds late', DRAWN - 4, (s) => (s.nextSalvos![0] = DRAWN + 4)],
    ['a first draw two rounds early', DRAWN - 6, (s) => (s.nextSalvos![0] = DRAWN - 4)],
  ])('is refused with %s', (_, turn, change) => {
    const s = at(turn);
    expect(taken(s)).toBe(true);
    change(s);
    expect(taken(s)).toBe(false);
  });

  it('is refused with other places than they were drawn for', () => {
    const duel = createDuel(duelOf(setup));
    until(duel, DRAWN);
    const then = copyOf(duel);
    until(duel, DRAWN + 1);
    const s = copyOf(duel);
    expect(taken(s, then)).toBe(true);
    s.state.salvos[0].cells = s.state.salvos[0].cells.map(() => somewhere);
    expect(taken(s, then)).toBe(false);
  });
});

describe('the round on the HUD', () => {
  function shown(lang: Lang, round: number, upright: boolean) {
    const page = install({ rect: upright ? { width: 390, height: 844 } : { width: 844, height: 390 } });
    if (upright) page.root.classList.add('raf-upright');
    setLang(lang);
    const { state } = createSim({ seed: 1, map: 'farm', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell' });
    const hud = createHud(page.root as unknown as HTMLElement, {} as UiHandlers);
    hud.show();
    hud.update({
      player: state.player, computer: state.computer, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, round,
      quietTurns: 0, canAim: false, canDrive: false, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0,
      playerShell: 'shell', shellChangesLeft: 1, computerShell: 'shell',
    } as HudView);
    const [node] = page.root.all('raf-round-count');
    const told = { text: node.textContent, sudden: node.classList.contains('raf-sudden'), hidden: node.hidden, after: page.root.all('raf-centre')[0].children[0].classList.contains('raf-banner') };
    page.reset();
    return told;
  }

  it.each([['en-US', false], ['en-US', true], ['zh-TW', false], ['zh-TW', true]] as const)('is told in %s, upright: %s, and sudden death from round 30 on', (lang, upright) => {
    const [plain, final] = lang === 'en-US' ? ['Round 29', 'Round 30: sudden death'] : ['第 29 輪', '第 30 輪：驟死戰'];
    expect(shown(lang, 29, upright)).toEqual({ text: plain, sudden: false, hidden: false, after: true });
    expect(shown(lang, 30, upright)).toEqual({ text: final, sudden: true, hidden: false, after: true });
    expect(t('hud.round', { round: 12 })).toBe(lang === 'en-US' ? 'Round 12' : '第 12 輪');
    setLang('en-US');
  });

  it('stands in the column under the turn banner, and in the top right corner on an upright screen', () => {
    const css = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]*\.raf-round-count[^{}]*)\{([^{}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(1);
    const upright = rules.filter(([, selector]) => selector.includes('.raf-upright'));
    expect(upright.map(([, , body]) => body).join('')).toMatch(/position: absolute;[\s\S]*right:/);
    for (const [, selector, body] of rules) {
      if (selector.includes('.raf-upright')) expect(body).not.toMatch(/display|z-index|visibility/);
      else expect(body).not.toMatch(/position|display|z-index|visibility/);
    }
    expect(css).toMatch(/\.raf-round-count\.raf-sudden \{[^}]*color: #ffb02e/);
  });
});
