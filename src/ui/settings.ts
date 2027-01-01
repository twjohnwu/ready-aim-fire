// The Settings button of the tools and its panel: sound, screen and language.
import { nextLang, setLang, switchLabel, t, type MessageKey } from '../i18n';
import { draw, SHOW_MS } from './art';
import { createAudioRows, type AudioHandlers } from './audio';
import { DIRECTIONS, getDirection, setDirection, type Direction } from './direction';
import { button, el, localized, tap, translated } from './dom';
import { createBookIcon } from './menu-icons';
import { getMotion, MOTIONS, setMotion } from './motion';
import { canVibrate, getVibration, setVibration, VIBRATIONS } from './vibration';

export interface SettingsHandlers {
  audio: AudioHandlers;
  onMute(muted: boolean): void;
  /** Null where the page can do nothing about full screen: then there is no button for it. */
  onFullscreen: (() => void) | null;
  /** Another screen direction was chosen, and is stored. */
  onDirection(): void;
  onToggle(open: boolean): void;
  /** While true the Settings button does not open the panel: the screen under it is about to go. */
  busy?(): boolean;
  /** The guidebook of the menus, offered while `available`: a match has its own button, below. */
  guide?: { available(): boolean; open(): void };
  /** What the panel offers in a match only. `canRead`: the guidebook can be opened over it. */
  match?: { canRead(): boolean; read(): void; quit(): void };
}

/** The match on screen that can still be given up: against the computer, or between two devices; null for none. */
export type Playing = 'solo' | 'pvp' | null;

/** What is set from outside the panel, which then shows it. */
export interface Settings {
  setMuted(muted: boolean): void;
  chooseDirection(id: Direction): void;
  /** Opens the panel without a press, whatever is under it. */
  open(): void;
  /** The screen under the panel has changed: what the panel offers only over some screens follows. */
  refresh(): void;
  setMatch(playing: Playing): void;
}

/** Pressing `opener` opens the panel, or closes it; a match against the computer waits meanwhile, one between two devices goes on. Its tools are out while the panel is open. */
export function createSettings(
  parent: HTMLElement,
  opener: HTMLButtonElement,
  { audio, onMute, onFullscreen, onDirection, onToggle, busy, guide, match }: SettingsHandlers,
): Settings {
  opener.classList.toggle('raf-bare', true);
  draw('gear', opener);
  localized(() => opener.setAttribute('aria-label', t('tool.settings')));
  opener.setAttribute('aria-haspopup', 'dialog');
  opener.style.setProperty('--show', `${SHOW_MS}ms`); // for the transitions in css/art.css
  const root = el('div', 'raf-confirm raf-settings-dialog', '', parent);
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
    releases.push(tap(full, (byKey) => {
      set(false, byKey);
      onFullscreen();
    }));
  }
  /** A row of choices under its name, with the one that counts marked. */
  function choiceRow<T extends string>(
    name: MessageKey, kind: string, ids: readonly T[], label: (id: T) => MessageKey, get: () => T, choose: (id: T) => void,
  ): (id: T) => void {
    const row = el('div', 'raf-modes', '', screen);
    row.setAttribute('role', 'group');
    localized(() => row.setAttribute('aria-label', t(name)));
    translated(el('span', '', '', row), name);
    const choices = ids.map((id) => {
      const node = translated(button('', '', row), label(id));
      releases.push(tap(node, () => pick(id)));
      return { id, node };
    });
    function mark(): void {
      for (const { id, node } of choices) {
        const chosen = id === get();
        node.className = `raf-btn raf-mode raf-${kind}${chosen ? ' raf-chosen' : ''}`;
        node.setAttribute('aria-pressed', String(chosen));
      }
    }
    function pick(id: T): void {
      if (id === get()) return;
      choose(id);
      mark();
    }
    mark();
    return pick;
  }
  const chooseDirection = choiceRow<Direction>(
    'settings.direction', 'direction', DIRECTIONS, (id) => `direction.${id}`, getDirection,
    (id) => {
      setDirection(id);
      onDirection();
    },
  );
  choiceRow('settings.motion', 'motion', MOTIONS, (id) => `motion.${id}`, getMotion, setMotion);
  if (canVibrate()) choiceRow('settings.vibration', 'vibration', VIBRATIONS, (id) => `motion.${id}`, getVibration, setVibration);

  const language = el('section', '', '', groups);
  translated(el('h3', '', '', language), 'settings.language');
  releases.push(tap(button('raf-lang', switchLabel(), language), () => setLang(nextLang())));

  const foot = el('div', 'raf-confirm-row', '', panel);
  const toGuide = guide ? translated(button('raf-settings-guide', '', foot), 'menu.guide') : null;
  /** A button of the foot that leaves the panel for something else. */
  function leaveFor(node: HTMLButtonElement, action: () => void): HTMLButtonElement {
    releases.push(tap(node, (byKey) => {
      set(false, byKey);
      action();
    }));
    return node;
  }
  if (toGuide) leaveFor(toGuide, () => guide!.open());
  let playing: Playing = null;
  let two = false; // the last match was between two devices: what the hidden button still says
  let toBook: HTMLButtonElement | null = null;
  let toQuit: HTMLButtonElement | null = null;
  let labelQuit = () => {};
  if (match) {
    const node = leaveFor(button('raf-settings-book', '', foot), match.read);
    localized(() => node.setAttribute('aria-label', t('menu.guide')));
    createBookIcon().show(node); // closed: it opens on the guidebook, on the button that closes that
    const quit = leaveFor(button('raf-settings-quit', '', foot), match.quit);
    labelQuit = () => (quit.textContent = t(two ? 'pvp.disconnect' : 'tool.quit'));
    localized(labelQuit);
    toBook = node;
    toQuit = quit;
  }
  const close = translated(button('', '', foot), 'settings.close');
  releases.push(tap(close, (byKey) => set(false, byKey)));

  function refresh(): void {
    if (toGuide) toGuide.hidden = !guide!.available();
    if (toBook) toBook.hidden = playing === null || !match!.canRead();
    if (toQuit) toQuit.hidden = playing === null;
  }
  refresh();

  function setMatch(next: Playing): void {
    if (next === playing) return; // told with every frame of a match
    playing = next;
    if (next) two = next === 'pvp';
    labelQuit();
    refresh();
  }

  /** byKey: closed from the keyboard, which gets the focus back on the gear. */
  function set(open: boolean, byKey = false): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    refresh();
    opener.classList.toggle('raf-open', open);
    for (const release of releases) release();
    onToggle(open);
    // Closed by a pointer nothing keeps the focus, as no click may follow to take it off the gear (`ownKeys`).
    if (open) sound.first.focus();
    else if (byKey) opener.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }

  releases.push(tap(opener, (byKey) => {
    const open = root.hidden !== false;
    if (open && busy?.()) return;
    set(open, byKey);
  }));
  // Beside the panel, pressed and released: not where a drag of a slider ends. Forgotten with every opening and
  // closing, so that a click without a press of its own here does not close it.
  let beside = false;
  releases.push(() => (beside = false));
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
    if (e.code === 'Escape') set(false, true);
  });

  return { setMuted: sound.setMuted, chooseDirection, open: () => set(true), refresh, setMatch };
}
