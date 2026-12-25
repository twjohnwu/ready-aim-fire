// Where two devices find each other: the host shows an invitation, the guest answers with a reply,
// and the host takes the reply back in. Both are codes to scan, share or paste.
import { t, type MessageKey } from '../i18n';
import type { Link, Role } from '../net/link';
import { Dial, DialError, readCode, type DialFault } from '../net/rtc';
import { codeIn, invitationLink, takeInvitation, type Signal } from '../net/signal';
import { button, el } from './dom';
import { qrPicture } from './qr';
import { preload, startScanner, type Scanner } from './scanner';

/** What is under the heading of the "Host a match" or "Join a match" screen while it is open. */
export interface Pairing {
  /** Draws into the empty screen; called again after a language change and after redraw(). */
  render(root: HTMLElement): void;
  /** The player went back before there was a link. Not called once onLink() has been. */
  stop(): void;
}

/**
 * Calls onLink once, with an open link; the screen closes and the session begins.
 * invitation: the code of the link the guest's page was opened with.
 * leave: the player turned an invitation down; back to the title.
 */
export type CreatePairing = (
  role: Role, onLink: (link: Link) => void, redraw: () => void, invitation?: string, leave?: () => void,
) => Pairing;

/** How long an invitation is good for: the way back to the host closes when nobody uses it. */
export const OFFER_LIFE = 5; // minutes
/** How long the two may take to reach each other once the host has the reply. */
export const JOIN_LIMIT = 30; // s

/**
 * enter: the guest has no invitation yet. confirm: it has one, and nothing has been contacted for it.
 * code: the own code is on the screen. joining: the host has the reply.
 */
type Step = 'enter' | 'confirm' | 'making' | 'code' | 'joining' | 'failed';

export const createPairing: CreatePairing = (role, onLink, redraw, opened, leave) => {
  const host = role === 'host';
  let step: Step = 'enter';
  /** What went wrong, or that something was copied. */
  let message: MessageKey | null = null;
  /** The link or code to hand over. */
  let text = '';
  /** Copying failed: the text is shown, to be copied by hand. */
  let byHand = false;
  /** What is in the box to paste into. */
  let draft = '';
  let invitation: Signal | null = null;
  let dial: Dial | null = null;
  let scanner: Scanner | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let madeAt = 0;
  /** Goes up with every new start; what belongs to an earlier one no longer counts. */
  let turn = 0;
  let drawn = false;

  function draw(): void {
    if (drawn) redraw();
  }

  function tell(key: MessageKey | null): void {
    if (key === message) return; // the camera reads the same code again and again
    message = key;
    draw();
  }

  function closeScanner(): void {
    scanner?.stop();
    scanner = null;
  }

  function reset(next: Step): void {
    turn++;
    dial?.close();
    dial = null;
    clearTimeout(timer);
    closeScanner();
    step = next;
    message = null;
    text = draft = '';
    byHand = false;
  }

  function fail(key: MessageKey): void {
    reset('failed');
    tell(key);
  }

  const FAULTS: Record<DialFault, MessageKey> = {
    invalid: host ? 'pair.fail.reply' : 'pair.fail.invitation',
    version: 'pair.fail.version',
    mismatch: 'pair.fail.mismatch',
    connect: 'pair.fail.connect',
    unsupported: 'pair.fail.unsupported',
  };
  const faultOf = (error: unknown): MessageKey => FAULTS[error instanceof DialError ? error.fault : 'connect'];

  /** A new invitation, or as a guest the reply to one. */
  async function connect(): Promise<void> {
    reset('making');
    const mine = turn;
    draw();
    try {
      const next = new Dial(role, {
        onLink(link) {
          if (mine !== turn) return link.close();
          turn++;
          clearTimeout(timer);
          closeScanner();
          onLink(link);
        },
        onFail() {
          if (mine !== turn) return;
          if (host) fail('pair.fail.connect');
          else tell('pair.late'); // the host may have yet to scan the reply
        },
      });
      dial = next;
      const code = await (invitation ? next.reply(invitation) : next.invite());
      if (mine !== turn) return;
      text = host ? invitationLink(window.location.href, code) : code;
      step = 'code';
      madeAt = Date.now();
      // The guest's reply lasts as long: a host that never uses it must not keep the guest waiting.
      timer = setTimeout(() => fail(host ? 'pair.fail.stale' : 'pair.fail.replyStale'), OFFER_LIFE * 60_000);
      draw();
    } catch (error) {
      if (mine === turn) fail(faultOf(error));
    }
  }

  function useInvitation(input: string): void {
    try {
      invitation = readCode(codeIn(input), 'host');
    } catch (error) {
      return tell(faultOf(error));
    }
    reset('confirm');
    draw();
  }

  function decline(): void {
    takeInvitation(window.location, window.history);
    invitation = null;
    reset('enter');
    if (leave) leave();
    else draw();
  }

  async function useReply(input: string): Promise<void> {
    if (step !== 'code' || !dial) return;
    // Timers stand still on a page that is put to sleep.
    if (Date.now() - madeAt > OFFER_LIFE * 60_000) return fail('pair.fail.stale');
    const mine = turn;
    step = 'joining';
    try {
      await dial.accept(codeIn(input));
    } catch (error) {
      if (mine !== turn) return;
      const key = faultOf(error);
      if (key === 'pair.fail.connect') return fail(key);
      step = 'code'; // the right reply may still come
      return tell(key);
    }
    if (mine !== turn) return;
    clearTimeout(timer);
    timer = setTimeout(() => fail('pair.fail.connect'), JOIN_LIMIT * 1000);
    closeScanner();
    message = null;
    draw();
  }

  const use = (input: string) => (host ? void useReply(input) : useInvitation(input));

  function scan(): void {
    message = null;
    scanner = startScanner({
      onText: use,
      onEnd(why, reload) {
        scanner = null;
        message = reload ? 'pair.fail.reader' : why === 'camera' ? 'pair.fail.camera' : null;
        draw();
      },
    });
    draw();
  }

  async function share(): Promise<void> {
    if (!canShare()) return copy();
    try {
      await navigator.share(host ? { title: 'Ready, Aim, Fire', url: text } : { text });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await copy(); // that one is the player's own no
    }
  }

  async function copy(): Promise<void> {
    const mine = turn;
    byHand = false;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      byHand = true;
    }
    if (mine !== turn) return;
    message = byHand ? 'pair.copyByHand' : 'pair.copied';
    draw();
  }

  // ---------- drawing ----------

  function act(key: MessageKey, parent: Element, action: () => void, className = ''): void {
    button(className, t(key), parent).addEventListener('click', action);
  }

  /** The browser's own menu, which the game blocks elsewhere, has "Paste" and "Copy" in it. */
  function textBox(parent: Element, value: string, label: MessageKey): HTMLTextAreaElement {
    const box = el('textarea', 'raf-paste', '', parent);
    box.value = value;
    box.rows = 1;
    box.spellcheck = false;
    box.autocapitalize = 'off';
    box.setAttribute('aria-label', t(label));
    box.addEventListener('contextmenu', (e) => e.stopPropagation());
    return box;
  }

  function pasteRow(parent: Element, label: MessageKey, go: MessageKey): void {
    const row = el('div', 'raf-pair-row', '', parent);
    const box = textBox(row, draft, label);
    box.placeholder = t(label);
    box.addEventListener('input', () => (draft = box.value));
    act(go, row, () => {
      draft = box.value;
      if (draft.trim()) use(draft);
    });
  }

  function messageLine(root: Element): void {
    if (message) el('p', 'raf-notice', t(message), root).setAttribute('role', 'alert');
    if (message === 'pair.fail.reader') act('pair.reload', root, () => window.location.reload(), 'raf-reload');
  }

  /** What pairing tells others about this device. */
  function privacyLine(root: Element): void {
    el('p', 'raf-privacy', t('pair.privacy'), root);
  }

  function renderCode(root: Element): void {
    qrPicture(text, root);
    el('p', '', t(host ? 'pair.showInvitation' : 'pair.showReply', { minutes: OFFER_LIFE }), root);
    if (host) privacyLine(root);
    messageLine(root);
    const row = el('div', 'raf-pair-row', '', root);
    act(host ? 'pair.shareLink' : 'pair.shareReply', row, () => void share(), 'raf-share');
    if (canShare()) act(host ? 'pair.copyLink' : 'pair.copyReply', row, () => void copy(), 'raf-copy');
    if (byHand) textBox(root, text, 'pair.copyByHand').readOnly = true;
    if (host) {
      act('pair.scanReply', row, scan, 'raf-scan');
      pasteRow(root, 'pair.pasteReply', 'pair.useReply');
    } else if (message === 'pair.late') {
      act('pair.newReply', row, () => void connect(), 'raf-new-reply');
      act('pair.again', row, again, 'raf-again');
    }
  }

  function again(): void {
    if (host) return void connect();
    invitation = null;
    reset('enter');
    draw();
  }

  function render(root: HTMLElement): void {
    drawn = true;
    if (scanner) {
      scanner.show(root);
      messageLine(root);
      act('pair.closeCamera', root, () => {
        closeScanner();
        message = null;
        draw();
      }, 'raf-close-camera');
    } else if (step === 'code') renderCode(root);
    else if (step === 'confirm') {
      el('p', '', t('pair.confirm'), root);
      privacyLine(root);
      const row = el('div', 'raf-pair-row', '', root);
      act('pair.useInvitation', row, () => void connect(), 'raf-join');
      act('pair.cancel', row, decline, 'raf-cancel');
    }
    else if (step === 'enter') {
      el('p', '', t('pair.enter'), root);
      messageLine(root);
      act('pair.scanInvitation', root, scan, 'raf-scan');
      pasteRow(root, 'pair.pasteInvitation', 'pair.useInvitation');
    } else if (step === 'failed') {
      messageLine(root);
      act('pair.again', root, again, 'raf-again');
    } else {
      el('p', '', t(step === 'making' ? 'pair.making' : 'pair.joining'), root);
      if (host && step === 'making') privacyLine(root);
    }
  }

  void preload();
  if (host) void connect();
  else if (opened !== undefined) useInvitation(opened);
  return {
    render,
    stop() {
      drawn = false;
      reset('enter');
    },
  };
};

const canShare = () => typeof navigator.share === 'function';
