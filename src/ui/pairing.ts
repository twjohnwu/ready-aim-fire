// Where two devices find each other: the host shows an invitation, the guest answers with a reply,
// and the host takes the reply back in. Both are codes to scan, share or paste.
import { t, type MessageKey } from '../i18n';
import { browserOf, traceLines, type Reach, type Report } from '../net/diagnose';
import type { Link, Role } from '../net/link';
import { canDial, Dial, DialError, readCode, type DialFault } from '../net/rtc';
import { codeIn, invitationLink, rulesKey, takeInvitation, type Signal } from '../net/signal';
import { button, el } from './dom';
import { qrPicture } from './qr';
import { holdCamera, preload, startScanner, type Scanner } from './scanner';

/** What is under the heading of the "Host a match" or "Join a match" screen while it is open. */
export interface Pairing {
  /** Draws into the empty screen; called again after a language change and after redraw(). */
  render(root: HTMLElement): void;
  /** The player went back before there was a link. Not called once onLink() has been. */
  stop(): void;
  /** The screen is covered for a while: a camera that is scanning rests, the rest goes on. */
  suspend(cover: Cover): void;
  /**
   * That cover is gone. Once none is left, a scan that rested goes on, unless it has become pointless meanwhile,
   * and the screen is drawn again.
   */
  resume(cover: Cover): void;
}

/** What hides the screen: the guidebook, drawn in its place, or the prompt to turn the phone, which lies over it. */
export type Cover = 'guide' | 'rotate';

/**
 * Calls onLink once, with an open link; the screen closes and the session begins.
 * invitation: the code of the link the guest's page was opened with.
 * leave: the player turned an invitation down; back to the title.
 * clock: in ms, from any start.
 */
export type CreatePairing = (
  role: Role, onLink: (link: Link) => void, redraw: () => void, invitation?: string, leave?: () => void,
  clock?: () => number,
) => Pairing;

/** How long an invitation is good for: the way back to the host closes when nobody uses it. */
export const OFFER_LIFE = 5; // minutes
/** How long a reply is good for: a browser that hears nothing from the host for much longer closes the connection. */
export const REPLY_LIFE = 3; // minutes
/** An expired reply is no longer shown, but a host that has just used it may get through for this long. */
export const REPLY_GRACE = 60; // s
/** How long the host's browser may take to read the reply. */
export const APPLY_LIMIT = 10; // s
/** How long the two may take to reach each other once the host has the reply, whatever the browser says before. */
export const JOIN_LIMIT = 60; // s
/**
 * After this long without a link the guest is told what may be wrong. The browser gives up much earlier,
 * but a host that uses the reply after that still gets through.
 */
export const GUEST_NOTICE = 60; // s

/**
 * A clock for deadlines. Some browsers stop performance.now() while the phone sleeps, and Date.now() may be set
 * back: this one goes by whichever has gone on further.
 */
export function createClock(): () => number {
  let [steady, wall, total] = [performance.now(), Date.now(), 0];
  return () => {
    const next = [performance.now(), Date.now()];
    total += Math.max(next[0] - steady, next[1] - wall, 0);
    [steady, wall] = next;
    return total;
  };
}

/** The text beside the code counts as being scrolled until it has been still for this long. */
export const STILL = 500; // ms

/**
 * enter: the guest has no invitation yet. confirm: it has one, and nothing has been contacted for it.
 * code: the own code is on the screen. joining: the host has the reply.
 */
type Step = 'enter' | 'confirm' | 'making' | 'code' | 'joining' | 'failed';

export const createPairing: CreatePairing = (role, onLink, redraw, opened, leave, clock = createClock()) => {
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
  /** One that has failed and is only kept until the browser has told what happened. */
  let ending: Dial | null = null;
  /** Tells the camera's question that nobody waits for the answer any more. */
  let asking: AbortController | null = null;
  let scanner: Scanner | null = null;
  /** What hides the screen now; a scan rests until there is nothing. */
  const covers = new Set<Cover>();
  let resting = false;
  /** Turns the camera off that is on for the sake of the connection. */
  let release: (() => void) | null = null;
  /** Whether the camera was allowed when the own code was made. */
  let allowed = false;
  /** How the try to connect stood when the browser gave up, or when the player is told. */
  let report: Report | null = null;
  /** What became of copying the details. */
  let detailsNote: MessageKey | null = null;
  /** The text beside the code, which scrolls by itself. */
  let side: HTMLElement | null = null;
  let scrolledAt = 0;
  /** Something new stands at the top of that text. */
  let toTop = false;
  let stillTimer: ReturnType<typeof setTimeout> | undefined;
  /** The guest is told that nothing has connected; the reply stays on the screen all the same. */
  let late = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether it is too late for a link, or for a reply. The timers may be late: they stand still while the phone sleeps. */
  let expired = () => false;
  /** Goes up with every new start; what belongs to an earlier one no longer counts. */
  let turn = 0;
  let drawn = false;

  function draw(): void {
    if (!drawn) return;
    const top = side?.scrollTop ?? 0;
    redraw();
    if (side) side.scrollTop = top;
  }

  /** For what comes by itself: drawing anew would stop the text under the player's finger. */
  function drawWhenStill(): void {
    clearTimeout(stillTimer);
    if (side && Date.now() - scrolledAt < STILL) {
      stillTimer = setTimeout(drawWhenStill, STILL);
      return;
    }
    if (side && toTop) side.scrollTop = 0;
    toTop = false;
    draw();
  }

  function tell(key: MessageKey | null): void {
    if (key === message) return; // the camera reads the same code again and again
    message = key;
    draw();
  }

  function closeCamera(): void {
    scanner?.stop();
    release?.();
    scanner = release = null;
    resting = false;
  }

  function deadlineIn(ms: number): () => boolean {
    const end = clock() + ms;
    return () => clock() >= end;
  }

  function clearTimers(): void {
    for (const each of [timer, noticeTimer, stillTimer]) clearTimeout(each);
  }

  function reset(next: Step): void {
    turn++;
    dial?.close();
    ending?.close();
    asking?.abort();
    dial = ending = asking = null;
    expired = () => false;
    clearTimers();
    toTop = late = false;
    closeCamera();
    step = next;
    message = report = detailsNote = null;
    text = draft = '';
    byHand = false;
  }

  /** The two did not find each other, as opposed to a wrong code or browser. */
  const unreached = (key: MessageKey | null) => key === 'pair.fail.connect' || key === 'pair.fail.replyStale';

  function fail(key: MessageKey): void {
    const ended = unreached(key) ? dial : null;
    const last = ended && lastReport(ended);
    if (ended) dial = null; // closed below: a closed connection has nothing to tell
    reset('failed');
    report = last;
    tell(key);
    if (!ended || !last) return;
    ended.stopRecording();
    ending = ended;
    void measure(ended, last).then(() => ended.close());
  }

  /** The time of the own code is over. */
  function expire(): void {
    if (host) return fail('pair.fail.stale');
    const from = dial;
    if (!from || from.over || expired()) return fail('pair.fail.replyStale');
    clearTimers();
    report = lastReport(from);
    step = 'failed';
    message = 'pair.fail.replyStale';
    detailsNote = null;
    draw();
    void measure(from, report);
    timer = setTimeout(hangUp, REPLY_GRACE * 1000);
  }

  /** Ends what may still have come after expire(); the screen has said it all. */
  function hangUp(): void {
    clearTimeout(timer);
    dial?.close();
    dial = null;
  }

  /** The states are those of the failure, if there was one before; the rest is as of now. */
  function lastReport(from: Dial): Report {
    const now = from.report();
    if (!report) return now;
    const { ice, connection, stats } = report;
    return connection === 'failed' ? { ...now, ice, connection, stats } : { ...now, stats };
  }

  async function measure(from: Dial, into: Report): Promise<void> {
    into.stats.push(await from.stats());
    if (report?.stats === into.stats && (late || step === 'failed')) drawWhenStill();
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
      // Before there is a connection: it is made with the addresses the page may know of by then.
      asking = new AbortController();
      const off = canDial() ? await holdCamera(asking.signal) : null;
      if (mine !== turn) return off?.();
      release = off;
      allowed = off !== null;
      const next = new Dial(role, {
        onLink(link) {
          if (mine !== turn) return link.close();
          if (expired()) {
            link.close();
            return fail(host ? 'pair.fail.connect' : 'pair.fail.replyStale');
          }
          turn++;
          clearTimers();
          closeCamera();
          onLink(link);
        },
        onFail(over) {
          if (mine !== turn) return;
          if (step === 'failed') return over ? hangUp() : undefined; // after expire()
          if (over || (host && step !== 'joining')) return fail('pair.fail.connect');
          // Not told yet: the host may have yet to scan the reply, or the two may still meet before JOIN_LIMIT.
          const first = !report;
          report = { ...next.report(), stats: report?.stats ?? [] };
          if (first) void measure(next, report);
          if (late) drawWhenStill();
        },
      });
      dial = next;
      const code = await (invitation ? next.reply(invitation) : next.invite());
      if (mine !== turn) return;
      closeCamera();
      text = host ? invitationLink(window.location.href, code) : code;
      step = 'code';
      const life = (host ? OFFER_LIFE : REPLY_LIFE) * 60_000;
      expired = deadlineIn(host ? life : life + REPLY_GRACE * 1000);
      // The guest's reply ends too: a host that never uses it must not keep the guest waiting.
      timer = setTimeout(expire, life);
      if (!host) noticeTimer = setTimeout(() => tellLate(next), GUEST_NOTICE * 1000);
      draw();
    } catch (error) {
      if (mine === turn) fail(faultOf(error));
    }
  }

  function tellLate(from: Dial): void {
    const first = !report;
    report = lastReport(from);
    if (first) void measure(from, report);
    late = toTop = true;
    drawWhenStill();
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
    if (expired()) return fail('pair.fail.stale');
    const code = codeIn(input);
    try {
      dial.check(code);
    } catch (error) {
      return tell(faultOf(error)); // the right reply may still come
    }
    const mine = turn;
    step = 'joining';
    limit(APPLY_LIMIT); // and no longer that of the invitation, which was in time
    closeCamera();
    message = null;
    draw();
    try {
      await dial.accept(code);
    } catch (error) {
      if (mine === turn) fail(faultOf(error));
      return;
    }
    if (mine !== turn) return;
    if (expired()) return fail('pair.fail.connect');
    limit(JOIN_LIMIT);
  }

  /** The host gives up after this many seconds. */
  function limit(s: number): void {
    clearTimeout(timer);
    timer = setTimeout(() => fail('pair.fail.connect'), s * 1000);
    expired = deadlineIn(s * 1000);
  }

  const use = (input: string) => (host ? void useReply(input) : useInvitation(input));

  function scan(): void {
    message = null;
    startCamera();
    draw();
  }

  /** Under a cover the scan only rests; resume() starts it. */
  function startCamera(): void {
    resting = covers.size > 0;
    if (resting) return;
    scanner = startScanner({
      onText: use,
      onEnd(why, reload) {
        scanner = null;
        message = reload ? 'pair.fail.reader' : why === 'camera' ? 'pair.fail.camera' : null;
        draw();
      },
    });
  }

  async function share(): Promise<void> {
    if (!canShare()) return copy();
    try {
      await navigator.share(host ? { title: 'Ready, Aim, Fire', url: text } : { text });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await copy(); // that one is the player's own no
    }
  }

  /** Whether it is on the clipboard now. */
  async function toClipboard(what: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(what);
      return true;
    } catch {
      return false;
    }
  }

  async function copyDetails(what: string): Promise<void> {
    const mine = turn;
    const done = await toClipboard(what);
    if (mine !== turn) return;
    detailsNote = done ? 'pair.detail.copied' : 'pair.copyByHand';
    draw();
  }

  async function copy(): Promise<void> {
    const mine = turn;
    const done = await toClipboard(text);
    if (mine !== turn || step !== 'code') return;
    byHand = !done;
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

  /** Why the browser asks for the camera now, or will next. */
  function cameraLine(root: Element): void {
    el('p', '', t('pair.whyCamera'), root);
  }

  /** Chrome on Android says nothing when the system keeps it from the local network. */
  function androidLine(root: Element): void {
    if (isAndroid(navigator.userAgent ?? '')) el('p', 'raf-privacy', t('pair.android'), root);
  }

  /** What to try after a failed connection. */
  function steps(of: Report | null, root: Element): void {
    const list = el('ol', 'raf-steps', '', root);
    const suspect = isAndroid(navigator.userAgent ?? '') && of !== null && unheard(of);
    el('li', suspect ? 'raf-notice' : '', t('pair.step.android'), list);
    for (const key of ['pair.step.camera', 'pair.step.vpn', 'pair.step.wifi', 'pair.step.open'] as const) {
      el('li', '', t(key), list);
    }
  }

  const yesNo = (yes: boolean) => t(yes ? 'pair.detail.yes' : 'pair.detail.no');
  const reachText = ({ real, hidden, public: seen, v4, v6 }: Reach) => t('pair.detail.addresses', {
    real, hidden, public: yesNo(seen), v4: yesNo(v4), v6: yesNo(v6),
  });

  /** For the player to read out, photograph or send to whoever looks for the cause. */
  function detailLines(of: Report): { lines: string[]; trace: string } {
    const lines = [t('pair.detail.title')];
    for (const [key, reach] of [['pair.detail.here', of.here], ['pair.detail.there', of.there]] as const) {
      lines.push(t(key, { addresses: reach ? reachText(reach) : t('pair.detail.noCode') }));
      if (reach) lines.push(t('pair.detail.vpn', { count: reach.vpn }));
    }
    lines.push(t('pair.detail.state', { ice: of.ice, connection: of.connection, camera: yesNo(allowed) }), t('pair.detail.trace'));
    const trace = traceLines(of, [browserOf(navigator.userAgent ?? ''), buildLine()]).join('\n');
    return { lines, trace };
  }

  /** What to do about a failed connection comes first, as the details are longer than any screen. */
  function failedRow(of: Report | null, root: Element, ways: [MessageKey, () => void, string][]): void {
    const row = el('div', 'raf-pair-row', '', root);
    for (const [key, action, className] of ways) act(key, row, action, className);
    if (!of) return;
    const { lines, trace } = detailLines(of);
    act('pair.detail.copy', row, () => void copyDetails([...lines, trace].join('\n')), 'raf-copy-details');
    if (detailsNote) el('p', '', t(detailsNote), root).setAttribute('role', 'status');
  }

  function details(of: Report, root: Element): void {
    const { lines, trace } = detailLines(of);
    const block = el('div', 'raf-details', '', root);
    block.addEventListener('contextmenu', (e) => e.stopPropagation()); // it has "Copy" in it, as for the text box
    for (const line of lines) el('p', '', line, block);
    el('pre', 'raf-trace', trace, block);
  }

  function renderCode(screen: Element): void {
    qrPicture(text, screen);
    const root = (side = el('div', 'raf-pair-side', '', screen));
    root.addEventListener('scroll', () => (scrolledAt = Date.now()));
    if (late && report) {
      el('p', 'raf-notice raf-late', t('pair.late'), root).setAttribute('role', 'alert');
      failedRow(report, root, [
        ['pair.newInvitation', again, 'raf-again'], ['pair.newReply', () => void connect(), 'raf-new-reply'],
      ]);
      steps(report, root);
      details(report, root);
    }
    el('p', '', t(host ? 'pair.showInvitation' : 'pair.showReply', { minutes: OFFER_LIFE, reply: REPLY_LIFE }), root);
    if (host) privacyLine(root);
    if (!late) androidLine(root); // else it is above, among the steps
    messageLine(root);
    const row = el('div', 'raf-pair-row', '', root);
    act(host ? 'pair.shareLink' : 'pair.shareReply', row, () => void share(), 'raf-share');
    if (canShare()) act(host ? 'pair.copyLink' : 'pair.copyReply', row, () => void copy(), 'raf-copy');
    if (byHand) textBox(root, text, 'pair.copyByHand').readOnly = true;
    if (host) {
      act('pair.scanReply', row, scan, 'raf-scan');
      pasteRow(root, 'pair.pasteReply', 'pair.useReply');
    } else if (!late) act('pair.newReply', row, () => void connect(), 'raf-new-reply');
  }

  function again(): void {
    if (host) return void connect();
    invitation = null;
    reset('enter');
    draw();
  }

  function render(root: HTMLElement): void {
    drawn = true;
    side = null;
    if (scanner) {
      scanner.show(root);
      messageLine(root);
      act('pair.closeCamera', root, () => {
        closeCamera();
        message = null;
        draw();
      }, 'raf-close-camera');
    } else if (step === 'code') renderCode(root);
    else if (step === 'confirm') {
      el('p', '', t('pair.confirm'), root);
      cameraLine(root);
      privacyLine(root);
      androidLine(root);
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
      failedRow(report, root, [['pair.again', again, 'raf-again']]);
      if (unreached(message)) steps(report, root);
      if (report) details(report, root);
    } else {
      el('p', '', t(step === 'making' ? 'pair.making' : 'pair.joining'), root);
      if (step === 'making') cameraLine(root);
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
    suspend(cover) {
      covers.add(cover);
      if (!scanner) return;
      scanner.stop();
      scanner = null;
      resting = true;
    },
    resume(cover) {
      covers.delete(cover);
      if (covers.size > 0 || !resting) return;
      startCamera();
      draw();
    },
  };
};

export const isAndroid = (userAgent: string): boolean => userAgent.includes('Android');

/** Whether the browser said, all the while, that no check was answered and none came in. */
function unheard({ samples }: Report): boolean {
  const told = samples.map((s) => s.checks).filter((checks) => checks.some((n) => n !== null));
  return told.length > 0 && told.every(([, answered, received]) => answered === 0 && received === 0);
}

/** Tells two pictures of the details apart, or that they belong together. */
function buildLine(): string {
  const build = typeof __BUILD_VERSION__ === 'undefined' ? 'dev' : `${__BUILD_VERSION__}, ${__BUILD_TIME__.slice(0, 16)}Z`;
  return `build ${build}, rules ${rulesKey()}`;
}

const canShare = () => typeof navigator.share === 'function';
