// HTML overlay and touch controls. Exports createUi (see CreateUi in ../contract).
import type { CreateUi, Ui } from '../contract';
import { createConfirm } from './confirm';
import { button, el, tap } from './dom';
import { createHud } from './hud';
import { createMenus } from './menus';
import './ui.css';

const TOAST_MS = 1200;
const ROTATE_QUERY = '(orientation: portrait) and (max-width: 699px)';

export const createUi: CreateUi = (root, handlers): Ui => {
  const wrap = el('div', 'raf', '', root);
  const hud = createHud(wrap, handlers);
  const menus = createMenus(
    wrap,
    (vehicle, shell) => handlers.onStart(vehicle, shell),
    () => handlers.onRestart(),
  );
  const toasts = el('div', 'raf-toasts', '', wrap);
  toasts.setAttribute('aria-live', 'polite');

  const rotate = el('div', 'raf-rotate', '', wrap);
  el('div', 'raf-rotate-icon', '', rotate);
  el('p', '', '請將手機轉為橫向', rotate);
  const portrait = window.matchMedia(ROTATE_QUERY);
  let confirming = false;
  const syncBlock = () => hud.block(portrait.matches || confirming);
  const syncRotate = () => {
    rotate.hidden = !portrait.matches;
    syncBlock();
  };
  portrait.addEventListener('change', syncRotate);
  syncRotate();

  const tools = el('div', 'raf-tools', '', wrap);
  const soundButton = button('raf-tool', '', tools);
  let muted = false;
  function setMuted(value: boolean): void {
    muted = value;
    soundButton.textContent = value ? '音效關' : '音效開';
  }
  setMuted(muted);
  tap(soundButton, () => {
    setMuted(!muted);
    handlers.onMute(muted);
  });

  if (document.fullscreenEnabled) {
    const full = button('raf-tool', '全螢幕', tools);
    tap(full, () => {
      const change = document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen();
      change.catch(() => toast('無法切換全螢幕'));
    });
  }

  // New match: only while a match is running, and only after a yes.
  const quitButton = button('raf-tool', '新對戰', tools);
  quitButton.hidden = true;
  const quitDialog = createConfirm(
    wrap,
    '確定要放棄這場對戰嗎？',
    () => handlers.onQuit(),
    (open) => {
      confirming = open;
      syncBlock();
    },
  );
  tap(quitButton, () => quitDialog.open());

  function setInMatch(on: boolean): void {
    quitButton.hidden = !on;
    if (!on) quitDialog.close();
  }

  // No zoom or long-press menu from the overlay (iOS Safari ignores user-scalable=no).
  wrap.addEventListener('dblclick', (e) => e.preventDefault());
  wrap.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  let resultShown = false;

  function toast(textZh: string): void {
    const node = el('div', 'raf-toast', textZh, toasts);
    window.setTimeout(() => node.remove(), TOAST_MS);
  }

  return {
    showTitle() {
      resultShown = false;
      setInMatch(false);
      toasts.textContent = ''; // messages of an abandoned match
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
    showResult(winner) {
      if (resultShown) return; // one result, one count in the record
      resultShown = true;
      setInMatch(false);
      hud.freeze();
      menus.showResult(winner);
    },
    stick: () => hud.stick(),
    paused: () => !rotate.hidden || confirming, // no shot may land behind the dialog
    showError(textZh) {
      el('p', '', textZh, el('div', 'raf-error', '', wrap)).setAttribute('role', 'alert');
    },
    setMuted,
  };
};
