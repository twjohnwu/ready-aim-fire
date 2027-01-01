// Full-screen menus: title, awards, vehicle select, shell select and result, and those of the two-player mode.
import { resetAwards, setMedalWaits, type Earned } from '../awards/store';
import type { Difficulty, MapId, ShellId, Side, VehicleId } from '../contract';
import { onLangChange, t, type MessageKey } from '../i18n';
import type { Chosen } from '../net/draw';
import type { Link, Role } from '../net/link';
import type { EndReason, Peer } from '../net/session';
import type { UpdateOffer } from '../pwa/update';
import { SHELLS, VEHICLES } from '../sim/data';
import { MAP_IDS } from '../sim/terrain';
import { createPress, draw, type Press } from './art';
import { earnedLine, renderAwards } from './awards';
import { createConfirm } from './confirm';
import { DIFFICULTIES, getDifficulty, setDifficulty } from './difficulty';
import { button, el, shownOf, textOf, translated } from './dom';
import type { Installer } from './install';
import { take, topLayer } from './keys';
import { woodenLine } from './facts';
import { renderGuide, type GuideTab } from './guide';
import { createLevels } from './levels';
import { createMapPictures } from './mappic';
import { createBookIcon, createCupIcon } from './menu-icons';
import { createPairing, type Pairing } from './pairing';
import { createPictures, type AddPicture } from './pictures';
import { addResult, loadRecord, type MatchRecord } from './record';
import { SHELL_ORDER } from './shell-order';

/** The lists inside a screen that scroll by themselves, and are made anew with it. */
const INNER_SCROLLERS = ['.raf-result-list', '.raf-pair-side'];

/** Within these milliseconds and CSS pixels of a press on the button of the guidebook or the awards, a second one is that of a double tap. */
const DOUBLE_MS = 500;
const DOUBLE_PX = 24;

/** The order of the map choice: open country and works, then the cities. Not that of the registry, which the draws go by. */
const MAP_ORDER: readonly MapId[] = [
  'battlefield', 'beach', 'farm', 'forest', 'railway', 'highway', 'warehouse', 'airport',
  'tokyo', 'london', 'taipei', 'hongkong', 'paris', 'downtown', 'dubai', 'shanghai',
];
/** Every map there is; one that the order does not name comes last. */
export const SHOWN_MAPS: readonly MapId[] = [...MAP_ORDER, ...MAP_IDS.filter((id) => !MAP_ORDER.includes(id))];

/** The map that the URL names: it goes before every choice of one, so the choice shows it and can not be made. */
let forcedMap: MapId | undefined;

export function forceMap(map: MapId | undefined): void {
  forcedMap = map;
}

/** What the title screen reports about two players looking for each other. */
export interface PairingHandlers {
  /** The two-player screens were opened from the title, or left for it. */
  onPairing(open: boolean): void;
  /** A host or join screen was opened, or left before there was a link; onLink() ends it otherwise. */
  onSearch?(on: boolean): void;
  onLink(link: Link, role: Role): void;
}

/** What the player's end of a match between two devices adds to those screens. */
export type Table =
  | { role: 'host'; map: MapId | null; choose(map: MapId | null): void; allRandom(): void }
  /** allRandom: accepts such a match, which the host proposes. */
  | { role: 'guest'; allRandom(): void };

/** What the player may do on the vehicle and shell screens. */
export interface PickHandlers {
  onPick(vehicle: Chosen<VehicleId>, shell: Chosen<ShellId>): void;
  onBack(): void;
  /** Only between two devices: as it is when a screen is drawn. */
  table?(): Table;
}

/** Starts a match against the computer. `map` is left out for a random one. */
export type Start = (vehicle: Chosen<VehicleId>, shell: Chosen<ShellId>, map?: MapId) => void;

/** What a match against the computer was begun with; what was left to chance is drawn again for the next. */
export interface Loadout {
  vehicle: Chosen<VehicleId>;
  shell: Chosen<ShellId>;
  map?: MapId;
}

export interface VersusResult {
  won: boolean;
  record: MatchRecord;
  earned: readonly Earned[];
}

export interface VersusResultHandlers {
  onRematch(): void;
  /** Pick anew for the next match. */
  onChange(): void;
  /** Disconnect; back to the title once the other side has gone. */
  onLeave(): void;
}

/** The screens of a session between two devices. */
export interface VersusMenus {
  showConnecting(onLeave: () => void): void;
  showPicks(on: PickHandlers): void;
  /** Picked; the other player has not. onChange: takes that back, to pick anew. */
  showWait(onLeave: () => void, table?: Table, onChange?: () => void): void;
  showVersusResult(result: VersusResult, on: VersusResultHandlers): void;
  /** What the screens of the session say about the other player; `ended` once it has gone. */
  setPeer(peer: Peer, ended?: EndReason | null): void;
}

export interface Menus extends VersusMenus {
  /** A menu is open, other than the guidebook: there openGuide() opens it from. */
  hasGuide(): boolean;
  /** Opens the guidebook over the open menu, which its own book, or Escape, brings back. */
  openGuide(): void;
  /** No menu is open: openMatchGuide() may draw the guidebook over the match. */
  canReadInMatch(): boolean;
  /** The screen on which a vehicle or a shell is chosen is open. */
  picking(): boolean;
  /** Opens the guidebook over the running match, which its own book, or Escape, goes back to. */
  openMatchGuide(): void;
  /** The guidebook is up over a match. */
  coversMatch(): boolean;
  /** The guidebook or the awards are open, over whatever. */
  isReading(): boolean;
  /** Whether the prompt to turn the phone is shown. */
  setTurned(on: boolean): void;
  /** No press that leads on counts: a drawn button is about to take the screen away, or lock() is on. */
  busy(): boolean;
  /** notice: shown above the buttons until the title is left. */
  showTitle(notice?: readonly MessageKey[]): void;
  /** The two-player screen. notice: how the last session ended. */
  showVersus(notice?: readonly MessageKey[]): void;
  /** invitation: the code of the link the page was opened with. */
  showPairing(role: Role, invitation?: string): void;
  /** earned: the awards of the match that ended. loadout: what the next battle starts with at once. */
  showResult(winner: Side, earned?: readonly Earned[], loadout?: Loadout): void;
  close(): void;
  /** The moving bar over every menu while a new version is on its way. */
  setUpdating(on: boolean): void;
  /** What the result screens offer while a new version waits; null takes it away. */
  offerUpdate(offer: UpdateOffer | null): void;
  /** While on, the page is about to be loaded anew: no match is started or joined. */
  lock(on: boolean): void;
  /** Draws the open screen again, keeping the scroll positions. */
  redraw(): void;
  /** `listener` is called each time a menu has been drawn or closed. isOther: not the one that was there, drawn again. */
  onScreen(listener: (isOther: boolean) => void): void;
}

export function createMenus(
  parent: HTMLElement,
  onStart: Start,
  onRestart: () => void,
  installer: Installer,
  pairing?: PairingHandlers,
  addPicture: AddPicture = createPictures(),
  onResultMenu: (open: boolean) => void = () => {},
): Menus {
  const screen = el('div', 'raf-screen', '', parent);
  screen.hidden = true;

  // Right after the screen, which the stylesheet counts on to make room for it.
  const bar = el('div', 'raf-updating', '', parent);
  bar.setAttribute('role', 'status');
  el('i', '', '', el('div', 'raf-updating-track', '', bar));
  translated(el('span', '', '', bar), 'update.busy');
  let updating = false;
  /** Shown with a menu only, or with the guidebook over a match. */
  const syncBar = () => (bar.hidden = !updating || screen.hidden);
  syncBar();

  let offered: UpdateOffer | null = null;
  // Over the menus other than the result, which has the box in its column: there once a reload has not come.
  const dock = el('div', 'raf-update raf-update-dock', '', parent);
  dock.hidden = true;
  let fillDock = () => {};
  /** Puts the offer into the result screen that is open; does nothing on another one. */
  let fillOffer = () => {};
  /** Puts what is new of the other player into the open screen; one that has no way of its own is drawn again. */
  let fillPeer = redraw;

  /**
   * Returns what fills the box. It is built once for each kind of offer and then only filled: a button made
   * anew each second would lose its press.
   */
  function offerBox(box: HTMLElement): () => void {
    let built: boolean | null = null; // whether for a reload that has not come
    let left: HTMLElement | null = null;
    return () => {
      box.hidden = offered === null;
      if (!offered) return;
      const failed = offered.failed === true;
      if (built !== failed) {
        built = failed;
        box.textContent = '';
        el('p', 'raf-notice', t(failed ? 'update.failed' : 'update.ready'), box).setAttribute('role', 'status');
        left = failed ? null : el('p', 'raf-update-left', '', box);
        const name = failed ? 'raf-update-retry' : 'raf-update-now';
        // Not through onClick(): it works while everything else is locked.
        button(`raf-primary ${name}`, t(failed ? 'update.retry' : 'update.now'), box)
          .addEventListener('click', () => offered?.update());
      }
      if (!left) return;
      const { seconds } = offered;
      left.hidden = seconds === null;
      left.textContent = seconds === null ? '' : t('update.countdown', { seconds });
    };
  }

  function updateBox(root: HTMLElement): void {
    fillOffer = offerBox(el('div', 'raf-update', '', root));
    fillOffer();
  }

  /** Shown with a menu only, or with the guidebook over a match. */
  function syncDock(): void {
    dock.hidden = !offered?.failed || screen.hidden || screen.className.split(' ').includes('raf-result');
    if (!dock.hidden) fillDock();
  }

  /** Empties the box, which is built anew in the language of the moment. */
  function resetDock(): void {
    dock.textContent = '';
    fillDock = offerBox(dock);
    syncDock();
  }

  /** While the update is counting down, it wins over whatever else a button of the result would do. */
  function unlessUpdating(action: () => void): () => void {
    return () => {
      if (offered && offered.seconds !== null) offered.update();
      else action();
    };
  }

  /** The open screen is the result of a match against the computer. */
  let soloResult = false;

  const isOpen = (name: string) => screen.className.split(' ').includes(name);
  const hasGuide = () => current !== null && !isOpen('raf-guide');

  /** The guidebook is up over a match, with no menu under it. */
  let overMatch = false;

  /** Draws the guidebook on the screen; `leave` is what its book, or Escape, does once that has begun to close. */
  function readGuide(leave: () => void): void {
    let tab: GuideTab = 'vehicles';
    book.set('opening');
    const render = () => {
      const root = open('raf-guide');
      iconHeader(root, 'guide.title', 'raf-to-guide', 'menu.closeGuide', book, () => {
        book.set('closing'); // on the title, where that leads there
        leave();
      });
      renderGuide(root, tab, (next) => {
        tab = next;
        render();
        screen.scrollTop = 0;
        screen.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
      }, addPicture);
    };
    current = render;
    render();
    screen.scrollTop = 0;
    focusOn('raf-to-guide');
  }

  /**
   * Drawn in place of the open screen without leaving it, so that a connection being made and the session of two
   * players go on; a screen that they bring up takes the guidebook's place. The focus goes back to the `opener`.
   */
  function openGuide(opener: 'raf-settings' | 'raf-to-guide' = 'raf-settings'): void {
    if (!hasGuide() || busy()) return;
    unlessUpdating(() => {
      const back = current!;
      const restoreScroll = keepScroll();
      const fromResult = soloResult;
      resetDialog.close();
      levelsDialog.close();
      search?.suspend('guide');
      readGuide(() => {
        current = back;
        search?.resume('guide'); // before the screen is drawn, which then has the camera's picture
        back();
        restoreScroll();
        if (fromResult) onResultMenu(false);
        focusOn(opener);
      });
      if (fromResult) onResultMenu(true); // a menu, as the vehicle screen is: an update need not wait there
    })();
  }

  const canReadInMatch = () => current === null;

  /** As openGuide(), with no screen to go back to: the match, which waits if it is against the computer. A screen that it brings up does too. */
  function openMatchGuide(): void {
    if (!canReadInMatch() || busy()) return;
    overMatch = true; // before it is drawn, which tells the watcher
    readGuide(() => {
      close();
      focusOn('raf-settings');
    });
  }

  /** The pictures of the guide and awards buttons, which go on on the screens that they open, where a press closes those. */
  const book = createBookIcon();
  const cup = createCupIcon();
  const mapPicture = createMapPictures();
  function restIcons(): void {
    book.set('closed');
    cup.set('rest');
  }

  /** Draws the open screen again; a language change calls it. */
  let current: (() => void) | null = null;
  function redraw(): void {
    const restoreScroll = keepScroll();
    current?.();
    restoreScroll();
  }
  /** Notes how far the open screen and its lists are scrolled; what it returns puts that on what is drawn then. */
  function keepScroll(): () => void {
    const scrollers = () => [screen, ...INNER_SCROLLERS.map((selector) => screen.querySelector<HTMLElement>(selector))];
    const tops = scrollers().map((node) => node?.scrollTop ?? 0);
    return () => scrollers().forEach((node, i) => {
      if (node) node.scrollTop = tops[i];
    });
  }
  onLangChange(redraw);
  const resetDialog = createConfirm(parent, 'confirm.resetAwards', () => {
    resetAwards();
    redraw();
  }, () => {}); // only on a menu, where nothing has to stand still

  /** Told of every screen that is drawn or closed. */
  let watcher: (isOther: boolean) => void = () => {};
  /** What drew the screen that is open. */
  let drawn: (() => void) | null = null;

  let levelsButton: HTMLElement | null = null;
  const levelsDialog = createLevels(parent, () => levelsButton);

  /** The presses of the drawn buttons on the open screen. */
  const presses: Press[] = [];
  let locked = false;
  const busy = () => locked || presses.some((press) => press.running());
  /** Ends the shows of those buttons: their screen goes. */
  function dropShows(): void {
    for (const press of presses.splice(0)) press.drop();
  }

  /** A press that does not count while a drawn button is about to leave the screen. */
  function onClick(node: HTMLElement, action: () => void): void {
    node.addEventListener('click', () => {
      if (!busy()) action();
    });
  }

  /** Puts on the show of a drawn button, then acts. */
  function onPress(node: HTMLButtonElement, action: () => void): void {
    const press = createPress(node, action);
    presses.push(press);
    onClick(node, press.press);
  }

  /** The open connection screen, as long as it has no link. */
  let search: Pairing | null = null;
  /** The prompt to turn the phone lies over everything, also over a connection screen that opens meanwhile. */
  let turned = false;
  function setTurned(on: boolean): void {
    turned = on;
    if (on) search?.suspend('rotate');
    else search?.resume('rotate');
  }
  function stopPairing(): void {
    const left = search;
    search = null;
    if (!left) return;
    left.stop();
    pairing?.onSearch?.(false);
  }

  /** Closes the guidebook or the awards; null while neither is open. */
  let dismiss: (() => void) | null = null;
  // First of all on the page, so that a dialog over the screen is still open here, and is all that this press closes.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && dismiss && !turned && !topLayer(parent) && take(e)) dismiss();
  }, true);

  function open(className: string): HTMLElement {
    dismiss = null;
    dropShows();
    fillOffer = () => {};
    fillPeer = redraw;
    soloResult = false;
    screen.className = `raf-screen ${className}`;
    screen.textContent = '';
    screen.hidden = false;
    syncBar();
    resetDock();
    const isOther = current !== drawn;
    drawn = current;
    watcher(isOther);
    return screen;
  }

  function show(render: () => void): void {
    overMatch = false;
    resetDialog.close();
    levelsDialog.close();
    stopPairing();
    restIcons();
    current = render;
    render();
    screen.scrollTop = 0;
  }

  function close(): void {
    overMatch = false;
    dismiss = null;
    dropShows();
    resetDialog.close();
    levelsDialog.close();
    stopPairing();
    restIcons();
    current = null;
    fillOffer = () => {};
    fillPeer = redraw;
    screen.hidden = true;
    screen.textContent = '';
    syncBar();
    syncDock();
    drawn = null;
    watcher(true);
  }

  const recordLine = (id: Difficulty, r: MatchRecord) =>
    t('menu.record', { mode: t(`difficulty.${id}`), wins: r.wins, losses: r.losses });

  /** The English name as a second line, unless the name shown is already it. */
  const secondName = (name: string, english: string) => (name === english ? '' : english);

  function header(root: HTMLElement, title: MessageKey, back: () => void): HTMLButtonElement {
    const bar = el('div', 'raf-menu-head', '', root);
    const node = button('raf-back raf-tool raf-corner', t('menu.back'), bar); // top left corner
    node.addEventListener('click', back);
    el('h2', '', t(title), bar);
    return node;
  }

  /** A click of a finger or a mouse: where and when. */
  interface Tap { x: number; y: number; time: number }
  const tapOf = (e: MouseEvent): Tap => ({ x: e.clientX, y: e.clientY, time: e.timeStamp });
  /** Whether this click can be the second one of a double tap that began with that one. */
  const isAgain = (e: MouseEvent, first: Tap | null) => (
    first !== null && e.timeStamp - first.time < DOUBLE_MS && Math.hypot(e.clientX - first.x, e.clientY - first.y) <= DOUBLE_PX
  );
  /** The last press that opened one of those two screens, and the one that closed it, until the next press. */
  let opened: Tap | null = null;
  let closed: Tap | null = null;
  // Before every other listener: where the screen is closed, the second click of that double tap is not for what has come to lie there.
  window.addEventListener('click', (e) => {
    if (!e.detail) return; // from the keyboard, or no press at all
    if (isAgain(e, closed)) e.stopImmediatePropagation();
    closed = null;
  }, true);
  // The press is heard as the finger lifts, before its click: one that may be ignored is marked, and its sound waits for the click.
  window.addEventListener('pointerup', (e) => {
    if (isAgain(e, closed)) e.preventDefault();
  }, true);

  /** The button of the title that opens a screen, and on that screen closes it: told by what a press does. */
  function iconButton(root: HTMLElement, name: string, label: MessageKey, icon: typeof book | typeof cup, isOpened: boolean): HTMLButtonElement {
    const node = button(`${name} raf-bare raf-tool raf-corner${isOpened ? ' raf-open' : ''}`, '', root); // top left corner
    node.setAttribute('aria-label', t(label));
    node.setAttribute('aria-expanded', String(isOpened));
    icon.show(node);
    // One that has the focus from the press that drew it: Enter held down would open and close it by turns.
    node.addEventListener('keydown', (e) => {
      if (e.repeat && e.key === 'Enter') e.preventDefault(); // also that of the keypad
    });
    node.addEventListener('pointerup', (e) => {
      if (isOpened && isAgain(e, opened)) e.preventDefault(); // as above
    });
    // The second click of a double tap comes to the button that the first one drew in the same place. This is before what a press does.
    node.addEventListener('click', (e) => {
      if (!e.detail) return;
      const again = isOpened && isAgain(e, opened);
      opened = tapOf(e);
      if (again) e.stopImmediatePropagation();
    });
    return node;
  }

  /** As header(), with that button in place of Back, on a strip that stays over what scrolls. */
  function iconHeader(root: HTMLElement, title: MessageKey, name: string, label: MessageKey, icon: typeof book | typeof cup, back: () => void): void {
    const bar = el('div', 'raf-menu-head raf-menu-strip', '', root);
    iconButton(bar, name, label, icon, true).addEventListener('click', (e) => {
      back();
      if (e.detail) closed = tapOf(e); // only once the screen is closed
    });
    el('h2', '', t(title), bar);
    dismiss = back;
  }

  /** The focus goes to this button: one of the open screen, or the gear beside it. */
  const focusOn = (name: string) => parent.querySelector<HTMLElement>(`.${name}`)?.focus();

  /** The map chosen against the computer, kept for this visit; null for a random one. Only easy goes by it. */
  let soloMap: MapId | null = null;
  const begin: Start = (vehicle, shell, map) => (map ? onStart(vehicle, shell, map) : onStart(vehicle, shell));
  const startSolo = (vehicle: Chosen<VehicleId>, shell: Chosen<ShellId>) => (
    begin(vehicle, shell, (getDifficulty() === 'easy' && soloMap) || undefined)
  );
  const single: PickHandlers = { onPick: startSolo, onBack: () => showTitle() };
  const showTitle = (notice: readonly MessageKey[] = []) => show(() => renderTitle(notice));
  const showVehicles = (on: PickHandlers) => show(() => renderVehicles(on));
  const showShells = (vehicle: Chosen<VehicleId>, on: PickHandlers) => show(() => renderShells(vehicle, on));
  function showAwards(): void {
    setMedalWaits(false);
    show(renderAwardsScreen);
    cup.set('sweep');
    focusOn('raf-to-awards');
  }

  function noticeLine(notice: readonly MessageKey[], root: HTMLElement): void {
    if (notice.length > 0) el('p', 'raf-notice', notice.map((key) => t(key)).join(' '), root).setAttribute('role', 'alert');
  }

  function renderTitle(notice: readonly MessageKey[]): void {
    const root = open('raf-title');
    el('h1', '', t('title.sub'), root);
    noticeLine(notice, root);
    el('p', 'raf-version', versionLine(), root);
    const start = button('raf-start raf-bare raf-primary', '', root);
    draw('start', start);
    el('span', 'raf-art-text', t('menu.start'), start);
    onPress(start, () => showVehicles(single));
    renderModes(root);
    const records = el('div', 'raf-record', '', root);
    // Only the chosen mode's record: three in a row were too long for a phone.
    el('p', '', recordLine(getDifficulty(), loadRecord(getDifficulty())), records);
    if (pairing) {
      const versus = button('raf-duel raf-to-versus', '', root);
      draw('duel', versus);
      el('span', 'raf-art-text', t('pvp.menu'), versus);
      onPress(versus, () => showVersus());
      const { wins, losses } = loadRecord('pvp');
      if (wins + losses > 0) el('p', 'raf-record', t('pvp.record', { wins, losses }), root);
    }
    onClick(iconButton(root, 'raf-to-awards', 'menu.awards', cup, false), showAwards);
    onClick(iconButton(root, 'raf-to-guide', 'menu.guide', book, false), () => openGuide('raf-to-guide')); // beside the awards
    if (installer.mode() !== 'none') {
      onClick(button('raf-install', t('menu.install'), root), installer.install);
    }
    const links = el('div', 'raf-links', '', root);
    for (const [key, href] of [
      ['menu.source', sourceUrl(__REPOSITORY_URL__, __BUILD_COMMIT__)],
      ['menu.licence', './LICENSE.txt'],
      ['menu.notices', './THIRD-PARTY-NOTICES.txt'],
    ] as const) {
      outLink(key, href, links).addEventListener('click', (e) => {
        if (busy()) e.preventDefault();
      });
    }
  }

  /** One button for each mode, the chosen one highlighted. */
  function renderModes(root: HTMLElement): void {
    const row = el('div', 'raf-modes', '', root);
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', t('menu.difficulty'));
    const label = el('span', 'raf-modes-label', '', row);
    el('span', '', t('menu.difficulty'), label);
    levelsButton = button('raf-info', '', label);
    levelsButton.setAttribute('aria-label', t('levels.title'));
    levelsButton.setAttribute('aria-haspopup', 'dialog');
    draw('info', levelsButton);
    onClick(levelsButton, levelsDialog.open);
    for (const id of DIFFICULTIES) {
      const chosen = id === getDifficulty();
      const node = button(`raf-mode raf-${id}${chosen ? ' raf-chosen' : ''}`, '', row);
      draw(id, node);
      el('span', '', t(`difficulty.${id}`), node);
      node.setAttribute('aria-pressed', String(chosen));
      onClick(node, () => {
        setDifficulty(id);
        redraw();
      });
    }
  }

  function renderAwardsScreen(): void {
    const root = open('raf-awards');
    iconHeader(root, 'awards.title', 'raf-to-awards', 'menu.closeAwards', cup, () => {
      showTitle();
      focusOn('raf-to-awards');
    });
    renderAwards(root);
    button('raf-reset', t('awards.reset'), root).addEventListener('click', resetDialog.open);
  }

  const mapName = (map: MapId | null) => (map ? t(`map.${map}.name`) : t('random.name'));

  /** A random map by itself, then a grid of every map there is, each with a small picture of it. */
  function renderMaps(root: HTMLElement, chosen: MapId | null, choose: (map: MapId | null) => void): void {
    const box = el('div', 'raf-map-choice', '', root);
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', t('menu.map'));
    el('span', 'raf-map-label', t('menu.map'), box);
    const shown = forcedMap ?? chosen;
    const add = (id: MapId | null, className: string, parent: HTMLElement) => {
      const node = button(`${className}${id === shown ? ' raf-chosen' : ''}`, '', parent);
      node.disabled = forcedMap !== undefined;
      const picture = el('span', 'raf-map-picture', '', node);
      if (id) mapPicture(picture, id);
      el('span', 'raf-map-name', mapName(id), node);
      node.setAttribute('aria-pressed', String(id === shown));
      onClick(node, () => {
        choose(id);
        redraw();
      });
    };
    add(null, 'raf-map raf-map-random', box);
    const grid = el('div', 'raf-maps', '', box);
    for (const id of SHOWN_MAPS) add(id, 'raf-map', grid);
  }

  /** What the guest is told of the host's choice. */
  const mapText = () => t('menu.mapChosen', { map: mapName(peer.map ?? null) });
  const mapLine = (root: HTMLElement) => el('p', 'raf-map-line', mapText(), root);

  /** That the other player proposes an "All random" match, if so. `accept`: puts the button under it. */
  function renderProposal(root: HTMLElement, accept?: () => void): void {
    if (!peer.proposes) return;
    el('p', 'raf-notice raf-proposal', t('pvp.proposesAll'), root);
    if (accept) onClick(button('raf-all-random', t('pvp.acceptAll'), root), accept);
  }

  /** Above the vehicles: "All random" and the choice of the map, for whom there is one, or the map that the URL names. */
  function renderTable(root: HTMLElement, table: Table | undefined): void {
    if (!table) {
      if (getDifficulty() === 'easy' || forcedMap) renderMaps(root, soloMap, (map) => (soloMap = map));
    } else if (table.role === 'guest') {
      renderProposal(root, table.allRandom);
      mapLine(root);
    } else {
      renderProposal(root);
      const all = button('raf-all-random', t('pvp.allRandom'), root);
      all.disabled = !peer.lobby; // the other player is still busy with the match before
      onClick(all, table.allRandom);
      renderMaps(root, table.map, table.choose);
    }
  }

  /** A card for what is left to chance: a question mark where the picture would be. */
  function randomCard(grid: HTMLElement, kind: 'vehicle' | 'shell'): HTMLButtonElement {
    const card = button('raf-card raf-card-random', '', grid);
    el('span', `raf-picture raf-picture-${kind} raf-unknown`, '?', card);
    const name = t('random.name');
    el('strong', '', name, card);
    el('small', '', secondName(name, 'Random'), card);
    el('span', 'raf-short', t('random.note'), card);
    return card;
  }

  function renderVehicles(on: PickHandlers): void {
    const root = open('raf-select');
    header(root, 'menu.pickVehicle', on.onBack);
    renderTable(root, on.table?.());
    const grid = el('div', 'raf-cards', '', root);
    onClick(randomCard(grid, 'vehicle'), () => showShells('random', on));
    for (const v of Object.values(VEHICLES).filter((d) => d.selectable)) {
      const card = button('raf-card', '', grid);
      const name = t(`vehicle.${v.id}.name`);
      addPicture(card, 'vehicle', v.id, name);
      el('strong', '', name, card);
      el('small', '', secondName(name, v.nameEn), card);
      el('span', 'raf-stats', t('menu.stats', { speed: v.speed, wheels: v.wheels }), card);
      el('span', 'raf-short', t(`vehicle.${v.id}.desc`), card);
      const wooden = woodenLine(v.id);
      if (wooden) el('span', 'raf-wooden', wooden, card);
      onClick(card, () => showShells(v.id, on));
    }
  }

  function renderShells(vehicle: Chosen<VehicleId>, on: PickHandlers): void {
    const root = open('raf-select');
    header(root, 'menu.pickShell', () => showVehicles(on));
    const table = on.table?.();
    if (table) renderProposal(root, table.allRandom);
    if (table?.role === 'guest') mapLine(root);
    const pick = (shell: Chosen<ShellId>) => () => {
      close();
      on.onPick(vehicle, shell);
    };
    // A random vehicle's shells are drawn with it, when the match starts.
    if (vehicle === 'random') return onClick(randomCard(el('div', 'raf-cards', '', root), 'shell'), pick('random'));
    onClick(button('raf-random', t('random.name'), root), pick('random'));
    const grid = el('div', 'raf-cards', '', root);
    for (const s of SHELL_ORDER.map((id) => SHELLS[id])) {
      const card = button('raf-card', '', grid);
      card.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
      const name = t(`shell.${s.id}.name`);
      addPicture(card, 'shell', s.id, name);
      el('strong', 'raf-shell-name', name, card);
      el('small', '', secondName(name, s.nameEn), card);
      el('span', 'raf-short', t('menu.quote', { quote: t(`shell.${s.id}.quote`) }), card);
      onClick(card, pick(s.id));
    }
  }

  function showResult(winner: Side, earned: readonly Earned[] = [], loadout?: Loadout): void {
    const won = winner === 'player';
    const mode = getDifficulty(); // the menus, where it can change, are closed during a match
    const record = addResult(mode, won); // once: a redraw must not count it again
    const result = () => show(() => renderResult(won, mode, record, earned, loadout, result));
    result();
  }

  /** back: shows this result again, from the vehicle screen. */
  function renderResult(
    won: boolean, mode: Difficulty, record: MatchRecord, earned: readonly Earned[], loadout: Loadout | undefined,
    back: () => void,
  ): void {
    const root = open(`raf-result ${won ? 'raf-won' : 'raf-lost'}`);
    soloResult = true;
    el('h1', '', t(won ? 'result.won' : 'result.lost'), root);
    el('p', 'raf-record', recordLine(mode, record), root);
    listEarned(earned, root);
    updateBox(root);
    const row = el('div', 'raf-result-row', '', root);
    if (loadout) {
      onClick(button('raf-primary', t('result.next'), row), unlessUpdating(() => {
        close();
        begin(loadout.vehicle, loadout.shell, loadout.map);
      }));
    }
    onClick(button('raf-change', t('pvp.change'), row), unlessUpdating(() => {
      showVehicles({
        onPick: startSolo,
        onBack: () => {
          back();
          onResultMenu(false);
        },
      });
      onResultMenu(true);
    }));
    button('raf-leave', t('pvp.toTitle'), row).addEventListener('click', unlessUpdating(() => {
      close();
      onRestart();
    }));
  }

  function listEarned(earned: readonly Earned[], root: HTMLElement): void {
    if (earned.length === 0) return;
    const box = el('div', 'raf-result-awards', '', root);
    el('h3', '', t('result.awards'), box);
    // The lines alone scroll (css/result.css), so the heading and the buttons stay where they are.
    const list = el('div', 'raf-result-list', '', box);
    for (const item of earned) earnedLine(item, list);
  }

  // ---------- two players ----------

  let peer: Peer = { ready: false, away: false };
  let ended: EndReason | null = null;

  function showVersus(notice: readonly MessageKey[] = []): void {
    pairing?.onPairing(true);
    show(() => renderVersus(notice));
  }

  function renderVersus(notice: readonly MessageKey[]): void {
    const root = open('raf-title raf-versus');
    header(root, 'pvp.menu', () => {
      pairing?.onPairing(false);
      showTitle();
    });
    noticeLine(notice, root);
    onClick(button('raf-primary', t('pvp.host'), root), () => showPairing('host'));
    onClick(button('raf-primary', t('pvp.join'), root), () => showPairing('guest'));
  }

  function showPairing(role: Role, invitation?: string): void {
    stopPairing();
    pairing?.onPairing(true);
    const found = (link: Link) => {
      // Too late: the player has gone back. Or the page is about to go, and a match would go with it.
      if (search !== next || locked) return link.close();
      search = null;
      pairing?.onLink(link, role);
    };
    const next = createPairing(role, found, redraw, invitation, () => {
      pairing?.onPairing(false);
      showTitle();
    });
    if (turned) next.suspend('rotate');
    show(() => {
      const root = open('raf-title raf-versus raf-pairing');
      const back = header(root, role === 'host' ? 'pvp.host' : 'pvp.join', () => showVersus());
      next.render(root);
      // A code takes the top left corner: Back then stays at the head of the text beside it, which does not scroll.
      if ([...root.children].some((node) => node.className === 'raf-qr')) back.className = 'raf-btn raf-back';
    });
    search = next;
    pairing?.onSearch?.(true);
  }

  /** What there is to say about the other player, if anything. `first`: what goes before all but the end of the session. */
  const peerLine = (first: MessageKey | null = null): MessageKey | null => {
    if (ended) return `pvp.end.${ended}`;
    if (first) return first;
    if (peer.away) return 'pvp.away';
    return peer.ready ? 'pvp.peerReady' : null;
  };

  /** A place for that line, hidden while there is none. */
  function peerNotice(root: HTMLElement): (key: MessageKey | null) => void {
    const node = el('p', 'raf-notice', '', root);
    const show = shownOf(node);
    const setText = textOf(node);
    return (key) => {
      show(key !== null);
      setText(key ? t(key) : '');
    };
  }

  // On these two screens the buttons stay as the other player does something: a press on Disconnect is not lost by it.
  function renderWait(title: MessageKey, onLeave: () => void, table?: Table, onChange?: () => void): void {
    const root = open('raf-title raf-versus');
    el('h2', '', t(title), root);
    const map = table?.role === 'guest' ? mapLine(root) : null;
    const say = peerNotice(root);
    fillPeer = () => {
      if (map) map.textContent = mapText();
      say(peerLine(peer.declined ? 'pvp.declinedAll' : null));
    };
    fillPeer();
    if (onChange) onClick(button('raf-change', t('pvp.change'), root), onChange);
    button('raf-leave', t('pvp.disconnect'), root).addEventListener('click', onLeave);
  }

  function renderVersusResult({ won, record, earned }: VersusResult, on: VersusResultHandlers): void {
    const root = open(`raf-result ${won ? 'raf-won' : 'raf-lost'}`);
    el('h1', '', t(won ? 'result.won' : 'result.lost'), root);
    el('p', 'raf-record', t('pvp.record', { wins: record.wins, losses: record.losses }), root);
    const say = peerNotice(root);
    listEarned(earned, root);
    updateBox(root);
    const row = el('div', 'raf-result-row', '', root);
    const rematch = button('raf-primary', t('pvp.rematch'), row);
    onClick(rematch, on.onRematch);
    const change = button('raf-change', t('pvp.change'), row);
    onClick(change, on.onChange);
    const leave = button('raf-leave', '', row);
    leave.addEventListener('click', on.onLeave);
    const setLeave = textOf(leave);
    fillPeer = () => {
      say(peerLine(peer.proposes ? 'pvp.proposesAll' : null)); // it says what Rematch does now
      setLeave(t(ended ? 'pvp.toTitle' : 'pvp.disconnect'));
      if (ended) for (const node of [rematch, change]) node.remove();
    };
    fillPeer();
  }

  return {
    showTitle, showResult, showVersus, showPairing, close, redraw, busy, hasGuide, openGuide, setTurned,
    picking: () => isOpen('raf-select'),
    canReadInMatch, openMatchGuide, coversMatch: () => overMatch, isReading: () => dismiss !== null,
    onScreen(listener) {
      watcher = listener;
    },
    setUpdating(on) {
      updating = on;
      syncBar();
    },
    offerUpdate(offer) {
      offered = offer;
      fillOffer();
      syncDock();
    },
    lock(on) {
      locked = on;
    },
    showConnecting: (onLeave) => show(() => renderWait('pvp.connecting', onLeave)),
    showPicks: showVehicles,
    showWait: (onLeave, table, onChange) => show(() => renderWait('pvp.waitReady', onLeave, table, onChange)),
    showVersusResult: (result, on) => show(() => renderVersusResult(result, on)),
    setPeer(next, reason = null) {
      peer = { ...next };
      ended = reason;
      fillPeer();
    },
  };
}

/** Where the source of this build is: the licence (GPL-3.0-or-later) asks that players can get it. */
export const sourceUrl = (repository: string, commit: string) => (commit ? `${repository}/tree/${commit}` : repository);

function outLink(key: MessageKey, href: string, root: HTMLElement): HTMLAnchorElement {
  const link = el('a', 'raf-source', t(key), root);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

/** Build version and the time it was built, in the player's own time zone. */
export function versionLine(): string {
  if (typeof __BUILD_VERSION__ === 'undefined') return '';
  const built = new Date(__BUILD_TIME__);
  const pad = (n: number) => String(n).padStart(2, '0');
  const when = `${built.getFullYear()}-${pad(built.getMonth() + 1)}-${pad(built.getDate())} ${pad(built.getHours())}:${pad(built.getMinutes())}`;
  return `${__BUILD_VERSION__} · ${when}`;
}
