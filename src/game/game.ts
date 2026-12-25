// Wires the rules (src/sim), the scene (src/render) and the overlay (src/ui) into a playable loop.
import {
  SUDDEN_DEATH_TURNS,
  type DriveInput, type HudView, type MatchState, type Phase, type Renderer,
  type ShellId, type Sim, type SimEvent, type Ui, type VehicleId, type ViewMode,
} from '../contract';
import { addCounts, loadCounts, type Earned } from '../awards/store';
import { createTally, type Tally } from '../awards/tally';
import { onLangChange, t } from '../i18n';
import type { Screen } from '../pwa/update';
import { createRenderer, heldUntil, type SceneRenderer } from '../render';
import { createSim } from '../sim';
import { createUi } from '../ui';
import { BANNER_MS } from '../ui/banner';
import { forceDifficulty, getDifficulty } from '../ui/difficulty';
import { SceneHold } from './hold';
import { readParams } from './params';
import { createSound } from './sound';
import { createAnnouncer, type Announcer } from './toasts';

declare global {
  interface Window {
    /** Debug handle, set when a match starts. */
    __raf?: { sim: Sim; renderer: Renderer; ui: Ui };
  }
}

const MAX_DT = 0.05; // s
const FINEST = 1 / 60; // s, the longest step in which the rules cannot move a shot they have just fired
const RESULT_DELAY = 2.5; // s, so the final explosion shows
const RESULT_FRAME = 0.1; // s between redraws behind the result screen
const NOTICE_TIME = 2; // s each award's notice stays

interface Match {
  sim: Sim;
  announcer: Announcer;
  /** Counts the rules' events for the awards, as they come from the rules, shown or not. */
  tally: Tally;
  /** Awards reached in this match. */
  earned: Earned[];
  /** Those still to be announced. */
  notices: Earned[];
  /** The one on screen and the seconds it has left. */
  notice: { item: Earned; left: number } | null;
  /** Seconds the last hit banner still shows. */
  bannerLeft: number;
  /** Stops the rules while the renderer plays a scene. */
  hold: SceneHold;
  /** Events the playing scene has not shown yet: announced and put on the HUD when it does. */
  held: SimEvent[];
  /** What the rules made of a beam that is still being loaded: shown once it is released. */
  later: SimEvent[];
  /** The phase the rules were in after their last step. */
  phase: Phase;
  /** What the HUD was last given. */
  shown: HudView;
  /** What the aim line was last drawn for; null when there is none. */
  aimKey: string | null;
  /** Seconds left until the result screen, once the match is over. */
  resultIn: number;
  resultShown: boolean;
  /** Seconds since the last redraw behind the result screen. */
  sinceFrame: number;
}

function viewMode(state: MatchState): ViewMode {
  return state.turn === 'player' && state.phase === 'move' ? 'top' : 'barrel';
}

function hudView(state: MatchState): HudView {
  const me = state.player;
  const moving = state.turn === 'player' && state.phase === 'move';
  // The sim keeps phase 'flight' for 1 s after the last impact with no driving allowed.
  const dodging =
    state.turn === 'computer' && state.phase === 'flight' && state.projectiles.length > 0;
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  return {
    turn: state.turn,
    phase: state.phase,
    // Copies: the view stays as it was while the rules move on.
    player: { ...me },
    computer: { ...state.computer },
    playerShell: state.playerShell,
    shellChangesLeft: state.shellChangesLeft,
    computerShell: state.computerShell,
    yawDeg: ((degrees(me.yaw) % 360) + 360) % 360,
    pitchDeg: degrees(me.pitch),
    canDrive: (moving || dodging) && me.energy > 0 && !me.brokenDown,
    canAim: state.turn === 'player' && state.phase === 'aim',
    quietTurns: state.quietTurns ?? 0,
    beamCooldown: state.beamCooldown.player,
    canPass: state.turn === 'player' && state.phase === 'aim'
      && state.playerShell === 'beam' && state.beamCooldown.player > 0,
    difficulty: state.difficulty,
  };
}

/** Reports each change of screen to `onScreen`; returns the overlay's toast. */
export function startGame(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  onScreen: (screen: Screen) => void = () => {},
): (text: string) => void {
  const params = readParams(window.location.search);
  if (params.difficulty) forceDifficulty(params.difficulty);
  let renderer: SceneRenderer;
  const sound = createSound();
  let match: Match | null = null;
  let last: number | null = null;
  loadCounts(); // the first time, takes over the win records before a new result joins them

  /** The rules for the player's controls to act on; none while they wait for a scene. */
  const live = (): Sim | null => (match && !match.hold.on ? match.sim : null);

  const ui = createUi(root, {
    onStart: start,
    onEndMove: () => void live()?.endMove(),
    onAimDelta(dYaw, dPitch) {
      const sim = live();
      if (!sim) return;
      const { yaw, pitch } = sim.state.player;
      sim.setAim(yaw + dYaw, pitch + dPitch);
    },
    onFire: () => void live()?.fire(),
    onPass: () => void live()?.passTurn(),
    onChangeShell(id) {
      if (live()?.changeShell(id) === false) ui.toast(t('toast.noShellChange'));
    },
    onRestart: backToTitle,
    // No result screen, so nothing is recorded. Ignored once the match is decided,
    // so a quit cannot discard a result that is about to be shown; it only cuts a scene short.
    onQuit: () => {
      if (!match?.sim.state.winner) backToTitle();
      else if (renderer.inScene()) {
        renderer.endScene();
        reveal(match);
      }
    },
    onMute: (muted) => sound.setMuted(muted),
  });
  ui.setMuted(sound.muted());

  try {
    renderer = createRenderer(canvas);
  } catch (error) {
    console.error(error);
    const showError = () => ui.showError(t('error.webgl'));
    showError();
    onLangChange(showError);
    return ui.toast;
  }

  /** Puts the match on the HUD; a side with a result still held keeps what was last shown. */
  function updateHud(current: Match): void {
    const view = hudView(current.sim.state);
    const unseen = [...current.held, ...current.later];
    // The match goes on until its last shot has left, or its last scene has shown the kill.
    if (unseen.some((e) => e.type === 'over')) view.phase = 'flight';
    for (const e of unseen) {
      if (e.type !== 'damage' && e.type !== 'transform' && e.type !== 'shieldDown') continue;
      view[e.side] = current.shown[e.side];
      view.quietTurns = current.shown.quietTurns; // the countdown would give the hit away
    }
    current.shown = view;
    ui.updateHud(view);
  }

  /** Banner, toast and sound of these events. */
  function report(current: Match, events: SimEvent[]): void {
    current.announcer.announce(events);
    sound.play(events);
  }

  /** The visible moment of a scene has come or a loaded shot is released, or the scene has gone without reaching it. */
  function reveal(current: Match): void {
    if (current.held.length === 0) return;
    const events = current.held.splice(0);
    report(current, events);
    if (events.some((e) => e.type === 'blocked')) sound.effect('shotDown');
    updateHud(current);
  }

  renderer.onSceneCue((cue) => {
    if (!match) return;
    if (cue === 'deflected') sound.effect('deflect');
    else reveal(match);
  });

  /** Drops the current match, finished or not. */
  function backToTitle(): void {
    match = null;
    renderer.endScene();
    renderer.clearFalling();
    renderer.setAimLine(null);
    ui.showTitle(); // takes the notice away too
    onScreen('title');
  }

  function start(vehicle: VehicleId, shell: ShellId): void {
    const sim = createSim({
      playerVehicle: vehicle,
      playerShell: shell,
      seed: params.seed ?? Date.now() >>> 0,
      map: params.map,
      computerVehicle: params.enemy,
      difficulty: getDifficulty(),
    });
    const created: Match = {
      sim,
      announcer: createAnnouncer(
        (text) => ui.toast(text),
        (side) => sim.state[side].id,
        (banner) => {
          created.bannerLeft = BANNER_MS / 1000;
          ui.hitBanner(banner);
        },
      ),
      tally: createTally({ vehicle, computerVehicle: sim.state.computer.id, mode: sim.state.difficulty }),
      earned: [],
      notices: [],
      notice: null,
      bannerLeft: 0,
      hold: new SceneHold(() => renderer.inScene() || renderer.windingUp() || renderer.collapsing()),
      held: [],
      later: [],
      phase: sim.state.phase,
      shown: hudView(sim.state),
      aimKey: null,
      resultIn: RESULT_DELAY,
      resultShown: false,
      sinceFrame: 0,
    };
    match = created;
    renderer.setView(viewMode(sim.state));
    renderer.loadMatch(sim.state);
    ui.showHud();
    onScreen('match');
    window.__raf = { sim, renderer, ui };
  }

  /** Screen-space stick to world space, relative to where the camera looks. */
  function drive(): DriveInput {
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
      ? [state.turnNumber, me.yaw, me.pitch, state.playerShell].join()
      : null;
    if (key === current.aimKey) return;
    current.aimKey = key;
    renderer.setAimLine(key === null ? null : current.sim.preview());
  }

  /** Moves the rules on by `dt`, or up to the moment a shot is fired: it has to be shown before it flies. */
  function advance(current: Match, dt: number): SimEvent[] {
    const { sim } = current;
    const events: SimEvent[] = [];
    // A shot fired with the button since the last step waits to be told.
    const { turn, phase } = sim.state;
    const fired = turn === 'player' && phase !== current.phase && (phase === 'flight' || phase === 'over');
    if (fired) events.push(...sim.step(0, { x: 0, z: 0 }));
    else {
      const input = drive();
      for (let left = dt; left > 1e-9 && !events.some((e) => e.type === 'fired'); left -= FINEST) {
        events.push(...sim.step(Math.min(FINEST, left), input));
      }
    }
    current.phase = sim.state.phase;
    count(current, events);
    return events;
  }

  /** Adds these events, straight from the rules, to the counts behind the awards. */
  function count(current: Match, events: SimEvent[]): void {
    const { turnNumber, player } = current.sim.state;
    const earned = addCounts(current.tally.count(events, { turnNumber, hp: player.hp, maxHp: player.maxHp }));
    for (const item of earned) {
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
  }

  /** Shows these events. Those after a shot that has to be loaded first are kept for later. */
  function show(current: Match, events: SimEvent[]): void {
    const { state } = current.sim;
    const shot = events.findIndex((e) => e.type === 'fired');
    if (shot >= 0) {
      renderer.handle(events.slice(0, shot + 1), state);
      if (renderer.windingUp()) {
        current.later = events.splice(shot + 1);
        current.held.push(events[shot]); // heard when it is released
        return;
      }
    }
    renderer.handle(events.slice(shot + 1), state);
  }

  /** `dt` is the frame's share of the match; `real` is how long the frame really took. */
  function tick(current: Match, dt: number, real: number): void {
    const { sim } = current;
    if (current.resultShown) {
      // The match is over and covered: no rules, no HUD, only an occasional redraw.
      current.sinceFrame += dt;
      if (current.sinceFrame < RESULT_FRAME) return;
      renderer.frame(sim.state, current.sinceFrame);
      current.sinceFrame = 0;
      return;
    }
    if (current.hold.pass(real)) {
      renderer.frame(sim.state, dt);
      announceAwards(current, real);
      return;
    }
    renderer.endScene(); // only one that has reached the limit is still playing
    reveal(current); // what a scene that was cut off never showed
    const events = current.later.length > 0 ? current.later.splice(0) : advance(current, dt);
    const { state } = sim;
    renderer.setView(viewMode(state));
    show(current, events);
    const cue = renderer.sceneAwaits();
    if (cue) current.held.push(...heldUntil(cue, events));
    if (cue === 'returned') current.held.push(...events.filter((e) => e.type === 'shieldDown'));
    const visible = events.filter((e) => !current.held.includes(e));
    report(current, visible);
    // A rooster shot down without a scene is heard at once; a filmed one, when it bursts.
    const shell = state.turn === 'player' ? state.playerShell : state.computerShell;
    if (shell === 'rooster' && visible.some((e) => e.type === 'blocked')) sound.effect('shotDown');
    if (
      (state.quietTurns ?? 0) >= SUDDEN_DEATH_TURNS &&
      events.some((e) => e.type === 'over')
    ) {
      ui.toast(t('toast.suddenDeath'));
    }
    updateAimLine(current);
    renderer.frame(state, dt);
    updateHud(current);
    announceAwards(current, real);

    if (state.winner === null || current.later.length > 0) return;
    current.resultIn -= dt;
    if (current.resultIn <= 0) {
      current.resultShown = true;
      ui.showResult(state.winner, current.earned); // which lists what was not announced yet
      onScreen('result');
    }
  }

  function loop(time: number): void {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    if (ui.paused()) {
      last = null; // the pause does not count
      return;
    }
    const real = last === null ? 0 : (time - last) / 1000;
    last = time;
    if (match) tick(match, Math.min(real, MAX_DT), real);
  }

  // Time spent hidden does not count.
  document.addEventListener('visibilitychange', () => (last = null));
  window.addEventListener('resize', () => renderer.resize());
  window.addEventListener('orientationchange', () => renderer.resize());

  if (params.vehicle) start(params.vehicle, params.shell ?? 'shell');
  else ui.showTitle();
  requestAnimationFrame(loop);
  return ui.toast;
}
