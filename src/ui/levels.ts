// The dialog that compares the difficulties, opened from the title screen.
import { t, type MessageKey } from '../i18n';
import { draw } from './art';
import type { Confirm } from './confirm';
import { DIFFICULTIES } from './difficulty';
import { button, el, localized, tap, translated } from './dom';

const ROWS = ['aim', 'shell', 'move', 'energy', 'shelling'] as const;

/**
 * The difficulties side by side, and what they have in common: in the dialog and in the guidebook. `write`
 * puts the text of a key into a node.
 */
export function levelColumns(body: HTMLElement, write: (node: HTMLElement, key: MessageKey) => void): void {
  const columns = el('div', 'raf-levels-columns', '', body);
  for (const id of DIFFICULTIES) {
    const column = el('section', `raf-level raf-level-${id}`, '', columns);
    const head = el('h3', '', '', column);
    draw(id, head);
    write(el('span', '', '', head), `difficulty.${id}`);
    for (const row of ROWS) {
      const line = el('p', '', '', column);
      write(el('small', '', '', line), `levels.${row}`);
      write(el('span', '', '', line), `levels.${row}.${id}`);
    }
    const line = el('p', '', '', column);
    write(el('small', '', '', line), 'levels.record');
    write(el('span', '', '', line), 'levels.record.each');
  }
  for (const key of ['levels.same', 'levels.same.maps'] as const) write(el('p', 'raf-levels-same', '', body), key);
}

/** opener: the button that gets the focus back; the title draws it anew with every change. */
export function createLevels(parent: HTMLElement, opener: () => HTMLElement | null): Confirm {
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel raf-levels', '', root);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  localized(() => panel.setAttribute('aria-label', t('levels.title')));
  const body = el('div', 'raf-levels-body', '', panel); // scrolls, with Close always in view under it
  body.setAttribute('tabindex', '0'); // so that the arrow keys scroll it
  levelColumns(body, translated);
  const close = translated(button('', '', el('div', 'raf-confirm-row', '', panel)), 'settings.close');

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    release();
    (open ? close : opener())?.focus();
  }

  const release = tap(close, () => set(false));
  root.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab') return;
    e.preventDefault(); // the focus stays inside: the text and Close
    (e.target === close ? body : close).focus();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') set(false);
  });

  return { open: () => set(true), close: () => set(false) };
}
