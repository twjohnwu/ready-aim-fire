import { MUZZLE_SPEED, PITCH_MAX, PITCH_MIN, SUDDEN_DEATH_TURNS } from '../contract';
import type {
  AimPreview, DriveInput, MatchConfig, MatchState, Phase, ShellId, Side, Sim, SimEvent, TrainRun, Vec3, VehicleState,
} from '../contract';
import {
  direction, flightAt, landingOf, launchPoint, MAX_TIME, scale, TICK, traceBeam, traceShot, traceTicks,
} from './ballistics';
import { bargesOf } from './bargeplan';
import { runBarges } from './barges';
import { batteriesIn, drawSalvo, firstDraw, nextDraw, runningIn, SALVO_TURNS } from './barrage';
import { douseGround, igniteOnGround } from './burning';
import { crackedCells } from './collapse';
import { BOATS_MAX, runBridge } from './drawbridge';
import { lightersOf } from './contact';
import { aimsPast, computerAim, drawShell, drawShellButBeam, drawVehicle, evadeDirection, isSwallowed } from './computer';
import type { Aim } from './computer';
import { setStage } from './drops';
import { damageBatch, endMatch, otherSide, reflectsBeam, tickBurn } from './damage';
import type { Arena } from './damage';
import { comeAboard, deckNow, isHeld, runFerry, stopAboard, wallsFor } from './ferry';
import { landFireworks } from './fireworks';
import { isInFountain } from './fountain';
import { takeFuel } from './fuel';
import { drawBombs, forgetBombs, noHelicopters, runHelicopters, settleWrecks } from './helicopters';
import { dry, hydrantsOf, renewJets } from './hydrants';
import { SCENERY } from './kinds';
import { touchedBy, trample } from './obstacles';
import { Projectiles, traceBomb, traceThrow } from './projectile';
import { fitsMatch } from './resume';
import type { TurnStart } from './resume';
import type { Rng, SeededRng } from './rng';
import { renewRoof } from './roof';
import { blownAside, isStormy, windIn } from './sandstorm';
import { driveThrough, settled } from './scenery';
import { fingerprint, packTerrain, unpackTerrain } from './snapshot';
import type { Snapshot } from './snapshot';
import { Spells } from './spells';
import { Tactician } from './tactics';
import type { Drive } from './tactics';
import { generateMap, MAP_IDS, objectsOf, startsOf } from './terrain';
import { drawRun, firstRun, kindIn } from './train';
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

/** The rules of a match against the computer, which can be taken down as a turn begins and gone on with from there. */
export interface SoloSim extends Sim {
  /** The match as the last turn began that did so by the end of the last step; once for each step. Null when none did. */
  turnBegun(): TurnStart | null;
}

interface Rules extends Duel {
  turnBegun(): TurnStart | null;
  /** Begins that turn anew, just as it went on from there. Keeps `from` for itself. False, and nothing is done, when it is of no such match. */
  resume(from: TurnStart): boolean;
}

const NO_DRIVE: DriveInput = { x: 0, z: 0 };

/** The rules engine against the computer. The random source is a parameter so tests can force a sequence. */
export const createMatch = (config: MatchConfig, rng: Rng): SoloSim => soloOf(createRules(config, rng));

/** The match with this config from the start of that turn on; null when it cannot have come to that. */
export function resumeMatch(config: MatchConfig, rng: SeededRng, from: TurnStart): SoloSim | null {
  const rules = createRules(config, rng);
  return rules.resume(from) ? soloOf(rules) : null;
}

function soloOf(duel: Rules): SoloSim {
  return {
    state: duel.state,
    step: (dt, input) => duel.step(dt, { player: input, computer: NO_DRIVE }),
    endMove: () => duel.endMove('player'),
    setAim: (yaw, pitch) => duel.setAim('player', yaw, pitch),
    changeShell: (id) => duel.changeShell('player', id),
    fire: () => duel.fire('player'),
    passTurn: () => duel.passTurn('player'),
    preview: () => duel.preview('player'),
    turnBegun: duel.turnBegun,
  };
}

/** What a match draws before it begins, by the first rolls of its generator. */
export function drawStart(config: MatchConfig, rng: Rng) {
  const map = config.map ?? MAP_IDS[Math.floor(rng() * MAP_IDS.length)];
  const computerVehicle = config.computerVehicle ?? drawVehicle(rng);
  return { map, computerVehicle, world: generateMap(map, rng) };
}

/** The rules engine. With `config.pvp` the 'computer' side is a human and decides nothing itself. */
export function createRules(config: MatchConfig, rng: SeededRng): Rules {
  const { map, computerVehicle, world } = drawStart(config, rng);
  const starts = startsOf(world, config.firstSeat);
  const placed = settled(world.scenery);
  const objects = objectsOf(world);
  const [bridge] = runningIn(world.drawbridge ? [world.drawbridge] : [], { difficulty: config.difficulty ?? 'easy', ...(config.pvp && { pvp: true }) });
  const [barges] = runningIn(world.barges ? [world.barges] : [], { difficulty: config.difficulty ?? 'easy', ...(config.pvp && { pvp: true }) });
  const state: MatchState = {
    map,
    terrain: world.terrain,
    player: createVehicle('player', config.playerVehicle, world.terrain, starts),
    computer: createVehicle('computer', computerVehicle, world.terrain, starts),
    turn: 'player',
    phase: 'move',
    turnNumber: 0,
    projectiles: [],
    obstacles: placed.obstacles,
    salvos: [],
    trains: [],
    fuel: [...world.fuel],
    burning: [],
    scenery: placed.scenery,
    ...(world.landmarks && { landmarks: world.landmarks }),
    ...(objects.length > 0 && { objects }),
    ...(world.spans && { spans: world.spans }),
    ...(world.deep && { deep: world.deep }),
    ...(bridge && { drawbridge: bridge.bridge, passage: { openings: [], boat: null, sunk: 0 } }),
    ...(world.ferry && { ferry: world.ferry, aboard: null }),
    ...(barges && { barges: bargesOf(barges, config.seed), stacks: barges.layout.stacks.map(() => 0) }),
    ...hydrantsOf(world),
    cracked: [],
    playerShell: config.playerShell,
    shellChangesLeft: SHELL_CHANGES,
    computerShell: config.pvp?.computerShell ?? 'shell',
    winner: null,
    quietTurns: 0,
    harmed: { player: 0, computer: 0 },
    beamCooldown: { player: 0, computer: 0 },
    difficulty: config.difficulty ?? 'easy',
    ...(config.pvp && { pvp: true, computerChangesLeft: SHELL_CHANGES }),
  };

  let events: SimEvent[] = [];
  let begun: TurnStart | null = null; // not between two humans
  let hpLost = false; // by either side, since the turn began
  let driven = false; // by the side that may drive now, and it has yet to stop
  // A cooldown that began this turn starts to count with the side's next one.
  let beamFired = false;
  let beamReflected = false;
  let lostBefore: number[] = []; // the points taken off each building, as the turn began
  let spansBefore: number[] = []; // and off each span
  const barrages = batteriesIn(world.barrages, state);
  if (barrages.some(({ helicopters }) => helicopters)) state.helicopters = noHelicopters();
  let nextSalvos = barrages.map((barrage) => firstDraw(barrage, rng)); // not in the state: no side can know
  const tracks = runningIn(world.tracks, state);
  let nextTrains = tracks.map((track) => firstRun(track, rng));
  let nextOpening = bridge ? firstDraw(bridge, rng) : null;
  let boatBefore = 0; // as lostBefore, for the boat
  let stacksBefore: readonly number[] = state.stacks ?? []; // as lostBefore, for the stacks of the barges
  let skipped: number | null = null; // the turn as which began the last opening that was skipped
  const tactician = config.pvp || state.difficulty === 'easy' ? null : new Tactician(
    state.difficulty, state, rng, world.ground, world.tracks, (aim, isPassed) => projectiles.rehearse('computer', 'bomb1910', aim, TICK, isPassed),
    (salvos, held) => projectiles.foretell(salvos, held),
  );
  const arena: Arena = {
    state, world, rng, fires: {},
    emit: (event) => {
      if (event.type === 'damage' && event.amount > 0) {
        hpLost = true;
        state.quietTurns = 0; // at once, so the countdown on the HUD is never stale
      }
      if (event.type === 'shieldDown') beamReflected = true;
      if (event.type === 'transform') comeAboard(arena, state[event.side]); // the bike may be clear of a deck that its runner was still over
      if (event.type === 'sceneryBroken' && 'side' in event && SCENERY[event.kind].animal) state.harmed[event.side] += 1;
      tactician?.watch(event);
      events.push(event);
    },
  };
  const projectiles = new Projectiles(arena, world.buildings, config.seed);
  const spells = new Spells(arena, world);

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
  const boatLost = (): number => state.passage?.boat?.lost ?? 0;
  const spansLost = (): number[] => (world.spans ?? []).map(({ lost }) => lost);

  function beginTurn(side: Side): void {
    state.turn = side;
    state.turnNumber += 1;
    hpLost = false;
    beamFired = false;
    beamReflected = false;
    projectiles.beginTurn();
    setPhase('move');
    if (runBridge(arena, starts, dueTracks())) skipped = state.turnNumber; // before all that may cost somebody the match
    runFerry(arena);
    runBarges(arena);
    spells.age();
    douseGround(arena);
    projectiles.runJets();
    damageBatch(arena, () => {
      // First of all, so that it burns at once, with the other fires. What the map sends comes after what was there before.
      igniteOnGround(arena, state[side]);
      projectiles.passJets(); // what lit it there may lie just out of the reach of one that it stands beside
      tickBurn(arena, state.computer);
      tickBurn(arena, state.player);
      landSalvos();
      runTrains();
    }, true);
    lostBefore = pointsLost();
    spansBefore = spansLost();
    boatBefore = boatLost();
    stacksBefore = state.stacks ?? [];
    settleWrecks(state);
    if (isOver()) return;
    runHelicopters(arena);
    drawSalvos();
    drawTrain();
    drawOpening();
    spells.draw();
    if (!config.pvp) begun = structuredClone({ snapshot: save(), mind: tactician?.save() ?? null, told: events.length });
    takeTurn(side);
  }

  /** From here on the side on turn makes something of it. */
  function takeTurn(side: Side): void {
    const v = state[side];
    if (v.paralysis === 'paralysed') return skipTurn(v);
    v.brokenDown = v.id === 'tiger2' && rng() < BREAKDOWN_CHANCE;
    if (v.brokenDown) arena.emit({ type: 'breakdown', side });
    if (isHuman(side)) return;
    computerDrive = retreat = tactician?.retreat() ?? null;
    if (!retreat) driveOrAim();
  }

  function landSalvos(): void {
    const due = state.salvos.filter(({ lands }) => lands === state.turnNumber);
    state.salvos = state.salvos.filter((salvo) => !due.includes(salvo));
    for (const salvo of due) {
      if (salvo.fires) landFireworks(arena, salvo);
      else projectiles.land(salvo);
    }
    if (due.length > 0) forgetBombs(state);
  }

  /** Those whose turn has come, in the order in which the map has them: two devices have to make the same rolls. */
  function drawSalvos(): void {
    nextSalvos = barrages.map((barrage, i) => {
      if (nextSalvos[i] !== state.turnNumber) return nextSalvos[i];
      if (barrage.helicopters) tactician?.noteBombs(world, barrage);
      const salvo = barrage.helicopters ? drawBombs(state, world, barrage, state.turnNumber, rng)
        : drawSalvo(world, barrage, state.turnNumber, rng, [state.player, state.computer]);
      if (salvo) state.salvos.push(salvo);
      if (salvo && !salvo.hidden) {
        const { cells, lands } = salvo;
        arena.emit({ type: 'salvoAnnounced', barrage: barrage.id, cells: [...cells], turns: lands - state.turnNumber, ...(salvo.fires && { fires: true }) });
      }
      return nextDraw(barrage, state.turnNumber, rng);
    });
  }

  const dueTrains = () => state.trains.filter(({ arrives }) => arrives === state.turnNumber);
  const trackOf = ({ track }: TrainRun) => tracks.find(({ id }) => id === track)!;
  const dueTracks = () => dueTrains().map(trackOf);

  function runTrains(): void {
    const due = dueTrains();
    state.trains = state.trains.filter((run) => !due.includes(run));
    for (const run of due) projectiles.runOver(run, trackOf(run));
  }

  /** One train at a time: of several tracks whose turn has come together one gets it, and all wait for their next. */
  function drawTrain(): void {
    const { turnNumber } = state;
    const due = tracks.filter((_, i) => nextTrains[i] === turnNumber);
    if (due.length === 0) return;
    const run = drawRun(due, turnNumber, rng);
    state.trains.push(run);
    const { track, direction, arrives } = run;
    if (!run.hidden) arena.emit({ type: 'trainAnnounced', track, direction, turns: arrives - turnNumber, ...kindIn(trackOf(run)) });
    nextTrains = nextTrains.map((next, i) => (next === turnNumber ? nextDraw(tracks[i], turnNumber, rng) : next));
  }

  function drawOpening(): void {
    const { passage, turnNumber } = state;
    if (!bridge || !passage || passage.sunk >= BOATS_MAX || nextOpening !== turnNumber) return;
    const { hidden } = bridge;
    passage.openings.push({ opens: turnNumber + SALVO_TURNS, hidden });
    if (!hidden) arena.emit({ type: 'bridgeAnnounced', turns: SALVO_TURNS });
    nextOpening = nextDraw(bridge, turnNumber, rng);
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
    v.pushed = false;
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

  /** The move of this vehicle is over, or its dodge: it matters where it is only if it has driven there. */
  function stop(v: VehicleState): void {
    if (driven) {
      stopAboard(arena, v);
      projectiles.stopOn(v);
    }
    driven = false;
  }

  const swords = () => state.obstacles.filter(({ kind }) => kind === 'sword');

  /** Whether the computer is to fire its shell at these angles, and not to pass. */
  const mayFire = (aim: Aim): boolean => (
    tactician ? tactician.mayFire(state.computerShell, aim) : !isSwallowed(state.computer, aim, state.player, state.terrain, swords(), state.computerShell, state)
  );

  /**
   * What the easy computer fires instead when a fountain takes its shot: the same shell on another arc, else the beam, which passes the water,
   * else a Shell. Null, and the shell as it was, when none gets past.
   */
  function aimPast(): Aim | null {
    const { computer, player, terrain, computerShell: drawn } = state;
    for (const shell of [drawn, 'beam', 'shell'] as const) {
      if (isCooling('computer', shell)) continue;
      state.computerShell = shell;
      const aim = aimsPast(computer, player, shell, terrain, swords()).find(mayFire);
      if (aim) return aim;
    }
    state.computerShell = drawn;
    return null;
  }

  function beginComputerAim(): void {
    const { computer, player } = state;
    stop(computer);
    state.computerShell = tactician ? tactician.chooseShell() : drawReadyShell();
    aimTime = 0;
    aimFrom = { yaw: computer.yaw, pitch: computer.pitch };
    // The player cannot move until the shot is fired, so this is also the position at firing.
    aimTo = tactician
      ? tactician.aim(state.computerShell)
      // It takes a hazard for one of the animals around it, which a shot passes.
      : computerAim(rng, computer, player, state.computerShell, state.terrain, swords());
    if (!tactician && !mayFire(aimTo)) aimTo = aimPast() ?? aimTo;
    const other = tactician?.instead(state.computerShell, aimTo);
    if (other) [state.computerShell, aimTo] = [other.shell, other.aim];
    if (!mayFire(aimTo)) return passUp('computer');
    if (isStormy(state)) {
      const blown = blownAside(aimTo, windIn(config.seed, state.turnNumber));
      if (mayFire(blown) && !tactician?.comesBack(state.computerShell, blown)) aimTo = blown;
    }
    setPhase('aim');
  }

  /** This side ends its turn without a shot. */
  function passUp(side: Side): void {
    arena.emit({ type: 'passed', side });
    endTurn();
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
    if (side === 'player' && tactician) evade = tactician.evasion(usual, (held, wrecks, at) => projectiles.forecast(TICK, held, wrecks, at));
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
    if (aimTime >= COMPUTER_AIM_TIME) launchComputers();
  }

  /** What was safe to throw as it began to aim may no longer be. */
  function launchComputers(): void {
    const { computer, computerShell: shell } = state;
    const shot = tactician ? tactician.atLaunch(shell, aimTo) : { shell, aim: aimTo };
    if (!shot) return passUp('computer');
    state.computerShell = shot.shell;
    [computer.yaw, computer.pitch] = [shot.aim.yaw, shot.aim.pitch];
    fireShot('computer', shot.shell);
  }

  function endDrive(v: VehicleState): void {
    stop(v);
    setPhase('aim');
  }

  /** Drives, breaks what the vehicle has run into and takes the fuel it has touched. Returns the distance covered. */
  function driveOn(v: VehicleState, x: number, z: number, dt: number): number {
    if (isHeld(state, v)) return 0;
    const from = { x: v.x, z: v.z };
    const way = [from];
    const { heading, y, deck } = v;
    const moved = drive(v, state[otherSide(v.side)], state.terrain, x, z, dt, way, wallsFor(state, v.side), deckNow(state));
    if (moved > 0) trample(arena, v);
    // It may only turn, against a wall: what it was against before is spared, as a train may have left it there.
    else if (v.heading !== heading) {
      trample(arena, v, 'vehicle', v.side, touchedBy(state, { ...v, heading }));
      takeFuel(arena, v, []);
    }
    if (moved > 0) {
      driven = true;
      driveThrough(arena, v, from, v.side);
      takeFuel(arena, v, way, { y, deck });
      projectiles.passJets(v, way);
      // To come aboard is the end of its move; a dodge that led there goes no farther, as isHeld() has it.
      if (comeAboard(arena, v) && state.phase === 'move') endDrive(v);
    }
    return moved;
  }

  function tickComputerDrive(plan: Drive, dt: number): void {
    const { computer } = state;
    const time = Math.min(dt, plan.distance / computer.speed);
    const moved = driveOn(computer, plan.x, plan.z, time);
    plan.distance -= moved;
    plan.time -= dt;
    if (moved > 0 && plan.distance > 1e-6 && plan.time > 0) return;
    if (plan.then && plan.distance <= 1e-6 && state.phase === 'move') return void (computerDrive = plan.then);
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
      const time = Math.min(dt, evade.distance / computer.speed);
      const moved = tactician?.dodgesOntoFalling(evade, time) ? 0 : driveOn(computer, evade.x, evade.z, time); // as at a wall
      evade.distance -= moved;
      if (evade.distance <= 1e-6 || tactician?.maySpend() === false) evade = null;
      else if (moved === 0) evade = evade.distance < Infinity ? null : { ...evade, x: -evade.x, z: -evade.z };
    }
    projectiles.step(dt);
    if (state.projectiles.length === 0) stop(state[defender]);
  }

  function tick(dt: number, drives: Record<Side, DriveInput>): void {
    if (state.phase === 'flight') return tickFlight(dt, drives);
    projectiles.step(dt); // what a fuel tank threw that a salvo broke: nobody waits for it
    if (isHuman(state.turn)) {
      if (state.phase === 'move' && !state[state.turn].pushed) driveHuman(state.turn, drives, dt);
    } else if (state.phase === 'aim') tickComputerAim(dt);
    else if (computerDrive) tickComputerDrive(computerDrive, dt);
  }

  /** Whether the human on this side is in one of these phases of the own turn. */
  function isIn(side: Side, ...phases: Phase[]): boolean {
    return state.turn === side && phases.includes(state.phase);
  }

  function preview(side: Side): AimPreview {
    if (isStormy(state)) return { points: [], landing: null };
    const { terrain } = state;
    // The player is not told that one of the animals would stop the shot: the line passes it as it does a sheep.
    const obstacles = swords();
    const me = state[side];
    const foe = state[otherSide(side)];
    const shell = shellOf(side);
    const from = launchPoint(me, foe, shell === 'beam' ? dry(terrain) : terrain, shell === 'beam' ? [] : obstacles);
    const dir = direction(me.yaw, me.pitch);
    const full = me.id === 'trebuchet';
    const { helicopters } = state;
    const hovers = helicopters !== undefined && helicopters.up.length > 0; // the line ends where the shot is spent on one
    const air = { terrain, obstacles, helicopters, barges: state.barges };
    if (shell === 'beam') {
      const { pos, hit, over } = traceBeam(from, dir, terrain, foe, state);
      const reflected = hit === 'vehicle' && reflectsBeam(foe);
      if (full) return { points: [from, pos], landing: pos, reflected };
      if (over) return { points: [from, pos], landing: null, reflected };
      const middle = { x: (from.x + pos.x) / 2, y: (from.y + pos.y) / 2, z: (from.z + pos.z) / 2 };
      return { points: [from, middle], landing: null, reflected };
    }

    const vel = scale(dir, MUZZLE_SPEED);
    if (shell === 'bomb1910' && (full || hovers || terrain.fountain)) {
      const { path, over } = traceBomb(from, vel, foe, { ...air, ...lightersOf(state), own: me });
      const last = path[path.length - 1];
      if (full || over || isInFountain(terrain, last)) return { points: path, landing: full ? last : null };
    }
    // The other swords of a throw can break one in the way of the middle one, or stand in it themselves, or burst a hydrant. Not of a
    // Mangonel's: they scatter by rolls that are yet to be made, so only the one it would throw without them is followed.
    const way = shell === 'sword' && (full || hovers || obstacles.length > 0 || state.hydrants) && me.id !== 'mangonel'
      ? traceThrow(me.id, from, vel, foe, { ...state, obstacles }, world.ground, hovers ? world : undefined)[0]
      : full || hovers
        ? traceTicks(from, vel, foe, MAX_TIME, air, shell === 'sword') // the marker is to be exact
        : traceShot(from, vel, terrain, foe, undefined, obstacles, shell === 'sword');
    const landing = landingOf(way);
    const toEnd = full || way.over !== undefined;
    const time = toEnd || way.hit === 'fountain' ? way.time : way.time / 2; // that the water takes it is told to all
    const points: Vec3[] = [];
    for (let i = 0; i <= PREVIEW_POINTS; i++) points.push(flightAt(from, vel, (time * i) / PREVIEW_POINTS));
    if (toEnd) points[PREVIEW_POINTS] = landing; // the same place, but for less than a step
    return { points, landing: full ? landing : null };
  }

  /**
   * All of the match but its terrain, what the map says of it for good (the names of buildings, what it has laid out, deep water, where the spans
   * are, the drawbridge, the ferry, the barges), and what follows from the rest: cracks, and which shots are of a fuel tank.
   */
  function outline(): Omit<Snapshot, 'terrain'> {
    const { terrain: _, cracked: __, landmarks: ___, objects: __________, spans: _____, deep: ______, drawbridge: _______, ferry: ________, barges: _________, ...rest } = state;
    return {
      state: { ...rest, projectiles: rest.projectiles.map(({ fuel: ____, ...p }) => p) }, rng: rng.state ?? 0, hpLost, beamFired, beamReflected, settleLeft, driven,
      shots: projectiles.save(),
      collapsed: world.buildings.flatMap(({ collapsed }, i) => (collapsed ? [i] : [])),
      lost: pointsLost(), lostBefore, spans: spansLost(), spansBefore, nextSalvos, nextTrains,
      ...(state.passage && { nextOpening: state.passage.sunk >= BOATS_MAX ? null : nextOpening, boatBefore, skipped }),
      ...(state.stacks && { stacksBefore }),
      ...spells.save(),
    };
  }

  const save = (): Snapshot => ({ ...outline(), terrain: packTerrain(state.terrain) });

  function load(snapshot: Snapshot): void {
    unpackTerrain(snapshot.terrain, state.terrain);
    Object.assign(state, snapshot.state);
    ({ hpLost, beamFired, beamReflected, settleLeft, driven, lostBefore, spansBefore, nextSalvos, nextTrains } = snapshot);
    ({ nextOpening = null, boatBefore = 0, skipped = null, stacksBefore = [] } = snapshot);
    spells.load(snapshot);
    rng.state = snapshot.rng;
    projectiles.load(snapshot.shots);
    world.buildings.forEach((building, i) => {
      building.collapsed = snapshot.collapsed.includes(i);
      building.lost = snapshot.lost[i] ?? 0;
      setStage(building, building.lost);
    });
    world.spans?.forEach((span, i) => (span.lost = snapshot.spans[i] ?? 0));
    renewRoof(world.terrain, world.buildings);
    renewJets(state);
    state.cracked = crackedCells(world, world.buildings);
    events = [];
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
      endDrive(state[side]);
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
      passUp(side);
      return true;
    },
    preview,
    save,
    load,
    turnBegun() {
      const last = begun;
      begun = null;
      return last;
    },
    resume({ snapshot, mind }) {
      if (!fitsMatch({ snapshot, mind }, outline(), world, state, barrages, tracks)) return false;
      load(snapshot);
      if (tactician && mind) tactician.load(mind, world, barrages);
      begun = null;
      takeTurn(state.turn);
      return true;
    },
    hash: () => fingerprint(state.terrain, outline()),
  };
}
