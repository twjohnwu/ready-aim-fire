// 1910 shells in the air over a firing range, put there one by one, and what becomes of them.
import type { MatchState, SimEvent, Vec3 } from '../src/contract';
import { createDuel } from '../src/sim';
import { TICK } from '../src/sim/ballistics';
import { BOMB_FUSE, isFuseLit, Projectiles } from '../src/sim/projectile';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { ofType, stepWhile, type Spot } from './helpers';
import { RANGE, range, roof } from './range';

/** Bombs of the player in the air over a map of flat wood, 3 high, with a roof over it and both vehicles far off, unless `set` puts them elsewhere. */
export function bombs(spots: readonly (Spot & { fuse?: number })[], set: (state: MatchState) => void = () => {}, points = 9) {
  range([], undefined, [], [], undefined, roof({ points }));
  const { state } = createDuel({ seed: 1, map: RANGE, playerVehicle: 'mangonel', computerVehicle: 'howitzer', playerShell: 'bomb1910', pvp: { computerShell: 'shell' } });
  const world = generateMap(RANGE, mulberry32(1));
  state.terrain = world.terrain;
  Object.assign(state.player, { x: 50.5, z: 8.5 });
  Object.assign(state.computer, { x: 50.5, z: 34.5 });
  set(state);
  const events: SimEvent[] = [];
  const shots = new Projectiles({ state, world, rng: () => 0.5, emit: (e) => void events.push(e) }, world.buildings, 1);
  const still = { x: 0, y: 0, z: 0 };
  const bodies = spots.map(({ vel = still, fuse, x, y, z }) => ({ pos: { x, y, z }, vel: { ...vel }, fuse: fuse ?? BOMB_FUSE, rolling: false, ...(fuse !== undefined && { lit: true as const }) }));
  bodies.forEach((body, i) => state.projectiles.push({ id: i + 1, owner: 'player', shell: 'bomb1910', ...structuredClone(body), proc: false, fragment: false }));
  shots.load({
    nextId: spots.length + 1, throws: [[]], struck: [[]], fuel: [], fuelLit: [], groundLit: [],
    payloads: bodies.map((body, i) => ({ id: i + 1, damage: 100, throw: 0, track: { body, from: { ...body.pos }, ahead: 0 } })),
  });
  return { state, events, shots };
}

/** What becomes of the first of them: where it was, how fast and with how much of its fuse after every tick. */
export function follow({ state, shots, events }: ReturnType<typeof bombs>) {
  const [shot] = state.projectiles;
  const way: { pos: Vec3; vel: Vec3; fuse: number; rolling: boolean }[] = [];
  stepWhile(() => state.projectiles.includes(shot), () => {
    shots.step(TICK);
    way.push({ pos: { ...shot.pos }, vel: { ...shot.vel }, fuse: shot.fuse, rolling: shot.rolling });
  });
  return { way, impacts: ofType(events, 'impact'), first: way.findIndex(isFuseLit) };
}
