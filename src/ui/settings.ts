// The Settings button of the tools and its panel: sound, screen and language.
import { nextLang, setLang, switchLabel, t } from '../i18n';
import { createShow, draw } from './art';
import { createAudioRows, type AudioHandlers } from './audio';
import { DIRECTIONS, getDirection, setDirection, type Direction } from './direction';
import { button, el, localized, tap, translated } from './dom';

export interface SettingsHandlers {
  audio: AudioHandlers;
  onMute(muted: boolean): void;
  /** Null where the page can do nothing about full screen: then there is no button for it. */
  onFullscreen: (() => void) | null;
  /** Another screen direction was chosen, and is stored. */
  onDirection(): void;
  onToggle(open: boolean): void;
  /** While true a press of the Settings button does nothing: the screen under it is about to go. */
  busy?(): boolean;
}

/** What is set from outside the panel, which then shows it. */
export interface Settings {
  setMuted(muted: boolean): void;
  chooseDirection(id: Direction): void;
}

/** Pressing `opener` opens the panel, over a match that goes on. */
export function createSettings(
  parent: HTMLElement,
  opener: HTMLButtonElement,
  { audio, onMute, onFullscreen, onDirection, onToggle, busy }: SettingsHandlers,
): Settings {
  opener.classList.toggle('raf-bare', true);
  draw('gear', opener);
  localized(() => opener.setAttribute('aria-label', t('tool.settings')));
  opener.setAttribute('aria-haspopup', 'dialog');
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel raf-settings-panel', '', root);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  localized(() => panel.setAttribute('aria-label', t('tool.settings')));
  const groups = el('div', 'raf-settings-groups', '', panel); // scrolls, with Close always in view under it
  const releases: (() => void)[] = [];

  const sound = createAudioRows(el('section', '', '', groups), audio, onMute);
  releases.push(sound.release);

  const screen = el('section', '', '', groups);
  translated(el('h3', '', '', screen), 'settings.screen');
  if (onFullscreen) {
    const full = translated(button('raf-full', '', screen), 'tool.fullscreen');
    // Out of the way first: what follows is a hint, a message or a new size of everything.
    releases.push(tap(full, () => {
      set(false);
      onFullscreen();
    }));
  }
  const row = el('div', 'raf-modes', '', screen);
  row.setAttribute('role', 'group');
  localized(() => row.setAttribute('aria-label', t('settings.direction')));
  translated(el('span', '', '', row), 'settings.direction');
  const choices = DIRECTIONS.map((id) => {
    const node = translated(button('', '', row), `direction.${id}`);
    releases.push(tap(node, () => chooseDirection(id)));
    return { id, node };
  });
  function chooseDirection(id: Direction): void {
    if (id === getDirection()) return;
    setDirection(id);
    mark();
    onDirection();
  }
  function mark(): void {
    for (const { id, node } of choices) {
      const chosen = id === getDirection();
      node.className = `raf-btn raf-mode raf-direction${chosen ? ' raf-chosen' : ''}`;
      node.setAttribute('aria-pressed', String(chosen));
    }
  }
  mark();

  const language = el('section', '', '', groups);
  translated(el('h3', '', '', language), 'settings.language');
  releases.push(tap(button('raf-lang', switchLabel(), language), () => setLang(nextLang())));

  const close = translated(button('', '', el('div', 'raf-confirm-row', '', panel)), 'settings.close');
  releases.push(tap(close, () => set(false)));

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    for (const release of releases) release();
    onToggle(open);
    (open ? sound.first : opener).focus();
  }

  const show = createShow(opener);
  releases.push(tap(opener, () => {
    if (busy?.()) return;
    show.play(); // beside the panel, which does not wait for it
    set(true);
  }));
  // During a match the keys belong to the game, unless this button was reached with the keyboard.
  for (const type of ['keydown', 'keyup'] as const) {
    opener.addEventListener(type, (e) => {
      if ((e.code === 'Space' || e.code === 'Enter') && opener.matches(':focus-visible')) e.stopPropagation();
    });
  }

  // Beside the panel, pressed and released: not where a drag of a slider ends.
  let beside = false;
  root.addEventListener('pointerdown', (e) => (beside = e.target === root));
  root.addEventListener('click', (e) => {
    if (beside && e.target === root) set(false);
  });
  root.addEventListener('keyup', (e) => e.stopPropagation()); // the game takes the space bar's from a button
  root.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab') return;
    // The focus goes round inside the panel.
    const [from, to] = e.shiftKey ? [sound.first, close] : [close, sound.first];
    if (e.target !== from) return;
    e.preventDefault();
    to.focus();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') set(false);
  });

  return { setMuted: sound.setMuted, chooseDirection };
}
