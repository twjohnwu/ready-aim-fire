// Who has caused each impact and each damage, as the rules tell it: a side, or the map, which is the 'field'.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { MatchConfig, Side, SimEvent } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { Perspective } from '../src/net/perspective';
import { duelOf, isCopyOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import type { Barrage } from '../src/sim/barrage';
import { exactAim } from '../src/sim/computer';
import { HOVER_TOP, noHelicopters } from '../src/sim/helicopters';
import { JET_TURNS } from '../src/sim/hydrants';
import type { Builder } from '../src/sim/maps/builder';
import type { Track } from '../src/sim/train';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, land, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import { expectAlike, play, steady } from './lockstep-kit';
import { cellOf, DECK, decks, drawbridge, guns, line, ON_DECK, ON_LOW, playUntil, RANGE, range, SHIP, ship, UNDER_CARGO } from './range';
import { playScript } from './script';
import { copyOf } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const SIDES = ['player', 'computer'] as const;
const STILL = { player: IDLE, computer: IDLE };
const SPOT = cellOf(20, 30); // far from everybody and everything
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });
const otherOf = (side: Side): Side => (side === 'player' ? 'computer' : 'player');
const isTold = (e: SimEvent) => e.type === 'impact' || e.type === 'damage';
const causesOf = (events: SimEvent[]) => events.filter(isTold).map((e) => [e.type, (e as { by?: unknown }).by]);

/** Two humans on the range, whose floor is of grass where it is to burn. */
function duelWith(
  more: Partial<MatchConfig> = {},
  { fuel = [], barrages = [], tracks = [], floor = Block.Dirt, built }: { fuel?: number[]; barrages?: Barrage[]; tracks?: Track[]; floor?: Block; built?: (b: Builder) => void } = {},
): Duel {
  range(barrages, undefined, fuel, tracks, undefined, built);
  const duel = createDuel({
    seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'tiger2', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...more,
  });
  const { kind } = duel.state.terrain;
  kind.forEach((of, cell) => void (of === Block.Wood && (kind[cell] = floor)));
  return duel;
}

/** One fireball of a Molotov of this side comes down right on the vehicle of that one, in its next turn. */
function burn(duel: Duel, by: Side, whom: Side): SimEvent[] {
  waitFor(duel, by);
  const { x, y, z } = duel.state[whom];
  throwAt(duel, by, [{ x, y: y + 3, z }]);
  const copy = copyOf(duel);
  copy.state.projectiles[0].fragment = true;
  duel.load(copy);
  return land(duel);
}

/** Both shoot at nothing until this side is to move. */
const waitFor = (duel: Duel, side: Side) => void playUntil(duel, ({ state }) => state.turn === side && state.phase === 'move');
const turnOf = (turn: number) => ({ state }: Duel) => state.turnNumber >= turn;

describe('what a side shoots', () => {
  it.each(SIDES)('the %s: the impact, and the damage of the hit and of the blast, its own too', (side) => {
    const duel = duelWith();
    waitFor(duel, side);
    const foe = duel.state[otherOf(side)];
    Object.assign(duel.state[side], { x: foe.x + 2.4, z: foe.z });
    const events = throwOnto(duel, side, [{ x: foe.x, y: foe.y + 4, z: foe.z }]);
    expect(ofType(events, 'damage').map((e) => [e.side, e.cause])).toEqual([[otherOf(side), 'direct'], [side, 'blast']]);
    expect(causesOf(events)).toEqual([['impact', side], ['damage', side], ['damage', side]]);
  });

  it.each(SIDES)('the %s: a 1910 shell, and what a fuel tank throws that it breaks', (side) => {
    const duel = duelWith({ playerShell: 'bomb1910', pvp: { computerShell: 'bomb1910' } }, { fuel: [SPOT] });
    waitFor(duel, side);
    Object.assign(duel.state[otherOf(side)], { ...middle(SPOT), x: middle(SPOT).x + 3 });
    const events = throwOnto(duel, side, [{ ...middle(SPOT), y: 3.3 }]);
    expect(ofType(events, 'impact').map(({ shell }) => shell)).toEqual(['bomb1910', 'molotov', 'molotov', 'molotov', 'molotov']);
    expect(ofType(events, 'damage').length).toBeGreaterThan(0);
    expect(new Set(causesOf(events).map(([, by]) => by))).toEqual(new Set([side]));
  });

  it('a beam that is thrown back hurts the one who has fired it, who is the cause', () => {
    const duel = duelWith({ playerShell: 'beam', computerVehicle: 'trebuchet' });
    const { player, computer } = duel.state;
    Object.assign(player, { x: 10.5, z: 30.5 });
    Object.assign(computer, { x: 20.5, z: 30.5 });
    duel.endMove('player');
    const { yaw, pitch } = exactAim(player, computer, 'beam', duel.state.terrain);
    duel.setAim('player', yaw, pitch);
    duel.fire('player');
    const events = duel.step(1 / 60, STILL);
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'player', cause: 'reflect', by: 'player' }]);
  });

  it.each(SIDES)('the %s: the fall of who was on a deck that it has brought down', (side) => {
    const duel = duelWith({}, { built: decks({ points: 1 }) });
    waitFor(duel, side);
    const foe = duel.state[otherOf(side)];
    Object.assign(foe, { x: 23.7, z: 26.2, y: DECK.top, deck: 1 });
    refreshVehicle(foe, duel.state.terrain);
    const events = throwOnto(duel, side, [{ x: 19.4, y: DECK.top + 0.6, z: ON_DECK[0].z }]);
    expect(ofType(events, 'droppedOff').map((e) => e.side)).toEqual([foe.side]);
    expect(ofType(events, 'damage')).toMatchObject([{ side: foe.side, cause: 'fell', by: side }]);
  });

  /** What a Runner suffers that is here under what this side brings down with one shot. */
  function bringDown(side: Side, built: (b: Builder) => void, at: { x: number; z: number }, spot: { x: number; y: number; z: number }) {
    const duel = duelWith({ [side === 'player' ? 'computerVehicle' : 'playerVehicle']: 'runner' }, { built });
    waitFor(duel, side);
    const foe = duel.state[otherOf(side)];
    Object.assign(foe, at);
    refreshVehicle(foe, duel.state.terrain);
    return ofType(throwOnto(duel, side, [spot]), 'damage').map((e) => [e.side, e.cause, e.by]);
  }

  it.each(SIDES)('the %s: what falls on somebody', (side) => {
    expect(bringDown(side, ship(), UNDER_CARGO[0], { x: 26.6, y: SHIP.top + 0.6, z: 25.5 })).toEqual([[otherOf(side), 'fell', side]]);
  });

  it.each(SIDES)('the %s: what crushes a Runner, and then its bike', (side) => {
    // A sign that kills for good: it comes down on a row beside where it hung too.
    const sign = (b: Builder) => {
      const board = b.slab(20, 24, 26, 26, { kind: Block.Wood, bottom: 8, top: 10 });
      b.drop([{ any: true, falls: [board], harm: 'kill', stands: [26, 28].map((z) => b.dormant(20, 24, z, z, { kind: Block.Wood, height: 5 })) }]);
    };
    expect(bringDown(side, sign, { x: 22.5, z: 26.5 }, { x: 20.5, y: 10.6, z: 26.5 })).toEqual(Array(2).fill([otherOf(side), 'crushed', side]));
  });

  /** Only one helicopter hovers, over this cell of the runway, and this side shoots it down; the other one is under it, or not. */
  function shootDown(side: Side, isUnder: boolean): SimEvent[] {
    const over = cellOf(14, 20);
    const duel = createDuel({ seed: 1, map: 'airport', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { state } = duel;
    waitFor(duel, side);
    state.helicopters = { ...noHelicopters(), up: [{ cell: over, bomb: null }], next: null };
    state.salvos = [];
    if (isUnder) Object.assign(state[otherOf(side)], middle(over));
    refreshVehicle(state[otherOf(side)], state.terrain);
    return throwOnto(duel, side, [{ ...middle(over), y: HOVER_TOP + 0.05, vel: { x: 0, y: -3, z: 0 } }]);
  }

  it.each(SIDES)('the %s: the impact on a helicopter', (side) => {
    expect(ofType(shootDown(side, false), 'impact')).toMatchObject([{ slab: Block.Metal, by: side }]);
  });

  it.each(SIDES)('the %s: the damage of a helicopter that comes down on somebody', (side) => {
    expect(ofType(shootDown(side, true), 'damage')).toMatchObject([{ side: otherOf(side), cause: 'fell', by: side }]);
  });

  it('in a match against the computer each side has its own', () => {
    for (const seed of [1, 2, 3]) {
      let turn: Side = 'player';
      const seen = new Set<unknown>();
      playScript({ seed, map: 'forest', playerVehicle: 'abrams', computerVehicle: 'tiger2' }, IDLE, (_sim, events) => {
        for (const e of events) {
          if (e.type === 'fired') turn = e.side;
          if (e.type !== 'impact') continue;
          expect(e.by, `seed ${seed}`).toBe(e.barrage === undefined ? turn : 'field');
          seen.add(e.by);
        }
      });
      expect([...seen], `seed ${seed}`).toEqual(expect.arrayContaining([...SIDES]));
    }
  });
});

describe('what the map does', () => {
  it('the salvos of Battlefield', () => {
    const duel = createDuel({ seed: 3, map: 'battlefield', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const { state } = duel;
    playUntil(duel, () => state.salvos.length > 0);
    const [{ cells, lands }] = state.salvos;
    playUntil(duel, () => state.turnNumber === lands - 1 && state.phase === 'flight' && state.projectiles.length === 0);
    Object.assign(state.computer, middle(cells[0]));
    const landed = playUntil(duel, turnOf(lands));
    const shells = ofType(landed, 'impact').filter(({ barrage }) => barrage !== undefined);
    expect(shells.length).toBe(cells.length);
    expect(shells.every(({ by }) => by === 'field')).toBe(true);
    const hurt = ofType(landed, 'damage').filter(({ cause }) => cause === 'salvo');
    expect(hurt.length).toBeGreaterThan(0);
    expect(hurt.every(({ by }) => by === 'field')).toBe(true);
  });

  it('what a fuel tank throws that a salvo breaks, and the fire of it, though it flies in the turn of a side', () => {
    const seen: unknown[] = [];
    for (let seed = 1; seed <= 20 && !seen.includes('burn'); seed++) {
      const duel = duelWith({ seed }, { fuel: [SPOT], barrages: [guns([SPOT], { rounds: [2, 2] })] });
      const { state } = duel;
      playUntil(duel, () => state.salvos.length > 0);
      const { lands } = state.salvos[0];
      playUntil(duel, () => state.turnNumber === lands - 1 && state.phase === 'flight' && state.projectiles.length === 0);
      Object.assign(state.computer, { ...middle(SPOT), x: middle(SPOT).x + 3.5 });
      const events = playUntil(duel, turnOf(lands + 2));
      const balls = ofType(events, 'impact').filter(({ shell }) => shell === 'molotov');
      expect(balls.map(({ by }) => by)).toEqual(Array(4).fill('field'));
      for (const e of ofType(events, 'damage')) {
        expect([e.cause, e.by]).toEqual([e.cause, 'field']);
        seen.push(e.cause);
      }
    }
    expect(seen).toEqual(expect.arrayContaining(['salvo', 'burn']));
  });

  it('what falls by a salvo', () => {
    const duel = duelWith({}, { barrages: [guns([cellOf(20, 26), cellOf(24, 26)])], built: ship() });
    playUntil(duel, ({ state }) => state.turnNumber === 2 && state.phase === 'flight' && state.projectiles.length === 0);
    Object.assign(duel.state.computer, UNDER_CARGO[0]);
    const events = playUntil(duel, turnOf(3));
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', cause: 'fell', by: 'field' }]);
  });

  it('a train', () => {
    const duel = duelWith({}, { tracks: [line()] });
    playUntil(duel, turnOf(4));
    Object.assign(duel.state.computer, middle(cellOf(30, 34)));
    const events = playUntil(duel, turnOf(5));
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', cause: 'train', by: 'field' }]);
  });

  it('a drawbridge that opens', () => {
    range([], undefined, [], [], Block.Wood, drawbridge());
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const { state } = duel;
    playUntil(duel, () => (state.passage?.openings.length ?? 0) > 0);
    const [{ opens }] = state.passage!.openings;
    playUntil(duel, turnOf(opens - 1));
    Object.assign(state.player, ON_LOW);
    const events = playUntil(duel, turnOf(opens));
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'player', cause: 'bridge', by: 'field' }]);
  });
});

describe('a fire', () => {
  const ticks = (events: SimEvent[]) => ofType(events, 'damage').filter(({ cause }) => cause === 'burn').map(({ side, by }) => [side, by]);
  const molotovs = { playerShell: 'molotov', pvp: { computerShell: 'molotov' } } as const;

  it.each(SIDES)('that the %s has lit is its own in every turn in which it burns, of either side', (side) => {
    const duel = duelWith(molotovs);
    const foe = otherOf(side);
    burn(duel, side, foe);
    const { turnNumber } = duel.state;
    expect(duel.state[foe].burnStacks).toBe(1);
    expect(ticks(playUntil(duel, turnOf(turnNumber + 5)))).toEqual(Array(4).fill([foe, side]));
  });

  it('on the ground is of who has lit that, and of the map where nobody has', () => {
    for (const by of ['player', undefined] as const) {
      const duel = duelWith({}, { floor: Block.Grass });
      const { state } = duel;
      playUntil(duel, turnOf(2));
      state.burning = [{ cell: cellOf(Math.floor(state.player.x), Math.floor(state.player.z)), until: 4, ...(by && { by }) }];
      expect(ticks(playUntil(duel, turnOf(4)))).toEqual(Array(2).fill(['player', by ?? 'field']));
    }
  });

  it('that somebody else feeds stays of who has lit it, until it is out', () => {
    const duel = duelWith(molotovs);
    burn(duel, 'player', 'player');
    burn(duel, 'computer', 'player');
    expect(duel.state.player.burnStacks).toBe(2);
    expect(new Set(ticks(playUntil(duel, turnOf(8))).map(([, by]) => by))).toEqual(new Set(['player']));
    expect(duel.state.player.burnStacks).toBe(0);
    burn(duel, 'computer', 'player');
    expect(new Set(ticks(playUntil(duel, turnOf(11))).map(([, by]) => by))).toEqual(new Set(['computer']));
  });

  it('is of the same side in a match that goes on from a copy', () => {
    const [one, two] = [duelWith(molotovs), duelWith(molotovs)];
    burn(one, 'player', 'computer');
    expect(copyOf(one).shots.fires).toEqual({ computer: 'player' });
    two.load(copyOf(one));
    expect(two.hash()).toBe(one.hash());
    expect(ticks(playUntil(two, turnOf(3)))).toEqual(Array(2).fill(['computer', 'player']));
  });
});

describe('the hash', () => {
  it('differs when nothing but who has lit a fire does', () => {
    const duel = duelWith({ playerShell: 'molotov', pvp: { computerShell: 'molotov' } });
    burn(duel, 'player', 'computer');
    const copy = copyOf(duel);
    const hashOf = (by: Side) => {
      const other = duelWith();
      other.load({ ...structuredClone(copy), shots: { ...structuredClone(copy.shots), fires: { computer: by } } });
      return other.hash();
    };
    expect(copy.shots.fires).toEqual({ computer: 'player' });
    expect(hashOf('player')).toBe(duel.hash());
    expect(hashOf('computer')).not.toBe(duel.hash());
  });
});

describe('between two devices', () => {
  const setup: MatchSetup = {
    seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'molotov' }, computer: { vehicle: 'tiger2', shell: 'molotov' },
  };
  const isRead = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: structuredClone(s) }) !== null;

  /**
   * A match that goes on from here by inputs that are kept, as both devices have them. `looks`: whether a copy of it as it is by then passes
   * the look at it alone, the one from here, and all that a guest does who had the match alike here, which reckons it again.
   */
  function goOn(duel: Duel, match: MatchSetup) {
    const then = copyOf(duel);
    const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
    let tick = 0;
    return {
      then,
      step: (of: Partial<Record<Side, TickInput>> = {}) => {
        for (const side of SIDES) inputs[side].set(tick, of[side] ?? {});
        return repeatTick(duel, inputs, tick++);
      },
      looks: (s: Snapshot) => {
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: { tick: 0, match: then }, inputs, repairDue: true });
        return [isRead(s), isCopyOf(s, match, match.map!, undefined, then), guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(s) })];
      },
    };
  }
  /** The one cell with grass, for range(), and the computer on it while it burns by the player. */
  const LAWN = cellOf(26, 30);
  const lawn = (b: Builder): void => b.land(26, 26, 30, 30, 3, Block.Grass);
  const putOnFire = ({ state }: Duel, until: number) => {
    Object.assign(state.computer, middle(LAWN));
    refreshVehicle(state.computer, state.terrain);
    state.burning = [{ cell: LAWN, until, by: 'player' }];
  };
  const withFire = (s: Snapshot, by: Side): Snapshot => ({ ...s, shots: { ...s.shots, fires: { computer: by } } });

  it('the second one has the sides turned, and not the field', () => {
    const { state } = duelWith();
    const view = new Perspective(state, 'computer');
    const impact = { type: 'impact', pos: { x: 1, y: 2, z: 3 }, shell: 'shell', on: 'ground', radius: 2 } as const;
    const damage = { type: 'damage', side: 'player', amount: 1, cause: 'blast', part: null, crit: false, halved: false, hpAfter: 1 } as const;
    for (const [by, seen] of [['player', 'computer'], ['computer', 'player'], ['field', 'field']] as const) {
      expect(view.event({ ...impact, by })).toEqual({ ...impact, by: seen });
      expect(view.event({ ...impact, by, on: 'vehicle', struck: 'player' })).toEqual({ ...impact, by: seen, on: 'vehicle', struck: 'computer' });
      expect(view.event({ ...damage, by })).toEqual({ ...damage, by: seen, side: 'computer' });
      expect(new Perspective(state, 'player').event({ ...damage, by })).toEqual({ ...damage, by });
    }
  });

  it('a copy tells whose fire it is just of who burns, by a side that can have lit it', () => {
    range([]);
    const duel = createDuel(duelOf(setup));
    burn(duel, 'player', 'computer');
    const fits = (change: (s: Snapshot) => void, then?: Snapshot) => {
      const s = copyOf(duel);
      change(s);
      return [isRead(s), isCopyOf(s, setup, RANGE, undefined, then)];
    };
    expect(fits(() => {})).toEqual([true, true]);
    expect(fits(({ shots }) => delete shots.fires)[0]).toBe(false);
    expect(fits(({ shots }) => (shots.fires = {}))[0]).toBe(false);
    expect(fits(({ shots }) => (shots.fires!.player = 'player'))[0]).toBe(false); // it does not burn
    expect(fits(({ shots }) => Object.assign(shots.fires!, { computer: 'map' }))[0]).toBe(false);
    expect(fits(({ shots }) => Object.assign(shots.fires!, { nobody: 'player' }))[0]).toBe(false);
    expect(fits(({ shots }) => (shots.fires!.computer = 'computer'))[0]).toBe(false); // it has yet to fire
    expect(fits(({ shots }) => (shots.fires!.computer = 'field'))).toEqual([false, false]); // and nothing else has lit it
    const then = copyOf(duel);
    playUntil(duel, turnOf(3));
    expect(fits(() => {}, then)).toEqual([true, true]);
    expect(fits(({ shots }) => (shots.fires!.computer = 'computer'), then)).toEqual([true, false]); // it burns on, and was the player's
    expect(fits(({ shots }) => (shots.fires!.computer = 'field'), then)).toEqual([true, false]);
  });

  it('a copy with a fire of the map is taken', () => {
    const match: MatchSetup = { ...setup, player: { vehicle: 'abrams', shell: 'shell' }, computer: { vehicle: 'tiger2', shell: 'shell' } };
    let taken = 0;
    for (let seed = 1; seed <= 20 && taken === 0; seed++) {
      range([guns([SPOT], { rounds: [2, 2] })], undefined, [SPOT], [], Block.Dirt);
      const duel = createDuel(duelOf({ ...match, seed }));
      const { state } = duel;
      playUntil(duel, () => state.salvos.length > 0);
      const { lands } = state.salvos[0];
      playUntil(duel, () => state.turnNumber === lands - 1 && state.phase === 'flight' && state.projectiles.length === 0);
      Object.assign(state.computer, { ...middle(SPOT), x: middle(SPOT).x + 3.5 });
      const { step, looks } = goOn(duel, { ...match, seed });
      stepWhile(() => state.turnNumber < lands || state.projectiles.length > 0, () => {
        step();
        const s = copyOf(duel);
        if (s.shots.fires?.computer !== 'field') return;
        expect(looks(s), `seed ${seed}`).toEqual([true, true, true]);
        taken++;
      });
    }
    expect(taken).toBeGreaterThan(0);
  });

  it('another owner of a fire that burning ground has fed in its last turn is refused by the replay alone', () => {
    range([], undefined, [], [], Block.Dirt, lawn);
    const duel = createDuel(duelOf(setup));
    burn(duel, 'computer', 'computer');
    playUntil(duel, turnOf(5));
    const { state } = duel;
    expect(state.computer.burnTurnsLeft).toBe(1);
    putOnFire(duel, 8);
    const { step, looks } = goOn(duel, setup);
    step({ player: { acts: ['endMove', { aim: [0, 1] }, 'fire'] } });
    stepWhile(() => state.turnNumber < 6, () => void step());
    const s = copyOf(duel);
    expect([s.state.computer.burnStacks, s.state.computer.burnTurnsLeft, s.shots.fires]).toEqual([2, 3, { computer: 'computer' }]);
    expect(looks(s)).toEqual([true, true, true]);
    expect(looks(withFire(s, 'player'))).toEqual([true, true, false]);
  });

  it('both are told the same in a match on a map that fires, each from its own side', () => {
    const played = play({ ...setup, map: 'battlefield', seed: 5 }, [steady(16), steady(33)]);
    expectAlike(played);
    const [host, guest] = played.events.map((events) => events.filter(isTold));
    const causes = new Set(causesOf(host).map(([, by]) => by));
    expect(causes).toEqual(new Set(['player', 'computer', 'field']));
    const turned = (by: unknown) => (by === 'field' ? by : otherOf(by as Side));
    expect(causesOf(guest)).toEqual(causesOf(host).map(([type, by]) => [type, turned(by)]));
  });

  it('whose fire it is goes with it: a wreck has none, nor has who is out or has split', () => {
    range([]);
    const duel = createDuel(duelOf(setup));
    burn(duel, 'player', 'computer');
    expect(copyOf(duel).shots.fires).toEqual({ computer: 'player' });
    const split = createDuel(duelOf({ ...setup, computer: { vehicle: 'runner', shell: 'molotov' } }));
    burn(split, 'player', 'computer');
    Object.assign(split.state.computer, { hp: 1 });
    playUntil(split, turnOf(2));
    expect([split.state.computer.id, split.state.computer.burnStacks, copyOf(split).shots.fires]).toEqual(['runnerBike', 0, undefined]);

    Object.assign(duel.state.computer, { hp: 1 });
    playUntil(duel, ({ state }) => state.phase === 'over'); // by the fire
    const { computer } = duel.state;
    expect([computer.hp, computer.burnStacks]).toEqual([0, 1]);
    const s = copyOf(duel);
    expect(s.shots.fires).toBeUndefined();
    expect([isRead(s), isCopyOf(s, setup, RANGE)]).toEqual([true, true]);
    s.shots.fires = { computer: 'player' };
    expect(isRead(s)).toBe(false);
  });

  describe('on a map with a hydrant', () => {
    const match: MatchSetup = { ...setup, computer: { vehicle: 'abrams', shell: 'molotov' } };
    const begun = () => {
      range([], undefined, [], [], Block.Dirt, (b) => void b.hydrants.push(SPOT));
      const duel = createDuel(duelOf(match));
      burn(duel, 'player', 'computer');
      return duel;
    };
    const burst = (duel: Duel) => {
      throwOnto(duel, 'computer', [{ ...middle(SPOT), y: 3.5 }]);
      expect(duel.state.hydrants!.jets).toEqual([{ cell: SPOT, until: 2 + JET_TURNS }]);
    };
    const isGood = (s: Snapshot, then: Snapshot) => isRead(s) && isCopyOf(s, match, RANGE, undefined, then);

    it.each([false, true])('a fire that goes on is still of who lit it, which the replay alone knows where water runs elsewhere (%s)', (runs) => {
      const duel = begun();
      const first = copyOf(duel);
      playUntil(duel, turnOf(2));
      if (runs) burst(duel);
      playUntil(duel, turnOf(3));
      const { then, step, looks } = goOn(duel, match);
      step();
      const s = copyOf(duel);
      expect([s.state.turnNumber, s.state.computer.burnTurnsLeft, s.shots.fires]).toEqual([3, 2, { computer: 'player' }]);
      expect([looks(s), looks(withFire(s, 'computer'))]).toEqual([[true, true, true], [true, runs, false]]);
      playUntil(duel, turnOf(4));
      const later = copyOf(duel);
      for (const before of [then, first]) expect([isGood(later, before), isGood(withFire(later, 'computer'), before)]).toEqual([true, runs]);
    });

    it('one that is put out on a way that leads back, with the energy for it from a fuel tank, and lit anew there by the other side is of that one', () => {
      /** From there through the water and back, with so much energy to begin with. */
      const round = (energy: number) => {
        range([], undefined, [cellOf(24, 30)], [], Block.Dirt, (b) => {
          b.hydrants.push(SPOT);
          lawn(b);
        });
        const duel = createDuel(duelOf(match));
        burn(duel, 'computer', 'computer');
        throwOnto(duel, 'player', [{ ...middle(SPOT), y: 3.5 }]);
        playUntil(duel, turnOf(4));
        const { state } = duel;
        const { computer } = state;
        computer.energy = energy;
        putOnFire(duel, 6);
        const on = goOn(duel, match);
        let steps = 0;
        stepWhile(() => computer.burnStacks > 0, () => void (on.step({ computer: { drive: [-1, 0] } }), steps++), 'no water', 600);
        for (let i = 0; i < steps; i++) on.step({ computer: { drive: [1, 0] } });
        on.step({ computer: { acts: ['endMove'] } });
        return { ...on, s: copyOf(duel) };
      };
      const { then, looks, s } = round(round(100).s.state.computer.energy); // it is full again by the tank, so what is left does not go by what it began with
      const [was, is] = [then.state.computer, s.state.computer];
      expect([is.x, is.z, is.energy, s.state.turnNumber]).toEqual([was.x, was.z, was.energy, then.state.turnNumber]);
      expect([then.state.fuel.length, s.state.fuel.length, then.shots.fires, s.shots.fires]).toEqual([1, 0, { computer: 'computer' }, { computer: 'player' }]);
      expect(looks(s)).toEqual([true, true, true]);
    });

    it('one that is put out on the way and lit anew is of who did that', () => {
      const duel = begun();
      playUntil(duel, turnOf(2));
      burst(duel);
      playUntil(duel, turnOf(4));
      const { computer, terrain } = duel.state;
      Object.assign(computer, { x: 26.5, z: 30.5 });
      refreshVehicle(computer, terrain);
      const then = copyOf(duel);
      expect(then.shots.fires).toEqual({ computer: 'player' });
      stepWhile(() => computer.burnStacks > 0, () => void duel.step(1 / 60, { player: IDLE, computer: { x: -1, z: 0 } }), 'no water', 600);
      expect(copyOf(duel).shots.fires).toBeUndefined();
      burn(duel, 'computer', 'computer');
      const s = copyOf(duel);
      expect([s.state.turnNumber, s.shots.fires]).toEqual([4, { computer: 'computer' }]);
      expect(isGood(s, then)).toBe(true);
    });
  });

  it('a fire that is under way keeps its cause over a repair', () => {
    range([]);
    const snaps: Snapshot[] = [];
    const after: SimEvent[][] = [[], []];
    let [isKept, isOff] = [false, false];
    const { matches: [host, guest] } = play({ ...setup, seed: 1 }, [steady(16), steady(16)], {}, ([one, two]) => {
      if (!isKept) {
        isKept = true; // before either has stepped
        [one, two].forEach((match, i) => {
          const step = match.step.bind(match);
          match.step = (...of) => {
            const told = step(...of);
            if (two.repairs > 0) after[i].push(...told);
            return told;
          };
        });
      }
      const { computer, phase } = one.rules.state;
      if (isOff || computer.burnTurnsLeft !== 3 || phase !== 'move' || two.rules.state.phase !== 'move') return;
      isOff = true;
      two.rules.state.player.hp -= 1; // from here on the two differ
    }, (m) => void (m.t === 'snap' && snaps.push(structuredClone(m.s))));
    expect(snaps.map(({ state, shots }) => [state.computer.burnStacks, shots.fires])).toEqual([[1, { computer: 'player' }]]);
    expect([host.mismatches, guest.repairs, host.rules.hash() === guest.rules.hash()]).toEqual([1, 1, true]);
    const [told, heard] = after.map((of) => ofType(of, 'damage').filter(({ cause }) => cause === 'burn').map(({ side, by }) => [side, by]));
    expect(told.length).toBeGreaterThan(0);
    expect(told).toEqual(told.map(() => ['computer', 'player'])); // the player has lit it
    expect(heard).toEqual(told.map(() => ['player', 'computer'])); // and the second one has the sides turned
  });
});
