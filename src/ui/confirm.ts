// In-game yes/no dialog (window.confirm would freeze the page and leave fullscreen on phones).
import { button, el, tap } from './dom';

export interface Confirm {
  open(): void;
  /** Close without acting. */
  close(): void;
}

export function createConfirm(
  parent: HTMLElement,
  question: string,
  onYes: () => void,
  onToggle: (open: boolean) => void,
): Confirm {
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel', '', root);
  panel.setAttribute('role', 'alertdialog');
  panel.setAttribute('aria-label', question);
  el('p', '', question, panel);
  const row = el('div', 'raf-confirm-row', '', panel);
  const yes = button('raf-yes', '確定', row);
  const no = button('raf-no', '取消', row);

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    for (const release of releases) release();
    onToggle(open);
  }

  const releases = [
    tap(yes, () => {
      set(false);
      onYes();
    }),
    tap(no, () => set(false)),
  ];
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') set(false);
  });

  return { open: () => set(true), close: () => set(false) };
}
