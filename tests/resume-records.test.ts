// Every record that a match against the computer can write is one that can be read, and one in which something is out of its place is not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, MAP_W, SUDDEN_DEATH_TURNS, type Difficulty, type MapId, type MatchConfig, type MatchState } from '../src/contract';
import { createTally } from '../src/awards/tally';
import { createKeeper, loadSaved, type Resumable } from '../src/game/saved';
import { createSim, type SoloSim, type TurnStart } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { deckAt, isDocked, spotAt } from '../src/sim/ferryplan';
import { HOVER_TOP } from '../src/sim/hover';
import { mulberry32, randInt } from '../src/sim/rng';
import { MAP_IDS } from '../src/sim/terrain';
import { DIFFICULTIES } from '../src/ui/difficulty';

const KEY = 'raf-match';
const STEP = 1 / 20; // s
const TURN = 2 * Math.PI;
const SHELLS_USED = ['shell', 'molotov', 'bomb1910', 'sword', 'mjolnir', 'beam'] as const;
const VEHICLES_USED = ['howitzer', 'runner', 'abrams', 'mangonel', 'quarryback', 'tiger2'] as const;

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = (text: string): Resumable | 'invalid' | null => {
  store.set(KEY, text);
  return loadSaved();
};

/** Called as each turn has begun, with the record that was written of it. */
type Look = (sim: SoloSim, text: string, begun: TurnStart) => void;

/** What the player does before a step, and where it drives. */
type Act = (sim: SoloSim) => { x: number; z: number };

function playOn(config: MatchConfig, act: Act, look: Look, isDone: (state: MatchState) => boolean): void {
  const sim = createSim(config);
  const { player, computer, difficulty } = sim.state;
  const tally = createTally({ vehicle: player.id, computerVehicle: computer.id, mode: difficulty });
  const keeper = createKeeper({ config, loadout: { vehicle: player.id, shell: config.playerShell }, luck: false, animals: false });
  for (let step = 0; !sim.state.winner && !isDone(sim.state); step++) {
    if (step > 40_000) throw new Error('nothing comes of it');
    const events = sim.step(STEP, act(sim));
    const begun = sim.turnBegun();
    const facts = { turnNumber: 1, hp: 1, maxHp: 1, harmed: 0 };
    tally.count(events.slice(0, begun?.told ?? events.length), facts);
    if (!begun) continue;
    const notes = tally.save();
    keeper.save(begun, { notes, earned: [] });
    look(sim, store.get(KEY)!, begun);
    const got = load(store.get(KEY)!);
    if (got && got !== 'invalid') expect(got.notes).toEqual(notes); // also what the record itself does not say
    tally.count(events.slice(begun.told), facts);
  }
}

/** Legal play by its own rolls: drives anywhere, turns the turret round and round, and fires what it likes, at the other one or not. */
function wild(seed: number): Act {
  const rng = mulberry32(seed);
  let way = { x: 0, z: 0 };
  let left = 0;
  return (sim) => {
    const { turn, phase, player, computer, terrain } = sim.state;
    if (left-- <= 0) {
      const heading = rng() * TURN;
      way = { x: Math.sin(heading), z: Math.cos(heading) };
      left = randInt(rng, 5, 30);
    }
    if (turn === 'player' && phase === 'move' && rng() < 0.05) sim.endMove();
    else if (turn === 'player' && phase === 'aim') {
      sim.changeShell(SHELLS_USED[randInt(rng, 0, SHELLS_USED.length - 1)]);
      const { yaw, pitch } = rng() < 0.6 ? exactAim(player, computer, 'shell', terrain) : { yaw: rng() * TURN, pitch: rng() * 1.6 };
      const from = player.yaw;
      const to = yaw + TURN * randInt(rng, -3, 3);
      for (let drag = 1; drag <= 4; drag++) sim.setAim(from + ((to - from) * drag) / 4, pitch);
      if (!sim.fire()) sim.passTurn();
    }
    return way;
  };
}

describe('every record that is written', () => {
  it.each(MAP_IDS.flatMap((map) => DIFFICULTIES.map((difficulty): [MapId, Difficulty] => [map, difficulty])))(
    'on %s (%s) can be read, however the player turns and drives', (map, difficulty) => {
      let [records, wide] = [0, 0];
      for (const seed of [1, 2, 3]) {
        const at = MAP_IDS.indexOf(map) + seed;
        const config: MatchConfig = {
          playerVehicle: VEHICLES_USED[at % VEHICLES_USED.length], computerVehicle: VEHICLES_USED[(at * 5 + 2) % VEHICLES_USED.length],
          playerShell: 'shell', seed: seed * 7919, map, difficulty,
        };
        playOn(config, wild(seed * 104_729), ({ state }, text) => {
          records++;
          if (Math.abs(state.player.yaw) > Math.PI) wide++;
          const got = load(text);
          if (got === null || got === 'invalid') throw new Error(`refused: turn ${state.turnNumber}, seed ${seed}, yaw ${state.player.yaw} and ${state.computer.yaw}`);
        }, ({ turnNumber }) => turnNumber > 14);
      }
      expect(records).toBeGreaterThan(8);
      expect(wide).toBeGreaterThan(0);
    }, 120_000,
  );
});

// ---------- what the map moves ----------

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Change = (state: Json, data: Json) => void;

/** Neither side ever loses, and the player shoots to where nothing is. */
const idle: Act = (sim) => {
  const { state } = sim;
  for (const v of [state.player, state.computer]) if (v.hp > 0) v.hp = v.maxHp;
  if (state.quietTurns > SUDDEN_DEATH_TURNS / 2) state.quietTurns = 0;
  if (state.turn === 'player' && state.phase === 'move') sim.endMove();
  if (state.turn === 'player' && state.phase === 'aim') {
    sim.setAim(state.player.side === 'player' && state.player.x < 32 ? -Math.PI / 2 : Math.PI / 2, 0.8);
    sim.fire();
  }
  return { x: 0, z: 0 };
};

/** The record of the first turn that is as asked for, in one of some matches on this map. Every record up to it can be read. */
function find(map: MapId, difficulty: Difficulty, isIt: (state: MatchState) => boolean, act: Act = idle): string {
  for (const seed of [1, 2, 3, 4, 5]) {
    let found = '';
    playOn({ playerVehicle: 'howitzer', computerVehicle: 'mortar', playerShell: 'shell', seed, map, difficulty }, act, ({ state }, text, { snapshot }) => {
      if (load(text) === 'invalid') throw new Error(`refused: turn ${state.turnNumber}, seed ${seed}`);
      if (isIt({ ...state, ...snapshot.state } as MatchState)) found ||= text;
    }, ({ turnNumber }) => found !== '' || turnNumber > 60);
    if (found) return found;
  }
  throw new Error('no such turn');
}

const kept = new Map<string, string>();
const once = (name: string, make: () => string): string => {
  if (!kept.has(name)) kept.set(name, make());
  return kept.get(name)!;
};
/** Another height for all of these cells in the packed ground. */
const level = (data: Json, cells: readonly number[], height: number): void => {
  const { terrain } = data.turn.snapshot;
  const text = [...terrain.height as string];
  for (const cell of cells) text[cell] = String.fromCharCode(48 + height);
  terrain.height = text.join('');
};
const fieldOf = (map: MapId): MatchState => createSim({ playerVehicle: 'howitzer', playerShell: 'shell', seed: 1, map, difficulty: 'easy' }).state;

const boat = () => once('boat', () => find('london', 'hell', ({ passage }) => passage!.boat !== null));
const closed = () => once('closed', () => find('london', 'hell', ({ passage, turnNumber }) => turnNumber > 2 && passage!.boat === null));
const barges = () => once('barges', () => find('shanghai', 'easy', ({ barges: of, terrain }) => terrain.height[of!.cells[0]] === of!.deck || terrain.height[of!.cells[0]] === of!.top));
const ferry = () => once('ferry', () => find('shanghai', 'easy', ({ turnNumber }) => turnNumber === 3));
const train = () => once('train', () => find('railway', 'easy', ({ trains }) => trains.length > 0));
const tram = () => once('tram', () => find('hongkong', 'easy', ({ trains }) => trains.length > 0));
const helicopter = () => once('helicopter', () => find('airport', 'hell', ({ helicopters }) => helicopters!.up.length > 1 && helicopters!.up.every(({ bomb }) => bomb !== null)));
const wreck = () => once('wreck', () => find('airport', 'hard', ({ helicopters }) => helicopters!.wrecks.some(({ at }) => at !== null), (sim) => {
  const { state } = sim;
  if (state.turn === 'player' && state.phase === 'move') sim.endMove();
  const [one] = state.helicopters!.up;
  if (state.turn !== 'player' || state.phase !== 'aim' || !one) return idle(sim);
  const { x, y, z } = state.player;
  const [dx, dy, dz] = [(one.cell % MAP_W) + 0.5 - x, HOVER_TOP - 0.5 - (y + 1), Math.floor(one.cell / MAP_W) + 0.5 - z];
  const [yaw, pitch] = [Math.atan2(dx, dz), Math.atan2(dy, Math.hypot(dx, dz))];
  sim.changeShell('beam');
  sim.setAim(yaw, pitch);
  if (!sim.fire()) sim.passTurn();
  return { x: 0, z: 0 };
}));

const CASES: Record<string, [() => string, Change]> = {
  'a boat without cells': [boat, ({ passage }) => (passage.boat.cells = [])],
  'a sunken boat without cells': [boat, ({ passage }, data) => {
    Object.assign(passage, { boat: { cells: [], lost: fieldOf('london').drawbridge!.boat.points }, sunk: 1 });
    data.turn.snapshot.boatBefore = passage.boat.lost;
  }],
  'a boat of one cell': [boat, ({ passage }) => (passage.boat.cells = passage.boat.cells.slice(0, 1))],
  'a boat on land': [boat, ({ passage }) => (passage.boat.cells = passage.boat.cells.map((_: number, i: number) => i))],
  'a boat of another turn': [boat, ({ passage, turnNumber }) => {
    const { places } = fieldOf('london').drawbridge!.boat;
    passage.boat.cells = places[(turnNumber - passage.openings[0].opens + 1) % places.length];
  }],
  'no boat in an open bridge': [boat, ({ passage }) => (passage.boat = null)],
  'a boat that the ground does not have': [boat, ({ passage }, data) => level(data, passage.boat.cells, 0)],
  'a boat under a closed bridge': [closed, ({ passage }) => (passage.boat = { cells: fieldOf('london').drawbridge!.boat.places[0], lost: 0 })],
  'an opening twice': [boat, ({ passage }) => passage.openings.splice(1, 1, passage.openings[0])],
  'barges that the ground does not have': [barges, (_, data) => level(data, fieldOf('shanghai').barges!.cells, 0)],
  'stacks lost of barges that are away': [ferry, (state) => (state.stacks = state.stacks.map(() => 1))],
  'a ferry that the ground does not have': [ferry, (_, data) => level(data, fieldOf('shanghai').ferry!.lane, 0)],
  'a ferry at both piers': [ferry, (_, data) => level(data, fieldOf('shanghai').ferry!.lane, fieldOf('shanghai').ferry!.height)],
  'somebody aboard who is not there': [ferry, (state) => (state.aboard = { side: 'player', since: 1 })],
  'a train that nobody is told of': [train, ({ trains }) => (trains[0].hidden = !trains[0].hidden)],
  'a tram that nobody is told of': [tram, ({ trains }) => (trains[0].hidden = !trains[0].hidden)],
  'a helicopter in a corner': [helicopter, ({ helicopters }) => (helicopters.up[0].cell = 0)],
  'two helicopters in one place': [helicopter, ({ helicopters }) => (helicopters.up[1].cell = helicopters.up[0].cell)],
  'a helicopter with a bomb of no salvo': [helicopter, ({ helicopters, salvos }) => (helicopters.up[0].bomb = [0, 1, 2, 3].find((cell) => !salvos.some(({ cells }: Json) => cells.includes(cell))))],
  'bombs that come down nowhere': [helicopter, ({ salvos }) => (salvos[0].cells = [])],
  'a wreck in a corner': [wreck, ({ helicopters }) => (helicopters.wrecks[0].at = 0)],
  'a wreck that the ground does not have': [wreck, ({ helicopters }, data) => level(data, [helicopters.wrecks[0].at], 0)],
  'two wrecks in one place': [wreck, ({ helicopters }) => helicopters.wrecks.push({ ...helicopters.wrecks[0] })],
};

describe('a record of a version that did not tell who had lit a fire', () => {
  const burning = () => once('burning', () => find('farm', 'easy', ({ player, computer }) => [player, computer].some((v) => v.hp > 0 && v.burnStacks > 0), (sim) => {
    const { turn, phase, player, computer, terrain } = sim.state;
    if (turn === 'player' && phase === 'move') sim.endMove();
    if (turn !== 'player' || sim.state.phase !== 'aim') return { x: 0, z: 0 };
    sim.changeShell('molotov');
    const { yaw, pitch } = exactAim(player, computer, 'molotov', terrain);
    sim.setAim(yaw, pitch);
    sim.fire();
    return { x: 0, z: 0 };
  }));

  it('is dropped for its build, and when a fire burns in it even where the build is the same', () => {
    const text = burning();
    const { shots } = JSON.parse(text).turn.snapshot;
    expect(shots.fires).toEqual({ computer: 'player' });
    expect(load(text)).toMatchObject({ luck: false });
    expect(load(JSON.stringify({ ...JSON.parse(text), build: 'v1.6.1 (0000000)' }))).toBe('invalid');
    const data = JSON.parse(text) as Json;
    delete data.turn.snapshot.shots.fires;
    expect(load(JSON.stringify(data))).toBe('invalid');
  }, 120_000);
});

describe('a record in which something is not where the map has it', () => {
  it.each(Object.entries(CASES))('%s is refused', (_, [make, change]) => {
    const text = make();
    expect(load(text)).toMatchObject({ luck: false }); // it can be read as it was
    const data = JSON.parse(text) as Json;
    change(data.turn.snapshot.state, data);
    expect(JSON.stringify(data)).not.toBe(text);
    expect(load(JSON.stringify(data)) === 'invalid').toBe(true);
  }, 120_000);

  it('is not one of a player who is aboard the ferry, at a pier or on the water', () => {
    const seen = new Set<string>();
    find('shanghai', 'easy', ({ aboard, turnNumber, ferry: of, player }) => {
      if (!aboard) return false;
      const { x, z } = spotAt(of!, turnNumber);
      expect([player.x, player.z]).toEqual([x, z]);
      seen.add(isDocked(turnNumber) ? 'pier' : 'water');
      return seen.size > 1;
    }, (sim) => {
      const { state } = sim;
      const { ferry: of, player, turn, phase, turnNumber, aboard } = state;
      if (aboard || turn !== 'player' || phase !== 'move' || !isDocked(turnNumber)) return idle(sim);
      // At its pier, beside the deck: from there it drives on.
      const to = spotAt(of!, turnNumber);
      const rows = deckAt(of!, turnNumber).map((cell) => Math.floor(cell / MAP_W));
      if (Math.abs(player.z - to.z) > 8) Object.assign(player, { x: to.x, z: to.z < MAP_D / 2 ? Math.min(...rows) - 1.5 : Math.max(...rows) + 2.5 });
      return { x: 0, z: Math.sign(to.z - player.z) };
    });
    expect([...seen].sort()).toEqual(['pier', 'water']);
  }, 120_000);
});
