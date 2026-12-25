// Wires the rules (src/sim), the scene (src/render) and the overlay (src/ui) into a playable loop.
import {
  SUDDEN_DEATH_TURNS,
  type DriveInput, type HudView, type MatchState, type Renderer,
  type ShellId, type Sim, type Ui, type VehicleId, type ViewMode,
} from '../contract';
import { onLangChange, t } from '../i18n';
import { createRenderer, type SceneRenderer } from '../render';
import { createSim } from '../sim';
import { createUi } from '../ui';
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
const RESULT_DELAY = 2.5; // s, so the final explosion shows
const RESULT_FRAME = 0.1; // s between redraws behind the result screen

interface Match {
  sim: Sim;
  announcer: Announcer;
  /** Stops the rules while the renderer plays a scene. */
  hold: SceneHold;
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
    player: me,
    computer: state.computer,
    playerShell: state.playerShell,
    shellChangesLeft: state.shellChangesLeft,
    computerShell: state.computerShell,
    yawDeg: ((degrees(me.yaw) % 360) + 360) % 360,
    pitchDeg: degrees(me.pitch),
    canDrive: (moving || dodging) && me.energy > 0 && !me.brokenDown,
    canAim: state.turn === 'player' && state.phase === 'aim',
    quietTurns: state.quietTurns ?? 0,
  };
}

export function startGame(canvas: HTMLCanvasElement, root: HTMLElement): void {
  const params = readParams(window.location.search);
  let renderer: SceneRenderer;
  const sound = createSound();
  let match: Match | null = null;
  let last: number | null = null;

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
    onChangeShell(id) {
      if (live()?.changeShell(id) === false) ui.toast(t('toast.noShellChange'));
    },
    onRestart: backToTitle,
    // No result screen, so nothing is recorded. Ignored once the match is decided,
    // so a quit cannot discard a result that is about to be shown.
    onQuit: () => {
      if (!match?.sim.state.winner) backToTitle();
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
    return;
  }

  /** Drops the current match, finished or not. */
  function backToTitle(): void {
    match = null;
    renderer.endScene();
    renderer.setAimLine(null);
    ui.showTitle();
  }

  function start(vehicle: VehicleId, shell: ShellId): void {
    const sim = createSim({
      playerVehicle: vehicle,
      playerShell: shell,
      seed: params.seed ?? Date.now() >>> 0,
      map: params.map,
      computerVehicle: params.enemy,
    });
    match = {
      sim,
      announcer: createAnnouncer(
        (text) => ui.toast(text),
        (side) => sim.state[side].id,
        (banner) => ui.hitBanner(banner),
      ),
      hold: new SceneHold(() => renderer.inScene()),
      aimKey: null,
      resultIn: RESULT_DELAY,
      resultShown: false,
      sinceFrame: 0,
    };
    renderer.setView(viewMode(sim.state));
    renderer.loadMatch(sim.state);
    ui.showHud();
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
      return;
    }
    renderer.endScene(); // only one that has reached the limit is still playing
    const events = sim.step(dt, drive());
    const { state } = sim;
    current.announcer.announce(events);
    if (
      (state.quietTurns ?? 0) >= SUDDEN_DEATH_TURNS &&
      events.some((e) => e.type === 'over')
    ) {
      ui.toast(t('toast.suddenDeath'));
    }
    sound.play(events);
    renderer.setView(viewMode(state));
    renderer.handle(events, state);
    updateAimLine(current);
    renderer.frame(state, dt);
    ui.updateHud(hudView(state));

    if (state.winner === null) return;
    current.resultIn -= dt;
    if (current.resultIn <= 0) {
      current.resultShown = true;
      ui.showResult(state.winner);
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
}
