// In-game yes/no dialog (window.confirm would freeze the page and leave fullscreen on phones).
import { t, type MessageKey } from '../i18n';
import { button, el, localized, tap, translated } from './dom';

export interface Confirm {
  open(): void;
  /** Close without acting. */
  close(): void;
}

export function createConfirm(
  parent: HTMLElement,
  question: MessageKey,
  onYes: () => void,
  onToggle: (open: boolean) => void,
): Confirm {
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel', '', root);
  panel.setAttribute('role', 'alertdialog');
  localized(() => panel.setAttribute('aria-label', t(question)));
  translated(el('p', '', '', panel), question);
  const row = el('div', 'raf-confirm-row', '', panel);
  const yes = translated(button('raf-yes', '', row), 'confirm.yes');
  const no = translated(button('raf-no', '', row), 'confirm.no');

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
