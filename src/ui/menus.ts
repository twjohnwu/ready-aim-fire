// Full-screen menus: title, awards, vehicle select, shell select and result, and those of the two-player mode.
import { resetAwards, type Earned } from '../awards/store';
import type { Difficulty, ShellId, Side, VehicleId } from '../contract';
import { onLangChange, t, type MessageKey } from '../i18n';
import type { Link, Role } from '../net/link';
import type { EndReason, Peer } from '../net/session';
import { SHELLS, VEHICLES } from '../sim/data';
import { createPress, draw, type Press } from './art';
import { earnedLine, renderAwards } from './awards';
import { createConfirm } from './confirm';
import { DIFFICULTIES, getDifficulty, setDifficulty } from './difficulty';
import { button, el } from './dom';
import type { Installer } from './install';
import { createLevels } from './levels';
import { createPairing, type Pairing } from './pairing';
import { createPictures, type AddPicture } from './pictures';
import { addResult, loadRecord, type MatchRecord } from './record';
import { SHELL_ORDER } from './shell-order';

/** What the title screen reports about two players looking for each other. */
export interface PairingHandlers {
  /** The two-player screens were opened from the title, or left for it. */
  onPairing(open: boolean): void;
  /** A host or join screen was opened, or left before there was a link; onLink() ends it otherwise. */
  onSearch?(on: boolean): void;
  onLink(link: Link, role: Role): void;
}

/** What the player may do on the vehicle and shell screens. */
export interface PickHandlers {
  onPick(vehicle: VehicleId, shell: ShellId): void;
  onBack(): void;
}

/** What a match against the computer was begun with. */
export interface Loadout {
  vehicle: VehicleId;
  shell: ShellId;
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
  /** Picked; the other player has not. */
  showWait(onLeave: () => void): void;
  showVersusResult(result: VersusResult, on: VersusResultHandlers): void;
  /** What the screens of the session say about the other player; `ended` once it has gone. */
  setPeer(peer: Peer, ended?: EndReason | null): void;
}

export interface Menus extends VersusMenus {
  /** A button of the title has been pressed and its screen is about to go: no other press counts. */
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
  /** Draws the open screen again, keeping the scroll position. */
  redraw(): void;
}

export function createMenus(
  parent: HTMLElement,
  onStart: (vehicle: VehicleId, shell: ShellId) => void,
  onRestart: () => void,
  installer: Installer,
  pairing?: PairingHandlers,
  addPicture: AddPicture = createPictures(),
): Menus {
  const screen = el('div', 'raf-screen', '', parent);
  screen.hidden = true;

  /** Draws the open screen again; a language change calls it. */
  let current: (() => void) | null = null;
  function redraw(): void {
    const top = screen.scrollTop;
    current?.();
    screen.scrollTop = top;
  }
  onLangChange(redraw);
  const resetDialog = createConfirm(parent, 'confirm.resetAwards', () => {
    resetAwards();
    redraw();
  }, () => {}); // only on a menu, where nothing has to stand still

  let levelsButton: HTMLElement | null = null;
  const levelsDialog = createLevels(parent, () => levelsButton);

  /** The presses of the drawn buttons on the open screen. */
  const presses: Press[] = [];
  const busy = () => presses.some((press) => press.running());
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
  function stopPairing(): void {
    const left = search;
    search = null;
    if (!left) return;
    left.stop();
    pairing?.onSearch?.(false);
  }

  function open(className: string): HTMLElement {
    dropShows();
    screen.className = `raf-screen ${className}`;
    screen.textContent = '';
    screen.hidden = false;
    return screen;
  }

  function show(render: () => void): void {
    resetDialog.close();
    levelsDialog.close();
    stopPairing();
    current = render;
    render();
    screen.scrollTop = 0;
  }

  function close(): void {
    dropShows();
    resetDialog.close();
    levelsDialog.close();
    stopPairing();
    current = null;
    screen.hidden = true;
    screen.textContent = '';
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

  const single: PickHandlers = { onPick: onStart, onBack: () => showTitle() };
  const showTitle = (notice: readonly MessageKey[] = []) => show(() => renderTitle(notice));
  const showVehicles = (on: PickHandlers) => show(() => renderVehicles(on));
  const showShells = (vehicle: VehicleId, on: PickHandlers) => show(() => renderShells(vehicle, on));
  const showAwards = () => show(renderAwardsScreen);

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
    const awards = button('raf-to-awards raf-bare raf-tool raf-corner', '', root); // top left corner
    awards.setAttribute('aria-label', t('menu.awards'));
    draw('trophy', awards);
    onClick(awards, showAwards);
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
    header(root, 'awards.title', () => showTitle());
    renderAwards(root);
    button('raf-reset', t('awards.reset'), root).addEventListener('click', resetDialog.open);
  }

  function renderVehicles(on: PickHandlers): void {
    const root = open('raf-select');
    header(root, 'menu.pickVehicle', on.onBack);
    const grid = el('div', 'raf-cards', '', root);
    for (const v of Object.values(VEHICLES).filter((d) => d.selectable)) {
      const card = button('raf-card', '', grid);
      const name = t(`vehicle.${v.id}.name`);
      addPicture(card, 'vehicle', v.id, name);
      el('strong', '', name, card);
      el('small', '', secondName(name, v.nameEn), card);
      el('span', 'raf-stats', t('menu.stats', { speed: v.speed, wheels: v.wheels }), card);
      el('span', '', t(`vehicle.${v.id}.desc`), card);
      card.addEventListener('click', () => showShells(v.id, on));
    }
  }

  function renderShells(vehicle: VehicleId, on: PickHandlers): void {
    const root = open('raf-select');
    header(root, 'menu.pickShell', () => showVehicles(on));
    const grid = el('div', 'raf-cards', '', root);
    for (const s of SHELL_ORDER.map((id) => SHELLS[id])) {
      const card = button('raf-card', '', grid);
      card.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
      const name = t(`shell.${s.id}.name`);
      addPicture(card, 'shell', s.id, name);
      el('strong', 'raf-shell-name', name, card);
      el('small', '', secondName(name, s.nameEn), card);
      el('em', '', t('menu.quote', { quote: t(`shell.${s.id}.quote`) }), card);
      el('span', '', t(`shell.${s.id}.desc`), card);
      card.addEventListener('click', () => {
        close();
        on.onPick(vehicle, s.id);
      });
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
    el('h1', '', t(won ? 'result.won' : 'result.lost'), root);
    el('p', 'raf-record', recordLine(mode, record), root);
    listEarned(earned, root);
    const row = el('div', 'raf-result-row', '', root);
    if (loadout) {
      button('raf-primary', t('result.next'), row).addEventListener('click', () => {
        close();
        onStart(loadout.vehicle, loadout.shell);
      });
    }
    button('raf-change', t('pvp.change'), row).addEventListener('click', () => showVehicles({ onPick: onStart, onBack: back }));
    button('raf-leave', t('pvp.toTitle'), row).addEventListener('click', () => {
      close();
      onRestart();
    });
  }

  function listEarned(earned: readonly Earned[], root: HTMLElement): void {
    if (earned.length === 0) return;
    const list = el('div', 'raf-result-awards', '', root);
    el('h3', '', t('result.awards'), list);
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
    button('raf-primary', t('pvp.host'), root).addEventListener('click', () => showPairing('host'));
    button('raf-primary', t('pvp.join'), root).addEventListener('click', () => showPairing('guest'));
  }

  function showPairing(role: Role, invitation?: string): void {
    stopPairing();
    pairing?.onPairing(true);
    const found = (link: Link) => {
      if (search !== next) return link.close(); // too late: the player has gone back
      search = null;
      pairing?.onLink(link, role);
    };
    const next = createPairing(role, found, redraw, invitation, () => {
      pairing?.onPairing(false);
      showTitle();
    });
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

  /** What there is to say about the other player, if anything. */
  const peerLine = (): MessageKey | null => {
    if (ended) return `pvp.end.${ended}`;
    if (peer.away) return 'pvp.away';
    return peer.ready ? 'pvp.peerReady' : null;
  };

  function renderWait(title: MessageKey, onLeave: () => void): void {
    const root = open('raf-title raf-versus');
    el('h2', '', t(title), root);
    const line = peerLine();
    if (line) el('p', 'raf-notice', t(line), root);
    button('raf-leave', t('pvp.disconnect'), root).addEventListener('click', onLeave);
  }

  function renderVersusResult({ won, record, earned }: VersusResult, on: VersusResultHandlers): void {
    const root = open(`raf-result ${won ? 'raf-won' : 'raf-lost'}`);
    el('h1', '', t(won ? 'result.won' : 'result.lost'), root);
    el('p', 'raf-record', t('pvp.record', { wins: record.wins, losses: record.losses }), root);
    const line = peerLine();
    if (line) el('p', 'raf-notice', t(line), root);
    listEarned(earned, root);
    const row = el('div', 'raf-result-row', '', root);
    if (!ended) {
      button('raf-primary', t('pvp.rematch'), row).addEventListener('click', on.onRematch);
      button('raf-change', t('pvp.change'), row).addEventListener('click', on.onChange);
    }
    button('raf-leave', t(ended ? 'pvp.toTitle' : 'pvp.disconnect'), row).addEventListener('click', on.onLeave);
  }

  return {
    showTitle, showResult, showVersus, showPairing, close, redraw, busy,
    showConnecting: (onLeave) => show(() => renderWait('pvp.connecting', onLeave)),
    showPicks: showVehicles,
    showWait: (onLeave) => show(() => renderWait('pvp.waitReady', onLeave)),
    showVersusResult: (result, on) => show(() => renderVersusResult(result, on)),
    setPeer(next, reason = null) {
      peer = { ...next };
      ended = reason;
      redraw();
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
function versionLine(): string {
  if (typeof __BUILD_VERSION__ === 'undefined') return '';
  const built = new Date(__BUILD_TIME__);
  const pad = (n: number) => String(n).padStart(2, '0');
  const when = `${built.getFullYear()}-${pad(built.getMonth() + 1)}-${pad(built.getDate())} ${pad(built.getHours())}:${pad(built.getMinutes())}`;
  return `${__BUILD_VERSION__} · ${when}`;
}
