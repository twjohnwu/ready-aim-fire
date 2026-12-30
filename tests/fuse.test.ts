// The fuse of the 1910 shell: it burns from the first thing on that the shell touches, and every forecast knows that as the match does.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRAVITY, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../src/contract';
import type { MapId, MatchState, SceneryKind, ShellId, SimEvent, Vec3, VehicleId } from '../src/contract';
import { duelOf, isCopyOf, mapOf, type MatchSetup, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { direction, flightAt, launchPoint, scale, TICK } from '../src/sim/ballistics';
import { lightersOf } from '../src/sim/contact';
import { visitAt } from '../src/sim/bargeplan';
import { exactAim } from '../src/sim/computer';
import { openJets } from '../src/sim/hydrants';
import { hitPart } from '../src/sim/hit';
import { SCENERY } from '../src/sim/kinds';
import { BOMB_FUSE, isFuseLit, landBomb, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { Tactician } from '../src/sim/tactics';
import { refreshVehicle } from '../src/sim/vehicle';
import { KIT } from '../src/render/kit';
import { bombs, follow } from './bombs';
import { IDLE, ofType, rig, stepWhile, type Spot } from './helpers';
import { cellOf, HOUSE, RANGE, range, ROOF, roof } from './range';
import { SELECTABLE } from './script';
import { copyOf } from './tamper';

const STILL = { player: IDLE, computer: IDLE };

afterEach(() => void vi.restoreAllMocks());

/** Fires a 1910 shell of the player on flat ground and tells when it first turned from its way, when it went off and what was told. */
function fly(yaw: number | null, pitch: number, set: (state: MatchState) => void = () => {}) {
  const { sim } = rig('howitzer', 'trebuchet', 'bomb1910');
  const { state } = sim;
  state.scenery = []; // which would light it on its way
  set(state);
  sim.endMove();
  const aim = yaw === null ? exactAim(state.player, state.computer, 'bomb1910', state.terrain) : { yaw, pitch };
  sim.setAim(aim.yaw, aim.pitch);
  sim.fire();
  const [shot] = state.projectiles;
  const events: SimEvent[] = [];
  let [time, touched, turned] = [0, NaN, false];
  let before: Vec3 = { ...shot.vel };
  let inAir = false;
  stepWhile(() => state.projectiles.length > 0, () => {
    events.push(...sim.step(TICK, IDLE));
    time += TICK;
    // Nothing but a touch changes how fast it goes to the side.
    if (!turned && Math.hypot(shot.vel.x - before.x, shot.vel.z - before.z) > 0.1) {
      [touched, turned, inAir] = [time, true, !shot.rolling];
    }
    before = { ...shot.vel };
  });
  return { time, touched, events, inAir, state, shot };
}

describe('the fuse of a 1910 shell', () => {
  it('is 3 s long', () => expect(BOMB_FUSE).toBe(3));

  it('does not burn on a high arc of more than 6 s: it lands, and goes off 3 s later', () => {
    const { time, touched, events } = fly(Math.PI / 2, (75 * Math.PI) / 180);
    expect(touched).toBeGreaterThan(6);
    expect(Math.abs(time - touched - 3)).toBeLessThan(2 * TICK);
    expect(ofType(events, 'impact')).toHaveLength(1);
  });

  it('lets a flat shot roll for 3 s', () => {
    const { time, touched } = fly(0, 0);
    expect(touched).toBeLessThan(2);
    expect(Math.abs(time - touched - 3)).toBeLessThan(2 * TICK);
  });

  it('burns from the touch of a vehicle on, before it has come down', () => {
    const { time, touched, inAir } = fly(null, 0, ({ player, computer }) => Object.assign(computer, { x: player.x + 9, z: player.z }));
    expect(inAir).toBe(true);
    expect(Math.abs(time - touched - 3)).toBeLessThan(2 * TICK);
  });

  it('is whole all the time that it flies', () => {
    const { sim } = rig('howitzer', 'trebuchet', 'bomb1910');
    sim.endMove();
    sim.setAim(1.1, 0.15); // past the other vehicle
    sim.fire();
    const [shot] = sim.state.projectiles;
    const seen = new Set<number>();
    stepWhile(() => !shot.rolling, () => {
      seen.add(shot.fuse);
      sim.step(TICK, IDLE);
    });
    expect([...seen]).toEqual([3]);
  });

  it('never burns when it leaves the map without touching anything, and the turn goes on', () => {
    const { sim } = rig('howitzer', 'trebuchet', 'bomb1910');
    const { state } = sim;
    Object.assign(state.player, { x: 3, z: 20 });
    sim.endMove();
    sim.setAim(-Math.PI / 2, 1);
    sim.fire();
    const events: SimEvent[] = [];
    stepWhile(() => state.turnNumber === 1, () => events.push(...sim.step(TICK, IDLE)));
    expect(ofType(events, 'fired')).toHaveLength(1);
    for (const type of ['impact', 'terrainChanged', 'damage', 'shotLost'] as const) expect(ofType(events, type), type).toEqual([]);
  });
});

describe('what a 1910 shell touches', () => {
  const over = 6.5; // blocks above the ground of 3, under no roof
  const put = (kind: SceneryKind) => (state: MatchState) => void (state.scenery = [{ kind, cell: cellOf(40, 18) }]);

  it('is its own vehicle too: one that comes down on it is lit there, before it has come to the ground, and slides off', () => {
    const { way, first, impacts } = follow(bombs([{ x: 50.5, y: 8, z: 8.5 }]));
    expect([way[first].rolling, way[first].pos.y > 3.5]).toEqual([false, true]);
    expect(Math.hypot(way[first].vel.x, way[first].vel.z)).toBeCloseTo(3, 6);
    expect([impacts.length, Math.abs((way.length - first) * TICK - BOMB_FUSE) < 2 * TICK]).toEqual([1, true]);
  });

  it('is its own vehicle only once it has left all of that, which is where a Runner aims steeply down over a rear wheel', () => {
    const over = new Set<string>();
    for (const id of SELECTABLE) {
      const { sim } = rig(id, 'howitzer', 'bomb1910');
      const { player, computer, terrain } = sim.state;
      Object.assign(player, { x: 30, z: 20, heading: 0 });
      Object.assign(computer, { x: -1000 });
      for (let way = 0; way < 72; way++) {
        for (const pitch of [PITCH_MIN, -0.24, -0.23, -0.2, 0, 0.5, 1.2, 1.39]) {
          const own = { ...player, yaw: (way * Math.PI) / 36, pitch };
          const shot = [launchPoint(own, computer, terrain), scale(direction(own.yaw, pitch), MUZZLE_SPEED), computer, terrain, [], undefined] as const;
          // By places on its way that are close together: into a part of it from outside of them all.
          let [isOut, isMet] = [false, false];
          for (let time = 0; time < 0.5; time += 5e-4) {
            const isIn = hitPart(own, flightAt(shot[0], shot[1], time)) !== null;
            isMet ||= isOut && isIn;
            isOut ||= !isIn;
          }
          if (isMet) over.add(`${id} ${pitch < -0.19} ${Math.cos(own.yaw) < 0}`);
          const [alone, whole] = [landBomb(...shot), landBomb(...shot, { own })];
          if (isMet) expect(whole.time, `${id} ${way} ${pitch}`).not.toBe(alone.time);
          else expect(whole, `${id} ${way} ${pitch}`).toEqual(alone);
        }
      }
    }
    expect([...over]).toEqual(['runner true true']); // and one that is shot straight up, as it comes down again: see steep.test.ts
  });

  it.each<SceneryKind>(['fence', 'bush', 'sheep', 'umbrella', 'cafeTable'])('is a %s that it flies through, which stops it as little as any shot', (kind) => {
    const { height } = SCENERY[kind];
    const shot = (y: number): Spot => ({ x: 38, y, z: 18.5, vel: { x: 20, y: 0, z: 0 } });
    const passes = follow(bombs([shot(3 + height + 0.2)], put(kind)));
    const [low, bare] = [follow(bombs([shot(3 + height / 2)], put(kind))), follow(bombs([shot(3 + height / 2)]))];
    expect(low.way[low.first].pos.x).toBeLessThan(40.4);
    expect([low.way[low.first].vel.x, low.way[low.first].rolling]).toEqual([20, false]);
    expect(low.first).toBeLessThan(bare.first);
    expect(passes.way[passes.first].rolling, 'over it').toBe(true);
    expect(low.impacts).toHaveLength(1);
  });

  it('has every piece of scenery as high as it is drawn', () => {
    for (const [kind, { height, model, hazard }] of Object.entries(SCENERY)) if (!hazard) expect(height, kind).toBe(KIT[model as keyof typeof KIT].size[1]);
  });

  it('lights it at that very moment, and not from the beginning or the end of a step on', () => {
    const { state } = bombs([]);
    const gone = { ...state.computer, x: -1000 };
    const timeOf = (from: Vec3, vel: Vec3, target = gone, scenery = state.scenery) => landBomb(from, vel, target, state.terrain, [], undefined, { scenery }).time - BOMB_FUSE;
    for (const y of [over, over + 0.03, over + 0.07]) {
      // The ground, a wall of the house that is 8 high, the underside of the roof, which is at 7, and a fence that is flown through.
      expect(timeOf({ x: 45, y, z: 8.5 }, { x: 3, y: 0, z: 0 }), 'ground').toBeCloseTo(Math.sqrt((2 * (y - 3)) / GRAVITY), 4);
      expect(timeOf({ x: 27.5 + over - y, y: y - 1, z: 20.5 }, { x: 20, y: 0, z: 0 }), 'wall').toBeCloseTo((HOUSE.x0 - 27.5 + y - over) / 20, 4);
      expect(timeOf({ x: 23, y: y - 1, z: 26.5 }, { x: 0, y: 12, z: 0 }), 'roof').toBeCloseTo((12 - Math.sqrt(144 - 2 * GRAVITY * (8 - y))) / GRAVITY, 4);
      expect(timeOf({ x: 37 + y - over, y: 3.6, z: 8.5 }, { x: 20, y: 0, z: 0 }, gone, [{ kind: 'fence', cell: cellOf(40, 8) }]), 'fence').toBeCloseTo((3 - y + over) / 20, 4);
    }
    // A hull: just as long after the shot as the point on its way that is the first one in it.
    const [from, vel] = [{ x: 40, y: 4.2, z: 34.5 }, { x: 20, y: 0, z: 0 }];
    const lands = Math.sqrt((2 * (from.y - 3)) / GRAVITY);
    let time = 0;
    while (time < lands && !hitPart(state.computer, flightAt(from, vel, time))) time += 1e-5;
    expect(time, 'met before it lands').toBeLessThan(lands);
    expect(timeOf(from, vel, state.computer), 'hull').toBeCloseTo(time, 4);
  });
});

describe('a 1910 shell that rolls over an edge', () => {
  const EDGE = { x: 25.5, y: 8.2, z: 26.5, vel: { x: 8, y: 0, z: 0 } };

  it('falls from there, with its fuse burning on, and lands again', () => {
    const { way } = follow(bombs([EDGE]));
    const lands = way.findIndex(({ rolling }) => rolling);
    const falls = way.findIndex(({ rolling }, i) => i > lands && !rolling);
    const down = way.findIndex(({ rolling }, i) => i > falls && rolling);
    expect([way[lands].pos.y, way[down].pos.y]).toEqual([ROOF.top, 3]);
    expect(way[falls].pos.x).toBeGreaterThan(ROOF.x1 + 1 - 0.2);
    expect(Math.abs((down - falls) * TICK - Math.sqrt((2 * (ROOF.top - 3)) / GRAVITY))).toBeLessThan(3 * TICK);
    way.slice(lands + 1, -1).forEach(({ fuse }, i) => expect(way[lands + i].fuse - fuse).toBeCloseTo(TICK, 6));
  });

  it('meets a vehicle on its way down', () => {
    const { way } = follow(bombs([EDGE], ({ computer, terrain }) => {
      Object.assign(computer, { x: 30.8, z: 26.5 });
      refreshVehicle(computer, terrain);
    }));
    const met = way.findIndex(({ rolling, vel, pos }) => !rolling && pos.x > ROOF.x1 && pos.y > 3.5 && Math.abs(Math.hypot(vel.x, vel.z) - 3) < 1e-6);
    expect(met).toBeGreaterThan(0);
  });

  it('or whose roof another one brings down: so it is foretold for a throw, and not by the way of the one bomb alone', () => {
    const lies = { x: 25, y: ROOF.top, z: 26.5, vel: { x: 0, y: 0, z: 0 }, fuse: 2.9 };
    const volley = () => bombs([lies, { ...lies, x: 19, fuse: 1 }], undefined, 1);
    const { state, shots, events } = volley();
    const { impacts } = shots.forecast(TICK);
    stepWhile(() => state.projectiles.length > 0, () => shots.step(TICK));
    const live = ofType(events, 'impact').map(({ pos }) => pos);
    expect(live.map(({ y }) => y)).toEqual([ROOF.top, 3]);
    expect(impacts.map(({ pos }) => pos)).toEqual(live);
  });
});

/** Ends turns with shots at nothing until the match is at this one. */
function until(duel: Duel, turn: number): void {
  const { state } = duel;
  stepWhile(() => state.turnNumber < turn, () => {
    if (state.phase === 'move') {
      duel.endMove(state.turn);
      duel.setAim(state.turn, state.turn === 'player' ? -Math.PI / 2 : Math.PI / 2, 1.2);
      duel.fire(state.turn);
    }
    duel.step(TICK, STILL);
  }, 'no such turn', 60_000);
}

const setupOf = (map: MapId, seed: number, vehicle: VehicleId = 'howitzer', shell: ShellId = 'bomb1910'): MatchSetup => ({
  seed, map, host: 'player', delay: 6, player: { vehicle, shell }, computer: { vehicle: 'howitzer', shell: 'shell' },
});

describe('a 1910 shell of the computer that would go off next to it', () => {
  const STEEP = { yaw: -Math.PI / 2, pitch: PITCH_MAX }; // up against the roof that it is under, from which it comes down again

  /** The computer under the roof, the player far off in the open. */
  function under(level: 'hard' | 'hell', id: VehicleId = 'howitzer') {
    range([], undefined, [], [], undefined, roof({ points: 9 }));
    const sim = createSim({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: id, playerShell: 'molotov', difficulty: level });
    const { state } = sim;
    Object.assign(state.player, { x: 50.5, z: 8.5 });
    Object.assign(state.computer, { x: 23, z: 26.5, energy: 0 });
    for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
    return sim;
  }

  it.each([['hard', 'howitzer'], ['hell', 'howitzer'], ['hell', 'mangonel']] as const)('is refused at the very angles that it is fired at, and %s with a %s fires something else', (level, id) => {
    const { state } = under(level, id);
    const [world, rng] = [generateMap(RANGE, mulberry32(1)), mulberry32(1)];
    const shots = new Projectiles({ state, world: { ...world, terrain: state.terrain }, rng, emit: () => {} }, world.buildings, 1);
    const tactician = new Tactician(level, state, rng, null, [], (aim, isPassed) => shots.rehearse('computer', 'bomb1910', aim, TICK, isPassed));
    expect([tactician.mayFire('bomb1910', STEEP), tactician.mayFire('bomb1910', { yaw: Math.PI / 2, pitch: 0.05 })]).toEqual([false, true]);
    expect(tactician.instead('bomb1910', { yaw: Math.PI / 2, pitch: 0.05 })).toBeNull();
    const other = tactician.instead('bomb1910', STEEP)!;
    expect(tactician.mayFire(other.shell, other.aim)).toBe(true);
  });

  it.each(['hard', 'hell'] as const)('is not fired by %s, whatever has turned its aim there, and it does not pass its turn for that', (level) => {
    const sim = under(level);
    vi.spyOn(Tactician.prototype, 'chooseShell').mockReturnValue('bomb1910');
    vi.spyOn(Tactician.prototype, 'aim').mockReturnValue(STEEP);
    sim.endMove();
    sim.setAim(Math.PI, 0.3);
    sim.fire();
    const events: SimEvent[] = [];
    stepWhile(() => sim.state.turnNumber < 3 && sim.state.phase !== 'over', () => events.push(...sim.step(TICK, IDLE)));
    expect(ofType(events, 'fired').filter(({ side }) => side === 'computer')).toHaveLength(1);
    expect(ofType(events, 'passed')).toEqual([]);
    expect(ofType(events, 'damage').filter(({ side }) => side === 'computer')).toEqual([]);
  });
});

/** At the first turn on which there are barges, where the map has any, and with all its hydrants open. */
function ready(map: MapId, vehicle: VehicleId, seed = 3): Duel {
  const duel = createDuel(duelOf(setupOf(map, seed, vehicle)));
  const { barges, hydrants } = duel.state;
  if (barges) until(duel, [5, 7].find((turn) => visitAt(barges, turn) === turn)!);
  if (hydrants) openJets(duel.state, [...hydrants.whole]);
  return duel;
}

describe('the forecast of a 1910 shell', () => {
  it('ends where, when and by what the real one does, and is what a Trebuchet is shown: 100 aims on each of five maps, with barges, jets, scenery and roofs', () => {
    const ends = { barge: 0, jet: 0, map: 0, long: 0, scenery: 0 };
    let all = 0;
    for (const map of ['battlefield', 'shanghai', 'downtown', 'farm', 'hongkong'] as MapId[]) {
      const duel = ready(map, 'trebuchet');
      const start = structuredClone(duel.save());
      const dice = mulberry32(17);
      for (let i = 0; i < 100; i++) {
        duel.load(structuredClone(start));
        const { player, computer, terrain, obstacles, barges } = duel.state;
        duel.endMove('player');
        duel.setAim('player', i % 10 === 0 ? -Math.PI / 2 : Math.PI / 2 + (dice() - 0.5) * 2.4, -0.1 + dice() * 1.45);
        const { landing } = duel.preview('player');
        const shotFrom = [launchPoint(player, computer, terrain, obstacles), scale(direction(player.yaw, player.pitch), MUZZLE_SPEED), computer, terrain, obstacles, barges] as const;
        const said = landBomb(...shotFrom, { ...lightersOf(duel.state), own: player });
        if (landBomb(...shotFrom).time > said.time + TICK) ends.scenery++;
        duel.fire('player');
        const [shot] = duel.state.projectiles;
        const events: SimEvent[] = [];
        let steps = 0;
        stepWhile(() => duel.state.projectiles.includes(shot), () => {
          events.push(...duel.step(TICK, STILL));
          steps++;
        });
        const [impact] = ofType(events, 'impact');
        const where = `${map} ${i}`;
        all++;
        expect(!impact, where).toBe(said.isDud);
        expect(steps * TICK - said.time, where).toBeGreaterThan(-1e-6); // it is told with the step in which it comes to pass
        expect(steps * TICK - said.time, where).toBeLessThan(1.01 * TICK);
        expect(landing, where).not.toBeNull();
        for (const axis of ['x', 'y', 'z'] as const) {
          expect(landing![axis], where).toBeCloseTo(said.pos[axis], 9);
          if (impact) expect(impact.pos[axis], where).toBeCloseTo(said.pos[axis], 6);
        }
        if (said.by !== 'fuse') ends[said.by as 'barge' | 'jet' | 'map']++;
        else if (said.time > 9) ends.long++;
      }
    }
    expect(all).toBe(500);
    for (const [kind, n] of Object.entries(ends)) expect(n, kind).toBeGreaterThan(0);
  }, 120_000);

  it('tells how long it takes by the way and not by the ticks: a barge that is struck in the middle of one ends it there', () => {
    const { state } = ready('shanghai', 'howitzer');
    const { player, computer, terrain, obstacles, barges } = state;
    const dice = mulberry32(17);
    const ways = Array.from({ length: 300 }, () => {
      const [yaw, pitch] = [Math.PI / 2 + (dice() - 0.5) * 1.6, dice() * 1.3];
      return landBomb(launchPoint({ ...player, yaw, pitch }, computer, terrain), scale(direction(yaw, pitch), MUZZLE_SPEED), computer, terrain, obstacles, barges);
    }).filter(({ by }) => by === 'barge');
    expect(ways.length).toBeGreaterThan(5);
    expect(ways.filter(({ time }) => Math.abs(time / TICK - Math.round(time / TICK)) > 0.01).length).toBeGreaterThan(ways.length / 2);
  });

  it('is that of the whole throw of a Mangonel: 40 throws on each of three maps go off where and when they are foretold to', () => {
    const placed = (step: number, { x, y, z }: Vec3) => [step, ...[x, y, z].map((n) => Number(n.toFixed(6)))];
    let [bombsSeen, thrownBack] = [0, 0];
    for (const map of ['farm', 'downtown', 'hongkong'] as MapId[]) {
      const duel = createDuel(duelOf(setupOf(map, 2, 'mangonel')));
      const start = structuredClone(duel.save());
      const dice = mulberry32(23);
      for (let i = 0; i < 40; i++) {
        duel.load(structuredClone(start));
        const { state } = duel;
        duel.endMove('player');
        const at = i % 2 ? exactAim(state.player, state.computer, 'bomb1910', state.terrain) : { yaw: Math.PI / 2 + (dice() - 0.5) * 2.4, pitch: -0.1 + dice() * 1.4 };
        duel.setAim('player', at.yaw, at.pitch);
        duel.fire('player');
        const world = generateMap(map, mulberry32(2));
        const flight = new Projectiles({ state, world: { ...world, terrain: state.terrain, spans: state.spans }, rng: () => 0, emit: () => {} }, world.buildings, 2);
        flight.load(structuredClone(duel.save()).shots);
        const ahead = flight.forecast(TICK);
        if (ahead.bounced !== undefined) thrownBack++;
        const told = ahead.impacts.filter(({ radius }) => radius === 5).map(({ step, pos }) => placed(step, pos));
        const live: typeof told = [];
        let step = 0;
        stepWhile(() => state.projectiles.some(({ fragment }) => !fragment), () => {
          for (const { pos, shell } of ofType(duel.step(TICK, STILL), 'impact')) if (shell === 'bomb1910') live.push(placed(step, pos));
          step++;
        });
        expect(told, `${map} ${i}`).toEqual(live);
        bombsSeen += live.length;
      }
    }
    expect(bombsSeen).toBeGreaterThan(200);
    expect(thrownBack).toBeGreaterThan(5);
  }, 120_000);
});

describe('a copy of a match with a 1910 shell in the air', () => {
  const setup = setupOf('battlefield', 5);
  const world = mapOf(setup);
  const taken = (s: Snapshot) => (
    readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(s) }) !== null && isCopyOf(s, setup, 'battlefield', world)
  );
  /** One moment of a shot: before it has touched anything, and later as it rolls. */
  function moments() {
    const duel = createDuel(duelOf(setup));
    duel.endMove('player');
    duel.setAim('player', Math.PI / 2, 0.25);
    duel.fire('player');
    const all: Snapshot[] = [];
    stepWhile(() => duel.state.projectiles.length > 0, () => {
      all.push(copyOf(duel));
      duel.step(1 / 50, STILL);
    });
    return { all, flying: all[20], rolling: all.find(({ state }) => state.projectiles[0].rolling)! };
  }

  it('is taken in every one of its moments', () => {
    const { all } = moments();
    expect(all.length).toBeGreaterThan(200);
    expect(all.filter((s) => !taken(s))).toEqual([]);
  });

  it.each<[string, 'flying' | 'rolling', (s: Snapshot) => void]>([
    ['a fuse that burns in the air', 'flying', (s) => {
      s.state.projectiles[0].fuse = 1;
      s.shots.payloads[0].track!.body.fuse = 1;
    }],
    ['a fuse longer than any', 'rolling', (s) => {
      s.state.projectiles[0].fuse = 6;
      s.shots.payloads[0].track!.body.fuse = 6;
    }],
    ['a fuse of another length than its track', 'rolling', (s) => (s.state.projectiles[0].fuse -= 0.5)],
    ['no word of what it has touched', 'rolling', (s) => delete s.shots.payloads[0].track!.body.lit],
    ['one that rolls only as it is seen', 'flying', (s) => (s.state.projectiles[0].rolling = true)],
    ['a track more than a tick ahead', 'rolling', (s) => (s.shots.payloads[0].track!.ahead = 0.5)],
    ['no word of how far its track is ahead', 'rolling', (s) => delete (s.shots.payloads[0].track as { ahead?: number }).ahead],
  ])('is refused with %s', (_, when, change) => {
    const s = structuredClone(moments()[when]);
    expect(taken(s)).toBe(true);
    change(s);
    expect(taken(s)).toBe(false);
  });
});
