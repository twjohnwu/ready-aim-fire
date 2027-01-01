// In-match overlay: HP bars, status, phase banner, buttons, stick, shell picker and keyboard.
import { SUDDEN_DEATH_TURNS, type Difficulty, type HudView, type ShellId, type Side, type UiHandlers, type VehicleId } from '../contract';
import { onLangChange, t } from '../i18n';
import { SHELLS, VEHICLES } from '../sim/data';
import { SUDDEN_DEATH_ROUND } from '../sim/shelling';
import { createAimControls, FINE_STEP, type Turn } from './aim';
import { AIM_ART, ARMS_ART, fireArt, pictureButton, shellArt } from './arms';
import { place } from './art';
import { button, displace, el, localized, onChange, ownKeys, shownOf, tap, textOf, translated } from './dom';
import { shortLine } from './facts';
import { createGauges } from './gauges';
import { dialogKeys } from './keys';
import { createMovement } from './movement';
import { createPictures, type AddPicture, type Placed } from './pictures';
import { SHELL_ORDER } from './shell-order';
import { createStick } from './stick';
import { createMatchTimers, type MatchTimers } from './timers';
import { stopVibration } from './vibration';
import { flipView, otherView, VIEW_ART } from './view';

export interface Hud {
  show(): void;
  /** Hide the HUD and drop every held control. */
  hide(): void;
  /** Keep the HUD on screen but stop taking input (result screen). */
  freeze(): void;
  /** While blocked (rotate prompt) held controls are dropped and no input is taken. */
  block(on: boolean): void;
  /** On an upright screen only one side's bars and status show at a time. */
  setUpright(on: boolean): void;
  /** waiting: a scene holds the match, and what is pressed would be lost: the buttons are off. */
  update(view: HudView, waiting?: boolean): void;
  stick(): { x: number; y: number };
  /** Moves all of it with a picture that is so many blocks to the right and down of its place; 0 and 0 put it back. It stays still while it is covered. */
  shake(x: number, y: number): void;
  /** It is blocked, or its shell picker is open. */
  covered(): boolean;
  /** Closes the shell picker, if it is open: for a screen that comes over the match, which the picker would hide. */
  closePicker(): void;
  /** What pushes vehicles on the map of this match: it is named to one that cannot drive for it. */
  pushedBy(kind: 'train' | 'tram'): void;
}

export type HudHandlers = UiHandlers & {
  /**
   * Whether a press may switch the view, as the match is at that moment: the HUD may not have been told yet of a shot
   * or the end of the move. No in another phase, in a scene and without a picture.
   */
  inOwnMove?(): boolean;
};

const DRIVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1],
  KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};

const TURN_KEYS: Record<string, [number, number]> = {
  KeyQ: [-1, 0],
  KeyE: [1, 0],
  KeyR: [0, 1],
  KeyF: [0, -1],
};

/** The countdown to the HP verdict shows for this many last turns. */
const COUNTDOWN_FROM = 10;

/** On an upright screen, how long what happened to the side that is not on turn stays up. */
export const GLANCE_MS = 2000;

/** How far the HUD goes for each block that the picture is moved: 10 px at the most, both axes together. */
const SHAKE_PX = 20;
/** To an eighth of a pixel: that is exact in binary, so nothing of it is left once it is taken off a place again. */
const toEighth = (px: number): number => Math.round(px * 8) / 8;

/** Whether something happened to a vehicle that is to be seen; its shields count only as they go down or are back. */
const struck = (a: HudView['player'], b: HudView['player']) =>
  a.id !== b.id || a.hp !== b.hp || a.burnStacks !== b.burnStacks || a.brokenDown !== b.brokenDown ||
  (a.paralysis === 'paralysed') !== (b.paralysis === 'paralysed') ||
  (a.shieldTurns ?? 0) > 0 !== (b.shieldTurns ?? 0) > 0;

export function createHud(
  parent: HTMLElement,
  handlers: HudHandlers,
  addPicture: AddPicture = createPictures(),
  timers: MatchTimers = createMatchTimers(),
  /** Anything at all is open over the HUD: then no key is for it. Left out, it goes by what it knows itself (`covered`). */
  isAnyOpen?: () => boolean,
): Hud {
  const root = el('div', 'raf-hud', '', parent);
  root.hidden = true;

  let view: HudView | null = null;
  let live = false;
  let blocked = false;
  let waiting = false;
  const held = new Set<string>();
  let pusher: 'train' | 'tram' = 'train';

  // The contract's yaw grows toward +x, which is screen LEFT when looking along the barrel,
  // so turning right on screen is a negative yaw delta.
  const turn: Turn = (right, up) => {
    if (active() && view?.canAim) handlers.onAimDelta(right ? -right : 0, up);
  };

  // Order matters: the drag surface is first so every other control sits on top of it.
  const aim = createAimControls(root, turn);

  /** The siege machines' shields: ready, or the opponent's turns until they are. */
  function shieldText(turns: number): string {
    if (turns === 0) return t('hud.shieldReady');
    return t(turns === 1 ? 'hud.shieldDownLast' : 'hud.shieldDown', { turns });
  }

  /** The shield line of one side, hidden for a vehicle without shields. */
  function shieldLine(parent: Element) {
    const node = el('span', 'raf-shield', '', parent);
    const show = shownOf(node);
    const setText = textOf(node);
    const setDown = onChange<boolean>((v) => node.classList.toggle('raf-down', v));
    return ({ shieldTurns }: HudView['player']) => {
      show(shieldTurns !== null);
      if (shieldTurns === null) return;
      setText(shieldText(shieldTurns));
      setDown(shieldTurns > 0);
    };
  }

  function fighter(side: 'player' | 'computer') {
    const box = el('div', `raf-fighter raf-${side}`, '', root);
    const title = el('div', 'raf-fighter-title', '', box);
    const setWho = textOf(el('span', '', '', title));
    const tag = el('small', '', '', title); // the computer's mode; empty for the player
    const main = el('strong', '', '', title);
    const second = el('small', '', '', box);
    const bar = el('div', 'raf-bar raf-hp', '', box);
    // Under the fill: it follows more slowly (css/hud.css), which leaves the recent damage showing white.
    const recent = el('i', 'raf-recent', '', bar);
    const fill = el('i', '', '', bar);
    const hp = el('b', '', '', bar);
    const setName = textOf(main);
    const setSecondName = textOf(second);
    const setWidth = onChange<number>((v) => {
      fill.style.width = `${v}%`;
      recent.style.width = `${v}%`;
    });
    const setHp = textOf(hp);
    return {
      box,
      tag,
      update(state: HudView['player'], pvp = false) {
        setWho(t(side === 'player' ? (pvp ? 'hud.you' : 'hud.player') : (pvp ? 'hud.opponent' : 'hud.computer')));
        const name = t(`vehicle.${state.id}.name`);
        const english = VEHICLES[state.id].nameEn;
        setName(name);
        setSecondName(name === english ? '' : english);
        // The bar follows the true value; the number is rounded up, so 0 means destroyed.
        const share = Math.max(0, Math.min(100, (state.hp / state.maxHp) * 100));
        setWidth(share);
        // The small subtraction hides floating-point dust (9000.000000000004 must show 9000).
        const left = Math.max(0, Math.ceil(state.hp - 1e-6));
        setHp(t('hud.hp', { left, max: state.maxHp, share: Math.ceil(share - 1e-6) }));
      },
    };
  }

  /** An energy bar, hidden while there is no value to show. */
  function energyBar(parent: Element) {
    const bar = el('div', 'raf-bar raf-energy', '', parent);
    const show = shownOf(bar);
    const fill = el('i', '', '', bar);
    const setWidth = onChange<number>((v) => (fill.style.width = `${v}%`));
    const setText = textOf(el('b', '', '', bar));
    return (value: number | null) => {
      show(value !== null);
      if (value === null) return;
      const energy = Math.max(0, Math.min(100, Math.floor(value)));
      setWidth(energy);
      setText(t('hud.energy', { energy }));
    };
  }

  const player = fighter('player');
  const computer = fighter('computer');
  const updateComputerEnergy = energyBar(computer.box); // first, to be right under its HP
  const computerMovement = createMovement(computer.box);
  const setMode = textOf(computer.tag);
  const setModeStyle = onChange<Difficulty | 'pvp'>((id) => (computer.tag.className = `raf-mode-tag raf-${id}`));
  const showComputerBroken = shownOf(
    translated(el('span', 'raf-broken', '', computer.box), 'hud.broken'),
  );
  const showComputerParalysed = shownOf(
    translated(el('span', 'raf-paralysed', '', computer.box), 'hud.paralysed'),
  );
  const computerPushed = el('span', 'raf-broken', '', computer.box);
  const showComputerPushed = shownOf(computerPushed);
  const updateComputerShield = shieldLine(computer.box);

  const status = el('div', 'raf-status', '', player.box);
  const updateEnergy = energyBar(status);
  // Upright, the player drives out of the way of a shot while the enemy's block is up: their energy and how
  // they move go under it.
  const ownEnergy = el('div', 'raf-own-energy', '', computer.box);
  const setOwner = textOf(el('span', '', '', ownEnergy));
  const updateOwnEnergy = energyBar(ownEnergy);
  const ownMovement = createMovement(ownEnergy);
  const showBroken = shownOf(translated(el('span', 'raf-broken', '', status), 'hud.brokenSelf'));
  const showParalysed = shownOf(translated(el('span', 'raf-paralysed', '', status), 'hud.paralysedSelf'));
  const pushed = el('span', 'raf-broken', '', status);
  const showPushed = shownOf(pushed);
  const namePusher = () => {
    for (const node of [pushed, computerPushed]) node.textContent = t(pusher === 'tram' ? 'hud.pushed.tram' : 'hud.pushed');
  };
  localized(namePusher);
  const playerMovement = createMovement(status);
  const burn = el('span', 'raf-burn', '', status);
  const setBurn = textOf(burn);
  const showBurn = shownOf(burn);
  const updateShield = shieldLine(status);

  const centre = el('div', 'raf-centre', '', root);
  const banner = el('div', 'raf-banner', '', centre);
  const setBanner = textOf(banner);
  const setUrgent = onChange<boolean>((v) => banner.classList.toggle('raf-urgent', v));
  const round = el('div', 'raf-round-count', '', centre);
  const setRound = textOf(round);
  const setSudden = onChange<boolean>((v) => round.classList.toggle('raf-sudden', v));
  const countdown = el('div', 'raf-countdown', '', centre);
  const setCountdown = textOf(countdown);
  const showCountdown = shownOf(countdown);
  // Before the other controls, so they stay on top of the gauge.
  const gauges = createGauges(root, centre, turn);

  const stick = createStick(root);
  const showStick = onChange<boolean>((v) => {
    stick.node.hidden = !v;
    if (!v) stick.release();
  });

  const actions = el('div', 'raf-actions', '', root);
  const shellButton = button('raf-shell', '', actions);
  place('arms', ARMS_ART, shellButton);
  const setLoaded = onChange<string>(place('shell', '', shellButton)); // in a corner
  const cooling = el('small', 'raf-cooling', '', shellButton);
  const shellLeft = el('small', 'raf-swaps', '', shellButton);
  const setCooling = textOf(cooling);
  const showCooling = shownOf(cooling);
  const setShellLabel = onChange<string>((v) => shellButton.setAttribute('aria-label', v));
  const setShellLeft = textOf(shellLeft);
  const setShellEnabled = onChange<boolean>((v) => (shellButton.disabled = !v));
  const { node: endMove } = pictureButton('raf-main raf-end-move', AIM_ART, 'action.aim', actions);
  const { node: fire, setArt: setFireArt } = pictureButton('raf-main raf-fire', fireArt('shell'), 'action.fire', actions);
  const pass = translated(button('raf-main raf-pass', '', actions), 'action.pass');
  const showEndMove = shownOf(endMove);
  const showFire = shownOf(fire);
  const showPass = shownOf(pass);
  // In the middle of the bottom edge: the tools have no room for it in a match of two in one page.
  const viewButton = button('raf-bare raf-view', '', root);
  localized(() => viewButton.setAttribute('aria-label', t('tool.view')));
  const setViewArt = onChange<string>(place('view', '', viewButton));
  const showViewButton = shownOf(viewButton);
  ownKeys(viewButton);
  const showAim = onChange<boolean>((v) => {
    aim.surface.hidden = !v;
    aim.pad.hidden = !v;
    gauges.show(v);
    if (!v) {
      aim.release();
      gauges.release();
    }
  });

  const picker = el('div', 'raf-picker', '', root);
  picker.hidden = true;
  const panel = el('div', 'raf-picker-panel', '', picker);
  const pickerHead = el('div', 'raf-menu-head', '', panel);
  const closeButton = translated(button('raf-back', '', pickerHead), 'picker.close');
  translated(el('h2', '', '', pickerHead), 'picker.title');
  const list = el('div', 'raf-cards', '', panel);
  const options = SHELL_ORDER.map((id) => SHELLS[id]).map((s) => {
    const node = button('raf-card', '', list);
    node.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
    const main = el('strong', 'raf-shell-name', '', node);
    const second = el('small', '', '', node);
    const desc = el('span', 'raf-short', '', node);
    const wait = el('span', 'raf-cooling', '', node); // so no swap is spent on it unawares
    let placed: Placed | null = null;
    localized(() => {
      const name = t(`shell.${s.id}.name`);
      main.textContent = name;
      placed?.rename(name);
      second.textContent = name === s.nameEn ? '' : s.nameEn;
    });
    node.addEventListener('click', () => {
      showPicker(false);
      if (live && canChangeShell()) handlers.onChangeShell(s.id);
    });
    // Not before the picker is first opened: making a picture takes the graphics a moment. Asked again each
    // time it opens, as one that was left when it closed has not been made.
    const showPicture = () => {
      if (placed) placed.ask();
      else placed = addPicture(node, 'shell', s.id, t(`shell.${s.id}.name`));
    };
    const setEnabled = onChange<boolean>((v) => (node.disabled = !v));
    return { id: s.id, node, showPicture, setEnabled, setDesc: textOf(desc), setWait: textOf(wait), showWait: shownOf(wait) };
  });
  closeButton.addEventListener('click', () => showPicker(false));
  dialogKeys(picker, () => showPicker(false), undefined, () => blocked, parent);

  const canChangeShell = () =>
    !!view &&
    view.turn === 'player' &&
    (view.phase === 'move' || view.phase === 'aim') &&
    view.shellChangesLeft > 0;
  const canFire = () => !!view && view.canAim && !view.canPass;
  const canEndMove = () => !!view && view.turn === 'player' && view.phase === 'move';

  const markCurrent = onChange<ShellId>((current) => {
    setFireArt(fireArt(current));
    setLoaded(shellArt(current));
  });
  /** The buttons that act on the match, but for those of the shells. */
  const setActing = onChange<boolean>((v) => {
    for (const node of [endMove, fire, pass, ...(Array.from(aim.pad.children) as HTMLButtonElement[])]) node.disabled = !v;
    if (v) return;
    // The release of a press on a button that is off may never come.
    for (const release of releaseTaps) release();
    aim.release();
  });

  /** Something is over it: what blocks it, or its own picker. */
  const covered = () => blocked || !picker.hidden;
  /** Driving, aiming, firing, ending the move and switching the view are off behind the picker or the rotate prompt. */
  const active = () => live && !covered();

  /** Whether there is a view to choose: only in the own move phase. */
  const canSwitchView = () => live && !waiting && view?.turn === 'player' && view.phase === 'move';

  function syncView(): void {
    const shown = canSwitchView();
    showViewButton(shown);
    // What is hidden may keep the focus, and with it Enter and Space (`ownKeys`).
    if (!shown && document.activeElement === viewButton) viewButton.blur();
    // Also out of the tab order while something is over it.
    viewButton.disabled = covered();
    if (shown) setViewArt(VIEW_ART[otherView()]); // what a press brings
  }
  syncView();

  function showPicker(open: boolean): void {
    picker.hidden = !open;
    if (open) lieStill(); // it goes over the tools, which it cannot inside a transform (css/base.css)
    syncView();
  }

  const releaseTaps = [
    tap(shellButton, () => {
      if (!active() || !canChangeShell()) return;
      releaseAll();
      showPicker(true);
      for (const o of options) o.showPicture();
    }),
    tap(viewButton, () => {
      if (!canSwitchView() || !active() || handlers.inOwnMove?.() === false) return;
      flipView(); // the game reads it with its next frame
      syncView();
    }),
    tap(endMove, () => {
      if (active() && canEndMove()) handlers.onEndMove();
    }),
    tap(fire, () => {
      if (active() && canFire()) handlers.onFire();
    }),
    tap(pass, () => {
      if (active() && view?.canPass) handlers.onPass();
    }),
  ];

  function releaseAll(): void {
    for (const release of releaseTaps) release();
    held.clear();
    stick.release();
    aim.release();
    gauges.release();
  }

  const isDeaf = isAnyOpen ?? covered;
  window.addEventListener('keydown', (e) => {
    if (!live || isDeaf() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code in DRIVE_KEYS) held.add(e.code);
    else if (e.code in TURN_KEYS) {
      const [right, up] = TURN_KEYS[e.code];
      turn(right * FINE_STEP, up * FINE_STEP);
    } else if (e.code === 'Space') {
      if (!e.repeat && canFire()) handlers.onFire();
    } else if (e.code === 'KeyP') {
      if (!e.repeat && view?.canPass) handlers.onPass();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      if (!e.repeat && canEndMove()) handlers.onEndMove();
    } else return;
    e.preventDefault(); // no page scroll, and no second activation of a focused button
  });
  window.addEventListener('keyup', (e) => {
    held.delete(e.code);
    if (live && !isDeaf() && e.code === 'Space') e.preventDefault();
  });
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', releaseAll);

  let upright = false;
  /** The side shown because something happened to it, until the timer is up. */
  let glance: Side | null = null;
  let cancelGlance = () => {};
  const shownSide = (): Side => glance ?? view?.turn ?? 'player';
  function showFighters(): void {
    player.box.hidden = upright && shownSide() !== 'player';
    computer.box.hidden = upright && shownSide() !== 'computer';
    ownEnergy.hidden = !player.box.hidden || !view?.canDrive;
  }
  function endGlance(): void {
    cancelGlance();
    glance = null;
    showFighters();
  }
  /** Brings up the side that is not on turn when something happened to it, whatever happened to the other. */
  function look(last: HudView, next: HudView): void {
    const side = next.turn === 'player' ? 'computer' : 'player';
    if (!struck(last[side], next[side])) return;
    glance = side;
    cancelGlance();
    cancelGlance = timers.after(GLANCE_MS, endGlance);
  }

  function update(next: HudView, isWaiting = false): void {
    if (view) look(view, next);
    view = next;
    waiting = isWaiting;
    showFighters();
    const me = next.player;
    player.update(me, next.pvp);
    computer.update(next.computer, next.pvp);
    setMode(next.pvp ? t('hud.pvp') : t(`difficulty.${next.difficulty}`));
    setModeStyle(next.pvp ? 'pvp' : next.difficulty);

    updateEnergy(me.energy);
    updateOwnEnergy(me.energy);
    // On hell it is part of the difficulty that the computer's is not shown; another human's never is.
    updateComputerEnergy(next.pvp || next.difficulty === 'hell' ? null : next.computer.energy);
    setOwner(t(next.pvp ? 'hud.you' : 'hud.player'));
    playerMovement.update(me);
    ownMovement.update(me);
    // The computer's is not shown on hell, like its energy.
    computerMovement.update(!next.pvp && next.difficulty === 'hell' ? null : next.computer);
    showBroken(me.brokenDown);
    showComputerBroken(next.computer.brokenDown);
    showParalysed(me.paralysis === 'paralysed');
    showComputerParalysed(next.computer.paralysis === 'paralysed');
    // In the move phase that it loses: before that it may still dodge.
    showPushed(me.pushed && next.turn === 'player' && next.phase === 'move');
    showComputerPushed(next.computer.pushed && next.turn === 'computer' && next.phase === 'move');
    updateShield(me);
    updateComputerShield(next.computer);
    showBurn(me.burnStacks > 0);
    if (me.burnStacks > 0) setBurn(t('hud.burn', { stacks: me.burnStacks }));

    const dodge = next.turn === 'computer' && next.phase === 'flight' && next.canDrive;
    const theirs = next.pvp ? 'hud.opponentTurn' : 'hud.computerTurn';
    const owner = t(next.turn === 'player' ? 'hud.yourTurn' : theirs);
    setUrgent(dodge);
    const phase = t(`phase.${next.phase}`);
    setBanner(
      dodge ? t('hud.dodge') : next.phase === 'over' ? phase : t('hud.banner', { owner, phase }),
    );
    const sudden = next.round >= SUDDEN_DEATH_ROUND;
    setRound(t(sudden ? 'hud.roundSudden' : 'hud.round', { round: next.round }));
    setSudden(sudden);
    const left = SUDDEN_DEATH_TURNS - next.quietTurns;
    const counting = next.phase !== 'over' && left > 0 && left <= COUNTDOWN_FROM;
    showCountdown(counting);
    if (counting) setCountdown(t(left === 1 ? 'hud.countdownLast' : 'hud.countdown', { turns: left }));
    if (next.canAim) gauges.update(next);

    showStick(next.canDrive);
    showAim(next.canAim);
    showEndMove(canEndMove());
    showFire(canFire());
    showPass(next.canPass);

    const swaps = t('picker.left', { count: next.shellChangesLeft });
    setShellLeft(swaps);
    const coolingFor = (id: ShellId) => (id === 'beam' ? next.beamCooldown : 0);
    const wait = coolingFor(next.playerShell);
    showCooling(wait > 0);
    const cools = t('hud.cooling', { turns: wait });
    setCooling(cools);
    // The shell is only a picture on the button, so its name is said here.
    const label = [t('picker.title'), t(`shell.${next.playerShell}.name`), swaps, ...(wait > 0 ? [cools] : [])];
    setShellLabel(label.join(', '));
    for (const o of options) {
      o.setDesc(shortLine(o.id, me.id)); // the figures of the vehicle that would throw it
      const turns = coolingFor(o.id);
      o.showWait(turns > 0);
      o.setWait(t('hud.cooling', { turns }));
      o.setEnabled(!waiting && o.id !== next.playerShell); // no change spent on the same shell
    }
    setShellEnabled(!waiting && canChangeShell());
    setActing(!waiting);
    markCurrent(next.playerShell);
    if (!picker.hidden && !canChangeShell()) picker.hidden = true;
    syncView();
  }

  // The game may be paused or over, so the last view is drawn again at once.
  onLangChange(() => {
    if (view) update(view, waiting);
  });

  function shake(x: number, y: number): void {
    if ((x === 0 && y === 0) || covered()) return displace(root, 0, 0);
    displace(root, toEighth(x * SHAKE_PX), toEighth(y * SHAKE_PX));
  }

  /** As something covers it: the phone does not vibrate any longer either. */
  function lieStill(): void {
    shake(0, 0);
    stopVibration();
  }

  function freeze(): void {
    live = false;
    releaseAll();
    showPicker(false);
  }

  return {
    show() {
      view = null; // a new match: nothing in it has changed yet
      playerMovement.forget();
      ownMovement.forget();
      computerMovement.forget();
      endGlance();
      live = true;
      root.hidden = false;
      syncView(); // no button of the seat before
    },
    hide() {
      freeze();
      root.hidden = true;
    },
    freeze,
    block(on) {
      blocked = on;
      if (on) {
        releaseAll();
        lieStill();
      }
      syncView();
    },
    setUpright(on) {
      upright = on;
      showFighters();
    },
    update,
    shake,
    covered,
    closePicker: () => showPicker(false),
    pushedBy(kind) {
      pusher = kind;
      namePusher();
    },
    stick() {
      if (!active()) return { x: 0, y: 0 };
      let x = 0;
      let y = 0;
      for (const code of held) {
        x += DRIVE_KEYS[code][0];
        y += DRIVE_KEYS[code][1];
      }
      if (!x && !y) return stick.value();
      const length = Math.hypot(x, y);
      return { x: x / length, y: y / length };
    },
  };
}
