// In-game yes/no dialog (window.confirm would freeze the page and leave fullscreen on phones).
import { t, type MessageKey } from '../i18n';
import { button, el, localized, tap, translated } from './dom';

export interface Confirm {
  open(): void;
  /** Close without acting. */
  close(): void;
}

/** A dialog that something can cover. */
export interface Question extends Confirm {
  /** What covered it has gone: the focus is its own again. For one with a Choice. */
  uncovered(): void;
}

/** For a question that is not one of yes and no; without it the buttons say those, and to close it does nothing. */
export interface Choice {
  yes: MessageKey;
  no: MessageKey;
  /** A class for the dialog. */
  name: string;
  /** However it is closed but by `yes`. */
  onNo(): void;
  /** Something else is over it: then no key is meant for it. */
  isCovered(): boolean;
}

export function createConfirm(
  parent: HTMLElement,
  question: MessageKey,
  onYes: () => void,
  onToggle: (open: boolean) => void,
  choice: Choice = { yes: 'confirm.yes', no: 'confirm.no', name: '', onNo: () => {}, isCovered: () => false },
): Question {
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
    if (open) takeFocus();
  }

  /** On what loses nothing. The dialogs over a match leave the keys to that. */
  function takeFocus(): void {
    if (choice.name && !root.hidden && !choice.isCovered()) yes.focus();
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
    if (root.hidden || choice.isCovered()) return;
    if (e.code === 'Escape') refuse();
    else if (e.code === 'Tab' && choice.name) {
      e.preventDefault(); // the focus goes round between the two, wherever it was
      (e.target === yes ? no : yes).focus();
    }
  });

  return { open: () => set(true), close: refuse, uncovered: takeFocus };
}
