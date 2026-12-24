// Full-screen menus: title, vehicle select, shell select and result.
import type { ShellId, Side, VehicleId } from '../contract';
import { SHELLS, VEHICLES } from '../sim/data';
import { button, el } from './dom';
import { addResult, loadRecord, type MatchRecord } from './record';

export interface Menus {
  showTitle(): void;
  showResult(winner: Side): void;
  close(): void;
}

export function createMenus(
  parent: HTMLElement,
  onStart: (vehicle: VehicleId, shell: ShellId) => void,
  onRestart: () => void,
): Menus {
  const screen = el('div', 'raf-screen', '', parent);
  screen.hidden = true;

  function open(className: string): HTMLElement {
    screen.className = `raf-screen ${className}`;
    screen.textContent = '';
    screen.scrollTop = 0;
    screen.hidden = false;
    return screen;
  }

  function close(): void {
    screen.hidden = true;
    screen.textContent = '';
  }

  const recordLine = (r: MatchRecord) => `勝 ${r.wins}　敗 ${r.losses}`;

  function header(root: HTMLElement, title: string, back: () => void): void {
    const bar = el('div', 'raf-menu-head', '', root);
    button('raf-back', '返回', bar).addEventListener('click', back);
    el('h2', '', title, bar);
  }

  function showTitle(): void {
    const root = open('raf-title');
    const h1 = el('h1', '', 'Ready, Aim, Fire', root);
    el('span', 'raf-title-zh', '預備、瞄準、開火', h1);
    button('raf-primary', '開始遊戲', root).addEventListener('click', showVehicles);
    el('p', 'raf-record', recordLine(loadRecord()), root);
  }

  function showVehicles(): void {
    const root = open('raf-select');
    header(root, '選擇載具', showTitle);
    const grid = el('div', 'raf-cards', '', root);
    for (const v of Object.values(VEHICLES).filter((d) => d.selectable)) {
      const card = button('raf-card', '', grid);
      el('strong', '', v.nameZh, card);
      el('small', '', v.nameEn, card);
      el('span', 'raf-stats', `速度 ${v.speed}　輪子 ${v.wheels}`, card);
      el('span', '', v.descZh, card);
      card.addEventListener('click', () => showShells(v.id));
    }
  }

  function showShells(vehicle: VehicleId): void {
    const root = open('raf-select');
    header(root, '選擇起始砲彈', showVehicles);
    const grid = el('div', 'raf-cards', '', root);
    for (const s of Object.values(SHELLS)) {
      const card = button('raf-card', '', grid);
      card.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
      el('strong', 'raf-shell-name', s.nameZh, card);
      el('small', '', s.nameEn, card);
      el('em', '', s.quoteZh.startsWith('「') ? s.quoteZh : `「${s.quoteZh}」`, card);
      el('span', '', s.descZh, card);
      card.addEventListener('click', () => {
        close();
        onStart(vehicle, s.id);
      });
    }
  }

  function showResult(winner: Side): void {
    const won = winner === 'player';
    const record = addResult(won);
    const root = open(`raf-result ${won ? 'raf-won' : 'raf-lost'}`);
    el('h1', '', won ? '勝利' : '戰敗', root);
    el('p', 'raf-record', recordLine(record), root);
    button('raf-primary', '再玩一次', root).addEventListener('click', () => {
      close();
      onRestart();
    });
  }

  return { showTitle, showResult, close };
}
