// Fire hydrants: what bursts one, what its jet of water stops and puts out and for how long, how the computer uses them, and that both
// devices agree on all of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN } from '../src/contract';
import type { DriveInput, MatchConfig, MatchState, ShellId, Side, SimEvent, Vec3, VehicleState } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type TickInput } from '../src/net/protocol';
import { createDuel, createSim, type Duel, type Snapshot } from '../src/sim';
import { direction, landingOf, launchPoint, MAX_TIME, scale, solvePitch, traceBeam, traceShot, traceTicks } from '../src/sim/ballistics';
import type { Barrage } from '../src/sim/barrage';
import { reaches } from '../src/sim/computer';
import { hitPart } from '../src/sim/hit';
import { dry, firstJet, isInJet, isSprayed, isSprayedOn, JET_HIGH, JET_REACH, JET_TURNS, STRIKE_HIGH } from '../src/sim/hydrants';
import { HYDRANTS } from '../src/sim/maps/downtown';
import { predictBomb, Projectiles, traceThrow } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { Tactician } from '../src/sim/tactics';
import { generateMap, withinBlast } from '../src/sim/terrain';
import type { Track } from '../src/sim/train';
import { VEHICLES } from '../src/sim/data';
import { createVehicle, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, land, ofType, repeatTick, stepWhile, throwAt, throwOnto } from './helpers';
import { cellOf, guns, line, RANGE, range } from './range';
import { copyOf, HYDRANT_TAMPERS, put as putCells } from './tamper';

afterEach(() => void vi.restoreAllMocks());

const STILL = { player: IDLE, computer: IDLE };
const AWAY = Math.PI; // off the map, at nothing
const POST = cellOf(20, 30); // far from everybody and everything
const G = 3;
const middle = (cell: number) => ({ x: (cell % MAP_W) + 0.5, z: Math.floor(cell / MAP_W) + 0.5 });

interface Field { posts?: number[]; floor?: Block; fuel?: number[]; barrages?: Barrage[]; tracks?: Track[] }

const field = ({ posts = [POST], floor = Block.Wood, fuel = [], barrages = [], tracks = [] }: Field = {}) => (
  range(barrages, undefined, fuel, tracks, floor, (b) => void b.hydrants.push(...posts))
);

/** With ground so many blocks higher beside the hydrant, from which a hull on it juts out over that. */
const raised = (high: number) => range([], undefined, [], [], Block.Wood, (b) => {
  if (high > 0) b.fill(17, 19, 29, 31, G + high, Block.Stone);
  b.hydrants.push(POST);
});

/** Two humans on the range, with a hydrant. */
function duelWith(more: Partial<MatchConfig> = {}, laid: Field = {}): Duel {
  field(laid);
  return createDuel({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' }, ...more });
}

/** Plays on, both sides shooting at nothing, until this turn has begun. */
function until(duel: Duel, turn: number): SimEvent[] {
  const { state } = duel;
  const events: SimEvent[] = [];
  stepWhile(() => state.turnNumber < turn && state.phase !== 'over', () => {
    const { turn: side } = state;
    if (state.phase === 'move') {
      duel.endMove(side);
      duel.setAim(side, AWAY, 0.3);
      duel.fire(side);
    }
    events.push(...duel.step(1 / 60, STILL));
  }, 'no such turn', 20_000);
  return events;
}

const put = (duel: Duel, v: VehicleState, x: number, z: number) => {
  Object.assign(v, { x, z });
  refreshVehicle(v, duel.state.terrain);
};
const lit = (v: VehicleState, turns = 3) => Object.assign(v, { burnStacks: 2, burnTurnsLeft: turns });
const burst = (duel: Duel, cell = POST) => throwOnto(duel, duel.state.turn, [{ ...middle(cell), y: G + 0.5 }]);

/** With a jet that runs since the turn before. */
function wet(more: Partial<MatchConfig> = {}, laid: Field = {}): Duel {
  const duel = duelWith(more, laid);
  burst(duel);
  until(duel, 2);
  expect(duel.state.hydrants).toEqual({ whole: (laid.posts ?? [POST]).filter((cell) => cell !== POST), jets: [{ cell: POST, until: 4 }] });
  return duel;
}

describe('what bursts a hydrant', () => {
  it.each<[string, ShellId, number, number, boolean]>([
    ['a lance on its cell', 'lance', 0, G + 0.5, true],
    ['a lance on the next cell', 'lance', 1, G + 0.5, false],
    ['a sword on its cell', 'sword', 0, G + 0.5, true],
    ['the blast of a Shell two cells off', 'shell', 1.9, G + 0.01, true],
    ['the blast of a Shell three cells off', 'shell', 3, G + 0.01, false],
    ['a 1910 shell near it', 'bomb1910', 4, G, true],
    ['a 1910 shell farther off', 'bomb1910', 5.5, G, false],
  ])('%s', (_name, playerShell, off, y, bursts) => {
    const duel = duelWith({ playerShell });
    const { x, z } = middle(POST);
    const events = throwOnto(duel, 'player', [{ x: x + off, y, z }]);
    expect(ofType(events, 'hydrantBurst')).toEqual(bursts ? [{ type: 'hydrantBurst', cell: POST, until: 1 + JET_TURNS }] : []);
    expect(duel.state.hydrants).toEqual(bursts ? { whole: [], jets: [{ cell: POST, until: 4 }] } : { whole: [POST], jets: [] });
    expect(duel.state.terrain.jets).toEqual(bursts ? [POST] : undefined);
    expect(ofType(events, 'shotLost')).toEqual([]); // the shot that has burst it goes off as ever
    expect(ofType(events, 'impact').length).toBe(playerShell === 'sword' ? 5 : 1);
  });

  it('the blast of a Shell that strikes a vehicle beside it, and digs nothing', () => {
    const duel = duelWith({ playerShell: 'shell', computerVehicle: 'mangonel' }); // which stops none
    const { x, z } = middle(POST);
    put(duel, duel.state.computer, x + 2.5, z);
    const events = throwOnto(duel, 'player', [{ x: x - 0.4, y: G + 0.8, z, vel: { x: 15, y: 0, z: 0 } }]);
    expect(ofType(events, 'impact').map(({ on }) => on)).toEqual(['vehicle']);
    expect([ofType(events, 'hydrantBurst').length, duel.state.terrain.crater[POST]]).toEqual([1, 0]);
  });

  it.each<ShellId>(['lance', 'rooster', 'molotov', 'mjolnir', 'sword', 'shell', 'boulder'])('a %s that strikes a vehicle over it, when that is no more than three blocks above its ground, or as near as its blast reaches', (playerShell) => {
    expect(STRIKE_HIGH).toBe(3);
    const reach = { shell: 2, boulder: 2 }[playerShell as string] ?? STRIKE_HIGH;
    const { x, z } = middle(POST);
    for (const [high, above, struck] of [[0, 1.5, true], [1, reach - 0.3, true], [1, reach + 0.3, false], [18, 19.5, false]] as const) {
      raised(high);
      const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'tiger2', playerShell, pvp: { computerShell: 'lance' } });
      put(duel, duel.state.computer, x - 1, z);
      const events = throwOnto(duel, 'player', [{ x: x + 0.3, y: G + above, z, vel: { x: -10, y: 0, z: 0 } }]);
      const [hit] = ofType(events, 'impact').filter(({ on }) => on === 'vehicle');
      expect(Math.abs(hit.pos.y - G - above), `${above} above it`).toBeLessThan(0.2);
      expect(ofType(events, 'hydrantBurst').map(({ cell }) => cell), `${above} above it`).toEqual(struck ? [POST] : []);
    }
  });

  it('a beam that ends on its cell, and not one that passes over it', () => {
    for (const [far, bursts] of [[0, true], [4, false]] as const) {
      const duel = duelWith({ playerShell: 'beam' });
      const { player } = duel.state;
      const { x, z } = middle(POST);
      put(duel, player, x, z - 8);
      duel.endMove('player');
      duel.setAim('player', 0, Math.atan2(-1.6, 8 + far));
      duel.fire('player');
      const events = duel.step(1 / 60, STILL);
      expect(ofType(events, 'beam')[0].to.z).toBeCloseTo(z + far, 0);
      expect(ofType(events, 'hydrantBurst').length, `${far} blocks behind it`).toBe(Number(bursts));
    }
  });

  it('no fireball, and nobody who drives over it: it is in nobody\'s way', () => {
    const duel = duelWith({ playerShell: 'molotov' });
    throwAt(duel, 'player', [{ ...middle(POST), y: G + 0.5 }]);
    const copy = copyOf(duel);
    copy.state.projectiles[0].fragment = true;
    duel.load(copy);
    expect(ofType(land(duel), 'impact').length).toBe(1);
    until(duel, 3);
    const { player } = duel.state;
    const { x, z } = middle(POST);
    put(duel, player, x - 4, z);
    stepWhile(() => player.x < x + 3, () => void duel.step(1 / 60, { ...STILL, player: { x: 1, z: 0 } }));
    expect([player.z, player.wheelsHit.includes(true)]).toEqual([z, false]);
    expect(duel.state.hydrants).toEqual({ whole: [POST], jets: [] });
  });

  it('a shell of the map, and each of those that one blast reaches', () => {
    const posts = [POST, POST + 2];
    const duel = duelWith({}, { posts, barrages: [guns([POST + 1])] });
    const events = until(duel, 3);
    expect(ofType(events, 'hydrantBurst').map(({ cell }) => cell)).toEqual(posts);
    expect(duel.state.hydrants).toEqual({ whole: [], jets: posts.map((cell) => ({ cell, until: 6 })) });
  });

  it('once: when its water has run out nothing is left of it to burst', () => {
    const duel = wet();
    until(duel, 5);
    expect(ofType(burst(duel), 'hydrantBurst')).toEqual([]);
    expect(duel.state.hydrants).toEqual({ whole: [], jets: [] });
  });
});

describe('its jet', () => {
  it('rises through the next two turns, and is gone as the one after them begins', () => {
    const duel = duelWith();
    burst(duel);
    for (const turn of [2, 3]) {
      expect(ofType(until(duel, turn), 'jetEnded')).toEqual([]);
      expect(duel.state.terrain.jets, `turn ${turn}`).toEqual([POST]);
    }
    expect(ofType(until(duel, 4), 'jetEnded')).toEqual([{ type: 'jetEnded', cells: [POST] }]);
    expect('jets' in duel.state.terrain).toBe(false);
  });

  it('is one cell wide and six blocks high', () => {
    const { terrain } = wet().state;
    const { x, z } = middle(POST);
    expect(JET_HIGH).toBe(6);
    for (const [dx, y, dz, isIn] of [[0, G + 0.1, 0, true], [0, G + 5.9, 0, true], [0, G + 6.1, 0, false], [0.49, G + 3, -0.49, true], [0.51, G + 3, 0, false], [0, G + 3, 0.51, false]] as const) {
      expect(isInJet(terrain, { x: x + dx, y, z: z + dz }), `${dx} ${y} ${dz}`).toBe(isIn);
    }
    expect(firstJet(terrain, { x: x - 2, y: G + 1, z }, { x: x + 2, y: G + 1, z })).toEqual({ share: 0.375, pos: { x: x - 0.5, y: G + 1, z } });
  });

  const { x: X, z: Z } = middle(POST);
  /** One shot, level and from three blocks beside the jet, whose fuse, if it has one, burns for longer than that takes. */
  const level = (duel: Duel, y: number, vx = 20, rolling = false): SimEvent[] => {
    throwAt(duel, 'computer', [{ x: X - 3, y, z: Z, vel: { x: vx, y: 0, z: 0 } }]);
    const copy = copyOf(duel);
    const [p] = copy.state.projectiles;
    const { track } = copy.shots.payloads[0];
    if (track) {
      p.fuse = track.body.fuse = 3;
      p.rolling = track.body.rolling = rolling;
    }
    duel.load(copy);
    return land(duel);
  };

  it.each<ShellId>(['lance', 'shell', 'boulder', 'rooster', 'molotov', 'mjolnir', 'sword', 'bomb1910'])('a flat %s that comes into it is lost, without an explosion', (computerShell) => {
    const duel = wet({ pvp: { computerShell } });
    const events = level(duel, G + 2);
    const lost = ofType(events, 'shotLost');
    expect(lost.length).toBeGreaterThan(0); // a sword splits first, at the top of its arc
    for (const { shell, fragment, pos } of lost) {
      expect([shell, fragment]).toEqual([computerShell, false]);
      expect(Math.abs(pos.x - X)).toBeLessThanOrEqual(0.5 + 1e-9);
    }
    expect(ofType(events, 'impact').length).toBe(computerShell === 'sword' ? 5 - lost.length : 0);
    expect(duel.state.projectiles).toEqual([]);
  });

  it.each<[string, ShellId]>([['a shot', 'shell'], ['a 1910 shell', 'bomb1910']])('%s above it flies on', (_name, computerShell) => {
    const events = level(wet({ pvp: { computerShell } }), G + 8);
    expect([ofType(events, 'shotLost').length, ofType(events, 'impact').length]).toEqual([0, 1]);
    expect(ofType(events, 'impact')[0].pos.x).toBeGreaterThan(X + 1);
  });

  it('a 1910 shell that rolls into it is lost', () => {
    const duel = wet({ pvp: { computerShell: 'bomb1910' } });
    expect(ofType(level(duel, G, 6, true), 'shotLost')).toEqual([{ type: 'shotLost', pos: { x: X - 0.5, y: G, z: Z }, shell: 'bomb1910', fragment: false }]);
  });

  it.each([['level', 0], ['downward', -0.2]] as const)('a sword that is fired %s from inside it is lost before it splits, in the match as foretold', (_name, pitch) => {
    const duel = wet({ computerVehicle: 'trebuchet', pvp: { computerShell: 'sword' } });
    const { computer, player, terrain } = duel.state;
    put(duel, computer, X, Z);
    const aimed = { ...computer, yaw: -Math.PI / 2, pitch };
    const traces = traceThrow(computer.id, launchPoint(aimed, player, terrain, []), scale(direction(aimed.yaw, pitch), MUZZLE_SPEED), player, duel.state, FLOOR);
    expect(traces.map(({ lost, split }) => [lost, split])).toEqual([[true, undefined]]);
    const [foretold, live, events] = bothEnds(duel, aimed.yaw, pitch);
    expect(live).toEqual(foretold);
    expect([ofType(events, 'split').length, ofType(events, 'shotLost').length, ofType(events, 'impact').length]).toEqual([0, 1, 0]);
  });

  it('it does not reach below its ground: a 1910 shell that rolls in a crater beside it comes back from the bank, and a shot strikes that', () => {
    for (const [computerShell, y, vx] of [['bomb1910', G - 1, 6], ['lance', G - 0.3, 20]] as const) {
      const duel = wet({ pvp: { computerShell } });
      const { terrain, player } = duel.state;
      for (let x = 15; x < 20; x++) for (let z = 28; z <= 32; z++) terrain.height[cellOf(x, z)] = G - 1;
      expect([G - 0.01, G].map((at) => isInJet(terrain, { x: X - 0.5, y: at, z: Z }))).toEqual([false, true]);
      const [from, vel] = [{ x: X - 3, y, z: Z }, { x: vx, y: 0, z: 0 }];
      const foretold = computerShell === 'lance' ? landingOf(traceShot(from, vel, terrain, player)) : predictBomb(from, vel, player, terrain).at(-1)!;
      expect(isInJet(terrain, foretold), computerShell).toBe(false);
      const events = level(duel, y, vx, computerShell === 'bomb1910');
      expect([ofType(events, 'shotLost').length, ofType(events, 'impact').length], computerShell).toEqual([0, 1]);
      if (computerShell === 'lance') expect(ofType(events, 'impact')[0].pos).toEqual(foretold);
    }
  });

  it('it stops fireballs, and no beam', () => {
    const duel = wet({ pvp: { computerShell: 'molotov' } });
    const events = throwOnto(duel, 'computer', [{ x: X - 0.6, y: G + 0.01, z: Z }]); // the bottle breaks right beside it
    const balls = ofType(events, 'shotLost').filter(({ fragment }) => fragment);
    expect(balls.length + ofType(events, 'impact').length).toBe(5);
    expect(balls.length).toBeGreaterThan(0);

    const beamed = wet({ pvp: { computerShell: 'beam' } });
    const { player, computer } = beamed.state;
    put(beamed, player, X - 5, Z);
    put(beamed, computer, X + 5, Z);
    beamed.endMove('computer');
    beamed.setAim('computer', -Math.PI / 2, 0);
    beamed.fire('computer');
    expect(ofType(beamed.step(1 / 60, STILL), 'beam')[0].result).toBe('vehicle');
  });

  it('the shot that burst it has gone off already, and the next pellet of the same throw is lost in it', () => {
    const duel = duelWith({ playerVehicle: 'mangonel', playerShell: 'lance' });
    throwAt(duel, 'player', [{ x: X, y: G + 0.3, z: Z }, { x: X - 4, y: G + 2, z: Z, vel: { x: 12, y: 0, z: 0 } }]);
    const events = land(duel);
    expect(ofType(events, 'hydrantBurst').length).toBe(1);
    expect(ofType(events, 'shotLost').length).toBe(1);
    expect(ofType(events, 'impact').length).toBe(1);
  });

  it('a shot that begins in it is lost at once', () => {
    const duel = wet();
    const { computer } = duel.state;
    put(duel, computer, X + 2.5, Z);
    duel.endMove('computer');
    duel.setAim('computer', -Math.PI / 2, 0);
    expect(duel.preview('computer').points.at(-1)!.x).toBeGreaterThan(X - 1);
    duel.fire('computer');
    const events = land(duel);
    expect([ofType(events, 'shotLost').length, ofType(events, 'impact').length]).toEqual([1, 0]);
  });

  it.each([['its gun in it', 0], ['its barrel through it', 0.8]] as const)('a shot with %s is lost, however far past it the muzzle is, and a beam is not', (_name, off) => {
    for (const shell of ['lance', 'beam'] as const) {
      const duel = wet({ pvp: { computerShell: shell } });
      const { computer, player, terrain } = duel.state;
      put(duel, computer, X + off, Z);
      put(duel, player, X - 9, Z);
      const yaw = -Math.PI / 2;
      expect(reaches(computer, { yaw, pitch: 0 }, player, terrain, [])).toBe(false);
      duel.endMove('computer');
      duel.setAim('computer', yaw, 0);
      expect(isInJet(terrain, duel.preview('computer').points.at(-1)!)).toBe(shell === 'lance');
      duel.fire('computer');
      const events = [...duel.step(1 / 60, STILL), ...land(duel)];
      expect(ofType(events, 'shotLost').length).toBe(Number(shell === 'lance'));
      expect(ofType(events, 'impact').length).toBe(0);
      expect(ofType(events, 'beam').map(({ result }) => result)).toEqual(shell === 'beam' ? ['vehicle'] : []);
    }
  });

  it('a 1910 shell that comes into it just before a hull is lost, and does not come out again off that', () => {
    let near = 0;
    for (let i = 0; i < 40; i++) {
      const duel = wet({ pvp: { computerShell: 'bomb1910' }, playerVehicle: 'mangonel' });
      const { state } = duel;
      const { player } = state;
      const inside = (x: number) => [1, 1.02, 1.04].some((y) => hitPart(player, { x, y: G + y, z: Z }) !== null);
      put(duel, player, X + 3, Z);
      while (!inside(X - 0.42)) put(duel, player, player.x - 0.01, Z);
      if (inside(X - 0.5)) continue;
      near++;
      throwAt(duel, 'computer', [{ x: X - 1.2 - i * 0.004, y: G + 1.05, z: Z, vel: { x: 8, y: 0, z: 0 } }]);
      const copy = copyOf(duel);
      copy.state.projectiles[0].fuse = copy.shots.payloads[0].track!.body.fuse = 3;
      duel.load(copy);
      const world = generateMap(RANGE, mulberry32(1));
      const flight = new Projectiles({ state: duel.state, world: { ...world, terrain: duel.state.terrain }, rng: () => 0, emit: () => {} }, world.buildings, 1);
      flight.load(copyOf(duel).shots);
      const { passes, impacts } = flight.forecast(1 / 60);
      expect([passes.flat().at(-1)!.met !== null, impacts.length]).toEqual([true, 0]);
      expect(ofType(land(duel), 'shotLost').map(({ pos }) => pos.x), `case ${i}`).toEqual([X - 0.5]);
    }
    expect(near).toBeGreaterThan(20);
  });

  type End = [how: 'lost' | 'vehicle' | 'ground', at: Vec3];
  const written = (ends: End[]) => ends.map(([how, { x, y, z }]) => `${how} ${[x, y, z].map((n) => (Math.abs(n) < 1e-9 ? 0 : n).toFixed(5)).join(' ')}`).sort();
  const FLOOR = new Uint8Array(MAP_W * MAP_D).fill(G);

  /** Where a shot of the computer at these angles ends, first as it is foretold and then as it is fired; off the map it ends nowhere. */
  function bothEnds(duel: Duel, yaw: number, pitch: number): [foretold: string[], live: string[], events: SimEvent[]] {
    duel.endMove('computer');
    duel.setAim('computer', yaw, pitch);
    const { state } = duel;
    const { computer, player, terrain, obstacles, computerShell: shell } = state;
    const shot = [launchPoint(computer, player, terrain, obstacles), scale(direction(computer.yaw, computer.pitch), MUZZLE_SPEED)] as const;
    let foretold: End[];
    if (shell === 'bomb1910') {
      const end = predictBomb(...shot, player, terrain, obstacles, undefined, { scenery: state.scenery, own: computer }).at(-1)!;
      foretold = end.y < 0 ? [] : [[isInJet(terrain, end) ? 'lost' : 'ground', end]]; // off the map its fuse has never burnt
    } else {
      const traces = shell === 'sword' ? traceThrow(computer.id, ...shot, player, state, FLOOR) : [traceTicks(...shot, player, MAX_TIME, { terrain, obstacles }, false)];
      foretold = traces.flatMap((end): End[] => (end.lost ? [['lost', end.pos]] : end.hit === 'none' ? [] : [[end.hit === 'vehicle' ? 'vehicle' : 'ground', landingOf(end)]]));
    }
    if (shell !== 'sword' && foretold[0]?.[0] !== undefined) {
      const { landing } = duel.preview('computer');
      expect(written([[foretold[0][0], landing!]])).toEqual(written(foretold.slice(0, 1)));
    }
    duel.fire('computer');
    const events = land(duel);
    const lost = ofType(events, 'shotLost').filter(({ fragment }) => !fragment).map(({ pos }): End => ['lost', pos]);
    const impacts = ofType(events, 'impact').map(({ on, pos }): End => [on === 'vehicle' ? 'vehicle' : 'ground', pos]);
    return [written(foretold), written([...lost, ...(shell === 'molotov' ? impacts.slice(0, 1 - lost.length) : impacts)]), events]; // no fireballs
  }

  it.each<ShellId>(['lance', 'shell', 'boulder', 'rooster', 'molotov', 'mjolnir', 'sword', 'bomb1910'])('a %s ends in the match where it was foretold, from beside it, in it and with the barrel through it', (computerShell) => {
    const duel = wet({ playerVehicle: 'mangonel', computerVehicle: 'trebuchet', pvp: { computerShell } });
    put(duel, duel.state.player, X + 7, Z);
    Object.assign(duel.state.player, { hp: 1e6, maxHp: 1e6 });
    const dice = mulberry32(5);
    const seen = { lost: 0, vehicle: 0, ground: 0 };
    let shots = 0;
    for (const off of [6, 3.5, 1.2, 0]) {
      put(duel, duel.state.computer, X - off, Z);
      const before = copyOf(duel);
      for (let i = 0; i < 60; i++, shots++) {
        duel.load(structuredClone(before));
        const yaw = Math.PI / 2 + (dice() - 0.5) * (off > 1 ? 1.6 / off : 6); // past both edges of the jet
        const pitch = [-0.26 + dice() * 0.5, -0.26 + dice() * 1.65, 1.2 + dice() * 0.19][i % 3]; // into it, over the top of it, and steeply out of that
        const [foretold, live] = bothEnds(duel, yaw, pitch);
        expect(live, `from ${off}, shot ${i}`).toEqual(foretold);
        for (const how of ['lost', 'vehicle', 'ground'] as const) seen[how] += Number(live.some((end) => end.startsWith(how)));
      }
      duel.load(before);
    }
    expect(shots).toBeGreaterThanOrEqual(200);
    expect(seen.lost).toBeGreaterThan(60);
    expect(seen.ground).toBeGreaterThan(40);
    if (computerShell !== 'bomb1910') expect(seen.vehicle).toBeGreaterThan(0); // that one goes off by its fuse alone
  });

  it.each<ShellId>(['lance', 'shell', 'molotov', 'sword', 'bomb1910'])('a %s from a crater beside it ends in the match where it was foretold, in the bank or in the water over that', (computerShell) => {
    const dice = mulberry32(6);
    const seen = { lost: 0, ground: 0 };
    for (const deep of [1, 2]) {
      const duel = wet({ playerVehicle: 'mangonel', computerVehicle: 'trebuchet', pvp: { computerShell } });
      const { terrain, player, computer } = duel.state;
      for (let x = 13; x < 20; x++) for (let z = 27; z <= 33; z++) terrain.height[cellOf(x, z)] = G - deep;
      put(duel, player, X + 7, Z);
      put(duel, computer, X - 4, Z);
      Object.assign(player, { hp: 1e6, maxHp: 1e6 });
      const before = copyOf(duel);
      for (let i = 0; i < 60; i++) {
        duel.load(structuredClone(before));
        const [foretold, live] = bothEnds(duel, Math.PI / 2 + (dice() - 0.5) * 0.5, -0.26 + dice() * (i % 2 ? 0.4 : 1));
        expect(live, `${deep} deep, shot ${i}`).toEqual(foretold);
        for (const how of ['lost', 'ground'] as const) seen[how] += Number(live.some((end) => end.startsWith(how)));
      }
    }
    expect(Math.min(seen.lost, seen.ground)).toBeGreaterThan(5);
  });

  it.each(['tiger2', 'abrams'] as const)('the swords of one throw at a %s over a hydrant are foretold with the jet that one of them raises for the others, also one that is blocked', (playerVehicle) => {
    const seen = { taken: 0, onlyBlocked: 0 };
    for (const high of [0, 1]) {
      raised(high);
      const duel = createDuel({ seed: 1, map: RANGE, playerVehicle, computerVehicle: 'trebuchet', playerShell: 'lance', pvp: { computerShell: 'sword' } });
      until(duel, 2);
      const { player, computer } = duel.state;
      put(duel, player, X - 1, Z);
      put(duel, computer, X + 9, Z);
      Object.assign(player, { hp: 1e6, maxHp: 1e6 });
      const before = copyOf(duel);
      const dice = mulberry32(3);
      for (let i = 0; i < 400; i++) {
        duel.load({ ...structuredClone(before), rng: i }); // other rolls for each, as to block it
        const goal = { x: X - 0.5 + dice() * 1.5, y: G + high + 0.3 + dice() * 2.5, z: Z + (dice() - 0.5) * 0.9 };
        const [foretold, live, events] = bothEnds(duel, Math.atan2(goal.x - computer.x, goal.z - computer.z), solvePitch(computer, goal, i % 2 === 1));
        const blocked = ofType(events, 'blocked').length;
        const [onHull, others] = [true, false].map((is) => [foretold, live].map((ends) => ends.filter((end) => end.startsWith('vehicle') === is)));
        expect(others[1], `on ${high}, throw ${i}`).toEqual(others[0]);
        expect(onHull[1].length + blocked, `on ${high}, throw ${i}`).toBe(onHull[0].length);
        expect(before.state.hydrants).toEqual({ whole: [POST], jets: [] });
        const hasBurst = ofType(events, 'hydrantBurst').length > 0;
        seen.taken += Number(hasBurst && ofType(events, 'shotLost').length > 0);
        if (!hasBurst || blocked === 0 || ofType(events, 'impact').some(({ pos }) => cellOf(Math.floor(pos.x), Math.floor(pos.z)) === POST)) continue;
        seen.onlyBlocked++;
        if (onHull[1].length === 0) expect(ofType(events, 'damage')).toEqual([]);
      }
    }
    expect(seen.taken).toBeGreaterThan(0);
    expect(seen.onlyBlocked > 0).toBe(playerVehicle === 'abrams');
  });

  it.each<ShellId>(['lance', 'shell', 'boulder', 'rooster', 'molotov', 'mjolnir', 'sword', 'bomb1910', 'beam'])('a %s at a vehicle on a roof over a hydrant ends, and bursts that or not, as it was foretold', (computerShell) => {
    const dice = mulberry32(8);
    const seen = { shots: 0, onVehicle: 0, burst: 0, above: 0 };
    for (const high of [0, 1, 2, 4, 18]) {
      raised(high);
      const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'tiger2', computerVehicle: 'trebuchet', playerShell: 'lance', pvp: { computerShell } });
      until(duel, 2);
      const { state } = duel;
      const { player, computer } = state;
      put(duel, player, X - 1, Z);
      put(duel, computer, X + 9, Z);
      Object.assign(player, { hp: 1e6, maxHp: 1e6 });
      const before = copyOf(duel);
      const { ground } = generateMap(RANGE, mulberry32(1));
      for (let i = 0; i < 50; i++, seen.shots++) {
        duel.load(structuredClone(before));
        const goal = { x: X - 0.9 + dice() * 1.4, y: G + high + dice() * 3, z: Z + (dice() - 0.5) * 1.2 };
        const yaw = Math.atan2(goal.x - computer.x, goal.z - computer.z);
        const flat = Math.atan2(goal.y - computer.y - VEHICLES.trebuchet.pivot[1], computer.x - goal.x);
        const pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, computerShell === 'beam' ? flat : solvePitch(computer, goal, i % 2 === 1)));
        const { terrain, obstacles } = duel.state;
        const aimed = { ...computer, yaw, pitch };
        const shot = [launchPoint(aimed, player, terrain, obstacles), scale(direction(yaw, pitch), MUZZLE_SPEED)] as const;
        const ends = computerShell === 'beam' ? [traceBeam(launchPoint(aimed, player, dry(terrain)), direction(yaw, pitch), terrain, player)]
          : computerShell === 'bomb1910' ? [{ hit: 'terrain', pos: predictBomb(...shot, player, terrain, obstacles, undefined, { scenery: state.scenery, own: aimed }).at(-1)! }]
          : computerShell === 'sword' ? traceThrow(computer.id, ...shot, player, duel.state, FLOOR) : [traceTicks(...shot, player, MAX_TIME, { terrain, obstacles }, false)];
        const radius = { shell: 2, boulder: 2, bomb1910: 5 }[computerShell as string];
        const bursts = ends.some((end) => end.hit !== 'none' && (radius
          ? withinBlast({ terrain, ground }, [POST], computerShell === 'bomb1910' ? end.pos : landingOf(end as Parameters<typeof landingOf>[0]), radius).length > 0
          : cellOf(Math.floor(end.pos.x), Math.floor(end.pos.z)) === POST && end.pos.y - G <= 3));
        let events: SimEvent[];
        if (computerShell === 'beam') {
          duel.endMove('computer');
          duel.setAim('computer', yaw, pitch);
          duel.fire('computer');
          events = duel.step(1 / 60, STILL);
          const { to } = ofType(events, 'beam')[0];
          expect(Math.hypot(to.x - ends[0].pos.x, to.y - ends[0].pos.y, to.z - ends[0].pos.z)).toBeLessThan(1e-9);
        } else {
          let [foretold, live]: string[][] = [];
          [foretold, live, events] = bothEnds(duel, yaw, pitch);
          expect(live, `on ${high}, shot ${i}`).toEqual(foretold);
        }
        expect(ofType(events, 'hydrantBurst').length, `on ${high}, shot ${i}`).toBe(Number(bursts));
        seen.onVehicle += Number(ends.some(({ hit }) => hit === 'vehicle'));
        seen.burst += Number(bursts);
        seen.above += Number(ends.some(({ hit, pos }) => hit === 'vehicle' && pos.y - G > 3 && cellOf(Math.floor(pos.x), Math.floor(pos.z)) === POST));
      }
    }
    expect(seen.shots).toBeGreaterThanOrEqual(200);
    expect(seen.burst).toBeGreaterThan(5);
    if (computerShell !== 'bomb1910') expect(Math.min(seen.onVehicle, seen.above)).toBeGreaterThan(20);
  });

  it('a hydrant that is foretold to burst has its jet in what is foretold after that', () => {
    const duel = duelWith({ playerVehicle: 'mangonel', playerShell: 'lance' });
    throwAt(duel, 'player', [{ x: X, y: G + 0.3, z: Z }, { x: X - 6, y: G + 9, z: Z }]);
    const world = generateMap(RANGE, mulberry32(1));
    const flight = new Projectiles({ state: duel.state, world: { ...world, terrain: duel.state.terrain }, rng: () => 0, emit: () => {} }, world.buildings, 1);
    flight.load(copyOf(duel).shots);
    const { lands } = flight.forecast(1 / 60);
    expect([lands[0].jets, lands.at(-1)!.jets]).toEqual([undefined, [POST]]);
    expect(duel.state.terrain.jets).toBeUndefined();
  });

  it('the line of the preview, a traced shot and a foretold 1910 shell all end at it', () => {
    const duel = wet({ computerVehicle: 'trebuchet' });
    const { terrain, player, computer } = duel.state;
    put(duel, computer, X + 8, Z);
    put(duel, player, X - 8, Z);
    duel.endMove('computer');
    duel.setAim('computer', -Math.PI / 2, 0);
    expect(duel.preview('computer').landing!.x).toBeCloseTo(X + 0.5, 6);
    const from = { x: X + 5, y: G + 2, z: Z };
    const vel = { x: -20, y: 0, z: 0 };
    expect(traceShot(from, vel, terrain, player)).toMatchObject({ hit: 'none', lost: true });
    expect(isInJet(terrain, predictBomb(from, vel, player, terrain).at(-1)!)).toBe(true);
    delete terrain.jets;
    expect(traceShot(from, vel, terrain, player).hit).toBe('vehicle');
  });
});

describe('its water', () => {
  const { x: X, z: Z } = middle(POST);

  it('puts out a vehicle beside it as it bursts, on either side, and none that is farther off', () => {
    for (const [away, isOut] of [[0.95, true], [1.05, false]] as const) {
      const duel = duelWith();
      const { player, computer } = duel.state;
      put(duel, player, X + 0.5 + 1.6 + away, Z);
      put(duel, computer, X - 0.5 - 1.6 - away, Z);
      for (const v of [player, computer]) lit(v);
      const events = burst(duel);
      expect(ofType(events, 'burn')).toEqual(isOut ? [{ type: 'burn', side: 'player', stacks: 0 }, { type: 'burn', side: 'computer', stacks: 0 }] : []);
      const { state } = duel;
      expect([state.player.burnStacks, state.player.burnTurnsLeft, state.computer.burnStacks]).toEqual(isOut ? [0, 0, 0] : [2, 3, 2]);
      expect(ofType(until(duel, 2), 'damage').length).toBe(isOut ? 0 : 2);
    }
  });

  it('and one that drives past it later, before the fire takes any more', () => {
    const duel = wet();
    const { computer } = duel.state;
    put(duel, computer, X + 8, Z + 1);
    lit(computer);
    const events: SimEvent[] = [];
    stepWhile(() => computer.x > X - 5, () => events.push(...duel.step(1 / 60, { ...STILL, computer: { x: -1, z: 0 } })));
    expect(ofType(events, 'burn')).toEqual([{ type: 'burn', side: 'computer', stacks: 0 }]);
    expect(ofType(until(duel, 4), 'damage')).toEqual([]);
  });

  it('and one that only grazes it between two places of its drive, or is pushed past it', () => {
    const reach = VEHICLES.abrams.radius + JET_REACH;
    for (let i = 0; i < 12; i++) {
      const duel = wet();
      const { computer } = duel.state;
      // Slantwise past the corner of its cell, a hair inside of the reach at one place of the way alone.
      const [cx, cz] = [X + 0.5 + (reach - 5e-5) / Math.SQRT2, Z - 0.5 - (reach - 5e-5) / Math.SQRT2];
      put(duel, computer, cx - 1 - i * 0.004, cz - 1 - i * 0.004);
      lit(computer);
      expect(isSprayed([POST], computer)).toBe(false);
      stepWhile(() => computer.x < cx + 1, () => void duel.step(1 / 60, { ...STILL, computer: { x: 1, z: 1 } }));
      expect([computer.burnStacks, isSprayed([POST], computer)], `case ${i}`).toEqual([0, false]);
    }
    const past = [{ x: X - 8, z: Z + 1 }, { x: X + 8, z: Z + 1 }];
    expect([isSprayedOn([POST], { id: 'abrams' }, past), ...past.map((at) => isSprayed([POST], { id: 'abrams', ...at }))]).toEqual([true, false, false]);
    expect(isSprayedOn([POST], { id: 'abrams' }, past.map(({ x }) => ({ x, z: Z + 0.5 + reach + 0.01 })))).toBe(false);
  });

  it('one that is set alight beside it burns until the next turn begins, and no longer', () => {
    const duel = wet({ pvp: { computerShell: 'molotov' } });
    const { player } = duel.state;
    put(duel, player, X + 3, Z);
    const events = throwOnto(duel, 'computer', [{ x: X + 3, y: G + 6, z: Z }]);
    expect(duel.state.player.burnStacks).toBe(1);
    expect(ofType(events, 'burn').at(-1)!.stacks).toBe(1);
    const after = until(duel, 3);
    expect(ofType(after, 'burn')).toEqual([{ type: 'burn', side: 'player', stacks: 0 }]);
    expect(ofType(after, 'damage')).toEqual([]);
  });

  it('puts out the burning grass around it, and that alone, as it bursts and as a turn begins', () => {
    const duel = duelWith({}, { floor: Block.Grass });
    const { state } = duel;
    const near = [POST - MAP_W - 1, POST - 1, POST, POST + MAP_W + 1];
    const far = [POST + 2, POST + 2 * MAP_W];
    const light = () => {
      state.burning = [...near, ...far].sort((a, b) => a - b).map((cell) => ({ cell, until: 9 }));
    };
    light();
    expect(ofType(burst(duel), 'groundOut')).toEqual([{ type: 'groundOut', cells: near }]);
    light();
    expect(ofType(until(duel, 2), 'groundOut')).toEqual([{ type: 'groundOut', cells: near }]);
    expect(state.burning.map(({ cell }) => cell)).toEqual(far);
  });
});

describe('the map', () => {
  it('has them whole as a match begins; every other map has no such record', () => {
    const { state } = createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'downtown', seed: 1 });
    expect(state.hydrants).toEqual({ whole: HYDRANTS.map(([x, z]) => cellOf(x, z)).sort((a, b) => a - b), jets: [] });
    expect('hydrants' in createSim({ playerVehicle: 'abrams', playerShell: 'shell', map: 'tokyo', seed: 1 }).state).toBe(false);
  });

  it('has them on open ground, or it is a mistake in the map', () => {
    field({ posts: [cellOf(31, 19)] }); // in the house
    expect(() => generateMap(RANGE, mulberry32(1))).toThrow('hydrant');
  });
});

describe('the computer', () => {
  const beside = middle(cellOf(27, 14));

  /** On New York, with the computer beside a hydrant at the wall, and the player down the avenue. */
  function scene(level: 'hard' | 'hell', more: (sim: ReturnType<typeof createSim>) => void) {
    const sim = createSim({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', map: 'downtown', seed: 3, difficulty: level });
    const { state } = sim;
    state.turn = 'computer';
    state.phase = 'move';
    state.fuel = [];
    Object.assign(state.computer, { x: beside.x, z: beside.z + 2.6 });
    Object.assign(state.player, { x: 50.5, z: 23.5 });
    for (const v of [state.player, state.computer]) refreshVehicle(v, state.terrain);
    more(sim);
    const tactician = new Tactician(level, state, () => 0.5, generateMap('downtown', mulberry32(3)).ground);
    return { state, tactician };
  }
  const shotOf = ({ state, tactician }: ReturnType<typeof scene>) => {
    const shell = tactician.chooseShell();
    const { yaw, pitch } = tactician.aim(shell);
    const duel = createDuel({ seed: 3, map: 'downtown', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: shell } });
    until(duel, 2);
    for (const side of ['player', 'computer'] as const) Object.assign(duel.state[side], structuredClone(state[side]));
    duel.state.hydrants = structuredClone(state.hydrants);
    duel.endMove('computer');
    duel.setAim('computer', yaw, pitch);
    duel.fire('computer');
    return { shell, events: land(duel), duel };
  };

  it.each(['hard', 'hell'] as const)('%s bursts one beside it when the fire takes more than its shot is worth', (level) => {
    const burning = shotOf(scene(level, ({ state }) => {
      state.beamCooldown.computer = 1;
      Object.assign(state.computer, { burnStacks: 3, burnTurnsLeft: 3 }); // the worst fire there is
      state.player.hp = 500;
    }));
    expect(burning.shell).toBe('shell');
    expect(ofType(burning.events, 'hydrantBurst').map(({ cell }) => cell)).toEqual([cellOf(27, 14)]);
    expect(burning.duel.state.computer.burnStacks).toBe(0);
    const calm = shotOf(scene(level, ({ state }) => {
      state.beamCooldown.computer = 1;
      state.player.hp = 500;
    }));
    expect(ofType(calm.events, 'hydrantBurst')).toEqual([]);
  });

  it('hell bursts one between the two when the next shot would be its end, hard does not', () => {
    const cornered = (level: 'hard' | 'hell', more: Partial<MatchState> = {}, paralysis: VehicleState['paralysis'] = null) => {
      const one = scene(level, ({ state }) => {
        Object.assign(state.computer, { x: 40.5, z: 16.5, hp: 300 });
        Object.assign(state.player, { x: 12.5, z: 24.5 });
        Object.assign(state, more);
        state.player.paralysis = paralysis;
      });
      const { player, computer } = one.state;
      // A hydrant just on the line between them.
      const cell = cellOf(26, Math.floor(player.z + ((26.5 - player.x) / (computer.x - player.x)) * (computer.z - player.z)));
      one.state.hydrants = { whole: [cell], jets: [] };
      return ofType(shotOf(one).events, 'hydrantBurst').map((e) => e.cell === cell);
    };
    expect([cornered('hell'), cornered('hard')]).toEqual([[true], []]);
    // No water stops a beam; while that is cooling the next shot is another one.
    expect(cornered('hell', { playerShell: 'beam', beamCooldown: { player: 0, computer: 1 } })).toEqual([]);
    expect(cornered('hell', { playerShell: 'beam', beamCooldown: { player: 1, computer: 1 } })).toEqual([true]);
    // A paralysed player skips its turn: there is no next shot to stop.
    expect(cornered('hell', {}, 'paralysed')).toEqual([]);
  });

  it('hell knows that a player on lower ground fires up through where a jet would be', () => {
    const { state, tactician } = scene('hell', ({ state: { computer, player, terrain, hydrants } }) => {
      for (const [v, x] of [[player, 14.5], [computer, 40.5]] as const) Object.assign(v, { x, z: 24.5 });
      for (let x = 10; x < 45; x++) for (let z = 20; z < 30; z++) terrain.height[cellOf(x, z)] = x < 19 ? 2 : 3;
      for (const v of [player, computer]) refreshVehicle(v, terrain);
      Object.assign(hydrants!, { whole: [cellOf(27, 24)] });
    });
    expect(state.player.y).toBeLessThan(state.terrain.height[cellOf(27, 24)]);
    expect((tactician as unknown as { inShotsWay(cells: readonly number[]): number[] }).inShotsWay([cellOf(27, 24)])).toEqual([cellOf(27, 24)]);
  });

  it('hard learns nothing from a shot that a jet took', () => {
    const { state, tactician } = scene('hard', () => {});
    const { player, computer } = state;
    const first = tactician.aim('shell');
    const duel = createDuel({ seed: 3, map: 'downtown', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    until(duel, 2);
    for (const side of ['player', 'computer'] as const) Object.assign(duel.state[side], structuredClone(state[side]));
    // A jet 12 blocks out, on the way of the shot.
    const out = 12 / Math.hypot(player.x - computer.x, player.z - computer.z);
    const cell = cellOf(Math.floor(computer.x + (player.x - computer.x) * out), Math.floor(computer.z + (player.z - computer.z) * out));
    duel.state.hydrants = { whole: [], jets: [{ cell, until: 99 }] };
    duel.state.terrain.jets = [cell];
    duel.endMove('computer');
    duel.setAim('computer', first.yaw, first.pitch);
    const events: SimEvent[] = [];
    const heed = (now: SimEvent[]) => {
      for (const event of now) tactician.watch(event);
      tactician.track(duel.state.projectiles);
      events.push(...now);
    };
    duel.fire('computer');
    stepWhile(() => duel.state.projectiles.length > 0, () => heed(duel.step(1 / 60, STILL)));
    expect(ofType(events, 'shotLost')).toHaveLength(1);
    expect(tactician.aim('shell')).toEqual(first);
  });

  it('hell does not kill itself for a jet in the way of the next shot', () => {
    for (const off of [2, 3, 4]) { // so near that a gun as low as that of the Mortar hits the ground there beside itself
      const one = scene('hell', ({ state }) => {
        Object.assign(state.computer, { ...createVehicle('computer', 'mortar', state.terrain), x: 40.5, z: 16.5, hp: 400 });
        Object.assign(state.player, { x: 12.5, z: 24.5 });
        state.hydrants = { whole: [cellOf(40 - off, Math.floor(16.5 + (off * 8) / 28))], jets: [] };
      });
      const { duel } = shotOf(one);
      expect(duel.state.computer.hp, `${off} blocks off`).toBeGreaterThan(0);
    }
  });

  it.each(['hard', 'hell'] as const)('%s knows that a way past a jet puts it out, wherever that ends', (level) => {
    const cell = cellOf(27, 14);
    const { tactician, state } = scene(level, (sim) => {
      Object.assign(sim.state.computer, { x: 20.5, z: 17.5, burnStacks: 3, burnTurnsLeft: 4 });
      sim.state.hydrants = { whole: [], jets: [{ cell, until: 4 }] };
      sim.state.terrain.jets = [cell];
    });
    const mind = tactician as unknown as { go(v: VehicleState, way: DriveInput, seconds: number): number; sparedBy(v: VehicleState): number };
    const probe = { ...state.computer };
    expect(mind.sparedBy(probe)).toBe(0);
    mind.go(probe, { x: 1, z: 0 }, 13 / probe.speed);
    expect(probe.x).toBeGreaterThan(32);
    expect([isSprayed([cell], probe), probe.burnStacks, state.computer.burnStacks]).toEqual([false, 0, 3]);
    expect(mind.sparedBy(probe)).toBeGreaterThan(0);
  });

  it.each(['hard', 'hell'] as const)('%s drives to a jet that puts it out', (level) => {
    const drives = (jets: boolean) => {
      const { tactician, state } = scene(level, (sim) => {
        const cell = cellOf(27, 14);
        Object.assign(sim.state.computer, { x: 27.5, z: 23.5, burnStacks: 3, burnTurnsLeft: 4 });
        if (!jets) return;
        sim.state.hydrants = { whole: [], jets: [{ cell, until: 4 }] };
        sim.state.terrain.jets = [cell];
      });
      const plan = tactician.planDrive();
      const { computer } = state;
      return plan && isSprayed([cellOf(27, 14)], { id: 'abrams', x: computer.x + plan.x * plan.distance, z: computer.z + plan.z * plan.distance });
    };
    expect([drives(true), !!drives(false)]).toEqual([true, false]);
  });
});

describe('two devices', () => {
  type Inputs = Record<Side, Map<number, TickInput>>;
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s: structuredClone(s) }) !== null;
  const POSTS = [cellOf(16, 21), cellOf(20, 30), cellOf(44, 21), cellOf(38, 26), cellOf(12, 17), cellOf(50, 17)];
  /** Grass, with hydrants among tanks, a battery that strikes some of both, and a train. */
  const waterworks = () => field({
    posts: POSTS, floor: Block.Grass, fuel: [cellOf(16, 23), cellOf(44, 23), cellOf(22, 30)],
    barrages: [guns([cellOf(16, 22), cellOf(44, 22)], { rounds: [2, 3] })], tracks: [line({ lanes: [28, 31], rounds: [1, 2] })],
  });
  const setupOf = (map: MatchSetup['map'], seed: number): MatchSetup => {
    const vehicles = ['mangonel', 'abrams', 'runner'] as const;
    return { seed, map, host: 'player', delay: 6, player: { vehicle: vehicles[seed % 3], shell: 'molotov' }, computer: { vehicle: vehicles[(seed + 1) % 3], shell: 'molotov' } };
  };

  /** Both shoot at each other, or at a hydrant, with any shell, and drive about, half of the time to a hydrant. */
  function fight(match: MatchSetup, each: (duel: Duel, tick: number, inputs: Inputs) => void): SimEvent[] {
    const duel = createDuel(duelOf(match));
    const { state } = duel;
    const posts = [...state.hydrants!.whole];
    const dice = mulberry32(match.seed + 55);
    const events: SimEvent[] = [];
    const inputs: Inputs = { player: new Map(), computer: new Map() };
    let ways: Record<Side, DriveInput> = STILL;
    const towards = (v: VehicleState): DriveInput => {
      const [goal] = posts.map((cell) => ({ x: middle(cell).x - v.x, z: middle(cell).z - v.z })).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
      const far = Math.max(1, Math.hypot(goal.x, goal.z));
      return { x: goal.x / far, z: goal.z / far };
    };
    const wander = (v: VehicleState): DriveInput => (dice() < 0.5 ? towards(v) : { x: dice() * 2 - 1, z: dice() * 2 - 1 });
    for (let tick = 0; state.phase !== 'over' && state.turnNumber < 13;) {
      if (tick > 20_000) throw new Error('no end');
      if (tick % 25 === 0) ways = { player: wander(state.player), computer: wander(state.computer) };
      events.push(...duel.step(1 / 60, ways));
      for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [ways[side].x, ways[side].z] });
      if (state.phase === 'move' && dice() < 0.02) {
        const { turn } = state;
        const [me, foe] = [state[turn], state[turn === 'player' ? 'computer' : 'player']];
        const shell = (['molotov', 'molotov', 'shell', 'lance', 'bomb1910', 'sword'] as const)[Math.floor(dice() * 6)];
        const at = dice() < 0.5 ? foe : middle(posts[Math.floor(dice() * posts.length)]);
        duel.changeShell(turn, shell);
        duel.endMove(turn);
        const aim = boundAim(Math.atan2(at.x - me.x, at.z - me.z) + (dice() - 0.5) * 0.1, -0.1 + dice() * 0.35);
        duel.setAim(turn, ...aim);
        duel.fire(turn);
        inputs[turn].get(tick)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
      }
      each(duel, ++tick, inputs);
    }
    return events;
  }

  it.each(['downtown', RANGE] as const)('play the same match on %s, also one that gets it while water rises', (map) => {
    if (map === RANGE) waterworks();
    const seen = { hydrantBurst: 0, jetEnded: 0, shotLost: 0 };
    let joined = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const match = setupOf(map, seed);
      const others: { duel: Duel; told: SimEvent[] }[] = [];
      const first = createDuel(duelOf(match));
      let hadJet = false;
      const events = fight(match, (duel, tick, inputs) => {
        repeatTick(first, inputs, tick - 1);
        if (first.hash() !== duel.hash()) throw new Error(`gone another way, seed ${seed}, tick ${tick}`);
        for (const other of others) {
          other.told.push(...repeatTick(other.duel, inputs, tick - 1));
          if (other.duel.hash() !== duel.hash()) throw new Error(`gone another way from a copy, seed ${seed}, tick ${tick}`);
        }
        const isNew = !hadJet && duel.state.terrain.jets !== undefined;
        hadJet = duel.state.terrain.jets !== undefined;
        if (!isNew || others.length > 2) return;
        joined++;
        const other = createDuel(duelOf(match));
        other.load(copyOf(duel));
        expect(other.hash()).toBe(duel.hash());
        expect(copyOf(other)).toEqual(copyOf(duel)); // which has no -0, as a bomb at rest has
        others.push({ duel: other, told: [] });
      });
      for (const { told } of others) expect(told).toEqual(told.length > 0 ? events.slice(events.length - told.length) : []);
      for (const type of ['hydrantBurst', 'jetEnded', 'shotLost'] as const) seen[type] += ofType(events, type).length;
    }
    expect(joined).toBeGreaterThan(4);
    for (const [type, n] of Object.entries(seen)) expect(n, type).toBeGreaterThan(3);
  }, 120_000);

  it.each(['downtown', RANGE] as const)('take a copy after every step on %s, and none that was tampered with', (map) => {
    if (map === RANGE) waterworks();
    const tampered: Record<string, { all: number; undone: number }> = {};
    let putOut = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const match = setupOf(map, seed);
      const world = mapOf(match);
      const luck = mulberry32(seed + 900);
      const known: { tick: number; match: Snapshot }[] = [{ tick: 0, match: structuredClone(createDuel(duelOf(match)).save()) }];
      const events = fight(match, (duel, tick, inputs) => {
        const s = duel.save();
        if (tick % 60 === 0) known.unshift({ tick, match: structuredClone(s) });
        const then = known[tick % Math.min(5, known.length)];
        if (!isTaken(s) || !isCopyOf(s, match, map, world, tick % 10 ? then.match : undefined) || (tick % 5 === 0 && !isCopyOf(s, match, map, world, s))) {
          throw new Error(`refused, seed ${seed}, tick ${tick}, from ${then.tick}: ${JSON.stringify({ ...s, terrain: null })}`);
        }
        if (luck() > (duel.state.terrain.jets ? 0.008 : 0.001)) return;
        const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: then, inputs, repairDue: true });
        const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(t) });
        const honest = JSON.stringify(s);
        for (const [kind, tamper] of Object.entries(HYDRANT_TAMPERS)) {
          const t = JSON.parse(honest) as Snapshot;
          tamper(t, world, luck);
          if (JSON.stringify(t) === honest) continue;
          const tally = (tampered[kind] ??= { all: 0, undone: 0 });
          tally.all++;
          if (isTaken(t) && isCopyOf(t, match, map, world, s)) tally.undone++;
          if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${tick}`);
        }
        if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${tick}`);
      });
      putOut += ofType(events, 'burn').filter(({ stacks }) => stacks === 0).length;
    }
    expect(putOut).toBeGreaterThan(0);
    for (const kind of Object.keys(HYDRANT_TAMPERS)) expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
    // Whoever knows the match at that very moment needs no inputs to tell most of it.
    for (const kind of ['a hydrant less', 'a hydrant that is whole again', 'a hydrant somewhere', 'a jet less', 'a jet that runs longer or shorter']) {
      expect(tampered[kind].undone, kind).toBe(0);
    }
  }, 240_000);

  it.each<[string, (s: Snapshot, before: Snapshot) => void]>([
    ['no hydrants on a map that has some', ({ state }) => delete state.hydrants],
    ['a cell twice', ({ state }) => (state.hydrants = { ...state.hydrants!, whole: [POSTS[1], POSTS[1]] })],
    ['one off the map', ({ state }) => (state.hydrants = { ...state.hydrants!, whole: [MAP_W * MAP_D] })],
    ['a jet where there was no hydrant', ({ state }) => (state.hydrants = { ...state.hydrants!, jets: [{ cell: 5, until: 4 }] })],
    ['a jet that should have ended', ({ state }) => (state.hydrants = { ...state.hydrants!, jets: [{ cell: POST, until: state.turnNumber }] })],
    ['a jet of a later turn', ({ state }) => (state.hydrants = { ...state.hydrants!, jets: [{ cell: POST, until: state.turnNumber + 4 }] })],
    ['a jet of this turn, before its shot', ({ state }) => (state.hydrants = { ...state.hydrants!, jets: [{ cell: POST, until: state.turnNumber + 3 }] })],
    ['a jet beside a whole hydrant on the same cell', ({ state }) => (state.hydrants = { ...state.hydrants!, whole: [POST] })],
    ['another field', ({ state }) => Object.assign(state.hydrants!, { more: 1 })],
  ])('a copy is refused with %s', (_name, tamper) => {
    const duel = wet();
    const match: MatchSetup = { seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' } };
    const isGood = (s: Snapshot) => isTaken(s) && isCopyOf(s, match, RANGE, mapOf(match));
    const s = copyOf(duel);
    expect(isGood(s)).toBe(true);
    tamper(s, copyOf(duel));
    expect(isGood(s)).toBe(false);
  });

  const LANCES: MatchSetup = { seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'lance' }, computer: { vehicle: 'abrams', shell: 'lance' } };

  it('a copy is refused with an old fire beside the jet, and taken with that fire out of the water\'s reach', () => {
    const duel = wet();
    const isGood = (x: number) => {
      const s = copyOf(duel);
      Object.assign(s.state.computer, { x, z: 30.5, burnStacks: 1, burnTurnsLeft: 2 });
      s.shots.fires = { computer: 'player' }; // without an owner it is refused wherever it burns
      return isTaken(s) && isCopyOf(s, LANCES, RANGE, mapOf(LANCES));
    };
    expect([isGood(22.5), isGood(26.5)]).toEqual([false, true]);
  });

  it('a copy is refused with a hydrant that has burst before the shot of its turn, or by a shot that did not come by there', () => {
    const duel = duelWith();
    const opened = (s: Snapshot): Snapshot => ({ ...s, state: { ...s.state, hydrants: { whole: [], jets: [{ cell: POST, until: s.state.turnNumber + JET_TURNS }] } } });
    const isGood = (s: Snapshot) => isTaken(s) && isCopyOf(s, LANCES, RANGE, mapOf(LANCES));
    expect(duel.state.phase).toBe('move');
    expect([isGood(copyOf(duel)), isGood(opened(copyOf(duel)))]).toEqual([true, false]);
    const start = copyOf(duel);
    const { x, z } = middle(POST);
    for (const [yaw, comesBy] of [[AWAY, false], [Math.atan2(x - duel.state.player.x, z - duel.state.player.z), true]] as const) {
      duel.load(structuredClone(start));
      duel.endMove('player');
      const far = Math.hypot(x - duel.state.player.x, z - duel.state.player.z);
      duel.setAim('player', yaw, comesBy ? (5 * far) / (2 * 20 * 20) - 0.05 : 0.3);
      duel.fire('player');
      const fired = duel.step(1 / 60, STILL);
      expect([ofType(fired, 'fired').length, duel.state.projectiles.length, isGood(opened(copyOf(duel)))]).toEqual([1, 1, false]); // it is still in the air
      land(duel);
      const s = copyOf(duel);
      expect(isGood(s)).toBe(true);
      expect(isGood(opened(s)), `a lance ${comesBy ? 'to it' : 'off the map'}`).toBe(comesBy);
    }
  });

  it('a copy is taken with a hydrant under a vehicle that the shot of its turn has struck low enough, and refused with one under a higher hit', () => {
    const { x, z } = middle(POST);
    for (const [high, bursts] of [[1, true], [3, false]] as const) {
      raised(high);
      const match: MatchSetup = { ...LANCES, player: { vehicle: 'abrams', shell: 'molotov' }, computer: { vehicle: 'tiger2', shell: 'lance' } };
      const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'tiger2', playerShell: 'molotov', pvp: { computerShell: 'lance' } });
      const { player, computer } = duel.state;
      put(duel, computer, x - 1.3, z);
      put(duel, player, x + 9, z);
      expect(computer.y).toBe(G + high);
      duel.endMove('player');
      duel.setAim('player', -Math.PI / 2, solvePitch(player, { x: x + 0.3, y: G + high + 1.8, z }, false));
      duel.fire('player');
      const events = [...duel.step(1 / 60, STILL), ...land(duel)];
      const [hit] = ofType(events, 'impact').filter(({ on }) => on === 'vehicle');
      expect([Math.floor(hit.pos.x), hit.pos.y > G + 2, hit.pos.y > G + 3.5]).toEqual([Math.floor(x), true, !bursts]);
      expect(duel.state.hydrants!.whole).toEqual(bursts ? [] : [POST]);
      const s = copyOf(duel);
      const isGood = (one: Snapshot) => isCopyOf(one, match, RANGE, mapOf(match));
      expect(isGood(s)).toBe(true);
      const hydrants = { whole: [], jets: [{ cell: POST, until: s.state.turnNumber + JET_TURNS }] };
      expect(isGood({ ...s, state: { ...s.state, hydrants } })).toBe(bursts);
    }
  });

  it('a copy is taken with a hydrant that a lance has burst from the side, below its ground, from a crater beside that', () => {
    const duel = duelWith();
    const { x, z } = middle(POST);
    const { player, terrain } = duel.state;
    for (let at = 21; at < 27; at++) for (let row = 28; row <= 32; row++) terrain.height[cellOf(at, row)] = G - 2;
    put(duel, player, x + 4, z);
    const then = copyOf(duel);
    duel.endMove('player');
    duel.setAim('player', -Math.PI / 2, solvePitch(player, { x: x + 0.5, y: G - 0.8, z }, false));
    duel.fire('player');
    const events = [...duel.step(1 / 60, STILL), ...land(duel)];
    expect([ofType(events, 'impact')[0].pos.y < G - 0.5, ofType(events, 'hydrantBurst').length]).toEqual([true, 1]);
    expect(isCopyOf(copyOf(duel), LANCES, RANGE, mapOf(LANCES), then)).toBe(true);
  });

  it('a copy is taken when the vehicle that was struck over a hydrant has driven off at full speed since', () => {
    const { x, z } = middle(POST);
    const match: MatchSetup = { ...LANCES, seed: 3, player: { vehicle: 'ballista', shell: 'molotov' }, computer: { vehicle: 'howitzer', shell: 'lance' } }; // it does not dodge
    let copies = 0;
    for (let y = 1.7; y < 2.1; y += 0.1) {
      const duel = duelWith({ seed: 3, playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'molotov', pvp: { computerShell: 'lance' } });
      const { player, computer, hydrants } = duel.state;
      // The bottle meets its gun shield just inside the cell, and breaks just outside of that and of the water, so that its fireballs fly on.
      put(duel, computer, x - 0.02, z - 0.4);
      computer.yaw = computer.heading = Math.PI / 2;
      put(duel, player, x + 8, z);
      const then = copyOf(duel);
      duel.endMove('player');
      duel.setAim('player', -Math.PI / 2, solvePitch(player, { x: x + 0.4, y: G + y, z }, false));
      duel.fire('player');
      let far = 0;
      while (duel.state.phase === 'flight' && duel.state.turnNumber === 1) {
        far = Math.hypot(computer.x - x, computer.z - z);
        copies += Number(far > 7.3);
        for (const from of [then, undefined]) expect(isCopyOf(copyOf(duel), match, RANGE, mapOf(match), from), `struck at ${y}, ${far} off`).toBe(true);
        duel.step(1 / 60, { player: IDLE, computer: duel.state.hydrants === hydrants ? IDLE : { x: -1, z: 0 } });
      }
      expect([duel.state.hydrants!.jets.length, far > 7.3], `struck at ${y}`).toEqual([1, true]);
    }
    expect(copies).toBeGreaterThan(100);
  });

  it('so it is in New York, where slabs hang that no shot has touched', () => {
    const match: MatchSetup = { ...LANCES, seed: 3, map: 'downtown' };
    const duel = createDuel(duelOf(match));
    duel.endMove('player');
    duel.setAim('player', AWAY, 1.2);
    duel.fire('player');
    expect(ofType([...duel.step(1 / 60, STILL), ...land(duel)], 'fired')).toHaveLength(1);
    const s = copyOf(duel);
    const { whole } = s.state.hydrants!;
    const isGood = (one: Snapshot) => isTaken(one) && isCopyOf(one, match, 'downtown', mapOf(match));
    expect([mapOf(match).buildings.some(({ slabs }) => slabs), whole.length, isGood(s)]).toEqual([true, 6, true]);
    for (const cell of whole) {
      const hydrants = { whole: whole.filter((other) => other !== cell), jets: [{ cell, until: s.state.turnNumber + JET_TURNS }] };
      expect(isGood({ ...s, state: { ...s.state, hydrants } }), `${cell}`).toBe(false);
    }
  });

  it('a copy is refused with grass that is out beside a hydrant whose water had ended before, and taken where that still ran', () => {
    for (const runs of [true, false]) {
      const duel = duelWith({}, { floor: Block.Grass });
      burst(duel);
      until(duel, runs ? 3 : 5);
      const then = copyOf(duel);
      then.state.burning = [{ cell: POST + 1, until: then.state.turnNumber + 2, by: 'player' }];
      const isGood = (s: Snapshot) => isCopyOf(s, LANCES, RANGE, mapOf(LANCES), then);
      expect([runs || isGood(structuredClone(then)), isGood(copyOf(duel))]).toEqual([true, runs]);
    }
  });

  it('a copy is taken with grass that a jet has put out and a Molotov has lit anew in the turn in which the map had lit it, and refused where no jet did', () => {
    const [tank, guard] = [POST + 3, cellOf(12, 17)];
    const match: MatchSetup = { ...LANCES, player: { vehicle: 'mangonel', shell: 'molotov' } }; // one bottle bursts the hydrant, and the fire of another flies past the water
    let [relit, forged] = [0, 0];
    for (let seed = 1; seed <= 400 && (relit === 0 || forged === 0); seed++) {
      const setup = { ...match, seed };
      field({ posts: [POST, guard], floor: Block.Grass, fuel: [tank], barrages: [guns([tank], { rounds: [1, 1] })] });
      const duel = createDuel(duelOf(setup));
      const { state } = duel;
      until(duel, 3);
      stepWhile(() => state.projectiles.length > 0, () => void duel.step(1 / 60, STILL)); // what the tank throws
      const known = copyOf(duel);
      const mine = known.state.burning.filter(({ cell, by }) => !by && Math.abs((cell % MAP_W) - 20) <= 1 && Math.abs(Math.floor(cell / MAP_W) - 30) <= 1);
      if (state.turnNumber !== 3 || mine.length === 0 || known.state.hydrants!.whole.length < 2) continue;
      const world = mapOf(setup);
      const { x, z } = middle(POST);
      const inputs: Inputs = { player: new Map(), computer: new Map() };
      let tick = 0;
      const step = () => {
        duel.step(1 / 60, STILL);
        for (const side of ['player', 'computer'] as const) inputs[side].set(tick, { drive: [0, 0] });
        tick++;
      };
      step();
      const aim = boundAim(Math.atan2(x - state.player.x, z - state.player.z), solvePitch(state.player, { x, y: G, z }, false));
      duel.endMove('player');
      duel.setAim('player', ...aim);
      duel.fire('player');
      inputs.player.get(0)!.acts = ['endMove', { aim }, 'fire'];
      const isGood = (s: Snapshot) => isTaken(s) && isCopyOf(s, setup, RANGE, world, known);
      const takes = (s: Snapshot) => {
        const guest = new Lockstep('guest', 1, { ...setup, delay: 0 }, () => {});
        Object.assign(guest, { tick, agreed: { tick: 0, match: known }, inputs, repairDue: true });
        return guest.receive({ t: 'snap', m: 1, n: tick, e: 1, s: structuredClone(s) });
      };
      while (state.phase === 'flight' && state.turnNumber === 3) {
        const { burning } = state;
        step();
        if (state.burning === burning) continue;
        const s = copyOf(duel);
        expect([isGood(s), takes(s)], `seed ${seed}`).toEqual([true, true]);
        const anew = s.state.burning.filter(({ cell, until: end, by }) => by && mine.some((was) => was.cell === cell && was.until === end));
        if (anew.length === 0) continue;
        relit++;
        // Not where no water can have come to it, nor when it is told to be the fire of before.
        const [away, same] = [structuredClone(s), structuredClone(s)];
        away.state.hydrants = { whole: [...known.state.hydrants!.whole], jets: [] };
        same.state.burning.forEach((fire) => anew.some(({ cell }) => cell === fire.cell) && delete fire.by);
        expect([isGood(away), takes(away), takes(same)]).toEqual([false, false, false]);
      }
      const other = known.state.burning.find(({ cell, by }) => !by && !mine.some((was) => was.cell === cell));
      if (!other || state.hydrants!.jets.length === 0) continue;
      const s = copyOf(duel);
      const claimed = s.state.burning.find(({ cell }) => cell === other.cell);
      if (!claimed || claimed.by) continue;
      claimed.by = 'player'; // out of reach of the water
      forged++;
      expect(isGood(s)).toBe(false);
    }
    expect(Math.min(relit, forged)).toBeGreaterThan(0);
  });

  it('a copy may leave out of those that a tank has lit this turn only where a jet has run since', () => {
    const duel = wet();
    const { x, z } = middle(POST);
    put(duel, duel.state.computer, x + 2, z);
    const isGood = (is: Partial<VehicleState>, was: Partial<VehicleState> = is, runs = true) => {
      const [s, then] = [copyOf(duel), copyOf(duel)];
      if (!runs) for (const { state } of [s, then]) state.hydrants = { whole: [POST], jets: [] };
      Object.assign(then.state.computer, { burnStacks: 1, burnTurnsLeft: 3 }, was);
      then.shots.fuelLit = ['computer'];
      Object.assign(s.state.computer, is);
      return isCopyOf(s, LANCES, RANGE, mapOf(LANCES), then);
    };
    const far = { x: x + 12, z };
    expect(isGood({})).toBe(true); // right beside it
    expect(isGood(far)).toBe(true); // it may have driven there and back, and made up for what that took with a fuel tank
    expect(isGood({ ...far, energy: 60 }, { x: x - 9, z })).toBe(true); // it may have driven past
    expect(isGood({ ...far, energy: 60 }, { ...far, energy: 90 })).toBe(true); // and back again
    const burns = { ...far, burnStacks: 1, burnTurnsLeft: 3 }; // it may be another fire by now, but not without water
    expect([isGood(burns, far), isGood(burns, far, false)]).toEqual([true, false]);
  });

  it('a copy is refused with a hydrant that is whole on ground that a crater has dug, and with any on another map', () => {
    const duel = duelWith({ playerShell: 'shell' });
    const { x, z } = middle(POST);
    throwOnto(duel, 'player', [{ x: x + 5, y: G + 0.01, z }]);
    const match: MatchSetup = { seed: 1, map: RANGE, host: 'player', delay: 6, player: { vehicle: 'abrams', shell: 'shell' }, computer: { vehicle: 'abrams', shell: 'lance' } };
    const s = copyOf(duel);
    expect(isCopyOf(s, match, RANGE)).toBe(true);
    const dug = structuredClone(s);
    for (const [layer, value] of [['height', G - 1], ['kind', Block.Scorched], ['crater', 1]] as const) putCells(dug, layer, [POST], value);
    expect(isCopyOf(dug, match, RANGE)).toBe(false);
    field({ posts: [] });
    expect(isCopyOf(s, match, RANGE)).toBe(false);
  });
});
