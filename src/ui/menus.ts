// Full-screen menus: title, awards, vehicle select, shell select and result.
import { resetAwards, type Earned } from '../awards/store';
import type { Difficulty, ShellId, Side, VehicleId } from '../contract';
import { onLangChange, t, type MessageKey } from '../i18n';
import { SHELLS, VEHICLES } from '../sim/data';
import { earnedLine, renderAwards } from './awards';
import { createConfirm } from './confirm';
import { DIFFICULTIES, getDifficulty, setDifficulty } from './difficulty';
import { button, el } from './dom';
import type { Installer } from './install';
import { addResult, loadRecord, type MatchRecord } from './record';

export interface Menus {
  showTitle(): void;
  /** earned: the awards of the match that ended. */
  showResult(winner: Side, earned?: readonly Earned[]): void;
  close(): void;
  /** Draws the open screen again, keeping the scroll position. */
  redraw(): void;
}

export function createMenus(
  parent: HTMLElement,
  onStart: (vehicle: VehicleId, shell: ShellId) => void,
  onRestart: () => void,
  installer: Installer,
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

  function open(className: string): HTMLElement {
    screen.className = `raf-screen ${className}`;
    screen.textContent = '';
    screen.hidden = false;
    return screen;
  }

  function show(render: () => void): void {
    resetDialog.close();
    current = render;
    render();
    screen.scrollTop = 0;
  }

  function close(): void {
    resetDialog.close();
    current = null;
    screen.hidden = true;
    screen.textContent = '';
  }

  const recordLine = (id: Difficulty, r: MatchRecord) =>
    t('menu.record', { mode: t(`difficulty.${id}`), wins: r.wins, losses: r.losses });

  /** The English name as a second line, unless the name shown is already it. */
  const secondName = (name: string, english: string) => (name === english ? '' : english);

  function header(root: HTMLElement, title: MessageKey, back: () => void): void {
    const bar = el('div', 'raf-menu-head', '', root);
    button('raf-back', t('menu.back'), bar).addEventListener('click', back);
    el('h2', '', t(title), bar);
  }

  const showTitle = () => show(renderTitle);
  const showVehicles = () => show(renderVehicles);
  const showShells = (vehicle: VehicleId) => show(() => renderShells(vehicle));
  const showAwards = () => show(renderAwardsScreen);

  function renderTitle(): void {
    const root = open('raf-title');
    const h1 = el('h1', '', 'Ready, Aim, Fire', root);
    const sub = t('title.sub');
    if (sub !== h1.textContent) el('span', 'raf-title-zh', sub, h1);
    button('raf-primary', t('menu.start'), root).addEventListener('click', showVehicles);
    renderModes(root);
    const records = el('div', 'raf-record', '', root);
    for (const id of DIFFICULTIES) el('p', '', recordLine(id, loadRecord(id)), records);
    button('raf-to-awards', t('menu.awards'), root).addEventListener('click', showAwards);
    if (installer.mode() !== 'none') {
      button('raf-install', t('menu.install'), root).addEventListener('click', installer.install);
    }
    el('p', 'raf-version', versionLine(), root);
  }

  /** One button for each mode, the chosen one highlighted. */
  function renderModes(root: HTMLElement): void {
    const row = el('div', 'raf-modes', '', root);
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', t('menu.difficulty'));
    el('span', '', t('menu.difficulty'), row);
    for (const id of DIFFICULTIES) {
      const chosen = id === getDifficulty();
      const node = button(`raf-mode raf-${id}${chosen ? ' raf-chosen' : ''}`, t(`difficulty.${id}`), row);
      node.setAttribute('aria-pressed', String(chosen));
      node.addEventListener('click', () => {
        setDifficulty(id);
        redraw();
      });
    }
  }

  function renderAwardsScreen(): void {
    const root = open('raf-awards');
    header(root, 'awards.title', showTitle);
    renderAwards(root);
    button('raf-reset', t('awards.reset'), root).addEventListener('click', resetDialog.open);
  }

  function renderVehicles(): void {
    const root = open('raf-select');
    header(root, 'menu.pickVehicle', showTitle);
    const grid = el('div', 'raf-cards', '', root);
    for (const v of Object.values(VEHICLES).filter((d) => d.selectable)) {
      const card = button('raf-card', '', grid);
      const name = t(`vehicle.${v.id}.name`);
      el('strong', '', name, card);
      el('small', '', secondName(name, v.nameEn), card);
      el('span', 'raf-stats', t('menu.stats', { speed: v.speed, wheels: v.wheels }), card);
      el('span', '', t(`vehicle.${v.id}.desc`), card);
      card.addEventListener('click', () => showShells(v.id));
    }
  }

  function renderShells(vehicle: VehicleId): void {
    const root = open('raf-select');
    header(root, 'menu.pickShell', showVehicles);
    const grid = el('div', 'raf-cards', '', root);
    for (const s of Object.values(SHELLS)) {
      const card = button('raf-card', '', grid);
      card.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
      const name = t(`shell.${s.id}.name`);
      el('strong', 'raf-shell-name', name, card);
      el('small', '', secondName(name, s.nameEn), card);
      el('em', '', t('menu.quote', { quote: t(`shell.${s.id}.quote`) }), card);
      el('span', '', t(`shell.${s.id}.desc`), card);
      card.addEventListener('click', () => {
        close();
        onStart(vehicle, s.id);
      });
    }
  }

  function showResult(winner: Side, earned: readonly Earned[] = []): void {
    const won = winner === 'player';
    const mode = getDifficulty(); // the menus, where it can change, are closed during a match
    const record = addResult(mode, won); // once: a redraw must not count it again
    show(() => renderResult(won, mode, record, earned));
  }

  function renderResult(won: boolean, mode: Difficulty, record: MatchRecord, earned: readonly Earned[]): void {
    const root = open(`raf-result ${won ? 'raf-won' : 'raf-lost'}`);
    el('h1', '', t(won ? 'result.won' : 'result.lost'), root);
    el('p', 'raf-record', recordLine(mode, record), root);
    if (earned.length > 0) {
      const list = el('div', 'raf-result-awards', '', root);
      el('h3', '', t('result.awards'), list);
      for (const item of earned) earnedLine(item, list);
    }
    button('raf-primary', t('result.again'), root).addEventListener('click', () => {
      close();
      onRestart();
    });
  }

  return { showTitle, showResult, close, redraw };
}

/** Build version and the time it was built, in the player's own time zone. */
function versionLine(): string {
  if (typeof __BUILD_VERSION__ === 'undefined') return '';
  const built = new Date(__BUILD_TIME__);
  const pad = (n: number) => String(n).padStart(2, '0');
  const when = `${built.getFullYear()}-${pad(built.getMonth() + 1)}-${pad(built.getDate())} ${pad(built.getHours())}:${pad(built.getMinutes())}`;
  return `${__BUILD_VERSION__} · ${when}`;
}
