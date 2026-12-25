// HTML overlay and touch controls. Exports createUi (see CreateUi in ../contract).
import type { CreateUi, Ui } from '../contract';
import type { Earned } from '../awards/store';
import type { Side } from '../contract';
import { getLang, nextLang, onLangChange, setLang, switchLabel, t } from '../i18n';
import { earnedLine } from './awards';
import { createBannerSlot, type HitBanner } from './banner';
import { createConfirm } from './confirm';
import { button, el, localized, tap, translated } from './dom';
import { fullscreenMode, readDevice, toggleFullscreen } from './fullscreen';
import { createHud } from './hud';
import { createHomeHint, createInstaller, isIOS, isIOSSafari } from './install';
import { createMenus } from './menus';
import './ui.css';
import { lockZoom } from './zoom';

const TOAST_MS = 1200;
const ROTATE_QUERY = '(orientation: portrait) and (max-width: 699px)';

/** What the overlay offers on top of the contract's Ui. */
export interface OverlayUi extends Ui {
  hitBanner(banner: HitBanner): void;
  /** The notice of an earned award; null takes it away. The game decides when and how long. */
  awardNotice(item: Earned | null): void;
  /** earned: the awards of the match, listed on the result screen. */
  showResult(winner: Side, earned?: readonly Earned[]): void;
}

export const createUi = (...[root, handlers]: Parameters<CreateUi>): OverlayUi => {
  localized(() => (document.documentElement.lang = getLang()));
  const wrap = el('div', 'raf', '', root);
  const hud = createHud(wrap, handlers);
  const device = readDevice();
  const installer = createInstaller(
    { iOS: isIOS(device.userAgent, device.touchPoints), standalone: device.standalone },
    () => homeHint.open(),
    () => menus.redraw(),
  );
  const menus = createMenus(
    wrap,
    (vehicle, shell) => handlers.onStart(vehicle, shell),
    () => handlers.onRestart(),
    installer,
  );
  const banners = createBannerSlot(wrap);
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
  el('div', 'raf-rotate-icon', '', rotate);
  translated(el('p', '', '', rotate), 'screen.rotate');
  const portrait = window.matchMedia(ROTATE_QUERY);
  let confirming = false;
  let hinting = false;
  const syncBlock = () => hud.block(portrait.matches || confirming || hinting);
  const syncRotate = () => {
    rotate.hidden = !portrait.matches;
    syncBlock();
  };
  portrait.addEventListener('change', syncRotate);
  syncRotate();

  const tools = el('div', 'raf-tools', '', wrap);
  const soundButton = button('raf-tool', '', tools);
  let muted = false;
  const labelSound = () => (soundButton.textContent = t(muted ? 'tool.soundOff' : 'tool.soundOn'));
  function setMuted(value: boolean): void {
    muted = value;
    labelSound();
  }
  localized(labelSound);
  tap(soundButton, () => {
    setMuted(!muted);
    handlers.onMute(muted);
  });

  const homeHint = createHomeHint(wrap, isIOSSafari(device.userAgent), (open) => {
    hinting = open;
    syncBlock();
  });

  const fullMode = fullscreenMode(device);
  if (fullMode !== 'none') {
    const full = translated(button('raf-tool', '', tools), 'tool.fullscreen');
    if (fullMode === 'toggle') {
      tap(full, () => void toggleFullscreen().catch(() => toast(t('toast.noFullscreen'))));
    } else {
      tap(full, () => homeHint.open());
    }
  }

  // New match: only while a match is running, and only after a yes.
  const quitButton = translated(button('raf-tool', '', tools), 'tool.quit');
  quitButton.hidden = true;
  const quitDialog = createConfirm(
    wrap,
    'confirm.quit',
    () => handlers.onQuit(),
    (open) => {
      confirming = open;
      syncBlock();
    },
  );
  tap(quitButton, () => quitDialog.open());

  // Language: on every screen, like the sound button.
  const langButton = button('raf-tool', switchLabel(), tools);
  tap(langButton, () => setLang(nextLang()));

  function setInMatch(on: boolean): void {
    quitButton.hidden = !on;
    if (!on) quitDialog.close();
  }

  lockZoom(document);

  let resultShown = false;

  let errorNode: HTMLElement | null = null;

  function toast(text: string): void {
    const node = el('div', 'raf-toast', text, toasts);
    // Longer sentences stay up longer, so they can be read.
    window.setTimeout(() => node.remove(), Math.min(4000, Math.max(TOAST_MS, text.length * 120)));
  }

  return {
    showTitle() {
      resultShown = false;
      setInMatch(false);
      toasts.textContent = ''; // messages of an abandoned match
      banners.clear();
      awardNotice(null);
      hud.hide();
      menus.showTitle();
    },
    showHud() {
      resultShown = false;
      menus.close();
      hud.show();
      setInMatch(true);
    },
    updateHud(view) {
      hud.update(view);
      // A decided match can no longer be abandoned: its result still has to be recorded.
      if (view.phase === 'over') setInMatch(false);
    },
    toast,
    hitBanner: banners.show,
    awardNotice,
    showResult(winner, earned) {
      if (resultShown) return; // one result, one count in the record
      resultShown = true;
      setInMatch(false);
      hud.freeze();
      banners.clear();
      awardNotice(null);
      menus.showResult(winner, earned);
    },
    stick: () => hud.stick(),
    paused: () => !rotate.hidden || confirming || hinting, // no shot may land behind a dialog
    showError(text) {
      if (!errorNode) {
        errorNode = el('p', '', '', el('div', 'raf-error', '', wrap));
        errorNode.setAttribute('role', 'alert');
      }
      errorNode.textContent = text;
    },
    setMuted,
  };
};
