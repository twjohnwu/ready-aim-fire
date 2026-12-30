// In-game yes/no dialog (window.confirm would freeze the page and leave fullscreen on phones).
import { t, type MessageKey } from '../i18n';
import { button, el, localized, tap, translated } from './dom';

export interface Confirm {
  open(): void;
  /** Close without acting. */
  close(): void;
}

/** For a question that is not one of yes and no; without it the buttons say those, and to close it does nothing. */
export interface Choice {
  yes: MessageKey;
  no: MessageKey;
  /** A class for the dialog. */
  name: string;
  /** However it is closed but by `yes`. */
  onNo(): void;
}

export function createConfirm(
  parent: HTMLElement,
  question: MessageKey,
  onYes: () => void,
  onToggle: (open: boolean) => void,
  choice: Choice = { yes: 'confirm.yes', no: 'confirm.no', name: '', onNo: () => {} },
): Confirm {
  const root = el('div', `raf-confirm ${choice.name}`.trim(), '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel', '', root);
  panel.setAttribute('role', 'alertdialog');
  localized(() => panel.setAttribute('aria-label', t(question)));
  translated(el('p', '', '', panel), question);
  const row = el('div', 'raf-confirm-row', '', panel);
  const yes = translated(button('raf-yes', '', row), choice.yes);
  const no = translated(button('raf-no', '', row), choice.no);

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    for (const release of releases) release();
    onToggle(open);
  }

  function refuse(): void {
    if (root.hidden) return;
    set(false);
    choice.onNo();
  }

  const releases = [
    tap(yes, () => {
      set(false);
      onYes();
    }),
    tap(no, refuse),
  ];
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') refuse();
  });

  return { open: () => set(true), close: refuse };
}
