// HTML overlay and touch controls. Exports createUi (see CreateUi in ../contract).
import type { HudView, Ui, UiHandlers } from '../contract';
import type { Earned } from '../awards/store';
import type { MapId, Side } from '../contract';
import type { UpdateOffer } from '../pwa/update';
import { getLang, onLangChange, t, type MessageKey } from '../i18n';
import type { Role } from '../net/link';
import { tracksOf } from '../render/tracks';
import type { AudioHandlers } from './audio';
import { earnedLine } from './awards';
import { createBannerSlot, type HitBanner } from './banner';
import { createConfirm, type Question } from './confirm';
import { getDirection } from './direction';
import { button, el, localized, ownKeys, shownOf, tap, textOf, translated } from './dom';
import { fullscreenMode, keepScreenTurned, readDevice, toggleFullscreen, turnScreen } from './fullscreen';
import { createHud, type HudHandlers } from './hud';
import { createHomeHint, createInstaller, isIOS, isIOSSafari } from './install';
import { guardPresses, take, topLayer } from './keys';
import { createMenus, type Loadout, type PairingHandlers, type Start, type VersusMenus } from './menus';
import { followMotion, motionReduced, onMotionChange } from './motion';
import { createPictures, type Picture } from './pictures';
import { createSettings } from './settings';
import { createMatchTimers } from './timers';
import './ui.css';
import { lockZoom } from './zoom';

const TOAST_MS = 1200;
const MAP_NAME_MS = 2500;
/** A phone held upright. */
const UPRIGHT_QUERY = '(orientation: portrait) and (max-width: 699px)';

/**
 * What a toast is about: the page, which outlives any match; the match on screen, such as its map; or what
 * has just happened in it.
 */
export type ToastKind = 'page' | 'match' | 'event';

/** What the overlay offers on top of the contract's Ui. */
export interface OverlayUi extends Ui {
  /** notice: what the title says about how the last session between two devices ended. */
  showTitle(notice?: readonly MessageKey[]): void;
  /** pvp: a match between two humans, which can only be left by disconnecting. */
  showHud(pvp?: boolean): void;
  /** waiting: a scene holds the match, so its buttons are off. */
  updateHud(view: HudView, waiting?: boolean): void;
  /** The two-player screen, after a session whose link was lost. */
  showTwoPlayers(notice: readonly MessageKey[]): void;
  /** The connection screen, for a page that was opened through an invitation. */
  showPairing(role: Role, invitation?: string): void;
  /** The screens of a session between two devices. */
  versus: VersusMenus;
  /** What keeps the match waiting for the other device; null for nothing. */
  peerNotice(key: MessageKey | null): void;
  /** Adds a button to that notice which loads the page again, or takes it away. */
  offerReload(on: boolean): void;
  /** Offers a button that hands this screen the other side, or takes it away; for trying the mode in one page. */
  offerSwitch(onSwitch: (() => void) | null): void;
  hitBanner(banner: HitBanner): void;
  /** With every frame of a match: how far the shake has moved the picture, in blocks to the right and down; 0 and 0 as the match waits or is over. The HUD goes with it, unless motion is reduced. */
  shake?(x: number, y: number): void;
  /** Settings, the guidebook, a dialog or the shell picker is over the HUD: it does not shake, and the phone is not to vibrate; what still ran ended as it was covered. */
  covered?(): boolean;
  /** ms: how long it stays, its fade included, for one that needs more than the others. */
  toast(text: string, kind?: ToastKind, ms?: number): void;
  /**
   * Takes down the messages of these kinds, and with those of events the hit banner; what stays keeps its
   * time. Those of the page are not taken down this way.
   */
  clearMessages(...kinds: Exclude<ToastKind, 'page'>[]): void;
  /** Names the map for a moment, at the start of a match. */
  showMap(map: MapId): void;
  /** The notice of an earned award; null takes it away. The game decides when and how long. */
  awardNotice(item: Earned | null): void;
  /** earned: the awards of the match, listed on the result screen. loadout: what its next battle starts with. */
  showResult(winner: Side, earned?: readonly Earned[], loadout?: Loadout): void;
  /** The moving bar over the menus while a new version is on its way. */
  updating(on: boolean): void;
  /** The result screen's offer to update now; null takes it away. */
  offerUpdate(offer: UpdateOffer | null): void;
  /** While on, no button starts or joins a match. */
  lock(on: boolean): void;
  /** Asks whether the match that was left goes on. The answer comes once: no, too, when a match or the two-player screens open, or on lock(). */
  askResume(answer: (resume: boolean) => void): void;
  /** The screen on which a vehicle or a shell is chosen is open. */
  picking(): boolean;
  /** Any dialog is open, Settings too. */
  asking(): boolean;
}

/**
 * Without `pairing` the title does not offer the two-player mode. onResultMenu: a menu was opened from a
 * result screen, or left for it again.
 */
export type OverlayHandlers = Omit<UiHandlers, 'onStart'> & {
  onStart: Start;
  audio: AudioHandlers; pairing?: PairingHandlers; picture?: Picture; onResultMenu?(open: boolean): void;
  inOwnMove?: HudHandlers['inOwnMove'];
};

export const createUi = (root: HTMLElement, handlers: OverlayHandlers): OverlayUi => {
  localized(() => (document.documentElement.lang = getLang()));
  followMotion();
  const wrap = el('div', 'raf', '', root);
  guardPresses(wrap);
  const addPicture = createPictures(handlers.picture); // one for both, so that each picture is made once
  const timers = createMatchTimers();
  const hud = createHud(wrap, handlers, addPicture, timers, () => isAnyOpen());
  let isCalm = motionReduced();
  onMotionChange(() => (isCalm = motionReduced()));
  const device = readDevice();
  const installer = createInstaller(
    { iOS: isIOS(device.userAgent, device.touchPoints), standalone: device.standalone },
    () => homeHint.open(),
    () => menus.redraw(),
  );
  const menus = createMenus(
    wrap,
    (...chosen) => handlers.onStart(...chosen),
    () => handlers.onRestart(),
    installer,
    handlers.pairing,
    addPicture,
    handlers.onResultMenu,
  );
  const banners = createBannerSlot(wrap, timers);
  const toasts = el('div', 'raf-toasts', '', wrap);
  toasts.setAttribute('aria-live', 'polite');
  const noticeSlot = el('div', 'raf-award-slot', '', wrap);
  noticeSlot.setAttribute('aria-live', 'polite');
  let notice: Earned | null = null;
  function awardNotice(item: Earned | null): void {
    notice = item;
    noticeSlot.textContent = '';
    if (!item) return;
    const box = el('div', 'raf-award-notice', '', noticeSlot);
    el('em', '', t('awards.notice'), box);
    earnedLine(item, box);
  }
  onLangChange(() => awardNotice(notice));

  const rotate = el('div', 'raf-rotate', '', wrap);
  rotate.hidden = true;
  el('div', 'raf-rotate-icon', '', rotate);
  translated(el('p', '', '', rotate), 'screen.rotate');
  const playUpright = translated(button('raf-play-upright', '', rotate), 'screen.playUpright');
  tap(playUpright, () => settings.chooseDirection('follow'));
  playUpright.addEventListener('keyup', (e) => e.stopPropagation()); // the game takes the space bar's from a button
  /** What had the focus as the prompt came. */
  let beneath: HTMLElement | null = null;
  /** What the prompt has made inert. */
  let under: HTMLElement[] = [];
  /** Under the prompt nothing takes a press or the focus: Tab has its button alone to go to. */
  function syncInert(): void {
    for (const node of under) node.inert = false;
    under = rotate.hidden ? [] : (Array.from(wrap.children) as HTMLElement[]).filter((node) => node !== rotate && !node.inert);
    for (const node of under) node.inert = true;
  }
  const portrait = window.matchMedia?.(UPRIGHT_QUERY);
  const mustTurn = () => !!portrait?.matches && getDirection() === 'landscape';
  let confirming = false;
  let hinting = false;
  let resumeDialog: Question | null = null; // made further down, over the others
  let adjusting = false;
  /** A match against the computer is on screen, its result not yet. */
  let solo = false;
  // Settings and the guidebook over a match turn its controls off. A match against the computer waits for them
  // too; one between two devices goes on. No shot may land behind any other dialog. The query itself is asked
  // too: on a page that was turned while hidden, the prompt appears a moment after the page.
  const reading = () => adjusting || menus.coversMatch();
  const paused = () => !rotate.hidden || mustTurn() || confirming || hinting || (solo && reading());
  const pausedLabel = translated(el('span', 'raf-paused-label'), 'hud.paused');
  /** What the match shows stands still with it, and says so. */
  function syncPause(): void {
    const still = solo && paused();
    pausedLabel.hidden = !still;
    wrap.classList.toggle('raf-paused', still);
    timers.hold(still);
  }
  let closeHint = () => {}; // of Settings, made further down: it goes before whatever else needs the screen or the keys
  const syncBlock = () => {
    if (mustTurn() || confirming || hinting) closeHint();
    hud.block(mustTurn() || confirming || hinting || reading());
    syncPause();
  };
  const syncRotate = () => {
    const isNew = rotate.hidden === mustTurn(); // the prompt comes, or goes
    if (isNew && rotate.hidden) beneath = document.activeElement as HTMLElement | null;
    rotate.hidden = !mustTurn();
    menus.setTurned(mustTurn()); // no code is read on a screen that the prompt hides
    const upright = !!portrait?.matches && !mustTurn();
    wrap.classList.toggle('raf-upright', upright);
    hud.setUpright(upright);
    hud.block(true); // the controls move under the fingers that hold them
    syncBlock();
    // Only now: a hint that was open has let go of the prompt, and the controls of the HUD can take the focus again.
    syncInert();
    if (isNew) {
      if (rotate.hidden) playUpright.blur();
      (rotate.hidden ? beneath : playUpright)?.focus(); // what is no longer shown does not take it
    }
    resumeDialog?.syncCover();
  };
  portrait?.addEventListener?.('change', syncRotate);
  syncRotate();
  keepScreenTurned();

  const fullMode = fullscreenMode(device);
  const onFullscreen = {
    toggle: () => void toggleFullscreen().catch(() => toast(t('toast.noFullscreen'), TOAST_MS, 'page')),
    hint: () => homeHint.open(),
    none: null,
  }[fullMode];
  // On every screen: in the match at the top centre, elsewhere in the top right corner.
  const tools = el('div', 'raf-tools', '', wrap);
  ownKeys(tools);
  /** The title has a guidebook button of its own; the two-player screens, which share its class, have none. */
  const onTitle = () => wrap.querySelector('.raf-title')?.className.split(' ').includes('raf-versus') === false;
  const settings = createSettings(wrap, button('raf-tool raf-settings', '', tools), {
    audio: handlers.audio,
    onMute: handlers.onMute,
    onFullscreen,
    onDirection() {
      syncRotate();
      void turnScreen();
    },
    onToggle(open) {
      adjusting = open;
      syncBlock();
    },
    busy: () => menus.busy() || onResume !== null, // nor over the question whether a match goes on
    covered: () => !rotate.hidden || mustTurn(),
    guide: { available: () => menus.hasGuide() && !onTitle(), open: menus.openGuide },
    match: {
      canRead: menus.canReadInMatch,
      read: menus.openMatchGuide,
      quit: () => (pvp ? leaveDialog : quitDialog).open(), // only after a yes
    },
  });
  closeHint = settings.closeHint;
  tools.appendChild(pausedLabel);
  // A match may begin or end under the open panel, and the guidebook come over it or go.
  menus.onScreen((isOther) => {
    if (isOther) {
      closeHint(); // it would leave the new screen inert
      hud.closePicker(); // it would lie over the guidebook
    }
    settings.refresh();
    syncBlock();
  });

  const homeHint = createHomeHint(wrap, isIOSSafari(device.userAgent), (open) => {
    hinting = open;
    syncBlock();
  });

  // A match that was left for another app does not go on unseen: it waits behind Settings until that is closed.
  // Where it waits already, it is left as it is.
  function leavePage(): void {
    if (solo && !confirming && !hinting && !menus.coversMatch()) settings.open();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leavePage();
  });
  window.addEventListener('pagehide', leavePage);

  // New match, in the panel of Settings: only while a match is running, and only after a yes.
  let pvp = false;
  const askToQuit = (question: MessageKey) => createConfirm(wrap, question, () => handlers.onQuit(), (open) => {
    confirming = open;
    syncBlock();
  });
  const quitDialog = askToQuit('confirm.quit');
  const leaveDialog = askToQuit('confirm.leave');

  let onResume: ((resume: boolean) => void) | null = null;
  function answerResume(resume: boolean): void {
    const answer = onResume;
    onResume = null;
    answer?.(resume);
  }
  resumeDialog = createConfirm(wrap, 'resume.question', () => answerResume(true), (open) => {
    confirming = open;
    syncBlock();
  }, {
    yes: 'resume.yes', no: 'resume.no', name: 'raf-resume', onNo: () => answerResume(false),
    isCovered: () => !rotate.hidden || mustTurn(),
  });

  /** Anything at all is open over the match or the menus: then no key is for what is under it. */
  const isAnyOpen = () => topLayer(wrap) !== null || menus.isReading() || hud.covered();
  let onSwitch: (() => void) | null = null;
  const switchButton = translated(button('raf-tool', '', tools), 'pvp.switchSide');
  switchButton.hidden = true;
  tap(switchButton, () => onSwitch?.());
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab' || !onSwitch || isAnyOpen()) return;
    e.preventDefault(); // also as it repeats: the focus stays where it is
    if (take(e)) onSwitch();
  });

  function setSolo(on: boolean): void {
    solo = on;
    syncPause();
  }

  function setInMatch(on: boolean): void {
    settings.setMatch(on ? (pvp ? 'pvp' : 'solo') : null);
    if (on) return;
    quitDialog.close();
    leaveDialog.close();
  }

  const peerLine = el('div', 'raf-peer', '', wrap);
  peerLine.setAttribute('role', 'status');
  const showPeerLine = shownOf(peerLine);
  const setPeerLine = textOf(el('span', '', '', peerLine));
  /** The picture is lost, and this device has said so; until it is back. */
  let blind = false;
  function peerNotice(key: MessageKey | null): void {
    if (key === 'error.graphicsLost' && !blind) { // told with every frame
      blind = true;
      closeHint();
    }
    showPeerLine(key !== null);
    if (key) setPeerLine(t(key));
  }
  peerNotice(null);
  const reloadButton = button('raf-reload', '', peerLine);
  function offerReload(on: boolean): void {
    reloadButton.hidden = !on;
    reloadButton.textContent = on ? t('pair.reload') : '';
  }
  offerReload(false);
  onLangChange(() => offerReload(!reloadButton.hidden));
  let isUpdateOffered = false;
  tap(reloadButton, () => window.location.reload());

  lockZoom(document);

  let resultShown = false;

  let errorNode: HTMLElement | null = null;

  syncInert(); // of a page that is opened upright: most of it has been made since the prompt came

  function toast(text: string, least = TOAST_MS, kind: ToastKind = 'event', ms?: number): void {
    const node = el('div', `raf-toast raf-toast-${kind}`, text, toasts);
    if (ms !== undefined) node.style.animationDuration = `${ms}ms`; // the stylesheet's fade is over sooner
    // Longer sentences stay up longer, so they can be read.
    const time = ms ?? Math.min(4000, Math.max(least, text.length * 120));
    if (kind === 'page') window.setTimeout(() => node.remove(), time);
    else timers.after(time, () => node.remove());
  }

  function clearMatch(): void {
    resultShown = false;
    setSolo(false);
    setInMatch(false);
    peerNotice(null);
    toasts.textContent = ''; // messages of an abandoned match
    banners.clear();
    awardNotice(null);
    hud.hide();
  }

  return {
    showTitle(notice) {
      clearMatch();
      menus.showTitle(notice);
    },
    showTwoPlayers(notice) {
      resumeDialog?.close();
      clearMatch();
      menus.showVersus(notice);
    },
    showPairing(role, invitation) {
      resumeDialog?.close();
      menus.showPairing(role, invitation);
    },
    showHud(two = false) {
      resumeDialog?.close();
      resultShown = false;
      pvp = two;
      menus.close();
      hud.show();
      setSolo(!two);
      setInMatch(true);
    },
    updateHud(view, waiting) {
      hud.update(view, waiting);
      // A decided match can no longer be abandoned: its result still has to be recorded. Between two
      // devices it is decided once both have come to its end.
      setInMatch(view.phase !== 'over' || view.unconfirmed === true);
    },
    versus: {
      ...menus,
      showVersusResult(result, on) {
        setInMatch(false);
        hud.freeze();
        banners.clear();
        peerNotice(null);
        menus.showVersusResult(result, on);
      },
    },
    peerNotice,
    offerReload(on) {
      blind = on;
      if (on) closeHint();
      offerReload(on);
    },
    offerSwitch(handler) {
      onSwitch = handler;
      switchButton.hidden = handler === null;
    },
    toast: (text, kind, ms) => toast(text, TOAST_MS, kind, ms),
    clearMessages(...kinds) {
      for (const node of Array.from(toasts.children)) {
        if (kinds.some((kind) => node.className === `raf-toast raf-toast-${kind}`)) node.remove();
      }
      if (kinds.includes('event')) banners.clear();
    },
    showMap(map) {
      hud.pushedBy(tracksOf(map).some(({ kind }) => kind === 'tram') ? 'tram' : 'train');
      toast(t(`map.${map}.name`), MAP_NAME_MS, 'match');
    },
    hitBanner: banners.show,
    shake: (x, y) => (isCalm ? hud.shake(0, 0) : hud.shake(x, y)),
    covered: hud.covered,
    awardNotice,
    showResult(winner, earned, loadout) {
      if (resultShown) return; // one result, one count in the record
      resultShown = true;
      setSolo(false);
      setInMatch(false);
      hud.freeze();
      banners.clear();
      awardNotice(null);
      toasts.textContent = ''; // a message still up would cover the buttons of the result
      menus.showResult(winner, earned, loadout);
    },
    updating: menus.setUpdating,
    offerUpdate(offer) {
      if (offer && (offer.failed || !isUpdateOffered)) closeHint(); // not with each second that is counted down
      isUpdateOffered = offer !== null;
      menus.offerUpdate(offer);
    },
    lock(on) {
      if (on) {
        closeHint();
        resumeDialog?.close();
      }
      menus.lock(on);
    },
    askResume(answer) {
      settings.close(); // the question and the panel do not both hear the keys
      onResume = answer;
      resumeDialog?.open();
    },
    picking: menus.picking,
    asking: () => [...wrap.querySelectorAll<HTMLElement>('.raf-confirm')].some((dialog) => !dialog.hidden),
    stick: () => hud.stick(),
    paused,
    showError(text) {
      closeHint();
      if (!errorNode) {
        errorNode = el('p', '', '', el('div', 'raf-error', '', wrap));
        errorNode.setAttribute('role', 'alert');
      }
      errorNode.textContent = text;
    },
    setMuted: settings.setMuted,
  };
};
