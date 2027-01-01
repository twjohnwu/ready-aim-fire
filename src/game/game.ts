// Wires the rules (src/sim), the scene (src/render) and the overlay (src/ui) into a playable loop.
import {
  Block, MAP_D, MAP_W, SUDDEN_DEATH_TURNS,
  type DriveInput, type HudView, type MapId, type MatchState, type Phase, type Renderer,
  type ShellId, type Side, type Sim, type SimEvent, type Terrain, type Ui, type Vec3, type VehicleId, type VehicleState, type ViewMode,
} from '../contract';
import { addCounts, forgetOldJournal, forPvp, loadCounts, type Earned } from '../awards/store';
import { AWARDS, metalOf } from '../awards/table';
import { addTo, createLedger, createTally, type Delta, type Ledger, type MatchFacts, type Tally } from '../awards/tally';
import { onLangChange, t, type MessageKey } from '../i18n';
import { type Chosen, drawPick, drawsOf } from '../net/draw';
import { KEEP, type Lockstep } from '../net/lockstep';
import type { Mode, Screen, UpdateOffer } from '../pwa/update';
import { takeInvitation } from '../net/signal';
import { createRenderer, type FireCue, type SceneCue, type SceneRenderer, type Staging } from '../render';
import { createPortraits } from '../render/portraits';
import { THEMES } from '../render/themes';
import { createSim, landmarkStage, type SoloSim } from '../sim';
import { roundOf } from '../sim/barrage';
import { drivesFree, isHeld } from '../sim/ferry';
import { isHazard } from '../sim/kinds';
import { OPEN_GROUND } from '../sim/maps/builder';
import { isFuseLit } from '../sim/projectile';
import { isStormy } from '../sim/sandstorm';
import { hasAnimals } from '../sim/scenery';
import { movementOf } from '../sim/vehicle';
import { createUi } from '../ui';
import { createAwake } from '../ui/awake';
import { BANNER_MS } from '../ui/banner';
import { forceDifficulty, getDifficulty } from '../ui/difficulty';
import { forceMap, type Loadout } from '../ui/menus';
import { addResult, loadRecord } from '../ui/record';
import { getView } from '../ui/view';
import { stopVibration, vibrate } from '../ui/vibration';
import { claimMatches } from './claim';
import { SceneHold } from './hold';
import { createMusic } from './music';
import { readParams } from './params';
import { createKeeper, dropSaved, loadSaved, type Keeper, type Resumable } from './saved';
import { createSound, type Place, type SceneSound } from './sound';
import { installTestRange, TEST_RANGE } from './testrange';
import { createAnnouncer, type Announcer } from './toasts';
import { runLoopback, runSession, type Stage, type Versus } from './versus';

declare global {
  interface Window {
    /** Debug handle, set when a match starts; not in a build. */
    __raf?: { sim: Sim; renderer: Renderer; ui: Ui };
  }
}

const MAX_DT = 0.05; // s
const FINEST = 1 / 60; // s, the longest step in which the rules cannot move a shot they have just fired
const RESULT_DELAY = 2.5; // s, so the final explosion shows
const RESULT_FRAME = 0.1; // s between redraws behind the result screen
export const LOST_TURN_HOLD = 1.2; // s the match waits after a paralysed vehicle loses its turn, so that it is seen
const NOTICE_TIME = 2; // s each award's notice stays
/** Seconds without a picture until the player is offered to load the page again. */
export const RELOAD_AFTER = 8;
// The music is tense while the HUD counts down to the HP verdict, or with less than this share of HP on a side.
const LAST_TURNS = 10;
const LOW_HP = 0.3;
const STOPPED = 0.12; // s without moving before a vehicle counts as standing: the rules step unevenly
const SIDES = ['player', 'computer'] as const;
/** The sides take turns, so every match has its scenes, and waits for them (`hold`). */
const STAGING: Staging = 'full';

interface Match {
  sim: Sim;
  /** The terrain as the match began, which the renderer's surroundings go by. */
  laid: Terrain;
  /** Against another human. What it counts for the awards waits here for the result. */
  pvp: Ledger | null;
  announcer: Announcer;
  /** Counts the rules' events for the awards, as they come from the rules, shown or not. */
  tally: Tally;
  /** What it was begun with: the vehicle, the shell before any change of it, or that they were left to chance. */
  loadout: Loadout;
  /** Keeps it for a later visit, as each turn begins; null between two humans, who have no such way back. */
  solo: { sim: SoloSim; keeper: Keeper } | null;
  /** Awards reached in this match. */
  earned: Earned[];
  /** Those still to be announced. */
  notices: Earned[];
  /** The one on screen and the seconds it has left. */
  notice: { item: Earned; left: number } | null;
  /** Seconds the last hit banner still shows. */
  bannerLeft: number;
  /** Stops the rules while the renderer plays a scene, moves what a turn began with to its place, or a lost turn is being told. */
  hold: SceneHold;
  /** Seconds left of the wait after a lost turn. */
  lostTurn: number;
  /** Events that the renderer has yet to show (its waits()), or the shot that is being loaded: told as they are seen. */
  held: SimEvent[];
  /** What the rules made of a beam that is still being loaded: shown once it is released. */
  later: SimEvent[];
  /** The phase the rules were in after their last step. */
  phase: Phase;
  /** What the HUD was last given. */
  shown: HudView;
  /** What the aim line was last drawn for; null when there is none. */
  aimKey: string | null;
  /** How often something has changed that movesAim(). */
  changes: number;
  /** Seconds left until the result screen, once the match is over. */
  resultIn: number;
  resultShown: boolean;
  /** Seconds since the last redraw behind the result screen. */
  sinceFrame: number;
  /** Where each vehicle was at the last step and how it was moving, for the sound of it. */
  wheels: Record<Side, Wheels>;
}

interface Wheels { x: number; z: number; still: number; speed: number }

/** A copy of what the surroundings of a match go by, which the rules dig into. */
const copyOf = (t: Terrain): Terrain => ({
  ...t, height: t.height.slice(), kind: t.kind.slice(), crater: t.crater.slice(), ...(t.jets && { jets: t.jets.slice() }),
});

const parked = ({ x, z }: { x: number; z: number }): Wheels => ({ x, z, still: Infinity, speed: 0 });

/** What changes the way of a shot that is yet to be fired. */
const AIM_MOVERS: ReadonlySet<SimEvent['type']> = new Set(['terrainChanged', 'swordLanded', 'swordBroken']);
/** A 1910 shell is lit by a fuel tank and by all scenery; any other flies past what is no hazard. */
const movesAim = (e: SimEvent, shell: ShellId): boolean => (
  AIM_MOVERS.has(e.type) || (e.type === 'sceneryBroken' && isHazard(e.kind)) || (shell === 'bomb1910' && (e.type === 'fuelBroken' || e.type === 'sceneryBroken'))
);

/** Whether the player's own move phase is on. */
const ownMove = ({ turn, phase }: Pick<MatchState, 'turn' | 'phase'>): boolean => turn === 'player' && phase === 'move';

/** The player chooses how the own move phase is seen; all else is seen from behind the gun. */
function viewMode(state: Pick<MatchState, 'turn' | 'phase'>): ViewMode {
  return ownMove(state) ? getView() : 'barrel';
}

function hudView(state: MatchState): HudView {
  const me = state.player;
  const moving = state.turn === 'player' && state.phase === 'move';
  // The sim keeps phase 'flight' for 1 s after the last impact with no driving allowed.
  const dodging =
    state.turn === 'computer' && state.phase === 'flight' && state.projectiles.length > 0;
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  // A copy, with how it moves on the ground as it now is. Aboard a ferry driving costs nothing, whatever is broken.
  const watched = (v: VehicleState) => ({ ...v, movement: { ...movementOf(v, state.terrain), ...(drivesFree(state, v) && { energyFactor: 0 }) } });
  return {
    turn: state.turn,
    phase: state.phase,
    // Copies: the view stays as it was while the rules move on.
    player: watched(me),
    computer: watched(state.computer),
    playerShell: state.playerShell,
    shellChangesLeft: state.shellChangesLeft,
    computerShell: state.computerShell,
    yawDeg: ((degrees(me.yaw) % 360) + 360) % 360,
    pitchDeg: degrees(me.pitch),
    // One that a train has pushed loses its next move, but may dodge before that; on a ferry that is on its way nobody drives.
    canDrive: ((moving && !me.pushed) || dodging) && !isHeld(state, me) && (me.energy > 0 || drivesFree(state, me)) && !me.brokenDown && me.paralysis !== 'paralysed',
    canAim: state.turn === 'player' && state.phase === 'aim',
    round: roundOf(state.turnNumber),
    quietTurns: state.quietTurns ?? 0,
    beamCooldown: state.beamCooldown.player,
    canPass: state.turn === 'player' && state.phase === 'aim'
      && state.playerShell === 'beam' && state.beamCooldown.player > 0,
    difficulty: state.difficulty,
    pvp: state.pvp,
    stormy: isStormy(state),
  };
}

/** The sound at this moment of the scene that shows these events at `cue`; none for other cues. */
function sceneSound(events: SimEvent[], cue: SceneCue | FireCue | null, moment: 'Rise' | 'Strike'): SceneSound | undefined {
  if (cue === 'returned') return `reflect${moment}`;
  if (cue === 'burst') return moment === 'Rise' ? 'interceptRise' : undefined; // 'shotDown' is its strike
  const effect = events.find((e) => e.type === 'procEffect');
  if (cue !== 'killed' || effect?.type !== 'procEffect') return undefined;
  const { shell } = effect;
  return shell === 'lance' || shell === 'boulder' || shell === 'rooster' ? `${shell}${moment}` : undefined;
}

/** Whether a rooster was shot down: that is the shell of the opponent of who stopped it. */
const isRoosterDown = (events: SimEvent[], { playerShell, computerShell }: MatchState): boolean => (
  events.some((e) => e.type === 'blocked' && (e.side === 'player' ? computerShell : playerShell) === 'rooster')
);

/** By what the HUD shows, so that the music does not give a hit away before its scene does. */
function isTense({ quietTurns, player, computer }: HudView): boolean {
  return quietTurns >= SUDDEN_DEATH_TURNS - LAST_TURNS
    || player.hp < player.maxHp * LOW_HP || computer.hp < computer.maxHp * LOW_HP;
}

/** Where the impacts of these events are heard from: the local player's vehicle, on every device. */
function placeOf(state: MatchState, events: SimEvent[]): Place {
  const { kind, height } = state.terrain;
  return {
    ear: state.player,
    wet({ x, y, z }: Vec3) {
      const column = Math.floor(x);
      const row = Math.floor(z);
      if (column < 0 || column >= MAP_W || row < 0 || row >= MAP_D) return false;
      const cell = row * MAP_W + column;
      return kind[cell] === Block.Water && y - height[cell] <= 1;
    },
    pellets: events.some((e) => e.type === 'impact' && e.by !== 'field' && state[e.by].id === 'mangonel'),
  };
}

/** What the page can show on the game's overlay, such as that of an update. */
export interface GamePage {
  /** ms: for a message that has to stay longer than the others. */
  toast(text: string, ms?: number): void;
  updating(on: boolean): void;
  offerUpdate(offer: UpdateOffer | null): void;
  /** No match may be started or joined while the page is about to be loaded anew. */
  lock(on: boolean): void;
  /** Disconnects from the other device, for a reload; null when there is none. */
  leave(): Promise<unknown> | null;
}

/** Reports each change of screen to `onScreen`; returns what the page can show on the overlay. */
export function startGame(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  onScreen: (screen: Screen, mode?: Mode) => void = () => {},
): GamePage {
  const params = readParams(window.location.search);
  if (params.difficulty) forceDifficulty(params.difficulty);
  /** The test range is in: this page has another farm than any other device, so it is not linked to one. */
  let ranged = false;
  if (import.meta.env.DEV && params.testrange) { // in this order a build drops it
    installTestRange(params.testrange);
    params.map = TEST_RANGE;
    ranged = true;
  }
  forceMap(params.map);
  /** With the seed the URL names every draw: a match of it is not left to chance. Between two humans it is the host's that counts. */
  const seeded = params.seed !== undefined;
  let renderer: SceneRenderer;
  const music = createMusic();
  // Before the sound hears of it, which would end what is to go on later; the overlay sees to it that the match still waits as the page is back.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && match) {
      if (canWait()) freeze();
      unduck(match); // no frame comes to do it while the page is hidden
    }
  });
  // While a scene holds the match the controls that act on it are heard no more than obeyed.
  const sound = createSound(root, (pressed) => (
    match?.hold.on === true && ['raf-main', 'raf-fine', 'raf-card'].some((name) => pressed.classList.contains(name))
  ), music.attach);
  let match: Match | null = null;
  /** The session with another human, from the open link until it ends. */
  let versus: Versus | null = null;
  let last: number | null = null;
  /** The graphics context was lost at the last frame. */
  let blind = false;
  /** Seconds that context has been gone, on a page that is shown. */
  let blindFor = 0;
  /** What the other device was last told: whether this one's player cannot play for now. */
  let away = false;
  /** When the match began to wait, by the clock of the page; null while it runs. */
  let frozenAt: number | null = null;
  /** ms that matches have waited so far. */
  let waited = 0;
  /** What was drawn last may be gone, or of another size: it is drawn again also while the match waits. */
  let stale = false;
  const awake = createAwake();
  /** Awards whose notice has chimed: one cut off by a wind-up is shown again in silence. */
  const chimed = new WeakSet<Earned>();
  /** A host or join screen is open. */
  let searching = false;
  /** One of the screens of two players is. */
  let isPairing = false;
  /** The vehicle screen is open that a result leads to: a menu, though the match that is over is still there. */
  let isPicking = false;
  /** Of the last match against the computer. One that is over may have left its record there, for as long as this page does not keep matches. */
  let keeper: Keeper | null = null;
  /** The page is about to be loaded anew: an invitation waits for it. */
  let locked = false;
  loadCounts(); // the first time, takes over the win records before a new result joins them

  /** Keeps the screen on while two phones are linked or looking for each other, and during a match. */
  function wake(): void {
    if (searching || (versus && !versus.ended()) || (match && !match.resultShown)) awake.hold();
    else awake.release();
  }

  /** The rules for the player's controls to act on; none while they wait for a scene or for the picture. */
  const live = (): Sim | null => (match && !match.hold.on && !renderer.contextLost() ? match.sim : null);

  /** What a button does in the rules. When that decides the match nothing is left to go on with, though it has yet to be told. */
  function press(act: (sim: Sim) => unknown): void {
    const sim = live();
    if (!sim) return;
    act(sim);
    if (sim.state.winner) match?.solo?.keeper.drop();
  }

  /**
   * A drawbridge or its boat, or a ferry, is not yet seen where the rules have it, while somebody is to move and aim by what is seen. Not during
   * a shot, in which a boat may go down: that would stand still in the air.
   */
  const isShifting = ({ sim: { state: { phase } } }: Match): boolean => (phase === 'move' || phase === 'aim') && renderer.moving();

  /** A match against the computer that is not over and covered. Between two humans none waits. */
  const canWait = (): boolean => match !== null && versus === null && !match.resultShown;

  /** The match waits: beside the rules and the picture, which get no more frames, its sounds and its clock stand still. */
  function freeze(): void {
    if (frozenAt !== null) return;
    frozenAt = performance.now();
    sound.hold?.(true);
  }

  function thaw(): void {
    if (frozenAt === null) return;
    waited += performance.now() - frozenAt;
    frozenAt = null;
    sound.hold?.(false);
  }

  /** Between two humans: the other device has yet to come to the end this one has come to, if any. */
  const unconfirmed = (): boolean => versus !== null && !versus.confirmed();

  /**
   * Tells the other device when this one's player goes and is back, once for all reasons together. A pause
   * is one only until the end of a match is confirmed: between two matches it keeps nobody waiting.
   */
  function tellAway(): void {
    const paused = match !== null && unconfirmed() && ui.paused();
    const now = document.hidden || paused || renderer.contextLost();
    if (now === away) return;
    away = now;
    versus?.away(now);
  }

  const ui = createUi(root, {
    onStart: start,
    onEndMove: () => press((sim) => sim.endMove()),
    inOwnMove() {
      const sim = live();
      return !!sim && ownMove(sim.state);
    },
    onAimDelta(dYaw, dPitch) {
      const sim = live();
      if (!sim) return;
      const { yaw, pitch } = sim.state.player;
      sim.setAim(yaw + dYaw, pitch + dPitch);
    },
    onFire: () => press((sim) => sim.fire()),
    onPass: () => press((sim) => sim.passTurn()),
    onChangeShell(id) {
      if (live()?.changeShell(id) === false) ui.toast(t('toast.noShellChange'));
    },
    onRestart: backToTitle,
    // The vehicle screen reached from a result is a menu: a new version need not wait there.
    onResultMenu(open) {
      isPicking = open && ui.picking(); // the guidebook is none to choose on
      onScreen(open ? 'title' : 'result');
      if (isPicking) offerResume();
    },
    // No result screen, so nothing is recorded. Ignored once the match is decided, between two humans
    // on both devices, so a quit cannot discard a result that is about to be shown; it only cuts a scene short.
    onQuit: () => {
      if (!match?.sim.state.winner || unconfirmed()) {
        if (versus) versus.leave();
        else backToTitle();
      }
      else if (renderer.inScene()) {
        renderer.endScene();
        sound.effect('hush');
        reveal(match);
      }
    },
    onMute: (muted) => sound.setMuted(muted),
    audio: { sound, music },
    picture: createPortraits(),
    pairing: ranged ? undefined : {
      // The screens of two players count as a match: a new version must not reload the page under a link.
      onPairing(open) {
        isPairing = open;
        onScreen(open ? 'match' : 'title', open ? 'two' : 'single');
        if (!open) offerResume();
      },
      onSearch(on) {
        searching = on;
        wake();
      },
      onLink(link, role) {
        searching = false; // the screen closes, and the session takes over
        onScreen('match', 'two');
        versus = runSession(ui, stage, link, role, { pickMatch, map: params.map });
        versus.begin();
        away = false; // nothing was told yet; the page may still be behind the app that passed the code on
        tellAway();
        wake();
      },
    },
  });
  ui.setMuted(sound.muted());
  const page: GamePage = {
    toast: (text, ms) => ui.toast(text, 'page', ms), // the page's own messages outlive any match
    updating: (on) => ui.updating(on),
    offerUpdate: (offer) => ui.offerUpdate(offer),
    lock(on) {
      locked = on;
      ui.lock(on);
      if (!on && renderer) openInvitation(); // one that came meanwhile; not on a page that cannot play
    },
    leave() {
      if (!versus || versus.ended()) return null;
      versus.leave();
      // A link does not say when a message has gone, so this never settles: the caller's whole wait passes.
      return new Promise(() => {});
    },
  };

  try {
    renderer = createRenderer(canvas);
  } catch (error) {
    console.error(error);
    const showError = () => ui.showError(t('error.webgl'));
    showError();
    onLangChange(showError);
    return page;
  }

  /** Whether this page keeps matches by now. Any other one plays without, and leaves the record alone. */
  const isKeeping = claimMatches(() => {
    forgetOldJournal();
    keeper?.claimed();
    if ((!match || isPicking) && !versus && !isPairing && !locked && !ui.asking()) offerResume(); // else at the next title
  });
  if (isKeeping()) forgetOldJournal();

  /** Puts the match on the HUD, as far as it has been seen. */
  function updateHud(current: Match): void {
    const { later } = current;
    // The rules have the result of a shot that is still being loaded: who is hit is as before, and so is the countdown.
    const kept = SIDES.filter((side) => later.some((e) => (
      'side' in e && e.side === side
        && (e.type === 'damage' || e.type === 'transform' || e.type === 'shieldDown' || e.type === 'paralysed')
    )));
    const told = { ...renderer.pictured(current.sim.state) };
    for (const side of kept) told[side] = current.shown[side];
    if (kept.length > 0) told.quietTurns = current.shown.quietTurns;
    if (later.some((e) => e.type === 'over')) told.phase = 'flight'; // the match goes on until that shot has left
    const view = hudView(told);
    for (const side of kept) view[side] = current.shown[side]; // on the ground as it was
    if (told.turn !== current.sim.state.turn) view.round = current.shown.round; // the turn before is still being shown
    view.unconfirmed = unconfirmed();
    current.shown = view;
    ui.updateHud(view, current.hold.on);
  }

  /**
   * The bell tower tolls as each turn begins, higher for the first seat's, and clangs as it comes down. A clock tower
   * of the theme stands outside the field: it strikes in the same way and never comes down.
   */
  function ringBell({ sim: { state } }: Match, events: SimEvent[]): void {
    const cells = state.landmarks?.bell;
    const isClock = THEMES[state.map].tolls === 'clock';
    if (!cells && !isClock) return;
    if (events.some((e) => e.type === 'collapse' && e.cells.some((cell) => cells?.includes(cell)))) sound.effect('clang');
    // The first seat has the odd turns, on both devices of a match between two humans.
    const first = state.turnNumber % 2 === 1 ? state.turn : state.turn === 'player' ? 'computer' : 'player';
    for (const e of events) {
      if (e.type !== 'phase' || e.phase !== 'move') continue;
      if (isClock) {
        sound.effect(e.turn === first ? 'strikeHigh' : 'strikeLow');
        continue;
      }
      const stage = landmarkStage(renderer.pictured(state), 'bell');
      if (stage !== null && stage !== 'fallen') sound.effect(e.turn === first ? 'tollHigh' : 'tollLow');
    }
  }

  /** Taipei's garbage truck plays as each turn begins, while any of it stands: nothing else there is of stone and raised. */
  function playTruck({ sim: { state } }: Match, events: SimEvent[]): void {
    if (state.map !== 'taipei' || !events.some((e) => e.type === 'phase' && e.phase === 'move')) return;
    const { kind, height } = renderer.pictured(state).terrain;
    if (kind.some((block, cell) => block === Block.Stone && height[cell] > OPEN_GROUND)) sound.effect('truckTune');
  }

  /** Banner, toast and sound of these events. */
  function report(current: Match, events: SimEvent[], scene?: SceneSound): void {
    current.announcer.announce(events);
    const shot = events.find((e) => e.type === 'fired');
    sound.play(events, scene, shot && current.sim.state[shot.side].id, placeOf(current.sim.state, events));
    ringBell(current, events);
    playTruck(current, events);
    if (events.some((e) => e.type === 'over' && e.lots)) ui.toast(t('toast.bothDestroyed'), 'match');
    // A tank that broke down earlier and still cannot move crackles as each turn begins.
    const { state } = current.sim;
    if (state.winner || !events.some((e) => e.type === 'phase' && e.phase === 'move')) return;
    for (const side of ['player', 'computer'] as const) {
      const now = events.some((e) => e.type === 'breakdown' && e.side === side);
      const isDue = current.held.some((e) => e.type === 'breakdown' && e.side === side);
      if (state[side].brokenDown && !now && !isDue) sound.effect('crackle');
    }
  }

  /** The visible moment of a scene has come or a loaded shot is released, or the scene has gone without reaching it. */
  function reveal(current: Match, cue: SceneCue | FireCue | null = null): void {
    if (current.held.length === 0) return;
    const events = current.held.filter((e) => !renderer.waits(e));
    current.held = current.held.filter((e) => renderer.waits(e));
    report(current, events, sceneSound(events, cue, 'Strike'));
    // Its squawk and feathers suit no other shell.
    if (isRoosterDown(events, current.sim.state)) sound.effect('shotDown');
    burn(current);
    updateHud(current);
  }

  /** The fire loop, for the ground that is seen to burn, and that of the helicopters that hover. */
  function burn(current: Match): void {
    sound.burning?.(renderer.pictured(current.sim.state).burning.length > 0);
    const { helicopters, phase } = current.sim.state;
    sound.rotor?.(phase !== 'over' && (helicopters?.up.length ?? 0) > 0);
  }

  renderer.onSceneCue((cue) => {
    if (!match) return;
    if (cue === 'deflected') sound.effect('deflect');
    else if (cue === 'slipped') {
      for (const e of match.held) if (e.type === 'dodged') sound.drive?.(e.side, 'skid');
    } else {
      if (cue === 'split') sound.effect('splitBurst');
      reveal(match, cue);
    }
  });
  renderer.onSplitBegin(() => {
    if (match) sound.effect('splitStart');
  });
  renderer.onFlyover(() => {
    if (match) sound.effect('jet');
  });
  renderer.onMapStage((stage) => {
    if (match) sound.effect(stage === 'salvo' ? 'shellsFall' : `${stage}Run`);
  });

  /** The HUD stands still, and the phone too, whatever the picture does. */
  function feelNothing(): void {
    ui.shake?.(0, 0);
    stopVibration();
  }

  /** The HUD goes with the picture as something goes off, and the phone vibrates; neither behind a result or what covers the HUD, nor without a picture. */
  function shake(): void {
    if (!match || match.resultShown || renderer.contextLost()) return feelNothing();
    const { x, y } = renderer.sway();
    ui.shake?.(x, y);
    if (ui.covered?.()) return; // what ran was cut off as it was covered
    const blow = renderer.blow();
    if (blow) vibrate(blow);
  }

  /** Ends it at once, in the picture too: the match waits, or is not seen. */
  function stopShake(): void {
    feelNothing();
    renderer.stopShake(); // which settles the picture on screen
  }

  /**
   * For a match that waits: what is stale is drawn again, without time. Not after a press that the rules have yet to tell of, as the
   * picture would be ahead of it: it stays stale then, until it can be drawn.
   */
  function redraw(current: Match): void {
    if (!stale || current.sim.state.phase !== current.phase) return;
    renderer.frame(current.sim.state, 0);
    stale = false;
  }

  /** Drops the current match, finished or not. */
  function drop(): void {
    match = null;
    stopShake();
    isPicking = false;
    if (versus) ui.offerSwitch(null);
    versus = null;
    renderer.endScene();
    renderer.clearFalling();
    renderer.clearMap();
    renderer.setAimLine(null);
    sound.effect('hush');
    music.menu();
    wake();
  }

  function backToTitle(notice?: readonly MessageKey[]): void {
    match?.solo?.keeper.drop(); // it was left on purpose
    drop();
    isPairing = false; // a session has ended
    ui.showTitle(notice); // takes the award's notice away too
    onScreen('title');
    offerResume();
  }

  /**
   * At the title, or as a vehicle is chosen after a match: asks once whether a match that was left by accident goes on. An update that is about to
   * load the page anew goes first.
   */
  function offerResume(): void {
    if (!isKeeping()) return;
    const saved = loadSaved();
    if (saved === null) return;
    if (locked || saved === 'invalid') {
      dropSaved();
      if (!locked) ui.toast(t('toast.savedInvalid'), 'page');
      return;
    }
    ui.askResume((yes) => {
      if (!isKeeping()) { // the page was left with the question open, and another one keeps matches now
        if (yes) ui.toast(t('toast.savedInvalid'), 'page');
        return;
      }
      const now = loadSaved();
      if (now === null || now === 'invalid' || now.id !== saved.id) { // it is not the one that was asked about
        if (!locked) ui.toast(t('toast.savedInvalid'), 'page');
      } else if (yes) resume(now);
      else dropSaved();
    });
  }

  /**
   * A match against the computer. What is left to chance is drawn here from the seed of the match; map and enemy
   * are drawn by the rules from it, unless the map was chosen or the URL names them.
   */
  function start(vehicle: Chosen<VehicleId>, shell: Chosen<ShellId>, map?: MapId): void {
    // Nothing of a match before is left in the picture: the next battle starts from its result screen.
    renderer.endScene();
    renderer.clearFalling();
    const seed = params.seed ?? Date.now() >>> 0;
    const pick = drawPick({ vehicle, shell }, drawsOf(seed));
    const chosen = params.map ?? map;
    const config = {
      playerVehicle: pick.vehicle,
      playerShell: pick.shell,
      seed,
      map: chosen,
      computerVehicle: params.enemy,
      difficulty: getDifficulty(),
    };
    const sim = createSim(config);
    const luck = vehicle === 'random' && shell === 'random' && !chosen && !seeded;
    const loadout = { vehicle, shell, ...(map && { map }) };
    const setup = { config, loadout, luck, animals: hasAnimals(sim.state) };
    const { solo, tally } = open(sim, luck, loadout, ranged ? undefined : { sim, keeper: createKeeper(setup, undefined, isKeeping) }); // the range is on no other page
    const begun = solo?.sim.turnBegun();
    if (begun) solo?.keeper.save(begun, { notes: tally.save(), earned: [] });
  }

  /** Goes on with a match that was left, from the start of the turn in which that was. That is written again: it may be left again. */
  function resume({ id, mark, sim, turn, config, loadout, luck, animals, notes, earned, takeBack }: Resumable): void {
    renderer.endScene(); // as above
    renderer.clearFalling();
    const isCounted = !takeBack();
    const { playerVehicle: vehicle, computerVehicle = sim.state.computer.id } = config;
    const tally = createTally({ vehicle, computerVehicle, mode: sim.state.difficulty, animals, luck });
    tally.load(notes);
    // The saved state has its craters by now: the start is what the settings make.
    const opened = open(sim, luck, loadout, { sim, keeper: createKeeper({ config, loadout, luck, animals }, { id, mark }, isKeeping) }, tally, createSim(config).state.terrain);
    if (!sim.state.winner) opened.solo?.keeper.save(turn, { notes, earned: [...earned] }, isCounted);
    opened.earned = earned;
  }

  /** Puts a match on the screen, in place of the one before. `luck`: a win of it is one of everything random. */
  function open(sim: Sim, luck: boolean, loadout?: Loadout, solo: Match['solo'] = null, begun?: Tally, laid = copyOf(sim.state.terrain)): Match {
    const { id: vehicle } = sim.state.player;
    const pvp = sim.state.pvp === true;
    const tally = begun
      ?? createTally({ vehicle, computerVehicle: sim.state.computer.id, mode: pvp ? 'pvp' : sim.state.difficulty, animals: hasAnimals(sim.state), luck });
    const created: Match = {
      sim,
      laid,
      pvp: pvp ? createLedger(tally, KEEP) : null,
      announcer: createAnnouncer(
        (text) => ui.toast(text),
        (side) => renderer.pictured(sim.state)[side].id,
        (banner) => {
          created.bannerLeft = BANNER_MS / 1000;
          ui.hitBanner(banner);
        },
        () => performance.now() - waited,
      ),
      tally,
      loadout: loadout ?? { vehicle, shell: sim.state.playerShell },
      solo,
      earned: [],
      notices: [],
      notice: null,
      bannerLeft: 0,
      // Without a picture no scene gets on, so none is waited for.
      hold: new SceneHold(() => (
        !renderer.contextLost()
          && (renderer.inScene() || renderer.windingUp() || renderer.collapsing() || created.lostTurn > 0 || isShifting(created))
      )),
      lostTurn: 0,
      held: [],
      later: [],
      phase: sim.state.phase,
      shown: hudView(sim.state),
      aimKey: null,
      changes: 0,
      resultIn: RESULT_DELAY,
      resultShown: false,
      sinceFrame: 0,
      wheels: { player: parked(sim.state.player), computer: parked(sim.state.computer) },
    };
    match = created;
    isPicking = false;
    keeper = solo?.keeper ?? null;
    created.announcer.sync(sim.state); // a match switched to may be under way
    sound.effect('hush'); // nothing of the match before is heard in this one
    renderer.setView(viewMode(sim.state));
    renderer.loadMatch(sim.state, laid, STAGING);
    ui.showHud(pvp);
    ui.showMap(sim.state.map);
    onScreen('match', pvp ? 'two' : 'single');
    music.battle(sim.state.map);
    wake();
    if (import.meta.env.DEV) window.__raf = { sim, renderer, ui };
    return created;
  }

  /** For a match between two humans, on the host. The map of the URL does not hold in an "All random" one. */
  const pickMatch = () => ({ seed: (params.seed ?? Math.random() * 2 ** 32) >>> 0, map: params.map, seeded });

  /** A match between two humans that was cut off says that it has no result; after `drop`, which hushes. */
  const noResult = (notice?: readonly MessageKey[]) => {
    if (notice?.includes('pvp.noResult')) sound.outcome?.('none');
  };

  /** The terrain as the last match between two humans began. */
  let versusStart: Terrain | undefined;

  const stage: Stage = {
    play(sim: Lockstep, luck = false) {
      renderer.endScene();
      renderer.clearFalling();
      if (versus?.recorded) addCounts(forPvp({ add: { started: 1 }, min: {} }));
      ui.clearMessages('match', 'event'); // those of the seat or the match before, such as "your vehicle"
      // A match that is under way is one that the other seat of this page has opened at its start.
      const opened = open(sim, luck, undefined, null, undefined, sim.ticks > 0 ? versusStart : undefined);
      versusStart = opened.laid;
      sim.onEvents = (tick, events) => count(opened, events, tick);
      sim.onRewind = (tick) => opened.pvp?.rewind(tick);
    },
    repaired() {
      if (!match) return;
      const { sim } = match;
      // Nothing that was being shown belongs to the match as it is now.
      match.held.length = match.later.length = 0;
      match.aimKey = null;
      match.phase = sim.state.phase;
      match.announcer.sync(sim.state);
      ui.clearMessages('event'); // before the notice of the repair, below; the match is still the same one
      match.bannerLeft = 0;
      match.lostTurn = 0;
      match.resultIn = RESULT_DELAY;
      renderer.endScene();
      renderer.clearFalling();
      renderer.loadMatch(sim.state, match.laid, STAGING);
      sound.effect('hush');
      match.wheels = { player: parked(sim.state.player), computer: parked(sim.state.computer) };
      updateHud(match);
      ui.toast(t('pvp.repaired'));
    },
    decided: () => match !== null && match.sim.state.winner !== null,
    title(notice) {
      backToTitle(notice);
      noResult(notice);
    },
    ended: wake,
    reconnect(notice) {
      drop();
      ui.showTwoPlayers(notice);
      noResult(notice);
      onScreen('title'); // without a link this is a menu like any other
    },
  };

  /** Opens the connection screen when the page was opened with an invitation link. A match goes first. False without a link. */
  function openInvitation(): boolean {
    if (locked || ranged) return false; // it stays in the address
    const code = takeInvitation(window.location, window.history);
    if (code === null) return false;
    if (match || versus) ui.toast(t('pair.busy'), 'page');
    else ui.showPairing('guest', code);
    return true;
  }

  /** Counts a finished match against a human, and shows its result. */
  function finishVersus(current: Match, counted: Delta, session: Versus): void {
    const winner = current.sim.state.winner ?? 'computer';
    const won = winner === 'player';
    addTo(counted, current.tally.count([{ type: 'over', winner }], factsOf(current)));
    if (session.recorded) current.earned = addCounts(forPvp(counted));
    session.showResult(won, session.recorded ? addResult('pvp', won) : loadRecord('pvp'), current.earned);
    onScreen('result', 'two'); // under the link still: a new version is only offered
    sound.outcome?.(won ? 'won' : 'lost', current.earned.length);
  }

  /** Screen-space stick to world space, relative to where the camera looks. Nobody drives without a picture. */
  function drive(): DriveInput {
    if (renderer.contextLost()) return { x: 0, z: 0 };
    const stick = ui.stick();
    const yaw = renderer.cameraYaw();
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    return { x: -cos * stick.x + sin * stick.y, z: sin * stick.x + cos * stick.y };
  }

  /** The path is sampled again only when something it depends on has changed. */
  function updateAimLine(current: Match): void {
    const { state } = current.sim;
    const me = state.player;
    const key = state.turn === 'player' && state.phase === 'aim'
      ? [state.turnNumber, me.yaw, me.pitch, state.playerShell, current.changes].join()
      : null;
    if (key === current.aimKey) return;
    current.aimKey = key;
    renderer.setAimLine(key === null ? null : current.sim.preview());
  }

  /** Moves the rules on by `dt`, or up to the moment a shot is fired: it has to be shown before it flies. */
  function advance(current: Match, dt: number): SimEvent[] {
    const { sim } = current;
    const events: SimEvent[] = [];
    if (current.pvp) { // it keeps its own time, and stops at a shot too
      events.push(...sim.step(dt, drive()));
      current.phase = sim.state.phase;
      return events; // counted tick by tick, also those of a repair
    }
    // A shot fired with the button since the last step waits to be told.
    const { turn, phase } = sim.state;
    const fired = turn === 'player' && phase !== current.phase && (phase === 'flight' || phase === 'over');
    if (fired) events.push(...stepSolo(current, 0, { x: 0, z: 0 }));
    else {
      const input = drive();
      for (let left = dt; left > 1e-9 && !events.some((e) => e.type === 'fired'); left -= FINEST) {
        events.push(...stepSolo(current, Math.min(FINEST, left), input));
      }
    }
    current.phase = sim.state.phase;
    return events;
  }

  /**
   * One step of a match against the computer. It counts for the awards at once, and is saved between the two when a turn begins in it, unless the
   * match is decided by the end of the step: then nothing is written, not even for a moment.
   */
  function stepSolo(current: Match, dt: number, input: DriveInput): SimEvent[] {
    const { sim, solo, tally, earned } = current;
    const events = sim.step(dt, input);
    const begun = solo?.sim.turnBegun();
    if (solo && begun) {
      count(current, events.slice(0, begun.told));
      if (!sim.state.winner) solo.keeper.save(begun, { notes: tally.save(), earned: [...earned] });
    }
    count(current, events.slice(begun?.told ?? 0));
    if (sim.state.winner) solo?.keeper.drop(); // nothing is left to go on with
    return events;
  }

  function factsOf({ sim: { state: { turnNumber, player, harmed } } }: Match): MatchFacts {
    return { turnNumber, hp: player.hp, maxHp: player.maxHp, harmed: harmed.player };
  }

  /** Adds these events, straight from the rules, to the counts behind the awards. `tick`: between two humans. */
  function count(current: Match, events: SimEvent[], tick = 0): void {
    if (current.pvp) {
      // Nothing counts before the result, which the other device has to confirm.
      current.pvp.count(tick, events.filter((e) => e.type !== 'over'), factsOf(current));
      return;
    }
    const delta = current.tally.count(events, factsOf(current));
    if (Object.keys(delta.add).length === 0 && Object.keys(delta.min).length === 0) return; // most steps
    for (const item of current.solo ? current.solo.keeper.add(delta) : addCounts(delta)) {
      // Only the highest level of an award is told.
      for (const list of [current.earned, current.notices]) {
        const at = list.findIndex((e) => e.id === item.id);
        if (at >= 0) list.splice(at, 1);
        list.push(item);
      }
    }
  }

  /**
   * Shows the earned awards one after another: not before the shot, its banner and its scene are
   * over, and taken away again (to be shown anew) when a wind-up or a scene begins.
   */
  function announceAwards(current: Match, real: number): void {
    current.bannerLeft -= real;
    const held = renderer.inScene() || renderer.windingUp() || renderer.collapsing()
      || current.held.length > 0 || current.later.length > 0;
    const { notice } = current;
    if (notice) {
      notice.left -= real;
      if (!held && notice.left > 0) return;
      if (held && notice.left > 0) current.notices.unshift(notice.item);
      current.notice = null;
      ui.awardNotice(null);
    }
    if (held || current.bannerLeft > 0 || current.sim.state.projectiles.length > 0) return;
    const item = current.notices.shift();
    if (!item) return;
    current.notice = { item, left: NOTICE_TIME };
    ui.awardNotice(item);
    if (chimed.has(item)) return;
    chimed.add(item);
    const award = AWARDS.find((a) => a.id === item.id);
    if (award) sound.medal?.(metalOf(award, item.level));
  }

  /** Shows these events. Those after a shot that has to be loaded first are kept for later. */
  function show(current: Match, events: SimEvent[]): void {
    const { state } = current.sim;
    const shot = events.findIndex((e) => e.type === 'fired');
    if (shot >= 0) {
      renderer.handle(events.slice(0, shot + 1), state);
      if (renderer.windingUp()) {
        const loaded = events[shot];
        if (loaded.type === 'fired') sound.play([], 'windUp', state[loaded.side].id);
        current.later = events.splice(shot + 1);
        current.held.push(events[shot]); // heard when it is released
        return;
      }
    }
    renderer.handle(events.slice(shot + 1), state);
  }

  function stopDriving(): void {
    for (const side of SIDES) sound.drive?.(side, null);
  }

  /** The sound of the driving: a loop for a move, a skid for a dodge while a shot is in the air. */
  function driving(current: Match, dt: number): void {
    const { state } = current.sim;
    for (const side of SIDES) {
      const v = state[side];
      const last = current.wheels[side];
      const moved = Math.hypot(v.x - last.x, v.z - last.z);
      const still = moved > 1e-4 ? 0 : last.still + dt;
      const speed = moved > 1e-4 && dt > 0 ? moved / dt : last.speed;
      current.wheels[side] = { x: v.x, z: v.z, still, speed };
      if (still === 0 && last.still >= STOPPED && state.phase === 'flight') sound.drive?.(side, 'skid');
      const rolling = still < STOPPED && state.phase === 'move' && state.turn === side;
      sound.drive?.(side, rolling ? { id: v.id, speed } : null);
    }
  }

  /** Whether the music is to make room for a hazard sound; the phrase of a result makes none. */
  const hazardHeard = (current: Match): boolean => !current.resultShown && sound.hazardSounding?.() === true;

  /** For a frame without a tick, in which no scene goes on: the music is not left low. */
  function unduck(current: Match, hazard = false): void {
    music.follow(false, isTense(current.shown), hazard);
  }

  /** `dt` is the frame's share of the match; `real` is how long the frame really took. */
  function tick(current: Match, dt: number, real: number): void {
    const { sim } = current;
    const staged = !current.resultShown && (renderer.inScene() || renderer.windingUp());
    music.follow(staged, isTense(current.shown), hazardHeard(current));
    if (current.resultShown) {
      // The match is over and covered: no rules, no HUD, only an occasional redraw.
      current.sinceFrame += dt;
      if (current.sinceFrame < RESULT_FRAME) return;
      renderer.frame(sim.state, current.sinceFrame);
      current.sinceFrame = 0;
      return;
    }
    current.lostTurn = Math.max(0, current.lostTurn - real);
    if (current.hold.pass(real)) {
      stopDriving();
      renderer.frame(sim.state, dt, real);
      ui.updateHud(current.shown, current.hold.on); // as it was, but for the controls
      announceAwards(current, real);
      return;
    }
    renderer.endScene(); // only one that has reached the limit is still playing
    if (isShifting(current)) renderer.settle(); // as above
    if (current.held.length > 0) sound.effect('hush'); // cut off before its cue
    reveal(current); // what a scene that was cut off never showed
    const events = current.later.length > 0 ? current.later.splice(0) : advance(current, dt);
    const { state } = sim;
    for (const e of events) {
      // It has not driven there.
      const moved = e.type === 'pushed' ? e.side : e.type === 'ferryMoved' ? e.aboard : undefined;
      if (moved) current.wheels[moved] = parked(state[moved]);
    }
    driving(current, dt);
    // Before it is shown: what a shot strikes at once has its close look only from behind the gun.
    if (events.some((e) => e.type === 'fired')) renderer.setView('barrel');
    show(current, events);
    renderer.setView(viewMode(renderer.pictured(state)));
    burn(current);
    // What comes of the next turn waits; nothing but this device's own clock is held.
    if (events.some((e) => e.type === 'turnSkipped')) current.lostTurn = LOST_TURN_HOLD;
    const cue = renderer.sceneAwaits();
    current.held.push(...events.filter((e) => renderer.waits(e)));
    const visible = events.filter((e) => !current.held.includes(e));
    report(current, visible, sceneSound(events, cue, 'Rise'));
    if (state.projectiles.some((p) => p.shell === 'bomb1910' && isFuseLit(p))) sound.effect('fuse');
    // A rooster shot down without a scene is heard at once; a filmed one, when it bursts.
    if (isRoosterDown(visible, state)) sound.effect('shotDown');
    if (
      (state.quietTurns ?? 0) >= SUDDEN_DEATH_TURNS &&
      events.some((e) => e.type === 'over')
    ) {
      ui.toast(t('toast.suddenDeath'), 'match');
    }
    if (events.some((e) => movesAim(e, state.playerShell))) current.changes += 1;
    updateAimLine(current);
    renderer.frame(state, dt, real);
    updateHud(current);
    announceAwards(current, real);

    if (state.winner === null || current.later.length > 0) return;
    if (versus && !versus.confirmed()) return;
    current.resultIn -= dt;
    if (current.resultIn <= 0) {
      current.resultShown = true;
      sound.burning?.(false);
      sound.rotor?.(false);
      // Between two humans the choice of the next vehicle follows without a new screen of the game.
      music.result(state.winner === 'player', current.pvp !== null);
      wake();
      if (current.pvp && versus) return finishVersus(current, current.pvp.total, versus);
      ui.showResult(state.winner, current.earned, current.loadout); // which lists what was not announced yet
      sound.outcome?.(state.winner === 'player' ? 'won' : 'lost', current.earned.length);
      onScreen('result');
    }
  }

  /** Follows the graphics context from frame to frame; the way out is offered when it does not come back. */
  function watchPicture(lost: boolean, real: number): void {
    if (lost && blindFor < RELOAD_AFTER) {
      blindFor += real;
      if (blindFor >= RELOAD_AFTER) ui.offerReload(true);
    }
    if (lost === blind) return;
    blind = lost;
    if (lost) return;
    stale = true;
    blindFor = 0;
    ui.offerReload(false);
    ui.peerNotice(null);
    if (!versus || !match) return;
    // The match went on, and the scene has seen nothing of it.
    renderer.loadMatch(match.sim.state, match.laid, STAGING);
    match.aimKey = null;
  }

  function loop(time: number): void {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    const real = last === null ? 0 : (time - last) / 1000;
    last = time;
    const lost = renderer.contextLost();
    watchPicture(lost, real);
    tellAway();
    if (lost || ui.paused()) stopShake();
    // Between two humans the match goes on: held up on one side only, the two would come apart.
    if (lost && !versus) {
      stopDriving();
      sound.burning?.(false);
      sound.rotor?.(false);
      if (match) {
        unduck(match, hazardHeard(match)); // the sounds go on
        ui.peerNotice('error.graphicsLost');
      }
      return;
    }
    if (ui.paused() && match && canWait()) {
      freeze();
      unduck(match);
      redraw(match);
      return;
    }
    thaw();
    if (ui.paused()) {
      // Between two the picture gets no frames either while this device is paused.
      if (match) redraw(match);
      stopDriving();
      sound.burning?.(false);
      sound.rotor?.(false);
      // The sounds are not held here: one that still sounds is made room for until it ends.
      if (match) unduck(match, hazardHeard(match));
      // Without this device's ticks the match stands still on both; the other one has been told why.
      versus?.frame(real, true);
      return;
    }
    stale = false;
    if (match) tick(match, Math.min(real, MAX_DT), real);
    shake();
    versus?.frame(real, match?.hold.on === true);
    if (lost && match) ui.peerNotice('error.graphicsLost'); // after the session's own notice
  }

  // Time spent hidden does not count.
  document.addEventListener('visibilitychange', () => {
    last = null;
    stale = true;
    stopShake();
    tellAway();
  });
  const resize = () => {
    renderer.resize();
    stale = true;
  };
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  music.menu();
  if (params.pvp === 'loopback') {
    onScreen('match', 'two');
    versus = runLoopback(ui, stage, { pickMatch, map: params.map });
    versus.begin();
    wake();
  } else if (params.vehicle) start(params.vehicle, params.shell ?? 'shell');
  else ui.showTitle();
  // An invitation goes first: a match that was left is asked about at the next title.
  if (!openInvitation() && !match && !versus) offerResume();
  window.addEventListener('hashchange', openInvitation); // a link opened in the page that is already there
  requestAnimationFrame(loop);
  return page;
}
