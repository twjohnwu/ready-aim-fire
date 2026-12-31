import { describe, expect, it } from 'vitest';
import { PITCH_MAX, PITCH_MIN, type MatchState, type ShellId, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { createDuel, SHELLS, VEHICLES, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { BURN_TURNS } from '../src/sim/damage';
import { randomSetup } from './duelists';
import { play, restoreMocksAfterEach, steady } from './lockstep-kit';
import { oldField } from './oldfield';

restoreMocksAfterEach(); // oldField() stands in for a map until then

describe('what the other device sends', () => {
  const pick = { vehicle: 'abrams', shell: 'shell' };
  const start = { v: PROTOCOL, t: 'start', m: 1, seed: 1, host: 'player', delay: 6, player: pick, computer: pick };
  const read = (message: object) => readMessage({ v: PROTOCOL, ...message });

  it('is taken when it is one of the messages', () => {
    expect(readMessage(start)).toMatchObject({ t: 'start', seed: 1 });
    expect(read({ t: 'in', m: 1, n: 0, i: [{}, { drive: [0, 1], acts: ['fire', { shell: 'beam' }, { aim: [1, 2] }] }] })).not.toBeNull();
  });

  it.each<[string, unknown]>([
    ['no object', 'hello'], ['nothing', null], ['no version', { t: 'hello', build: 'x' }], ['no type', { v: PROTOCOL }],
    ['a type of the language', { v: PROTOCOL, t: 'constructor' }],
    ['an unknown field', { ...start, extra: 1 }], ['a missing field', { v: PROTOCOL, t: 'away' }],
    ['a vehicle nobody can choose', { ...start, player: { vehicle: 'runnerBike', shell: 'shell' } }],
    ['a name of the language as a shell', { ...start, player: { vehicle: 'abrams', shell: 'toString' } }],
    ['no number to steer by', { v: PROTOCOL, t: 'in', m: 1, n: 0, i: [{ drive: [null, 0] }] }],
    ['too many ticks', { v: PROTOCOL, t: 'in', m: 1, n: 0, i: new Array(5000).fill({}) }],
    ['a broken copy', { v: PROTOCOL, t: 'snap', m: 1, n: 0, e: 1, s: { terrain: {} } }],
  ])('is refused when it is %s', (_name, message) => {
    expect(readMessage(message)).toBeNull();
  });

  it('is brought to an aim the controls can make', () => {
    const aims = (...list: [number, number][]) => {
      const message = read({ t: 'in', m: 1, n: 0, i: [{ acts: list.map((aim) => ({ aim })) }] });
      if (message === null || message === 'version' || message.t !== 'in') return null;
      return message.i[0].acts!.map((act) => (typeof act === 'object' && 'aim' in act ? act.aim : null));
    };
    expect(aims([1, 0.5], [-Math.PI, PITCH_MIN], [Math.PI, PITCH_MAX])).toEqual([[1, 0.5], [-Math.PI, PITCH_MIN], [Math.PI, PITCH_MAX]]);
    const [far, back, huge] = aims([1 + 20 * Math.PI, 9], [-4, -9], [1e300, 1e300])!;
    expect(far![0]).toBeCloseTo(1, 9);
    expect(back![0]).toBeCloseTo(2 * Math.PI - 4, 9);
    expect([far![1], back![1], huge![1]]).toEqual([PITCH_MAX, PITCH_MIN, PITCH_MAX]);
    expect(Math.abs(huge![0])).toBeLessThanOrEqual(Math.PI);
    expect(aims(huge!)).toEqual([huge]); // the second time changes nothing
    for (const bad of [NaN, Infinity, null]) expect(aims([bad as number, 0])).toBeNull();
  });

  /** A match with six pellets or one bomb in the air. */
  function flying(shell: 'shell' | 'bomb1910'): Snapshot {
    const duel = createDuel({
      seed: 12, map: 'battlefield', playerVehicle: 'mangonel', playerShell: shell, computerVehicle: 'runner', pvp: { computerShell: 'shell' },
    });
    duel.endMove('player');
    duel.setAim('player', 1.5, 0.8);
    duel.fire('player');
    duel.step(0.5, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
  }
  const isTaken = (s: Snapshot) => read({ t: 'snap', m: 1, n: 90, e: 1, s }) !== null;

  it.each<[string, (s: Snapshot) => void]>([
    ['two shots of one name', ({ state }) => (state.projectiles[1].id = state.projectiles[0].id)],
    ['what is kept of a shot, twice', ({ shots }) => (shots.payloads[1].id = shots.payloads[0].id)],
    ['the next shot named like one in the air', ({ shots }) => (shots.nextId = 1)],
    ['more HP than a vehicle has', ({ state }) => (state.player.hp = 10_001)],
    ['HP below none', ({ state }) => (state.player.hp = -1)],
    ['a better vehicle', ({ state }) => (state.player.hp = state.player.maxHp = 20_000)],
    ['no HP and no winner', ({ state }) => (state.player.hp = 0)],
    ['a winner of a match that goes on', ({ state }) => (state.winner = 'player')],
    ['an end without a winner', ({ state }) => Object.assign(state, { phase: 'over', projectiles: [] })],
    ['a winner without a reason', ({ state }) => Object.assign(state, { phase: 'over', projectiles: [], winner: 'player' })],
    ['the loser as the winner', ({ state }) => {
      state.computer.hp = 0;
      Object.assign(state, { phase: 'over', projectiles: [], winner: 'computer', turn: 'player' });
    }],
    ['a vehicle off the map', ({ state }) => (state.computer.x = 64)],
    ['a vehicle that never gets anywhere', ({ state }) => (state.computer.speed = 0)],
    ['too much energy', ({ state }) => (state.computer.energy = 101)],
    ['a gun turned beyond its range', ({ state }) => (state.computer.pitch = 1.6)],
    ['shields nobody carries', ({ state }) => (state.computer.shieldTurns = 0)],
    ['a fire that never goes out', ({ state }) => (state.computer.burnStacks = 1)],
    ['too many swaps', ({ state }) => (state.shellChangesLeft = 6)],
    ['a shot too fast to follow', ({ state }) => (state.projectiles[0].vel.x = 1e9)],
    ['a shot out of the world', ({ state }) => (state.projectiles[0].pos.y = 1e6)],
    ['a shot that does more damage', ({ shots }) => (shots.payloads[0].damage = 5000)],
    ['too many shots', ({ state, shots }) => {
      for (let id = 100; id < 130; id++) {
        state.projectiles.push({ ...state.projectiles[0], id });
        shots.payloads.push({ ...shots.payloads[0], id });
      }
      shots.nextId = 200;
    }],
    ['a block that does not exist', ({ terrain }) => (terrain.kind = `~${terrain.kind.slice(1)}`)],
  ])('is refused as a copy of the match with %s', (_name, change) => {
    const s = flying('shell');
    expect(s.state.projectiles.length).toBeGreaterThan(1);
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['longer than any', ({ state }) => (state.projectiles[0].fuse = 7)],
    ['of another length than its track', ({ state }) => (state.projectiles[0].fuse -= 1)],
    ['without a track', ({ shots }) => delete shots.payloads[0].track],
  ])('is refused as a copy with a fuse %s', (_name, change) => {
    const s = flying('bomb1910');
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  /** Copies of a match with this shot in the air, one for each tick until it is over. */
  function copies(vehicle: VehicleId, shell: ShellId, seed: number, pitch = 0.6): Snapshot[] {
    oldField();
    const duel = createDuel({
      seed, map: 'battlefield', playerVehicle: vehicle, playerShell: shell, computerVehicle: 'runner', pvp: { computerShell: 'shell' },
    });
    duel.endMove('player');
    duel.setAim('player', 1.5, pitch);
    duel.fire('player');
    const all: Snapshot[] = [];
    while (duel.state.phase === 'flight') {
      all.push(JSON.parse(JSON.stringify(duel.save())) as Snapshot);
      duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    }
    return all;
  }
  const NEAR = 0.1;
  const inAir = (vehicle: VehicleId, shell: ShellId, seed = 12) => copies(vehicle, shell, seed)[0];

  it('is taken as a copy with any shot of any vehicle, all the way', () => {
    const counts = new Set<number>();
    let [procs, fireballs] = [0, 0];
    for (const { id } of Object.values(VEHICLES).filter((v) => v.selectable)) {
      for (const shell of Object.keys(SHELLS) as ShellId[]) {
        // The three counts of a Mangonel, and a throw or two with an instant kill.
        for (const seed of id === 'mangonel' ? [1, 2, 3, 4, 5, 6] : [1]) {
          const all = copies(id, shell, seed);
          // The far shot may leave the field; the near one comes down on it.
          for (const s of [...all, ...copies(id, shell, seed, NEAR)]) {
            expect(isTaken(s), `${id} ${shell} ${seed}`).toBe(true);
            fireballs = Math.max(fireballs, s.state.projectiles.filter((p) => p.fragment).length);
          }
          if (id === 'mangonel' && shell !== 'beam') counts.add(all[0].state.projectiles.length);
          if (all[0].state.projectiles.some((p) => p.proc)) procs++;
        }
      }
    }
    expect([...counts].sort()).toEqual([4, 5, 6]);
    expect(procs).toBeGreaterThan(0);
    expect(fireballs).toBeGreaterThan(4);
  }, 120_000);

  it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
    ['a hammer that kills at once', () => inAir('ballista', 'mjolnir'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a flying sword that kills at once', () => inAir('ballista', 'sword'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a bomb that kills at once', () => inAir('ballista', 'bomb1910'), ({ state }) => (state.projectiles[0].proc = true)],
    ['a bomb that does nothing', () => inAir('ballista', 'bomb1910'), ({ shots }) => (shots.payloads[0].damage = 0)],
    ['a lance that does less', () => inAir('ballista', 'lance'), ({ shots }) => (shots.payloads[0].damage = 250)],
    ['a pellet that does as much as a whole shell', () => inAir('mangonel', 'shell'), ({ shots }) => (shots.payloads[0].damage = 1000)],
    ['a pellet of a throw of three', () => inAir('mangonel', 'shell'), ({ shots }) => (shots.payloads[0].damage = 1000 / 3)],
    ['a whole sword that does what one of five does', () => inAir('ballista', 'sword'), ({ shots }) => (shots.payloads[0].damage = 200)],
    ['a split sword that does what the whole one does', () => copies('ballista', 'sword', 12).find((s) => s.state.projectiles.length === 5)!,
      ({ shots }) => (shots.payloads[0].damage = 1000)],
    ['a split sword that is whole again', () => copies('ballista', 'sword', 12).find((s) => s.state.projectiles.length === 5)!,
      ({ shots }) => (shots.payloads[0].whole = true)],
    ['a beam in the air', () => inAir('ballista', 'lance'), (s) => {
      s.state.projectiles[0].shell = 'beam';
      s.shots.payloads[0].damage = 3000;
    }],
  ])('is refused as a copy with %s', (_name, make, change) => {
    const s = make();
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  /** Puts another shot like the first one in the air: in its throw, or in one of its own. */
  const another = ({ state, shots }: Snapshot, ownThrow = false, change: Partial<Snapshot['state']['projectiles'][number]> = {}) => {
    const id = shots.nextId++;
    state.projectiles.push({ ...state.projectiles[0], ...change, id });
    if (ownThrow) shots.throws.push([]);
    shots.payloads.push({ ...shots.payloads[0], id, throw: ownThrow ? shots.throws.length - 1 : 0 });
  };
  const pieces = (vehicle: VehicleId, shell: ShellId, count: number, seed = 12) => (
    () => copies(vehicle, shell, seed, NEAR).find((s) => s.state.projectiles.length === count)!);

  it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
    ['two whole hammers, each its own throw', () => inAir('trebuchet', 'mjolnir'), (s) => another(s, true)],
    ['two whole hammers in one throw', () => inAir('trebuchet', 'mjolnir'), (s) => another(s)],
    ['a hammer of either side', () => inAir('trebuchet', 'mjolnir'), (s) => another(s, true, { owner: 'computer' })],
    ['a hammer of either side in one throw', () => inAir('mangonel', 'mjolnir'), ({ state }) => (state.projectiles[1].owner = 'computer')],
    ['a shot of the side whose turn it is not', () => inAir('trebuchet', 'mjolnir'), ({ state }) => (state.projectiles[0].owner = 'computer')],
    ['two kinds of shell in one throw', () => inAir('mangonel', 'mjolnir'), ({ state }) => (state.projectiles[1].shell = 'shell')],
    ['a throw of nothing beside the real one', () => inAir('trebuchet', 'mjolnir'), ({ shots }) => shots.throws.push([])],
    ['something kept of a shot that is not there', () => inAir('mangonel', 'mjolnir'), ({ state }) => state.projectiles.pop()],
    ['a pellet too many', pieces('mangonel', 'mjolnir', 4, 1), (s) => another(s)],
    ['pellets of throws of different counts', () => inAir('mangonel', 'mjolnir'), ({ shots: { payloads } }) => {
      payloads[0].damage = payloads[0].damage === 200 ? 250 : 200;
    }],
    ['the pellets shared out over two throws', () => inAir('mangonel', 'mjolnir'), ({ shots }) => {
      shots.throws.push([]);
      shots.payloads[0].throw = 1;
    }],
    ['a sixth sword of one', pieces('ballista', 'sword', 5), (s) => another(s)],
    ['a whole sword beside those of another', pieces('ballista', 'sword', 5), ({ shots: { payloads } }) => (
      Object.assign(payloads[0], { whole: true, damage: 1000 }))],
    ['a fifth fireball of one bottle', pieces('ballista', 'molotov', 4), (s) => another(s)],
    ['the bottle beside its fireballs', pieces('ballista', 'molotov', 4), ({ state }) => (state.projectiles[0].fragment = false)],
    ['as many bottles as were thrown beside fireballs', () => copies('mangonel', 'molotov', 1, NEAR).find(({ state }) => (
      state.projectiles.some((p) => p.fragment) && !state.projectiles[0].fragment))!, (s) => {
      while (s.state.projectiles.filter((p) => !p.fragment).length < 6) another(s);
    }],
  ])('is refused as a copy with %s', (_name, make, change) => {
    const s = make();
    expect(isTaken(s)).toBe(true);
    change(s);
    expect(isTaken(s)).toBe(false);
  });

  it('is taken with a fire that a Molotov in the air has lit, and refused when only one of the two says so', () => {
    const still = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
    let [lit, dark, split] = [0, 0, 0];
    for (const computerVehicle of ['tiger2', 'runner'] as const) {
      for (let seed = 1; seed <= 8; seed++) {
        const duel = createDuel({
          seed, map: 'battlefield', playerVehicle: 'mangonel', playerShell: 'molotov', computerVehicle, pvp: { computerShell: 'shell' },
        });
        const { player, computer, terrain } = duel.state;
        terrain.height.fill(3);
        player.y = computer.y = 3;
        if (computerVehicle === 'runner') computer.hp = 100;
        const { yaw, pitch } = exactAim(player, computer, 'molotov', terrain);
        duel.endMove('player');
        duel.setAim('player', yaw, pitch);
        duel.fire('player');
        for (let i = 0; duel.state.phase === 'flight'; i++) {
          if (i > 2400) throw new Error('a shot does not come down');
          duel.step(1 / 60, still);
          const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
          expect(isTaken(s), `${computerVehicle} ${seed}`).toBe(true);
          const [sides] = s.shots.throws;
          if (!sides || s.state.phase === 'over') continue;
          if (s.state.computer.id === 'runnerBike') split++;
          if (s.state.computer.burnTurnsLeft === BURN_TURNS) {
            lit++;
            s.shots.throws = [sides.filter((side) => side !== 'computer')];
          } else if (!sides.includes('computer') && s.state.computer.id !== 'runnerBike') {
            dark++;
            s.shots.throws = [[...sides, 'computer']];
          } else continue;
          expect(isTaken(s), `${computerVehicle} ${seed}`).toBe(false);
        }
      }
    }
    for (const n of [lit, dark, split]) expect(n).toBeGreaterThan(5);
  });

  it('is taken with what a shot that ended the match left behind', () => {
    let left = 0;
    for (const shell of ['shell', 'mjolnir', 'sword', 'molotov'] as const) {
      for (let seed = 1; seed <= 8; seed++) {
        const duel = createDuel({
          seed, map: 'battlefield', playerVehicle: 'mangonel', playerShell: shell, computerVehicle: 'tiger2', pvp: { computerShell: 'shell' },
        });
        const { player, computer, terrain } = duel.state;
        terrain.height.fill(3);
        player.y = computer.y = 3;
        computer.hp = 1;
        const { yaw, pitch } = exactAim(player, computer, shell, terrain);
        duel.endMove('player');
        duel.setAim('player', yaw, pitch);
        duel.fire('player');
        while (duel.state.phase === 'flight') duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
        const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        expect(isTaken(s), `${shell} ${seed}`).toBe(true);
        if (s.state.phase === 'over' && s.shots.payloads.length > 0) left++;
      }
    }
    expect(left).toBeGreaterThan(5);
  });

  it('is a copy of this match only with what its rules can make of the picks', () => {
    const setup: MatchSetup = {
      seed: 3, map: 'forest', host: 'player', delay: 6, player: { vehicle: 'runner', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'lance' },
    };
    const duel = createDuel({
      seed: 3, map: 'forest', playerVehicle: 'runner', playerShell: 'shell', computerVehicle: 'abrams', pvp: { computerShell: 'lance' },
    });
    const fits = (change: (state: Snapshot['state']) => void) => {
      const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
      change(s.state);
      return isCopyOf(s, setup, 'forest');
    };
    const shot = { id: 1, owner: 'player', shell: 'shell' } as MatchState['projectiles'][number];
    expect(fits(() => {})).toBe(true);
    expect(fits((s) => (s.player.id = 'runnerBike'))).toBe(true); // it has split
    expect(fits((s) => Object.assign(s, { playerShell: 'beam', shellChangesLeft: 4 }))).toBe(true);
    expect(fits((s) => Object.assign(s, { playerShell: 'shell', shellChangesLeft: 3 }))).toBe(true); // there and back
    expect(fits((s) => s.projectiles.push(shot))).toBe(true);
    expect(fits((s) => (s.map = 'beach'))).toBe(false);
    expect(fits((s) => (s.computer.id = 'runnerBike'))).toBe(false);
    expect(fits((s) => (s.player.id = 'abrams'))).toBe(false);
    expect(fits((s) => (s.playerShell = 'beam'))).toBe(false);
    expect(fits((s) => (s.shellChangesLeft = 4))).toBe(false); // a swap for the same shell
    expect(fits((s) => (s.computerShell = 'beam'))).toBe(false);
    expect(fits((s) => s.projectiles.push({ ...shot, shell: 'lance' }))).toBe(false);
    expect(fits((s) => s.projectiles.push({ ...shot, owner: 'computer' }))).toBe(false);
  });

  it('is taken as a copy at any moment of an honest match', () => {
    let copies = 0;
    for (let seed = 31; seed <= 50; seed++) {
      let frame = 0;
      const world = mapOf(randomSetup(seed));
      const check = (match: Lockstep) => {
        copies++;
        const s = JSON.parse(JSON.stringify(match.rules.save())) as Snapshot;
        if (!isTaken(s) || !isCopyOf(s, randomSetup(seed), match.state.map, world)) throw new Error(`refused, seed ${seed}: ${JSON.stringify({ ...s, terrain: null })}`);
      };
      const { matches } = play(randomSetup(seed), [steady(1000 / 60), steady(1000 / 60)], {}, ([host]) => {
        if (frame++ % 9 === 0) check(host);
      });
      check(matches[0]);
    }
    expect(copies).toBeGreaterThan(1000);
  }, 480_000);

  it('tells another protocol from rubbish', () => {
    expect(readMessage({ v: PROTOCOL + 1, t: 'whatever' })).toBe('version');
    // A build from before the copy of the match changed its shape.
    expect(readMessage({ v: 1, t: 'hello', build: 'x' })).toBe('version');
  });
});
