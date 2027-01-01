// The stand-in DOM that UI tests share: as much of one as src/ui touches, strict about what a browser does.
// Events go down and up again through the tree, listeners are really removed, and a node that was taken out
// of the page hears nothing from the window and keeps no focus.
import { vi } from 'vitest';

type Listener = (event: FakeEvent) => void;
/** What can be set on an event that is sent; the rest has the values of a first finger. */
type Fields = Record<string, unknown>;

export interface FakeEvent {
  type: string;
  target: FakeTarget;
  currentTarget: FakeTarget;
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  detail: number;
  code: string;
  repeat: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

interface Held {
  type: string;
  run: Listener;
  capture: boolean;
  passive: boolean;
  once: boolean;
}

type Options = boolean | { capture?: boolean; passive?: boolean; once?: boolean };
const captures = (options?: Options) => options === true || (typeof options === 'object' && !!options.capture);

/** What takes listeners: the window, and every node. */
export class FakeTarget {
  listeners: Held[] = [];
  parentNode: FakeTarget | null = null;

  addEventListener(type: string, run: Listener, options?: Options): void {
    const capture = captures(options);
    // As in a browser, the same listener is not held twice.
    if (this.listeners.some((l) => l.type === type && l.run === run && l.capture === capture)) return;
    const { passive = false, once = false } = typeof options === 'object' ? options : {};
    this.listeners.push({ type, run, capture, passive, once });
  }

  removeEventListener(type: string, run: Listener, options?: Options): void {
    const at = this.listeners.findIndex((l) => l.type === type && l.run === run && l.capture === captures(options));
    if (at >= 0) this.listeners.splice(at, 1);
  }
}

// ---------- nodes ----------

/** The parts of a simple selector: a tag, classes and attributes; a list of them by commas. Nothing else. */
function selects(node: FakeElement, selector: string): boolean {
  return selector.split(',').some((one) => {
    const simple = /^([a-z][\w-]*)?((?:\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/i.exec(one.trim());
    if (!simple || !one.trim()) throw new Error(`fakedom: selector not supported: ${one}`);
    const [, tag, rest] = simple;
    if (tag && tag !== node.tag) return false;
    return [...rest.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, name, attribute, value]) => {
      if (name) return node.classList.contains(name);
      return value === undefined ? node.hasAttribute(attribute) : node.getAttribute(attribute) === value;
    });
  });
}

export class FakeElement extends FakeTarget {
  children: FakeElement[] = [];
  className = '';
  hidden = false;
  disabled = false;
  inert = false;
  value = '';
  type = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 800;
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, unknown> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
    getPropertyValue(name: string): string;
  } = {
    setProperty(name: string, value: string) {
      this[name] = value;
    },
    removeProperty(name: string) {
      delete this[name];
    },
    getPropertyValue(name: string) {
      return String(this[name] ?? '');
    },
  };
  /** Its own place on the page, in place of the one that all have (PageOptions.rect). */
  box: { left: number; top: number; width: number; height: number } | null = null;
  private own = '';
  private html = '';

  constructor(readonly tag: string, private readonly page: Page) {
    super();
  }

  classes = () => this.className.split(' ').filter((n) => n);
  classList = {
    add: (...names: string[]) => names.forEach((name) => this.classList.toggle(name, true)),
    remove: (...names: string[]) => names.forEach((name) => this.classList.toggle(name, false)),
    toggle: (name: string, on = !this.classList.contains(name)) => {
      if (on !== this.classList.contains(name)) {
        this.className = (on ? [...this.classes(), name] : this.classes().filter((n) => n !== name)).join(' ');
      }
      return on;
    },
    contains: (name: string) => this.classes().includes(name),
  };

  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.empty();
    this.own = String(text);
  }
  /** Kept as written; it is not read into nodes. */
  get innerHTML(): string {
    return this.html;
  }
  set innerHTML(html: string) {
    this.empty();
    this.html = String(html);
  }
  /** The `<svg` in the markup of this node and of those in it. */
  svgs(): number {
    return this.all().reduce((n, node) => n + node.html.split('<svg').length - 1, 0);
  }
  private empty(): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.own = '';
    this.html = '';
  }

  get parent(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get parentElement(): FakeElement | null {
    return this.parent;
  }
  get isConnected(): boolean {
    return this.parent ? this.parent.isConnected : this.parentNode === this.page.document;
  }
  /** Takes the node from where it is and puts it at `at` among the children. */
  private take(child: FakeElement, at?: number): FakeElement {
    child.remove();
    child.parentNode = this;
    this.children.splice(at ?? this.children.length, 0, child);
    return child;
  }
  appendChild(child: FakeElement): FakeElement {
    return this.take(child);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.take(node);
  }
  prepend(...nodes: FakeElement[]): void {
    nodes.forEach((node, i) => this.take(node, i));
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.empty();
    this.append(...nodes);
  }
  remove(): void {
    const parent = this.parent;
    if (parent) parent.children = parent.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  contains(other: FakeElement | null): boolean {
    for (let at = other; at; at = at.parent) if (at === this) return true;
    return false;
  }

  /** This node and those in it, in document order; with a name, those of that class. */
  all(name?: string): FakeElement[] {
    const own = name === undefined || this.classList.contains(name) ? [this as FakeElement] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.all().slice(1).filter((node) => selects(node, selector));
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  matches(selector: string): boolean {
    return selector === ':focus-visible' ? this.page.focused === this : selects(this, selector);
  }
  closest(selector: string): FakeElement | null {
    return selects(this, selector) ? this : (this.parent?.closest(selector) ?? null);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }
  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  /** As in a browser, what is not shown, not in the page, disabled or inert does not take the focus. */
  focus(): void {
    if (!this.isConnected || this.disabled) return;
    for (let at: FakeElement | null = this; at; at = at.parent) if (at.hidden || at.inert) return;
    this.page.lastFocused = this;
  }
  blur(): void {
    if (this.page.lastFocused === this) this.page.lastFocused = null;
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  /** As in a browser, moved by the `translate(…px, …px)` of its own style and of those of all that it is in; no other transform counts. */
  getBoundingClientRect() {
    let { left = 0, top = 0, width, height }: { left?: number; top?: number; width: number; height: number } = this.box ?? this.page.rect;
    for (let at: FakeElement | null = this; at; at = at.parent) {
      const [, x, y] = /^translate\((-?[\d.]+)px, (-?[\d.]+)px\)$/.exec(String(at.style.transform ?? '')) ?? [];
      left += Number(x ?? 0);
      top += Number(y ?? 0);
    }
    return { left, top, right: left + width, bottom: top + height, width, height };
  }
  getContext(): null {
    return null;
  }
}

class FakeDocument extends FakeTarget {
  hidden = false;
  fullscreenEnabled = true;
  fullscreenElement: unknown = null;
  documentElement: FakeElement;
  body: FakeElement;

  constructor(private readonly page: Page) {
    super();
    this.documentElement = new FakeElement('html', page);
    this.documentElement.parentNode = this;
    this.body = this.documentElement.appendChild(new FakeElement('body', page));
  }

  get activeElement(): FakeElement {
    return this.page.focused ?? this.body;
  }
  createElement = (tag: string) => new FakeElement(tag, this.page);
  createElementNS = (_ns: string, tag: string) => new FakeElement(tag, this.page);
  createTextNode = (text: string) => Object.assign(new FakeElement('#text', this.page), { textContent: text });
}

// ---------- the page ----------

export interface PageOptions {
  /** The box of every element; it begins at 0 0 unless `top` says otherwise. */
  rect?: { width: number; height: number; top?: number };
  /** What prefers-reduced-motion says: by default yes, so that a press acts at once. */
  reducedMotion?: () => boolean;
  /** In place of the media queries that answer only the question of reduced motion. */
  matchMedia?: (query: string) => unknown;
  setTimeout?: (run: () => void, ms?: number) => unknown;
  clearTimeout?: (id?: never) => void;
  search?: string;
  userAgent?: string;
  touchPoints?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

const FRAME = 1000 / 60; // ms

class Page {
  lastFocused: FakeElement | null = null;
  rect: { width: number; height: number; top?: number };
  document: FakeDocument;
  window: FakeTarget & Record<string, unknown>;
  /** Where the overlay is put: in the body of the page. */
  root: FakeElement;
  private queued: ((time: number) => void)[] = [];
  private now = 0;

  constructor(options: PageOptions) {
    const reduced = options.reducedMotion ?? (() => true);
    this.rect = options.rect ?? { width: 100, height: 50 };
    this.document = new FakeDocument(this);
    this.root = this.document.body.appendChild(new FakeElement('div', this));
    this.window = Object.assign(new FakeTarget(), {
      setTimeout: options.setTimeout ?? setTimeout,
      clearTimeout: options.clearTimeout ?? clearTimeout,
      matchMedia: options.matchMedia ?? ((query: string) => ({
        matches: query.includes('reduced-motion') && reduced(), addEventListener() {}, removeEventListener() {},
      })),
      location: { search: options.search ?? '' },
    }) as unknown as FakeTarget & Record<string, unknown>;
  }

  /** The element with the focus; none if it has been taken out of the page since. */
  get focused(): FakeElement | null {
    return this.lastFocused?.isConnected ? this.lastFocused : null;
  }

  /** Sends an event down from the window to `target`, for the listeners that capture, and up again for the others. */
  send = (target: FakeTarget, type: string, fields: Fields = {}): FakeEvent => {
    let stopped = false;
    let halted = false;
    let passive = false;
    const event: FakeEvent = Object.assign({
      type, target, currentTarget: target, button: 0, pointerId: 1,
      clientX: Math.min(10, this.rect.width / 2), clientY: Math.min(10, this.rect.height / 2),
      detail: 1, code: '', repeat: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
      defaultPrevented: false,
      preventDefault: () => void (passive || (event.defaultPrevented = true)),
      stopPropagation: () => void (stopped = true),
      stopImmediatePropagation: () => void (stopped = halted = true),
    }, fields);
    const up: FakeTarget[] = [];
    for (let at: FakeTarget | null = target; at; at = at.parentNode) up.push(at);
    if (up.at(-1) === this.document) up.push(this.window);
    for (const [nodes, capture] of [[[...up].reverse(), true], [up, false]] as const) {
      for (const node of nodes) {
        if (stopped) break;
        event.currentTarget = node;
        for (const held of [...node.listeners]) {
          if (halted || held.type !== type || held.capture !== capture || !node.listeners.includes(held)) continue;
          if (held.once) node.removeEventListener(type, held.run, capture);
          passive = held.passive;
          held.run(event);
          passive = false;
        }
      }
    }
    return event;
  };

  /** Why a user cannot press the node, if they cannot. */
  private unpressable(node: FakeTarget): 'detached' | 'disabled' | 'hidden' | '' {
    if (!(node instanceof FakeElement)) return '';
    if (!node.isConnected) return 'detached';
    if (node.disabled) return 'disabled';
    for (let at: FakeElement | null = node; at; at = at.parent) if (at.hidden) return 'hidden';
    return '';
  }
  /**
   * A user cannot press what is detached, hidden or disabled; a test that wants the raw events has `send`.
   * There is no layout here, so a press on what another element covers, or on what is `inert`, is not refused: the test has to know.
   */
  private pressable(node: FakeTarget): void {
    const why = this.unpressable(node);
    if (!why) return;
    const { tag, className } = node as FakeElement;
    throw new Error(`fakedom: a user cannot press a ${why} element: <${tag} class="${className}">`);
  }
  /** Pointer down and up, on one node, with no click after them. */
  release = (node: FakeTarget, fields: Fields = {}): void => {
    this.pressable(node);
    for (const type of ['pointerdown', 'pointerup']) this.send(node, type, fields);
  };
  /** The click after a release; none, as in a browser, if its target can no longer be pressed by then. */
  private released(target: FakeTarget, fields: Fields = {}): FakeEvent | null {
    return this.unpressable(target) ? null : this.send(target, 'click', fields);
  }
  /** Pointer down, up and the click, on one node; null if the release left no click to send. */
  press = (node: FakeTarget): FakeEvent | null => {
    this.release(node);
    return this.released(node);
  };
  /** A finger: its click comes after the release, and goes to what is on top under it by then. */
  touch = (node: FakeTarget, under: () => FakeTarget = () => node): void => {
    const finger = { pointerType: 'touch' };
    this.release(node, finger);
    this.released(under(), finger);
  };
  /** As the keyboard presses a button. */
  click = (node: FakeTarget): FakeEvent => {
    this.pressable(node);
    return this.send(node, 'click', { detail: 0 });
  };
  /** A key goes down, on what has the focus unless another target is named: one that a user could press. */
  key = (code: string, fields: Fields = {}, target?: FakeTarget): FakeEvent => {
    if (target) this.pressable(target);
    return this.send(target ?? this.document.activeElement, 'keydown', { code, ...fields });
  };

  requestAnimationFrame = (run: (time: number) => void): number => this.queued.push(run);
  /** Runs what waits for each of the next n frames. */
  frames = (n: number): void => {
    for (let i = 0; i < n; i++) {
      this.now += FRAME;
      for (const run of this.queued.splice(0)) run(this.now);
    }
  };

  /** Empties the page: its nodes, its listeners, the focus and the frames that wait. */
  reset = (): void => {
    this.root.replaceChildren();
    for (const target of [this.window, this.document, this.document.documentElement, this.document.body, this.root]) {
      target.listeners = [];
    }
    this.lastFocused = null;
    this.queued = [];
    this.now = 0;
  };
}

/** A new page, with its globals stubbed; vi.unstubAllGlobals() takes them away again. */
export function install(options: PageOptions = {}): Page {
  const page = new Page(options);
  vi.stubGlobal('window', page.window);
  vi.stubGlobal('document', page.document);
  vi.stubGlobal('location', page.window.location);
  vi.stubGlobal('navigator', { userAgent: options.userAgent ?? '', maxTouchPoints: options.touchPoints ?? 0, language: 'en-US' });
  vi.stubGlobal('localStorage', options.storage ?? { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('requestAnimationFrame', page.requestAnimationFrame);
  return page;
}
