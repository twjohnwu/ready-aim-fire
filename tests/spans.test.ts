// The spans of bridges: what takes points off them, how one falls, in what order that comes, and what the computer makes of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W } from '../src/contract';
import type { Difficulty, MatchConfig, ShellId, Side, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createDuel, createSim, type Duel } from '../src/sim';
import { createMatch } from '../src/sim/match';
import { BUILDING_POINTS } from '../src/sim/collapse';
import { exactAim } from '../src/sim/computer';
import type { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { pointsLeft, spanAt, spanStage } from '../src/sim/span';
import { Tactician } from '../src/sim/tactics';
import { digCrater } from '../src/sim/terrain';
import { drive } from '../src/sim/vehicle';
import { changed, IDLE, ofType, stepWhile, throwOnto, type Spot } from './helpers';
import { cellOf, HOUSE, ON_FIRM, ON_SPAN, RANGE, range, STRIP, strip } from './range';

afterEach(() => void vi.restoreAllMocks());

function field(more: (b: Builder) => void = strip(), config: Partial<MatchConfig> = {}, fuel: number[] = []): Duel {
  range([], undefined, fuel, [], Block.Wood, more);
  return createDuel({
    seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' }, ...config,
  });
}

const put = (v: VehicleState, { x, z }: { x: number; z: number }) => void Object.assign(v, { x, z });
const over = ({ x, z }: { x: number; z: number }, y = 3.6): Spot => ({ x, y, z });
const FAR = { x: 48.5, z: ON_SPAN.z }; // on the span, out of the blast on who stands at EDGE
const EDGE = { x: 43.7, z: ON_SPAN.z };
/** Fires at nothing until it is the turn of this side. */
function toTurn(duel: Duel, side: Side): Duel {
  const { state } = duel;
  if (state.turn !== side) {
    duel.endMove(state.turn);
    duel.setAim(state.turn, Math.PI, 0.3);
    duel.fire(state.turn);
    stepWhile(() => state.turn !== side, () => void duel.step(1 / 60, { player: IDLE, computer: IDLE }));
  }
  return duel;
}
const at = (events: SimEvent[], ...types: SimEvent['type'][]) => events.map(({ type }) => type).filter((type) => types.includes(type));

describe('the points of a span', () => {
  it('are as many as those of a building unless the map says otherwise', () => {
    expect(field().state.spans!.map(({ points }) => points)).toEqual([BUILDING_POINTS, 3]);
    expect(field(strip({ points: 6 })).state.spans![0].points).toBe(6);
  });

  it.each<[VehicleId, ShellId]>([
    ['howitzer', 'shell'], ['howitzer', 'boulder'], ['howitzer', 'bomb1910'], ['mangonel', 'bomb1910'], ['mangonel', 'shell'],
    ['howitzer', 'lance'], ['howitzer', 'rooster'], ['howitzer', 'molotov'], ['howitzer', 'mjolnir'], ['howitzer', 'sword'],
  ])('one throw takes as many off it as off a building: %s, %s', (playerVehicle, playerShell) => {
    const spots = (p: { x: number; z: number }, y: number) => [0, 0.2, 0.4].map((d) => over({ x: p.x + d, z: p.z }, y));
    const onSpan = field(undefined, { playerVehicle, playerShell });
    throwOnto(onSpan, 'player', spots(ON_SPAN, 3.6));
    const onHouse = field(undefined, { playerVehicle, playerShell });
    throwOnto(onHouse, 'player', spots({ x: HOUSE.x0 + 4, z: HOUSE.z0 + 2 }, 8.6));
    expect(onSpan.save().spans[0]).toBe(onHouse.save().lost[0]);
    expect(onHouse.save().spans).toEqual([0, 0]);
  });

  it('go down with every throw, and it stands with all of its cells until none is left', () => {
    const duel = field();
    const { state } = duel;
    const [span] = state.spans!;
    const stages = [spanStage(span)];
    const events: SimEvent[] = [];
    for (const side of ['player', 'computer', 'player'] as const) {
      events.push(...throwOnto(duel, side, [over(ON_SPAN)]));
      stages.push(spanStage(span));
      if (pointsLeft(span) > 0) {
        expect(span.cells.every((cell) => state.terrain.height[cell] === 3 && state.terrain.kind[cell] === Block.Stone && !state.terrain.crater[cell])).toBe(true);
        expect(spanAt(state, ON_SPAN)).toBe(span);
      }
    }
    expect(stages).toEqual(['whole', 'cracked', 'bitten', 'fallen']);
    expect(ofType(events, 'spanHit')).toEqual([{ type: 'spanHit', cells: span.cells, left: 2 }, { type: 'spanHit', cells: span.cells, left: 1 }]);
    expect(at(events, 'terrainChanged', 'spanFell')).toEqual(['terrainChanged', 'spanFell']);
    expect(ofType(events, 'terrainChanged')).toEqual([changed(state.terrain, [...span.cells])]);
    expect(span.cells.every((cell) => state.terrain.kind[cell] === Block.Water && state.terrain.height[cell] === 2)).toBe(true);
    expect(spanAt(state, ON_SPAN)).toBe(null);
    throwOnto(duel, 'computer', [over(ON_SPAN, 2.6)]); // it is water, and nothing more
    expect(duel.save().spans).toEqual([3, 0]);
  });

  it('nothing takes any off an unbreakable one, which no shot digs either', () => {
    const duel = field(undefined, { playerShell: 'bomb1910' });
    const { state } = duel;
    const events = throwOnto(duel, 'player', [over(ON_FIRM)]);
    expect(duel.save().spans).toEqual([0, 0]);
    expect(at(events, 'spanHit', 'spanFell')).toEqual([]);
    const decks = state.spans!.flatMap(({ cells }) => cells);
    expect(ofType(events, 'terrainChanged').flatMap(({ cells }) => cells).filter((cell) => decks.includes(cell))).toEqual([]); // the banks are dug
    expect(spanAt(state, ON_FIRM)).toBe(state.spans![1]);
  });

  it('the bank beside a deck is dug, but never so deep that the way onto it is cut', () => {
    const duel = field(undefined, { playerShell: 'bomb1910' });
    const { state } = duel;
    throwOnto(duel, 'player', [over({ x: STRIP.x0 - 1.5, z: ON_FIRM.z })]);
    expect(state.terrain.crater[cellOf(STRIP.x0 - 1, 26)]).toBe(1);
    const v = { ...state.player, x: STRIP.x0 - 3.5, z: ON_FIRM.z, y: 1, energy: 100 };
    v.y = state.terrain.height[cellOf(39, 26)];
    for (let i = 0; i < 400; i++) drive(v, state.computer, state.terrain, 1, 0, 1 / 60);
    expect(v.x).toBeGreaterThan(STRIP.x0 + 2);
  });

  it('a crater is as it ever was on a map without spans', () => {
    const world = { terrain: { height: new Uint8Array(2560).fill(3), kind: new Uint8Array(2560), crater: new Uint8Array(2560) }, ground: new Uint8Array(2560).fill(3) };
    digCrater(world, 20.5, 20.5, true);
    expect(world.terrain.height[20 * MAP_W + 20]).toBe(1);
  });
});

describe('a span that falls', () => {
  it('takes both vehicles on it, and the side whose turn it is has won, as when both are shot', () => {
    for (const side of ['player', 'computer'] as const) {
      const duel = toTurn(field(strip({ points: 1 })), side);
      put(duel.state.player, EDGE);
      put(duel.state.computer, { x: 46.7, z: 11 });
      const events = throwOnto(duel, side, [over({ x: 48.9, z: 8.2 })]);
      expect(ofType(events, 'damage').map((e) => [e.side, e.cause])).toEqual([[side === 'player' ? 'computer' : 'player', 'drowned'], [side, 'drowned']]);
      expect([duel.state.player.hp, duel.state.computer.hp, duel.state.winner]).toEqual([0, 0, side]);
      expect(ofType(events, 'over').length).toBe(1);
      vi.restoreAllMocks();
    }
  });

  it('does so after the blast that broke it, and nobody has won before both have landed', () => {
    const duel = toTurn(field(strip({ points: 1 })), 'computer');
    const { player, computer } = duel.state;
    put(computer, { x: 47, z: ON_SPAN.z }); // on the span, in the blast
    put(player, { x: 50.6, z: ON_SPAN.z }); // on the bank, in the blast too
    player.hp = 100;
    const events = throwOnto(duel, 'computer', [over({ x: 48.9, z: ON_SPAN.z })]);
    expect(at(events, 'damage', 'spanFell', 'over')).toEqual(['damage', 'damage', 'spanFell', 'damage', 'over']);
    expect(ofType(events, 'damage').map((e) => [e.side, e.cause])).toEqual([['player', 'blast'], ['computer', 'blast'], ['computer', 'drowned']]);
    expect(duel.state.winner).toBe('computer'); // both at nothing in its own turn
  });

  it('a wreck that the blast has made does not drown again', () => {
    const duel = field(strip({ points: 1 }));
    put(duel.state.computer, { x: 47, z: ON_SPAN.z });
    duel.state.computer.hp = 100;
    const events = throwOnto(duel, 'player', [over({ x: 48.9, z: ON_SPAN.z })]);
    expect(ofType(events, 'damage').map(({ cause }) => cause)).toEqual(['blast']);
    expect([duel.state.winner, duel.save().spans[0]]).toEqual(['player', 1]);
  });

  it('takes along what stands and lies on it, and the fuel tanks burst as over a crater', () => {
    const tank = cellOf(44, 12);
    const duel = field((b) => {
      strip({ points: 1 })(b);
      b.fill(47, 48, 8, 8, 8, Block.Brick);
      b.scenery.push({ kind: 'bush', cell: cellOf(43, 8) });
    }, {}, [tank]);
    const { state } = duel;
    state.obstacles = [{ kind: 'sword', cell: cellOf(43, 10) }];
    const events = throwOnto(duel, 'player', [over({ x: 48.5, z: 11.5 })]);
    expect([state.fuel, state.obstacles, state.scenery, state.cracked]).toEqual([[], [], [], []]);
    expect(ofType(events, 'fuelBroken')).toEqual([{ type: 'fuelBroken', cell: tank }]);
    expect(at(events, 'swordBroken', 'sceneryBroken', 'fuelBroken', 'spanFell')).toEqual(['swordBroken', 'sceneryBroken', 'fuelBroken', 'spanFell']);
    expect(state.spans![0].cells.every((cell) => state.terrain.kind[cell] === Block.Water)).toBe(true);
  });

  it('two that one bomb breaks fall together before anybody drops', () => {
    const duel = field((b) => {
      b.deepWater(43, 48, 0, 39);
      b.span(43, 45, 8, 12, { kind: Block.Stone, points: 2 });
      b.span(46, 48, 8, 12, { kind: Block.Stone, points: 3 });
    }, { playerShell: 'bomb1910' });
    const { state } = duel;
    put(state.computer, { x: 44.5, z: 10.5 });
    const events = throwOnto(duel, 'player', [over({ x: 47.5, z: 10.5 })]);
    expect(at(events, 'spanFell', 'over')).toEqual(['spanFell', 'spanFell', 'over']);
    expect(ofType(events, 'terrainChanged').at(-1)!.cells).toEqual(state.spans!.flatMap(({ cells }) => cells)); // both at once
    expect(ofType(events, 'damage').map(({ cause }) => cause)).toEqual(['blast', 'drowned']);
  });

  it('is saved, hashed and loaded as it is', () => {
    const duel = field();
    throwOnto(duel, 'player', [over(ON_SPAN)]);
    const cracked = structuredClone(duel.save());
    const other = field();
    expect(other.hash()).not.toBe(duel.hash());
    other.load(cracked);
    expect([other.hash(), other.state.spans![0].lost]).toEqual([duel.hash(), 1]);
    for (const side of ['computer', 'player'] as const) for (const one of [duel, other]) throwOnto(one, side, [over(ON_SPAN)]);
    expect([other.hash(), spanStage(other.state.spans![0])]).toEqual([duel.hash(), 'fallen']);
    const back = structuredClone(duel.save());
    const third = field();
    third.load(back);
    expect([third.hash(), third.state.spans!.map(({ lost }) => lost), third.save()]).toEqual([duel.hash(), [3, 0], back]);
    third.load(cracked); // and back again
    expect([third.state.terrain.kind[cellOf(46, 10)], third.state.spans![0].lost]).toEqual([Block.Stone, 1]);
  });
});

describe('the bombs of a Mangonel, which go off in one step', () => {
  const FAR_ROWS = { x: 46.5, z: 26.5 };
  function volley(more: { fuel?: number[] } = {}) {
    const duel = field((b) => {
      b.deepWater(43, 48, 0, 39);
      for (const z of [8, 24]) b.span(43, 48, z, z + 4, { kind: Block.Stone, points: 1 });
    }, { playerVehicle: 'mangonel', playerShell: 'bomb1910' }, more.fuel);
    put(duel.state.player, ON_SPAN);
    put(duel.state.computer, FAR_ROWS);
    return duel;
  }

  it('all do what they do before anybody has won: with both drowned by two of them the side whose turn it is wins', () => {
    for (const spots of [[over(ON_SPAN), over(FAR_ROWS)], [over(FAR_ROWS), over(ON_SPAN)]]) {
      const duel = volley();
      const events = throwOnto(duel, 'player', spots);
      expect(ofType(events, 'damage').filter(({ cause }) => cause === 'drowned').length).toBe(2);
      expect([duel.state.player.hp, duel.state.computer.hp, duel.state.winner]).toEqual([0, 0, 'player']);
      expect(events.at(-1)).toEqual({ type: 'over', winner: 'player' });
      expect([ofType(events, 'over').length, duel.save().shots.payloads]).toEqual([1, []]);
      vi.restoreAllMocks();
    }
  });

  it('do not hurt a wreck that one before them has made, nor scatter fuel once the match is lost', () => {
    const duel = volley({ fuel: [cellOf(51, 26)] });
    const { state } = duel;
    put(state.computer, { x: 53.5, z: 26.5 });
    state.computer.hp = 1;
    const beside = over({ x: 53.5, z: 29.5 });
    const events = throwOnto(duel, 'player', [beside, over({ x: 51.5, z: 28.5 }), beside]);
    expect(ofType(events, 'impact').length).toBeGreaterThanOrEqual(4);
    expect(ofType(events, 'damage').length).toBe(1);
    expect([state.winner, state.projectiles, duel.save().shots.payloads]).toEqual(['player', [], []]);
  });
});

describe('what the computer makes of a span', () => {
  const SMART = ['hard', 'hell'] as const;
  function thinks(difficulty: Difficulty, more = strip(), config: Partial<MatchConfig> = {}) {
    range([], undefined, [], [], Block.Wood, more);
    const { state } = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', difficulty, ...config });
    const tactician = difficulty === 'easy' ? null : new Tactician(difficulty, state, mulberry32(1), new Uint8Array(2560).fill(3));
    return { state, tactician };
  }
  const endOf = (state: ReturnType<typeof thinks>['state'], plan: { x: number; z: number; distance: number } | null) => {
    const v = { ...state.computer };
    if (plan) for (let left = plan.distance; left > 1e-6;) {
      const moved = drive(v, state.player, state.terrain, plan.x, plan.z, Math.min(1 / 60, left / v.speed));
      if (moved === 0) break;
      left -= moved;
    }
    return v;
  };

  it.each(SMART)('%s leaves one that the player can break, and does not stop on one', (difficulty) => {
    const { state, tactician } = thinks(difficulty);
    put(state.computer, ON_SPAN);
    put(state.player, { x: 20.5, z: 10.5 });
    const plan = tactician!.planDrive();
    expect(plan).not.toBe(null);
    expect(spanAt(state, endOf(state, plan))).toBe(null);
    for (let z = 6; z <= 16; z++) {
      put(state.computer, { x: 51.5, z: z + 0.5 });
      state.computer.energy = 100;
      expect(spanAt(state, endOf(state, tactician!.planDrive())), `from ${z}`).toBe(null);
    }
  });

  /** From where around the span a plan would end on it, were it a strong one; and how many of those still do when it is weak. */
  const stopsOn = (difficulty: (typeof SMART)[number], player: { x: number; z: number }, plan: 'planDrive' | 'retreat', wasHit = false) => {
    let [strong, weak] = [0, 0];
    for (let x = 38; x <= 53; x += 1.5) {
      for (let z = 7; z <= 14; z += 1.75) {
        const ends = [9, 1].map((points) => {
          const { state, tactician } = thinks(difficulty, strip({ points }));
          Object.assign(tactician!, { wasHit });
          put(state.player, player);
          put(state.computer, { x, z });
          const on = (v: VehicleState) => spanAt(state, v) !== null;
          const inWater = state.terrain.kind[cellOf(Math.floor(x), Math.floor(z))] === Block.Water;
          const way = inWater ? null : tactician![plan]();
          vi.restoreAllMocks();
          return way !== null && on(endOf(state, way));
        });
        if (ends[0]) strong++;
        if (ends[1]) weak++;
      }
    }
    return { strong, weak };
  };

  it.each(SMART)('%s never plans to stop on a weak one, where it would on a strong one', (difficulty) => {
    const { strong, weak } = stopsOn(difficulty, { x: 30.5, z: 30.5 }, 'planDrive', true); // behind the house from there, which it looks for once it was hit
    expect(strong).toBeGreaterThan(0);
    expect(weak).toBe(0);
  });

  it('nor does hell when it backs away from the player', () => {
    const { strong, weak } = stopsOn('hell', { x: 39, z: 10.5 }, 'retreat');
    expect(strong).toBeGreaterThan(0);
    expect(weak).toBe(0);
  });

  it.each(SMART)('%s does so with a single point left although no shell of the player breaks it now', (difficulty) => {
    const { state, tactician } = thinks(difficulty, strip({ points: 6 }), { playerShell: 'lance' });
    state.shellChangesLeft = 0;
    put(state.computer, ON_SPAN);
    put(state.player, { x: 20.5, z: 10.5 });
    const threatened = () => (tactician as unknown as { isThreatened(v: VehicleState): boolean }).isThreatened(state.computer);
    expect(threatened()).toBe(false);
    state.spans![0].lost = 5;
    expect(threatened()).toBe(true);
    state.spans![0].lost = 3;
    expect(threatened()).toBe(false);
    state.shellChangesLeft = 1; // for the 1910 shell
    expect(threatened()).toBe(true);
    put(state.computer, ON_FIRM);
    expect(threatened()).toBe(false);
  });

  it.each(SMART)('%s breaks the one under the player, as that is a kill', (difficulty) => {
    const seen = (more: (b: Builder) => void, lost: number) => {
      const { state, tactician } = thinks(difficulty, more, { playerVehicle: 'quarryback', computerVehicle: 'ballista' });
      put(state.player, ON_SPAN);
      put(state.computer, { x: 58.5, z: 10.5 });
      state.beamCooldown.computer = 1;
      state.spans![0].lost = lost;
      const shell = tactician!.chooseShell();
      vi.restoreAllMocks();
      return shell;
    };
    expect(['shell', 'boulder', 'bomb1910']).toContain(seen(strip(), 2));
    expect(seen(strip(), 0)).toBe('bomb1910');
    const dry = seen(strip({ deep: false }), 0);
    expect(dry).not.toBe('bomb1910');
    expect(seen(strip({ deep: false }), 2)).toBe(dry); // nobody drowns there
  });

  it.each(SMART)('%s does not break its own under itself for a hit', (difficulty) => {
    const shellAt = (points: number) => { // a boulder of the Trebuchet is the best that there is
      const { state, tactician } = thinks(difficulty, strip({ points }), { computerVehicle: 'trebuchet', playerVehicle: 'ballista' });
      put(state.computer, { x: 47.5, z: 10.5 });
      put(state.player, { x: 41.5, z: 10.5 });
      state.beamCooldown.computer = 1;
      const shell = tactician!.chooseShell();
      vi.restoreAllMocks();
      return shell;
    };
    expect(shellAt(9)).toBe('boulder');
    expect(['shell', 'boulder', 'bomb1910']).not.toContain(shellAt(1));
  });

  it.each(SMART)('%s breaks the one that both are on only when the player cannot get ashore before the shell comes down', (difficulty) => {
    const seen = (at: { x: number; z: number }, brokenDown = false, wall = false) => {
      const { state, tactician } = thinks(difficulty, strip({ points: 1 }), { computerVehicle: 'trebuchet', playerVehicle: 'ballista' });
      put(state.computer, { x: 47.5, z: 10.5 });
      put(state.player, at);
      Object.assign(state.player, { brokenDown });
      if (wall) for (let z = 0; z < 40; z++) for (const x of [41, 42, 49, 50]) state.terrain.height[cellOf(x, z)] = 12;
      state.beamCooldown.computer = 1;
      const shell = tactician!.chooseShell();
      vi.restoreAllMocks();
      return ['shell', 'boulder', 'bomb1910'].includes(shell);
    };
    const NEAR = { x: 43.3, z: 10.5 };
    expect([seen(NEAR), seen(NEAR, true), seen(NEAR, false, true)]).toEqual([false, true, true]);
  });

  it.each(SMART)('%s takes the player to be ashore once its middle is over the edge of the bank', (difficulty) => {
    const { state, tactician } = thinks(difficulty);
    put(state.player, EDGE); // 0.7 from the bank, and 1.2 from the middle of the first cell of it
    const { mayLeave } = tactician as unknown as { mayLeave(spans: readonly object[], time: number): boolean };
    const leaves = (blocks: number) => mayLeave.call(tactician, [state.spans![0]], blocks / state.player.speed);
    expect([0.6, 0.8, 1.3].map(leaves)).toEqual([false, true, true]);
  });

  it('hard does not dodge onto one that the shot in the air can break, and does onto one that it cannot', () => {
    const dodged = (points: number, side: number) => {
      const rolls: number[] = [];
      range([], undefined, [], [], Block.Wood, strip({ points }));
      const sim = createMatch({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'bomb1910', difficulty: 'hard' }, () => rolls.shift() ?? 0.5);
      const { state } = sim;
      put(state.computer, { x: 41.5, z: 10.5 });
      put(state.player, { x: 41.5, z: 34.5 });
      state.computer.hp = state.computer.maxHp / 2;
      sim.endMove();
      sim.setAim(Math.PI, 0.05);
      rolls.push(0.1, side); // it dodges, to this side
      sim.fire();
      const [xs, on] = [[state.computer.x], [false]];
      for (let i = 0; i < 90 && state.projectiles.length > 0; i++) {
        sim.step(1 / 60, IDLE);
        xs.push(state.computer.x);
        on.push(spanAt(state, state.computer) !== null);
      }
      vi.restoreAllMocks();
      return { far: Math.max(...xs), near: Math.min(...xs), on: on.includes(true) };
    };
    const [a, b] = [0.1, 0.9].map((side) => dodged(9, side));
    expect([a.on, b.on]).toContain(true); // it does go that way
    for (const side of [0.1, 0.9]) {
      const weak = dodged(3, side);
      expect(weak.on, `${side}`).toBe(false);
      expect(weak.far - weak.near).toBeGreaterThan(1); // it still dodges, along the bank or the other way
    }
  });

  it('hell gets off one that the shot in the air will break', () => {
    range([], undefined, [], [], Block.Wood, strip({ points: 1 }));
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'abrams', playerShell: 'shell', difficulty: 'hell' });
    const { state } = sim;
    put(state.computer, { x: 44, z: 10.5 });
    put(state.player, { x: 20.5, z: 10.5 });
    sim.endMove();
    const { yaw, pitch } = exactAim(state.player, { ...state.computer, x: 48 }, 'shell', state.terrain); // to the far half of the span
    sim.setAim(yaw, pitch);
    sim.fire();
    const events: SimEvent[] = [];
    for (let i = 0; i < 600 && state.phase === 'flight'; i++) events.push(...sim.step(1 / 60, IDLE));
    expect(ofType(events, 'spanFell').length).toBe(1);
    expect(ofType(events, 'damage').filter(({ cause }) => cause === 'drowned')).toEqual([]);
  });

  it('easy looks at none of it', () => {
    const shells = (points: number, lost: number) => {
      range([], undefined, [], [], Block.Wood, strip({ points }));
      const sim = createSim({ seed: 4, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'lance', difficulty: 'easy' });
      const { state } = sim;
      put(state.computer, ON_SPAN);
      state.spans![0].lost = lost;
      sim.endMove();
      sim.setAim(Math.PI, 0.3);
      sim.fire();
      const seen: unknown[] = [];
      for (let i = 0; i < 2400 && seen.length === 0; i++) {
        for (const e of sim.step(1 / 60, IDLE)) if (e.type === 'fired' && e.side === 'computer') seen.push(e.shell, state.computer.x, state.computer.z);
      }
      vi.restoreAllMocks();
      return seen;
    };
    expect(shells(3, 2)).toEqual(shells(9, 0));
    expect(shells(3, 2).length).toBe(3);
  });
});
