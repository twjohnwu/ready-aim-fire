// How a shot meets the wall of the fountain of Dubai: at its edges, corners and top, in the match, in the forecast and in the aim line; and
// the computer that has nothing but the water before it.
import { describe, expect, it, vi } from 'vitest';
import { Block, type Difficulty, MUZZLE_SPEED, PITCH_MAX, PITCH_MIN, type ShellId, type SimEvent, type Vec3, type VehicleId } from '../src/contract';
import { createDuel, createSim, type Duel } from '../src/sim';
import { direction, landingOf, launchPoint, scale, solvePitch, traceShot } from '../src/sim/ballistics';
import { isSwallowed } from '../src/sim/computer';
import { isInFountain } from '../src/sim/fountain';
import { FOUNTAIN } from '../src/sim/maps/dubai';
import { PELLET_PITCH_SPREAD, PELLET_YAW_SPREAD, predictBomb, traceThrow } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { SPELL_TURNS } from '../src/sim/spells';
import { Tactician } from '../src/sim/tactics';
import { generateMap } from '../src/sim/terrain';
import { createVehicle, refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, throwAt } from './helpers';

const STILL = { player: IDLE, computer: IDLE };
const SHELLS = ['shell', 'lance', 'boulder', 'rooster', 'sword', 'molotov', 'mjolnir', 'bomb1910'] as const;
const EAST = Math.PI / 2;
const { x0, z0, z1, top } = FOUNTAIN;
const [x1, zEnd] = [FOUNTAIN.x1 + 1, z1 + 1];
const world = generateMap('dubai', mulberry32(1));

/** The player's turn to aim, with the water up, no animals, and the other one out of the way. */
function facing(shell: ShellId, vehicle: VehicleId = 'trebuchet'): Duel {
  const duel = createDuel({ seed: 1, map: 'dubai', playerVehicle: vehicle, computerVehicle: 'abrams', playerShell: shell, pvp: { computerShell: 'lance' } });
  const { state } = duel;
  Object.assign(state.computer, { x: 62.5, z: 20.5 });
  refreshVehicle(state.computer, state.terrain);
  state.obstacles = [];
  state.fountain = { begins: 1, hidden: false };
  state.terrain.fountain = FOUNTAIN;
  duel.endMove('player');
  return duel;
}
const place = ({ state }: Duel, x: number, z: number) => {
  Object.assign(state.player, { x, z });
  refreshVehicle(state.player, state.terrain);
};

interface End { isLost: boolean; pos: Vec3 }
/** Fires, and tells where each piece of the throw came to its end: not the fireballs of a bottle, which come after that. */
function fire(duel: Duel, dt = 1 / 60): End[] {
  expect(duel.fire('player')).toBe(true);
  const events: SimEvent[] = [];
  for (let i = 0; duel.state.projectiles.some(({ fragment }) => !fragment); i++) {
    if (i > 4000) throw new Error('it does not come down');
    events.push(...duel.step(dt, STILL));
  }
  return events.flatMap((e): End[] => (
    e.type === 'shotLost' ? [{ isLost: true, pos: e.pos }] : e.type === 'impact' && !(e.shell === 'molotov' && e.radius > 0) ? [{ isLost: false, pos: e.pos }] : []
  ));
}
const apart = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Places on the outline of the wall, a little inside or outside of it: along the edges of its top and its ends, and at the corners. Then as many
 * over the edges of the two banks on which it ends, and from muzzles in it and right beside it.
 */
function* aims(duel: Duel, count: number, dice: () => number) {
  const between = (a: number, b: number) => a + (b - a) * dice();
  const near = (at: number) => at + (dice() - 0.5) * 0.3;
  for (let i = 0; i < count;) {
    const isUpper = dice() < 0.5;
    const goal = { x: between(x0 - 0.2, x1 + 0.2), y: between(2.2, 3.05), z: isUpper ? z0 + 0.08 : zEnd - 0.08 };
    const [px, pz] = [between(24, 40), isUpper ? between(2.5, 9) : between(31, 37)];
    place(duel, px, pz);
    const pitch = solvePitch(duel.state.player, goal, dice() < 0.5);
    if (pitch < PITCH_MIN || pitch > PITCH_MAX) continue;
    i++;
    yield { yaw: Math.atan2(goal.x - px, goal.z - pz), pitch, kind: 'bank' };
  }
  for (let i = 0; i < count; i++) {
    const isUpper = dice() < 0.5;
    place(duel, between(x0 - 0.5, x1 + 0.5), isUpper ? between(11, 12.4) : between(27.6, 29));
    yield { yaw: (isUpper ? 0 : Math.PI) + between(-0.5, 0.5), pitch: between(PITCH_MIN, 0.9), kind: 'muzzle' };
  }
  for (let i = 0; i < count;) {
    const [x, z] = [dice() < 0.5 ? x0 : x1, dice() < 0.5 ? z0 : zEnd];
    const goal = [
      { x: near(x), y: near(top), z: between(z0, zEnd) },
      { x: between(x0, x1), y: near(top), z: near(z) },
      { x: near(x), y: between(2, top), z: near(z) },
      { x: near(x), y: near(top), z: near(z) },
    ][i % 4];
    const [px, pz] = [[22.5, 20.5], [10.5, 20.5], [28.5, 9.5], [35.5, 30.5], [41.5, 14.5], [24, 27.5]][Math.floor(dice() * 6)];
    place(duel, px, pz);
    const pitch = solvePitch(duel.state.player, goal, dice() < 0.3);
    if (pitch < PITCH_MIN || pitch > PITCH_MAX) continue;
    i++;
    yield { yaw: Math.atan2(goal.x - px, goal.z - pz), pitch, kind: 'outline' };
  }
}

describe('a shot that meets the wall of the fountain', () => {
  it.each(SHELLS)('comes to the same end in the match, in the aim line and in a forecast: a %s at 240 places on its outline, at the banks and from muzzles in it', (shell) => {
    const duel = facing(shell);
    const { state } = duel;
    const terrain = { ...state.terrain };
    const start = structuredClone(duel.save());
    const dice = mulberry32(SHELLS.indexOf(shell) + 1);
    const seen = { outline: 0, bank: 0, muzzle: 0, inside: 0, ashore: 0 };
    let n = 0;
    for (const { yaw, pitch, kind } of aims(duel, 240, dice)) {
      const { x, z } = state.player;
      duel.setAim('player', yaw, pitch);
      const say = `${n} ${kind}: ${x} ${z}, ${yaw} ${pitch}`;
      const { landing } = duel.preview('player');
      const isLost = isInFountain(state.terrain, landing!);
      const [from, vel] = [launchPoint({ ...state.player, yaw, pitch }, state.computer, state.terrain), scale(direction(yaw, pitch), MUZZLE_SPEED)];
      const told = shell === 'bomb1910' ? null : traceShot(from, vel, state.terrain, state.computer, undefined, [], shell === 'sword');
      // Of a sword the plain trace knows nothing of the others, one of which the middle one may come down on.
      if (told) expect([told.hit === 'fountain', apart(landingOf(told), landing!) < 1e-6 || (shell === 'sword' && !isLost)], say).toEqual([isLost, true]);
      const pieces = shell === 'sword' ? traceThrow('trebuchet', from, vel, state.computer, state, world.ground) : null;
      // The frames of a device cut a step in two where they like. A place on the ground or in a palm goes by that, as anywhere; whether the
      // water takes the shot, and where, does not.
      const isEven = n++ % 3 > 0;
      const ends = fire(duel, isEven ? 1 / 60 : 1 / (61 + 60 * dice()));
      const at = (pos: Vec3) => ends.find((end) => apart(end.pos, pos) < 1e-6);
      if (landing!.y < 0) expect([shell === 'sword' || ends.length === 0, at(landing!)], say).toEqual([true, undefined]); // off the map
      else if (isEven || isLost) expect(at(landing!)?.isLost, `${say} ${JSON.stringify([ends, landing])}`).toBe(isLost);
      else expect(ends.some((end) => !end.isLost), say).toBe(true);
      if (shell === 'sword' && isEven) { // all that it splits into, not only the middle one
        const all = pieces!.filter(({ pos }) => pos.y >= 0);
        expect(all.map((piece) => at(landingOf(piece))?.isLost), say).toEqual(all.map(({ hit }) => hit === 'fountain'));
        expect(ends.length, say).toBe(all.length);
      }
      if (isLost) seen[kind as 'bank']++;
      if (kind === 'muzzle' && isInFountain({ ...terrain, fountain: FOUNTAIN }, from)) {
        seen.inside++;
        expect([ends.length, ends[0].isLost, apart(ends[0].pos, from) < 1e-9], say).toEqual([1, true, true]);
      }
      if (kind === 'bank' && !isLost && Math.min(Math.abs(landing!.z - z0), Math.abs(landing!.z - zEnd)) < (shell === 'bomb1910' ? 4 : 0.2)) seen.ashore++; // a bomb that rolls off the bank falls on from there
      duel.load(structuredClone(start));
      Object.assign(state.terrain, terrain);
      state.terrain.fountain = FOUNTAIN;
    }
    expect([seen.outline > 50, seen.outline < 190, seen.bank > 25, seen.ashore > 15, seen.inside > 60], JSON.stringify(seen)).toEqual([true, true, true, true, true]);
  }, 120_000);

  it('is ended by the bank that it comes to before the water, within one step', () => {
    for (const shell of SHELLS) {
      const duel = facing(shell);
      const [from, vel] = [{ x: 32, y: 3.04, z: 12.93 }, { x: 0, y: -10, z: 15 }]; // at the edge it is below the 3 blocks of the bank, and over the 2 of the lake
      const told = traceShot(from, vel, duel.state.terrain, duel.state.computer);
      expect([told.hit, told.pos.z < z0], shell).toEqual(['terrain', true]);
      throwAt(duel, 'player', [{ ...from, vel }]);
      if (shell === 'bomb1910') {
        const copy = structuredClone(duel.save());
        copy.state.projectiles[0].fuse = copy.shots.payloads[0].track!.body.fuse = 3;
        duel.load(copy);
      }
      const events = duel.step(1 / 60, STILL);
      const lost = ofType(events, 'shotLost').map(({ pos }) => pos.y);
      if (shell === 'bomb1910') expect(lost.every((y) => y === 3)).toBe(true); // it has come down, and rolls into the water
      else expect([lost, ofType(events, 'impact')[0]?.pos.z < z0], shell).toEqual([[], true]);
    }
  });

  it('is ended by the bank also when the water is steps away, however its way is cut into steps', () => {
    // It cuts off the edge of the lower bank beside the wall, and goes on over the lake into the side of that.
    const [from, vel] = [{ x: 33.3, y: 3.1, z: 27.2 }, { x: -13, y: -7, z: -13 }];
    for (const dt of [1 / 60, 1 / 97, 1 / 144, 1 / 240, 1 / 500]) {
      const duel = facing('shell');
      throwAt(duel, 'player', [{ ...from, vel }]);
      const events = Array.from({ length: Math.ceil(0.1 / dt) }, () => duel.step(dt, STILL)).flat();
      expect([ofType(events, 'shotLost').length, ofType(events, 'impact').length], `${dt}`).toEqual([0, 1]);
    }
    const { terrain, computer } = facing('shell').state;
    expect(traceShot(from, vel, terrain, computer).hit).toBe('terrain');
  });

  it('is lost at a muzzle in the water before it does anything: no sword splits there', () => {
    for (const shell of SHELLS) {
      const duel = facing(shell);
      const { state } = duel;
      place(duel, 32, 11.8);
      duel.setAim('player', 0, 0);
      const from = launchPoint({ ...state.player, yaw: 0, pitch: 0 }, state.computer, state.terrain);
      expect(isInFountain(state.terrain, from)).toBe(true);
      const pieces = traceThrow('trebuchet', from, scale(direction(0, 0), MUZZLE_SPEED), state.computer, state, world.ground);
      expect(pieces.map(({ hit, split }) => [hit, split])).toEqual([['fountain', undefined]]);
      expect(duel.fire('player')).toBe(true);
      const events = [1, 2, 3].flatMap(() => duel.step(1 / 60, STILL));
      expect([ofType(events, 'split').length, ofType(events, 'shotLost').map(({ pos, fountain }) => [pos, fountain]), state.projectiles.length], shell).toEqual([0, [[from, true]], 0]);
    }
  });

  it('is lost in it also when it only cuts off a corner, between two places that are both outside', () => {
    for (const shell of ['shell', 'bomb1910'] as const) {
      const duel = facing(shell);
      const way = Math.atan2(0.08, -0.1);
      const vel = { x: Math.sin(way) * 19, y: 0, z: Math.cos(way) * 19 };
      throwAt(duel, 'player', [{ x: 30.96, y: 6, z: 14.06 - 1, vel }]);
      if (shell === 'bomb1910') { // so that it does not go off before that
        const copy = structuredClone(duel.save());
        copy.state.projectiles[0].fuse = copy.shots.payloads[0].track!.body.fuse = 3;
        duel.load(copy);
      }
      const [lost] = ofType(duel.step(1 / 60, STILL), 'shotLost');
      expect(lost?.pos.x, shell).toBeCloseTo(31, 5);
      expect(lost.pos.z, shell).toBeGreaterThan(13);
      expect(isInFountain(duel.state.terrain, lost.pos), shell).toBe(true);
    }
  });

  it('is lost at the same place however its way is cut into steps', () => {
    const places = [1 / 60, 1 / 97, 1 / 144, 1 / 240].map((dt) => {
      const duel = facing('shell');
      place(duel, 22.5, 14.5);
      duel.setAim('player', EAST + 0.05, 0.2);
      return fire(duel, dt)[0];
    });
    for (const { isLost, pos } of places) {
      expect(isLost).toBe(true);
      expect(apart(pos, places[0].pos)).toBeLessThan(1e-9);
    }
  });

  it('takes a flying sword on its way up, and the forecast knows of no others then', () => {
    const duel = facing('sword');
    const { state } = duel;
    place(duel, 22.5, 20.5);
    duel.setAim('player', EAST, 0.3);
    const from = launchPoint(state.player, state.computer, state.terrain);
    const vel = scale(direction(EAST, 0.3), MUZZLE_SPEED);
    const traces = traceThrow('trebuchet', from, vel, state.computer, state);
    const ends = fire(duel);
    expect(ends.map(({ isLost }) => isLost)).toEqual([true]);
    expect(traces.length).toBe(1);
    expect([traces[0].hit, traces[0].split]).toEqual(['fountain', undefined]);
    expect(apart(traces[0].pos, ends[0].pos)).toBeLessThan(1e-6);
  });
});

describe('the shells of a Mangonel at the top of the wall', () => {
  it.each(SHELLS)('are all told of as they fly, and an aim is clear only when none of them can be lost: a %s at 240 aims', (shell) => {
    const duel = facing(shell, 'mangonel');
    const { state } = duel;
    const start = structuredClone(duel.save());
    // No palm is in the way: one of the shells may fell it for the next.
    const clear = () => state.terrain.kind.forEach((kind, cell) => void (kind === Block.Leaf && (state.terrain.height[cell] = 3)));
    clear();
    const dice = mulberry32(SHELLS.indexOf(shell) + 40);
    const seen = { clear: 0, taken: 0, between: 0, lost: 0 };
    for (let n = 0; n < 240;) {
      const x = 1 + dice() * 22;
      place(duel, x, 18 + dice() * 5);
      const { z } = state.player;
      const goal = { x: x0 + dice() * 2, y: top + (dice() - 0.3) * 4, z: z + (dice() - 0.5) * (n % 3 ? 2 : 20) };
      const aim = { yaw: Math.atan2(goal.x - x, goal.z - z), pitch: solvePitch(state.player, goal, dice() < 0.5) };
      if (aim.pitch < PITCH_MIN || aim.pitch > PITCH_MAX) continue;
      n++;
      const say = `${n}: ${x} ${z}, ${aim.yaw} ${aim.pitch}`;
      const isTaken = isSwallowed(state.player, aim, state.computer, state.terrain, [], shell);
      const from = launchPoint({ ...state.player, ...aim }, state.computer, state.terrain);
      const endOf = (yaw: number, pitch: number) => {
        const { hit, pos } = traceShot(from, scale(direction(aim.yaw + yaw * PELLET_YAW_SPREAD, aim.pitch + pitch * PELLET_PITCH_SPREAD), MUZZLE_SPEED), state.terrain, null);
        return { isLost: hit === 'fountain', isPast: pos.x > x1 || pos.z < z0 || pos.z > zEnd };
      };
      const grid = Array.from({ length: 17 }, (_, i) => i / 8 - 1);
      // Just as it is, not only on the safe side: all but what a grid of 17 directions may miss at a corner.
      const ends = grid.flatMap((yaw) => [-1, 0, 1].map((pitch) => endOf(yaw, pitch)));
      if (!isTaken) expect(ends.some(({ isLost }) => isLost), say).toBe(false);
      else if (ends.every(({ isLost, isPast }) => !isLost && isPast)) seen.between++;
      duel.setAim('player', aim.yaw, aim.pitch);
      expect(duel.fire('player')).toBe(true);
      const told = state.projectiles.map(({ pos, vel }) => (shell === 'bomb1910' ? isInFountain(state.terrain, predictBomb(pos, vel, state.computer, state.terrain).at(-1)!)
        : traceShot(pos, vel, state.terrain, state.computer, undefined, [], shell === 'sword').hit === 'fountain'));
      const ids = state.projectiles.map(({ id }) => id);
      const gone: boolean[] = ids.map(() => false);
      for (let i = 0; state.projectiles.some(({ fragment }) => !fragment); i++) {
        if (i > 4000) throw new Error('it does not come down');
        const before = state.projectiles.map(({ id }) => id);
        const lost = ofType(duel.step(1 / 60, STILL), 'shotLost');
        // Those that end in the water in a step in which nothing else does: which one it was is told by the numbers.
        if (lost.length === 0) continue;
        const ended = before.filter((id) => !state.projectiles.some((p) => p.id === id));
        for (const id of ended) if (ids.includes(id) && told[ids.indexOf(id)]) gone[ids.indexOf(id)] = true;
        if (shell !== 'sword') expect(lost.length, say).toBe(ended.filter((id) => told[ids.indexOf(id)]).length);
      }
      expect(gone, say).toEqual(told);
      if (!isTaken) expect(gone, say).not.toContain(true);
      seen[isTaken ? 'taken' : 'clear']++;
      seen.lost += gone.filter(Boolean).length;
      duel.load(structuredClone(start));
      state.terrain.fountain = FOUNTAIN;
      clear();
    }
    expect([seen.clear > 25, seen.taken > 25, seen.between < 10, seen.lost > 50], JSON.stringify(seen)).toEqual([true, true, true, true]);
  }, 120_000);

  it('may miss a target before the wall and be lost behind it: that aim is as good as without the wall', () => {
    const duel = facing('shell', 'mangonel');
    const { state } = duel;
    place(duel, 6.5, 20.5);
    Object.assign(state.computer, { x: 22.5, z: 20.5 });
    refreshVehicle(state.computer, state.terrain);
    const pitch = solvePitch(state.player, { ...state.computer, y: state.computer.y + 0.6 }, false);
    const at = (x: number) => isSwallowed(state.player, { yaw: EAST, pitch }, { ...state.computer, x }, state.terrain, [], 'shell');
    expect([at(22.5), at(41.5)]).toEqual([false, true]);
  });
});

describe('the computer that knows how the player dodges', () => {
  it('still does after a turn in which it passes', () => {
    const { state } = createSim({ seed: 1, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty: 'hell' });
    Object.assign(state, { turn: 'computer' });
    const brain = new Tactician('hell', state, mulberry32(1), world.ground, world.tracks);
    const { player } = state;
    const leads = () => Math.abs((brain as unknown as { whereItWillBe(): { z: number } }).whereItWillBe().z - player.z);
    for (let shot = 0; shot < 2; shot++) {
      brain.aim('shell');
      brain.watch({ type: 'fired', side: 'computer', shell: 'shell', proc: false });
      player.z += 3;
      brain.track([]);
      player.z -= 3; // back in its own turn
    }
    expect(leads()).toBeGreaterThan(1);
    brain.aim('shell'); // and passes
    expect(leads()).toBeGreaterThan(1);
  });
});

describe('the aim line at the fountain', () => {
  it.each(['shell', 'lance', 'sword', 'bomb1910'] as const)('of an Abrams that would lose its %s goes all the way to the water', (shell) => {
    const duel = facing(shell, 'abrams');
    place(duel, 22.5, 20.5);
    duel.setAim('player', EAST, 0.1);
    const { points, landing } = duel.preview('player');
    expect(landing).toBeNull();
    const [{ isLost, pos }] = fire(duel);
    expect(isLost).toBe(true);
    expect(apart(points.at(-1)!, pos)).toBeLessThan(1e-3);
  });

  it('shows how a 1910 bomb comes down on the promenade and rolls into the water', () => {
    const duel = facing('bomb1910', 'abrams');
    const { state } = duel;
    place(duel, 32, 2.5);
    const from = (pitch: number) => launchPoint({ ...state.player, yaw: 0, pitch }, state.computer, state.terrain);
    const path = (pitch: number) => predictBomb(from(pitch), scale(direction(0, pitch), MUZZLE_SPEED), state.computer, state.terrain);
    const pitch = Array.from({ length: 60 }, (_, i) => PITCH_MIN + i * 0.01).find((one) => {
      const way = path(one);
      const down = way.findIndex(({ y }) => y === 3);
      return down > 0 && way[down].z < 12.5 && way.length - down > 5 && isInFountain(state.terrain, way.at(-1)!);
    })!;
    duel.setAim('player', 0, pitch);
    const { points } = duel.preview('player');
    expect(points.filter(({ y }) => y === 3).length).toBeGreaterThan(5);
    const [{ isLost, pos }] = fire(duel);
    expect(isLost).toBe(true);
    expect(pos.z).toBeCloseTo(z0, 5);
    expect(apart(points.at(-1)!, pos)).toBeLessThan(1e-9);
  });

  it('goes half of the way still where the water is not in it', () => {
    const line = (isUp: boolean) => {
      const duel = facing('shell', 'abrams');
      if (!isUp) delete duel.state.terrain.fountain;
      place(duel, 10.5, 20.5);
      duel.setAim('player', EAST, 1.1);
      return duel.preview('player').points.at(-1)!;
    };
    expect(line(true).x).toBeCloseTo(line(false).x, 1);
    expect(line(true).y).toBeGreaterThan(top);
  });
});

describe('the computer that is too near to the fountain for its high arc', () => {
  /** The one wall of all matches here, for as long as a test has it so high. */
  const raise = (height: number) => void Object.assign(FOUNTAIN, { top: height });
  /** On the walks at both sides of the lake, with its beam cooling. */
  function near(difficulty: Difficulty, seed: number, height = top) {
    const sim = createSim({ seed, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', difficulty });
    const { state } = sim;
    for (const [v, x] of [[state.player, 22.5], [state.computer, 41.5]] as const) {
      Object.assign(v, { x, z: 20.5 });
      refreshVehicle(v, state.terrain);
    }
    state.obstacles = [];
    state.beamCooldown.computer = 1;
    state.fountain = { begins: state.turnNumber + 1, hidden: false };
    raise(height);
    return sim;
  }

  it.each(['hard', 'hell'] as const)('on %s finds angles that get past the water, and does not fire a flat shell into it', (difficulty) => {
    for (let seed = 1; seed <= 12; seed++) {
      const { state } = near(difficulty, seed);
      state.terrain.fountain = FOUNTAIN;
      const brain = new Tactician(difficulty, state, mulberry32(seed), world.ground, world.tracks);
      const shell = brain.chooseShell();
      const aim = brain.aim(shell);
      const [from, vel] = [launchPoint({ ...state.computer, ...aim }, state.player, state.terrain), scale(direction(aim.yaw, aim.pitch), MUZZLE_SPEED)];
      expect([shell === 'bomb1910', traceShot(from, vel, state.terrain, state.player).hit === 'fountain', brain.mayFire(shell, aim)], `${seed} ${shell}`).toEqual([false, false, true]);
    }
  });

  it('on hell counts no shot that the water takes as better than one at a fuel tank', () => {
    const asked = (isUp: boolean) => {
      const { state } = near('hell', 1);
      // Of the shells of a Mangonel the water takes some at every angle that hits from there.
      Object.assign(state.computer, createVehicle('computer', 'mangonel', state.terrain));
      for (const [v, x] of [[state.player, 24.5], [state.computer, 57.5]] as const) {
        Object.assign(v, { x, z: 20.5 });
        refreshVehicle(v, state.terrain);
      }
      if (isUp) state.terrain.fountain = FOUNTAIN;
      const brain = new Tactician('hell', state, mulberry32(1), world.ground, world.tracks);
      const spy = vi.spyOn(brain as unknown as { aimAtTank(direct: number): unknown }, 'aimAtTank');
      brain.chooseShell();
      return spy.mock.calls.map(([direct]) => direct);
    };
    expect(asked(false)[0]).toBeGreaterThan(500);
    expect(asked(true)).toEqual([0]);
  });

  it.each([[13.5, 13.5, 57.5, 7.5], [9.5, 20.5, 52.5, 8.5], [40.5, 7.5, 46.5, 33.5]])('on hell aims the shells of a Mangonel at a fuel tank only where the water takes none of them: player at %s %s, computer at %s %s', (px, pz, cx, cz) => {
    const { state } = near('hell', 1);
    Object.assign(state.computer, createVehicle('computer', 'mangonel', state.terrain));
    for (const [v, x, z] of [[state.player, px, pz], [state.computer, cx, cz]] as const) {
      Object.assign(v, { x, z });
      refreshVehicle(v, state.terrain);
    }
    const tankAim = () => {
      const brain = new Tactician('hell', state, mulberry32(1), world.ground, world.tracks);
      const found = (brain as unknown as { aimAtTank(direct: number): { aim: { yaw: number; pitch: number } } | null }).aimAtTank(0);
      return found && brain.mayFire('shell', found.aim);
    };
    expect(tankAim()).toBe(true);
    state.terrain.fountain = FOUNTAIN;
    expect(tankAim()).not.toBe(false);
  });

  /** What the computer does in the turn in which the water comes up, over so many seeds. */
  function answers(difficulty: Difficulty, height: number, beamCooldown: number): string[] {
    return Array.from({ length: 40 }, (_, i) => {
      const sim = near(difficulty, i + 1, height);
      const { state } = sim;
      state.beamCooldown.computer = beamCooldown;
      const turn = state.turnNumber + 1;
      sim.endMove();
      sim.setAim(-EAST, 0.5); // away, at nothing
      sim.fire();
      const events: SimEvent[] = [];
      for (let t = 0; t < 6000 && state.turnNumber <= turn && state.phase !== 'over'; t++) events.push(...sim.step(1 / 60, IDLE));
      const [did] = events.flatMap((e) => ((e.type === 'fired' || e.type === 'passed') && e.side === 'computer' ? [e.type === 'fired' ? e.shell : 'pass'] : []));
      return did;
    });
  }

  it.each(['easy', 'hard', 'hell'] as const)('on %s takes a shell that gets over it on a high arc, also the 1910 shell, and never passes', (difficulty) => {
    const did = answers(difficulty, top, 1);
    expect(did).not.toContain('pass');
    if (difficulty === 'easy') expect(did).toContain('bomb1910'); // its fuse does not burn up there
    expect(did).not.toContain('beam'); // it is cooling
  });

  it.each(['easy', 'hard', 'hell'] as const)('on %s fires a beam that is ready through it, and does not pass, when nothing gets over it', (difficulty) => {
    try {
      const did = answers(difficulty, 200, 0);
      expect(did).not.toContain('pass'); // some shots go beside it
      expect(did.filter((what) => what === 'beam').length).toBeGreaterThan(did.length / 2);
    } finally {
      raise(top);
    }
  });

  it.each(['easy', 'hard', 'hell'] as const)('on %s passes while no angle gets past it, and only for as long as the show is on', (difficulty) => {
    try {
      let [passed, lost] = [0, 0];
      for (let seed = 1; seed <= 6; seed++) {
        const sim = near(difficulty, seed, 200);
        const { state } = sim;
        const did: [number, string][] = [];
        for (let i = 0; i < 6000 && state.turnNumber < 8 && state.phase !== 'over'; i++) {
          if (state.turn === 'player' && state.phase === 'move') sim.endMove();
          if (state.turn === 'player' && state.phase === 'aim') {
            sim.setAim(-EAST, 0.5); // away, at nothing
            sim.fire();
          }
          if (state.turn === 'computer' && state.phase === 'move') state.beamCooldown.computer = 1;
          const turn = state.turnNumber;
          for (const e of sim.step(1 / 60, IDLE)) {
            if ((e.type === 'passed' || e.type === 'fired') && e.side === 'computer') did.push([turn, e.type]);
            if (e.type === 'shotLost' && !e.fragment && state.turn === 'computer') lost++; // fireballs fly where they like
          }
        }
        const passes = did.filter(([, what]) => what === 'passed').map(([turn]) => turn);
        passed += passes.length;
        for (const [i, turn] of passes.slice(1).entries()) expect(turn - passes[i], `${seed}`).toBeGreaterThan(SPELL_TURNS);
        expect(did.filter(([, what]) => what === 'fired').length, `${seed}`).toBeGreaterThan(0);
      }
      expect([passed > 0, lost]).toEqual([true, 0]);
    } finally {
      raise(top);
    }
  });
});
