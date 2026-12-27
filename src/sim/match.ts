import { MUZZLE_SPEED, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS } from '../contract';
import type {
  AimPreview, DriveInput, MatchConfig, MatchState, Phase, ShellId, Side, Sim, SimEvent, Vec3, VehicleState,
} from '../contract';
import {
  direction, flightAt, landingOf, launchPoint, MAX_TIME, scale, TICK, traceBeam, traceShot, traceTicks,
} from './ballistics';
import { crackedCells } from './collapse';
import { computerAim, drawShell, drawShellButBeam, drawVehicle, evadeDirection } from './computer';
import type { Aim } from './computer';
import { damageBatch, endMatch, otherSide, reflectsBeam, tickBurn } from './damage';
import type { Arena } from './damage';
import { trample } from './obstacles';
import { BOMB_FUSE, predictBomb, Projectiles, traceThrow } from './projectile';
import type { Rng, SeededRng } from './rng';
import { fingerprint, packTerrain, unpackTerrain } from './snapshot';
import type { Snapshot } from './snapshot';
import { Tactician } from './tactics';
import type { Drive } from './tactics';
import { generateMap, MAP_IDS } from './terrain';
import * as trig from './trig';
import { createVehicle, drive } from './vehicle';

export const SHELL_CHANGES = 5;
export const BEAM_COOLDOWN = 1; // own turns, after the one of the shot
export const BREAKDOWN_CHANCE = 0.1;
const COMPUTER_AIM_TIME = 1.5;
const COMPUTER_TURN_TIME = 1.2; // the barrel is on target a moment before the shot
export const SETTLE_TIME = 1; // pause after the last impact, so the explosion is seen before the next turn
const PREVIEW_POINTS = 32;
const HP_TIE = 1e-6; // pellet damage is a fraction, so equal HP may differ by rounding

const wrapAngle = (a: number): number => trig.atan2(trig.sin(a), trig.cos(a));

/** The rules with the controls of both sides, and the means to copy and compare a whole match. */
export interface Duel {
  readonly state: MatchState;
  /** Advances by `dt` seconds; a side's input counts while that side may drive. Returns events in order. */
  step(dt: number, drives: Record<Side, DriveInput>): SimEvent[];
  // As in the contract's Sim, for the given side.
  endMove(side: Side): boolean;
  setAim(side: Side, yaw: number, pitch: number): void;
  changeShell(side: Side, id: ShellId): boolean;
  fire(side: Side): boolean;
  passTurn(side: Side): boolean;
  preview(side: Side): AimPreview;
  /**
   * Everything the match goes on from, as plain data that is still shared with the running match:
   * copy it before the next step. Only between steps, and not for a match against the computer.
   */
  save(): Snapshot;
  /** Goes on from there; the state object and its terrain stay the same ones. Keeps `snapshot` for itself. */
  load(snapshot: Snapshot): void;
  /** Equal for two matches that will go on alike. */
  hash(): number;
}

const NO_DRIVE: DriveInput = { x: 0, z: 0 };

/** The rules engine against the computer. The random source is a parameter so tests can force a sequence. */
export function createMatch(config: MatchConfig, rng: Rng): Sim {
  const duel = createRules(config, rng);
  return {
    state: duel.state,
    step: (dt, input) => duel.step(dt, { player: input, computer: NO_DRIVE }),
    endMove: () => duel.endMove('player'),
    setAim: (yaw, pitch) => duel.setAim('player', yaw, pitch),
    changeShell: (id) => duel.changeShell('player', id),
    fire: () => duel.fire('player'),
    passTurn: () => duel.passTurn('player'),
    preview: () => duel.preview('player'),
  };
}

/** What a match draws before it begins, by the first rolls of its generator. */
export function drawStart(config: MatchConfig, rng: Rng) {
  const map = config.map ?? MAP_IDS[Math.floor(rng() * MAP_IDS.length)];
  const computerVehicle = config.computerVehicle ?? drawVehicle(rng);
  return { map, computerVehicle, world: generateMap(map, rng) };
}

/** The rules engine. With `config.pvp` the 'computer' side is a human and decides nothing itself. */
export function createRules(config: MatchConfig, rng: SeededRng): Duel {
  const { map, computerVehicle, world } = drawStart(config, rng);
  const state: MatchState = {
    map,
    terrain: world.terrain,
    player: createVehicle('player', config.playerVehicle, world.terrain),
    computer: createVehicle('computer', computerVehicle, world.terrain),
    turn: 'player',
    phase: 'move',
    turnNumber: 0,
    projectiles: [],
    obstacles: [],
    cracked: [],
    playerShell: config.playerShell,
    shellChangesLeft: SHELL_CHANGES,
    computerShell: config.pvp?.computerShell ?? 'shell',
    winner: null,
    quietTurns: 0,
    beamCooldown: { player: 0, computer: 0 },
    difficulty: config.difficulty ?? 'easy',
    ...(config.pvp && { pvp: true, computerChangesLeft: SHELL_CHANGES }),
  };

  let events: SimEvent[] = [];
  let hpLost = false; // by either side, since the turn began
  // A cooldown that began this turn starts to count with the side's next one.
  let beamFired = false;
  let beamReflected = false;
  let lostBefore: number[] = []; // the points taken off each building, as the turn began
  const tactician = config.pvp || state.difficulty === 'easy' ? null : new Tactician(state.difficulty, state, rng, world.ground);
  const arena: Arena = {
    state, world, rng,
    emit: (event) => {
      if (event.type === 'damage' && event.amount > 0) {
        hpLost = true;
        state.quietTurns = 0; // at once, so the countdown on the HUD is never stale
      }
      if (event.type === 'shieldDown') beamReflected = true;
      tactician?.watch(event);
      events.push(event);
    },
  };
  const projectiles = new Projectiles(arena, world.buildings, config.seed);

  let settleLeft = 0;
  let aimTime = 0;
  let aimFrom: Aim = { yaw: 0, pitch: 0 };
  let aimTo: Aim = { yaw: 0, pitch: 0 };
  let computerDrive: Drive | null = null; // not on easy
  let retreat: Drive | null = null; // on hell, the first part of its turn when the player is too close
  let evade: Drive | null = null;

  function setPhase(phase: Phase): void {
    state.phase = phase;
    arena.emit({ type: 'phase', turn: state.turn, phase });
  }

  const pointsLost = (): number[] => world.buildings.map(({ lost = 0 }) => lost);

  function beginTurn(side: Side): void {
    state.turn = side;
    state.turnNumber += 1;
    hpLost = false;
    beamFired = false;
    beamReflected = false;
    lostBefore = pointsLost();
    setPhase('move');
    damageBatch(arena, () => {
      tickBurn(arena, state.computer);
      tickBurn(arena, state.player);
    });
    if (isOver()) return;

    const v = state[side];
    if (v.paralysis === 'paralysed') return skipTurn(v);
    v.brokenDown = v.id === 'tiger2' && rng() < BREAKDOWN_CHANCE;
    if (v.brokenDown) arena.emit({ type: 'breakdown', side });
    if (isHuman(side)) return;
    computerDrive = retreat = tactician?.retreat() ?? null;
    if (!retreat) driveOrAim();
  }

  /** The turn a paralysed vehicle loses passes at once; it is immune until its next turn of its own ends. */
  function skipTurn(v: VehicleState): void {
    v.paralysis = 'immune';
    v.brokenDown = false; // no roll for a turn that is not taken, and the last one's is over
    arena.emit({ type: 'turnSkipped', side: v.side });
    endTurn(true);
  }

  function driveOrAim(): void {
    computerDrive = tactician?.planDrive() ?? null;
    if (!computerDrive) beginComputerAim();
  }

  function isHuman(side: Side): boolean {
    return side === 'player' || state.pvp === true;
  }

  function shellOf(side: Side): ShellId {
    return side === 'player' ? state.playerShell : state.computerShell;
  }

  function changesLeft(side: Side): number {
    return side === 'player' ? state.shellChangesLeft : state.computerChangesLeft ?? 0;
  }

  function isCooling(side: Side, shell: ShellId): boolean {
    return shell === 'beam' && state.beamCooldown[side] > 0;
  }

  /** Both cooldowns count the turns of the side that shoots, whatever it did with them. */
  function coolDown(): void {
    const { turn } = state;
    if (!beamFired && state.beamCooldown[turn] > 0) state.beamCooldown[turn] -= 1;
    const target = state[otherSide(turn)];
    if (beamReflected || !target.shieldTurns) return;
    target.shieldTurns -= 1;
    if (target.shieldTurns === 0) arena.emit({ type: 'shieldReady', side: target.side });
  }

  function endTurn(skipped = false): void {
    const v = state[state.turn];
    if (!skipped && v.paralysis === 'immune') v.paralysis = null;
    state.quietTurns = hpLost ? 0 : state.quietTurns + 1;
    if (state.quietTurns >= SUDDEN_DEATH_TURNS) {
      endMatch(arena, state.computer.hp - state.player.hp >= HP_TIE ? 'computer' : 'player');
    } else {
      coolDown();
      beginTurn(otherSide(state.turn));
    }
  }

  /** The easy computer's shell: drawn, and drawn again without the beam while that is cooling. */
  function drawReadyShell(): ShellId {
    const shell = drawShell(rng);
    return isCooling('computer', shell) ? drawShellButBeam(rng) : shell;
  }

  function beginComputerAim(): void {
    const { computer, player } = state;
    state.computerShell = tactician ? tactician.chooseShell() : drawReadyShell();
    aimTime = 0;
    aimFrom = { yaw: computer.yaw, pitch: computer.pitch };
    // The player cannot move until the shot is fired, so this is also the position at firing.
    aimTo = tactician
      ? tactician.aim(state.computerShell)
      : computerAim(rng, computer, player, state.computerShell, state.terrain, state.obstacles);
    setPhase('aim');
  }

  function fireShot(side: Side, shell: ShellId): void {
    settleLeft = SETTLE_TIME;
    const usual = isHuman(otherSide(side)) ? null : evadeDirection(rng, state.computer, state.player);
    evade = usual && { ...usual, distance: Infinity, time: Infinity };
    setPhase('flight');
    if (shell === 'beam') {
      state.beamCooldown[side] = BEAM_COOLDOWN;
      beamFired = true;
    }
    projectiles.fire(state[side], shell);
    if (side === 'player' && tactician) evade = tactician.evasion(usual, () => projectiles.forecast(TICK));
  }

  function isOver(): boolean {
    return state.phase === 'over';
  }

  function tickComputerAim(dt: number): void {
    const { computer } = state;
    aimTime += dt;
    const share = Math.min(1, aimTime / COMPUTER_TURN_TIME);
    computer.yaw = share === 1 ? aimTo.yaw : aimFrom.yaw + wrapAngle(aimTo.yaw - aimFrom.yaw) * share;
    computer.pitch = share === 1 ? aimTo.pitch : aimFrom.pitch + (aimTo.pitch - aimFrom.pitch) * share;
    if (aimTime >= COMPUTER_AIM_TIME) fireShot('computer', state.computerShell);
  }

  /** Drives, and breaks what the vehicle has run into. Returns the distance covered. */
  function driveOn(v: VehicleState, x: number, z: number, dt: number): number {
    const moved = drive(v, state[otherSide(v.side)], state.terrain, x, z, dt);
    if (moved > 0) trample(arena, v);
    return moved;
  }

  function tickComputerDrive(plan: Drive, dt: number): void {
    const { computer } = state;
    const time = Math.min(dt, plan.distance / computer.speed);
    const moved = driveOn(computer, plan.x, plan.z, time);
    plan.distance -= moved;
    plan.time -= dt;
    if (moved > 0 && plan.distance > 1e-6 && plan.time > 0) return;
    if (plan === retreat) driveOrAim();
    else beginComputerAim();
  }

  function driveHuman(side: Side, drives: Record<Side, DriveInput>, dt: number): void {
    driveOn(state[side], drives[side].x, drives[side].z, dt);
  }

  function tickFlight(dt: number, drives: Record<Side, DriveInput>): void {
    const { computer } = state;
    if (state.projectiles.length === 0) {
      settleLeft -= dt;
      if (settleLeft <= 0) endTurn();
      return;
    }
    const defender = otherSide(state.turn);
    if (isHuman(defender)) {
      tactician?.track(state.projectiles);
      driveHuman(defender, drives, dt);
    } else if (evade) {
      const moved = driveOn(computer, evade.x, evade.z, Math.min(dt, evade.distance / computer.speed));
      evade.distance -= moved;
      if (evade.distance <= 1e-6 || tactician?.maySpend() === false) evade = null;
      else if (moved === 0) evade = evade.distance < Infinity ? null : { ...evade, x: -evade.x, z: -evade.z };
    }
    projectiles.step(dt);
  }

  function tick(dt: number, drives: Record<Side, DriveInput>): void {
    if (state.phase === 'flight') tickFlight(dt, drives);
    else if (isHuman(state.turn)) {
      if (state.phase === 'move') driveHuman(state.turn, drives, dt);
    } else if (state.phase === 'aim') tickComputerAim(dt);
    else if (computerDrive) tickComputerDrive(computerDrive, dt);
  }

  /** Whether the human on this side is in one of these phases of the own turn. */
  function isIn(side: Side, ...phases: Phase[]): boolean {
    return state.turn === side && phases.includes(state.phase);
  }

  function preview(side: Side): AimPreview {
    const { terrain, obstacles } = state;
    const me = state[side];
    const foe = state[otherSide(side)];
    const shell = shellOf(side);
    const from = launchPoint(me, foe, terrain, shell === 'beam' ? [] : obstacles);
    const dir = direction(me.yaw, me.pitch);
    const full = me.id === 'trebuchet';
    if (shell === 'beam') {
      const { pos, hit } = traceBeam(from, dir, terrain, foe);
      const reflected = hit === 'vehicle' && reflectsBeam(foe);
      if (full) return { points: [from, pos], landing: pos, reflected };
      const middle = { x: (from.x + pos.x) / 2, y: (from.y + pos.y) / 2, z: (from.z + pos.z) / 2 };
      return { points: [from, middle], landing: null, reflected };
    }

    const vel = scale(dir, MUZZLE_SPEED);
    if (full && shell === 'bomb1910') {
      const path = predictBomb(from, vel, foe, terrain, obstacles);
      return { points: path, landing: path[path.length - 1] };
    }
    const maxTime = shell === 'bomb1910' ? BOMB_FUSE : undefined;
    // The other swords of a throw can break one in the way of the middle one, or stand in it themselves. Not of a
    // Mangonel's: they scatter by rolls that are yet to be made, so only the one it would throw without them is followed.
    const end = shell === 'sword' && (full || obstacles.length > 0) && me.id !== 'mangonel'
      ? traceThrow(me.id, from, vel, foe, state, world.ground)[0]
      : full
        ? traceTicks(from, vel, foe, MAX_TIME, { terrain, obstacles }, false) // the marker is to be exact
        : traceShot(from, vel, terrain, foe, maxTime, obstacles, shell === 'sword');
    const landing = landingOf(end);
    const time = full ? end.time : end.time / 2;
    const points: Vec3[] = [];
    for (let i = 0; i <= PREVIEW_POINTS; i++) points.push(flightAt(from, vel, (time * i) / PREVIEW_POINTS));
    if (full) points[PREVIEW_POINTS] = landing; // the same place, but for less than a step
    return { points, landing: full ? landing : null };
  }

  /** All of the match but its terrain, and the cracks that follow from the damage to the buildings. */
  function outline(): Omit<Snapshot, 'terrain'> {
    const { terrain: _, cracked: __, ...rest } = state;
    return {
      state: rest, rng: rng.state ?? 0, hpLost, beamFired, beamReflected, settleLeft,
      shots: projectiles.save(),
      collapsed: world.buildings.flatMap(({ collapsed }, i) => (collapsed ? [i] : [])),
      lost: pointsLost(), lostBefore,
    };
  }

  beginTurn('player');

  return {
    state,
    step(dt, drives) {
      let left = Number.isFinite(dt) ? dt : 0;
      while (left > 1e-9 && !isOver()) {
        const slice = Math.min(TICK, left);
        tick(slice, drives);
        left -= slice;
      }
      const out = events;
      events = [];
      return out;
    },
    endMove(side) {
      if (!isIn(side, 'move')) return false;
      setPhase('aim');
      return true;
    },
    setAim(side, yaw, pitch) {
      if (!isIn(side, 'aim') || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
      state[side].yaw = yaw;
      state[side].pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch));
    },
    changeShell(side, id) {
      if (!isIn(side, 'move', 'aim') || changesLeft(side) <= 0 || id === shellOf(side)) return false;
      if (side === 'player') {
        state.playerShell = id;
        state.shellChangesLeft -= 1;
      } else {
        state.computerShell = id;
        state.computerChangesLeft = changesLeft(side) - 1;
      }
      return true;
    },
    fire(side) {
      if (!isIn(side, 'aim') || isCooling(side, shellOf(side))) return false;
      fireShot(side, shellOf(side));
      return true;
    },
    passTurn(side) {
      if (!isIn(side, 'aim') || !isCooling(side, shellOf(side))) return false;
      arena.emit({ type: 'passed', side });
      endTurn();
      return true;
    },
    preview,
    save: () => ({ ...outline(), terrain: packTerrain(state.terrain) }),
    load(snapshot) {
      unpackTerrain(snapshot.terrain, state.terrain);
      Object.assign(state, snapshot.state);
      ({ hpLost, beamFired, beamReflected, settleLeft, lostBefore } = snapshot);
      rng.state = snapshot.rng;
      projectiles.load(snapshot.shots);
      world.buildings.forEach((building, i) => {
        building.collapsed = snapshot.collapsed.includes(i);
        building.lost = snapshot.lost[i] ?? 0;
      });
      state.cracked = crackedCells(world, world.buildings);
      events = [];
    },
    hash: () => fingerprint(state.terrain, outline()),
  };
}
