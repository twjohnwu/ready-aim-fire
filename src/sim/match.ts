import { MUZZLE_SPEED, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS } from '../contract';
import type {
  AimPreview, DriveInput, MatchConfig, MatchState, Phase, ShellId, Side, Sim, SimEvent, Vec3,
} from '../contract';
import { direction, flightAt, launchPoint, scale, traceBeam, traceShot } from './ballistics';
import { computerAim, drawShell, drawShellButBeam, drawVehicle, evadeDirection } from './computer';
import type { Aim } from './computer';
import { endMatch, otherSide, reflectsBeam, tickBurn } from './damage';
import type { Arena } from './damage';
import { BOMB_FUSE, predictBomb, Projectiles } from './projectile';
import type { Rng } from './rng';
import { Tactician } from './tactics';
import type { Drive } from './tactics';
import { generateMap, MAP_IDS } from './terrain';
import { createVehicle, drive } from './vehicle';

const TICK = 1 / 60;
const SHELL_CHANGES = 5;
const BEAM_COOLDOWN = 1; // own turns, after the one of the shot
const BREAKDOWN_CHANCE = 0.1;
const COMPUTER_AIM_TIME = 1.5;
const COMPUTER_TURN_TIME = 1.2; // the barrel is on target a moment before the shot
const SETTLE_TIME = 1; // pause after the last impact, so the explosion is seen before the next turn
const PREVIEW_POINTS = 32;
const HP_TIE = 1e-6; // pellet damage is a fraction, so equal HP may differ by rounding

const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** The rules engine. The random source is a parameter so tests can force a sequence. */
export function createMatch(config: MatchConfig, rng: Rng): Sim {
  const map = config.map ?? MAP_IDS[Math.floor(rng() * MAP_IDS.length)];
  const computerVehicle = config.computerVehicle ?? drawVehicle(rng);
  const world = generateMap(map, rng);
  const state: MatchState = {
    map,
    terrain: world.terrain,
    player: createVehicle('player', config.playerVehicle, world.terrain),
    computer: createVehicle('computer', computerVehicle, world.terrain),
    turn: 'player',
    phase: 'move',
    turnNumber: 0,
    projectiles: [],
    playerShell: config.playerShell,
    shellChangesLeft: SHELL_CHANGES,
    computerShell: 'shell',
    winner: null,
    quietTurns: 0,
    beamCooldown: { player: 0, computer: 0 },
    difficulty: config.difficulty ?? 'easy',
  };

  let events: SimEvent[] = [];
  let hpLost = false; // by either side, since the turn began
  // A cooldown that began this turn starts to count with the side's next one.
  let beamFired = false;
  let beamReflected = false;
  const tactician = state.difficulty === 'easy' ? null : new Tactician(state.difficulty, state, rng);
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
  let evade: Drive | null = null;

  function setPhase(phase: Phase): void {
    state.phase = phase;
    arena.emit({ type: 'phase', turn: state.turn, phase });
  }

  function beginTurn(side: Side): void {
    state.turn = side;
    state.turnNumber += 1;
    hpLost = false;
    beamFired = false;
    beamReflected = false;
    setPhase('move');
    tickBurn(arena, state.computer);
    tickBurn(arena, state.player);
    if (isOver()) return;

    const v = state[side];
    v.brokenDown = v.id === 'tiger2' && rng() < BREAKDOWN_CHANCE;
    if (v.brokenDown) arena.emit({ type: 'breakdown', side });
    if (side !== 'computer') return;
    computerDrive = tactician?.planDrive() ?? null;
    if (!computerDrive) beginComputerAim();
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

  function endTurn(): void {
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
      : computerAim(rng, computer, player, state.computerShell, state.terrain);
    setPhase('aim');
  }

  function fireShot(side: Side, shell: ShellId): void {
    settleLeft = SETTLE_TIME;
    const usual = side === 'player' ? evadeDirection(rng, state.computer, state.player) : null;
    evade = usual && { ...usual, distance: Infinity, time: Infinity };
    if (side === 'player' && tactician) evade = tactician.evasion(usual);
    setPhase('flight');
    if (shell === 'beam') {
      state.beamCooldown[side] = BEAM_COOLDOWN;
      beamFired = true;
    }
    projectiles.fire(state[side], shell);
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

  function tickComputerDrive(plan: Drive, dt: number): void {
    const { computer, player, terrain } = state;
    const time = Math.min(dt, plan.distance / computer.speed);
    const moved = drive(computer, player, terrain, plan.x, plan.z, time);
    plan.distance -= moved;
    plan.time -= dt;
    if (moved === 0 || plan.distance <= 1e-6 || plan.time <= 0) beginComputerAim();
  }

  function tickFlight(dt: number, input: DriveInput): void {
    const { player, computer, terrain } = state;
    if (state.projectiles.length === 0) {
      settleLeft -= dt;
      if (settleLeft <= 0) endTurn();
      return;
    }
    if (state.turn === 'computer') {
      tactician?.track(state.projectiles);
      drive(player, computer, terrain, input.x, input.z, dt);
    } else if (evade) {
      const moved = drive(computer, player, terrain, evade.x, evade.z, Math.min(dt, evade.distance / computer.speed));
      evade.distance -= moved;
      if (evade.distance <= 1e-6 || tactician?.maySpend() === false) evade = null;
      else if (moved === 0) evade = { ...evade, x: -evade.x, z: -evade.z };
    }
    projectiles.step(dt);
  }

  function tick(dt: number, input: DriveInput): void {
    if (state.phase === 'flight') tickFlight(dt, input);
    else if (state.phase === 'aim' && state.turn === 'computer') tickComputerAim(dt);
    else if (state.phase === 'move' && state.turn === 'computer') {
      if (computerDrive) tickComputerDrive(computerDrive, dt);
    } else if (state.phase === 'move') {
      drive(state.player, state.computer, state.terrain, input.x, input.z, dt);
    }
  }

  function playerIn(...phases: Phase[]): boolean {
    return state.turn === 'player' && phases.includes(state.phase);
  }

  function preview(): AimPreview {
    const { player, computer, terrain } = state;
    const from = launchPoint(player, computer, terrain);
    const dir = direction(player.yaw, player.pitch);
    const full = player.id === 'trebuchet';
    if (state.playerShell === 'beam') {
      const { pos, hit } = traceBeam(from, dir, terrain, computer);
      const reflected = hit === 'vehicle' && reflectsBeam(computer);
      if (full) return { points: [from, pos], landing: pos, reflected };
      const middle = { x: (from.x + pos.x) / 2, y: (from.y + pos.y) / 2, z: (from.z + pos.z) / 2 };
      return { points: [from, middle], landing: null, reflected };
    }

    const vel = scale(dir, MUZZLE_SPEED);
    if (full && state.playerShell === 'bomb1910') {
      const path = predictBomb(from, vel, computer, terrain);
      return { points: path, landing: path[path.length - 1] };
    }
    const maxTime = state.playerShell === 'bomb1910' ? BOMB_FUSE : undefined;
    const end = traceShot(from, vel, terrain, computer, maxTime);
    const time = full ? end.time : end.time / 2;
    const points: Vec3[] = [];
    for (let i = 0; i <= PREVIEW_POINTS; i++) points.push(flightAt(from, vel, (time * i) / PREVIEW_POINTS));
    return { points, landing: full ? end.pos : null };
  }

  beginTurn('player');

  return {
    state,
    step(dt, input) {
      let left = Number.isFinite(dt) ? dt : 0;
      while (left > 1e-9 && !isOver()) {
        const slice = Math.min(TICK, left);
        tick(slice, input);
        left -= slice;
      }
      const out = events;
      events = [];
      return out;
    },
    endMove() {
      if (!playerIn('move')) return false;
      setPhase('aim');
      return true;
    },
    setAim(yaw, pitch) {
      if (!playerIn('aim') || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
      state.player.yaw = yaw;
      state.player.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch));
    },
    changeShell(id) {
      if (!playerIn('move', 'aim') || state.shellChangesLeft <= 0 || id === state.playerShell) return false;
      state.playerShell = id;
      state.shellChangesLeft -= 1;
      return true;
    },
    fire() {
      if (!playerIn('aim') || isCooling('player', state.playerShell)) return false;
      fireShot('player', state.playerShell);
      return true;
    },
    passTurn() {
      if (!playerIn('aim') || !isCooling('player', state.playerShell)) return false;
      arena.emit({ type: 'passed', side: 'player' });
      endTurn();
      return true;
    },
    preview,
  };
}
