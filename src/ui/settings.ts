// The Settings button of the tools and its panel: sound, screen and language.
import { nextLang, setLang, switchLabel, t, type MessageKey } from '../i18n';
import { draw, SHOW_MS } from './art';
import { createAudioRows, type AudioHandlers } from './audio';
import { DIRECTIONS, getDirection, setDirection, type Direction } from './direction';
import { button, el, localized, tap, translated } from './dom';
import { dialogKeys } from './keys';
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
  /** While true no hint opens over the panel, and the focus is not its own: the prompt to turn the phone is over everything. */
  covered?(): boolean;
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
  /** Closes the panel without a press. */
  close(): void;
  /** Closes the hint over the panel, if one is open: for whatever else needs the screen or the keys, before it has them. */
  closeHint(): void;
}

/** Writes the way to a switch of the phone: each name of a menu stays whole, and a line breaks at an arrow. */
function withPath(node: HTMLElement, path: MessageKey): void {
  localized(() => {
    node.textContent = '';
    const [platform, first, ...rest] = t(path).split('\n');
    [platform + first, ...rest].forEach((name, i) => {
      if (i > 0) el('span', '', ' → ', node);
      el('span', 'raf-menu-name', name, node);
    });
  });
}

/** The words of a hint: the label of its "i", its title, and its lines, each a text or the way to a switch of the phone. */
interface HintWords {
  info: MessageKey;
  title: MessageKey;
  lines: readonly ({ text: MessageKey } | { path: MessageKey })[];
}

/** Pressing `opener` opens the panel, or closes it; a match against the computer waits meanwhile, one between two devices goes on. Its tools are out while the panel is open. */
export function createSettings(
  parent: HTMLElement,
  opener: HTMLButtonElement,
  { audio, onMute, onFullscreen, onDirection, onToggle, busy, covered, guide, match }: SettingsHandlers,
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
  /** The hint that is over the panel, if one is. */
  let hint: { shut: HTMLButtonElement; close(back: boolean): void } | null = null;
  /** The lowest of all that can be over a screen: it goes before anything else comes, and takes the focus nowhere. */
  const closeHint = (): void => hint?.close(false);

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
  /** A row of choices under its name, with the one that counts marked. `words`: of the hint that an "i" right after the name opens. */
  function choiceRow<T extends string>(
    name: MessageKey, kind: string, ids: readonly T[], label: (id: T) => MessageKey, get: () => T, choose: (id: T) => void,
    words?: HintWords,
  ): (id: T) => void {
    const row = el('div', 'raf-modes', '', screen);
    row.setAttribute('role', 'group');
    localized(() => row.setAttribute('aria-label', t(name)));
    const title = el('span', words ? 'raf-modes-label' : '', '', row);
    translated(words ? el('span', '', '', title) : title, name);
    if (words) addHint(title, words);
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
  choiceRow('settings.motion', 'motion', MOTIONS, (id) => `motion.${id}`, getMotion, setMotion, {
    info: 'motion.info', title: 'motion.title',
    lines: [{ text: 'motion.phone' }, { path: 'motion.iphone' }, { path: 'motion.android' }],
  });
  if (canVibrate()) {
    choiceRow('settings.vibration', 'vibration', VIBRATIONS, (id) => `motion.${id}`, getVibration, setVibration, {
      info: 'vibration.info', title: 'vibration.title',
      lines: [{ text: 'vibration.phone' }, { path: 'vibration.android' }, { text: 'vibration.none' }, { text: 'vibration.apple' }],
    });
  }
  /** An "i" after the name of a row, as the one after "Difficulty", and its dialog over the panel. */
  function addHint(name: HTMLElement, { info: label, title, lines }: HintWords): void {
    const info = button('raf-info', '', name);
    localized(() => info.setAttribute('aria-label', t(label)));
    info.setAttribute('aria-haspopup', 'dialog');
    draw('info', info);
    info.addEventListener('keydown', (e) => {
      if (!e.repeat && ['Enter', 'NumpadEnter'].includes(e.code)) hold(e.code); // it presses as it goes down, Space as it is let go
    });
    const over = el('div', 'raf-confirm raf-over-settings', '', parent);
    over.hidden = true;
    const box = el('div', 'raf-confirm-panel raf-hint', '', over);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    localized(() => box.setAttribute('aria-label', t(title)));
    translated(el('h3', '', '', box), title);
    for (const line of lines) {
      const node = el('p', '', '', box);
      if ('path' in line) withPath(node, line.path);
      else translated(node, line.text);
    }
    const shut = translated(button('', '', el('div', 'raf-confirm-row', '', box)), 'settings.close');

    /** What the open dialog has made inert. */
    let under: HTMLElement[] = [];
    /** back: closed by the player, to whom the focus goes back on the "i". */
    function show(open: boolean, back = false): void {
      if (over.hidden !== open) return;
      if (open) closeHint(); // one at a time, also where the browser knows no `inert`
      over.hidden = !open;
      hint = open ? { shut, close: (toInfo) => show(false, toInfo) } : null;
      // All else takes no press and no focus.
      if (open) under = (Array.from(parent.children) as HTMLElement[]).filter((node) => node !== over && !node.inert);
      for (const node of under) node.inert = open;
      for (const release of releases) release();
      if (open) hearKeys();
      else if (down === null) leaveKeys();
      if (open) {
        // It may be higher than the screen, with Close out of view: it is read from its title on.
        shut.focus({ preventScroll: true });
        box.scrollTop = 0;
      } else if (back) info.focus();
      else shut.blur();
    }
    releases.push(
      tap(info, () => {
        if (!covered?.()) show(true);
      }),
      tap(shut, () => show(false, true)),
    );
    // A press beside the button takes the focus nowhere.
    over.addEventListener('mousedown', (e) => {
      if (e.target !== shut) e.preventDefault();
    });
    over.addEventListener('click', (e) => {
      if (e.target === over) shut.focus();
    });
    over.addEventListener('keyup', (e) => e.stopPropagation()); // as in the panel
  }

  // While a hint is open the keys are its own: heard on their way down, before anything else hears them. A key that
  // was pressed for it stays its own until it is let go, also once the hint is closed: held down it does one thing.
  let down: string | null = null;
  function hearKeys(): void {
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
  }
  function leaveKeys(): void {
    down = null;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
  }
  function hold(code: string): void {
    down = code;
    hearKeys();
  }
  function onKeyDown(e: KeyboardEvent): void {
    if (!hint && !e.repeat) return leaveKeys(); // another press, which is not for a hint
    e.stopImmediatePropagation();
    if (e.repeat) return void (/^(Arrow|Page)/.test(e.code) || e.preventDefault()); // those scroll the hint
    down = e.code;
    if (e.code === 'Escape') hint?.close(true);
    else if (e.code === 'Tab') {
      e.preventDefault(); // the focus stays on Close, the one button there, wherever it was
      hint?.shut.focus();
    }
  }
  function onKeyUp(e: KeyboardEvent): void {
    if (e.code !== down) return;
    down = null;
    if (!hint) leaveKeys();
  }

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
    if (!open) closeHint(); // it does not outlive the panel
    root.hidden = !open;
    refresh();
    opener.classList.toggle('raf-open', open);
    for (const release of releases) release();
    onToggle(open);
    // Closed by a pointer nothing keeps the focus, as no click may follow to take it off the gear (`ownKeys`).
    if (open) sound.first.focus();
    else if (byKey) opener.focus();
    else if (!covered?.()) (document.activeElement as HTMLElement | null)?.blur(); // the prompt to turn the phone keeps its own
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
  dialogKeys(root, () => set(false, true));

  return { setMuted: sound.setMuted, chooseDirection, open: () => set(true), close: () => set(false), refresh, setMatch, closeHint };
}
