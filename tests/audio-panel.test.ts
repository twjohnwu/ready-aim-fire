import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t } from '../src/i18n';
import { createUi } from '../src/ui';
import type { AudioHandlers } from '../src/ui/audio';

// ---------- as much of a DOM as the overlay needs, with events that bubble ----------

class Element {
  children: Element[] = [];
  parent: Element | null = null;
  className = '';
  hidden = false;
  disabled = false;
  value = '';
  type = '';
  own = '';
  attributes: Record<string, string> = {};
  style = { setProperty() {}, removeProperty() {} };
  dataset = {};
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 800;
  listeners: [string, (e: unknown) => void, unknown][] = [];
  constructor(readonly tag: string) {}
  classList = {
    add: (name: string) => void (this.className += ` ${name}`), remove() {},
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(' ').filter((n) => n && n !== name);
      this.className = [...names, ...(on ? [name] : [])].join(' ');
    },
    contains: (name: string) => this.className.split(' ').includes(name),
  };
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.children = [];
    this.own = text;
  }
  appendChild(child: Element) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: Element[]) {
    for (const node of nodes) this.appendChild(node);
  }
  prepend(node: Element) {
    this.appendChild(node);
  }
  replaceChildren(...nodes: Element[]) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  addEventListener(type: string, run: (e: unknown) => void, options?: unknown) {
    // As in a browser, the same listener is not held twice.
    if (this.listeners.some(([t, r, o]) => t === type && r === run && captures(o) === captures(options))) return;
    this.listeners.push([type, run, options]);
  }
  removeEventListener(type: string, run: (e: unknown) => void, options?: unknown) {
    const at = this.listeners.findIndex(([t, r, o]) => t === type && r === run && captures(o) === captures(options));
    if (at >= 0) this.listeners.splice(at, 1);
  }
  setPointerCapture() {}
  getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 });
  getContext = () => null;
  closest = () => null;
  matches = () => true;
  focus() {
    focused = this;
  }
  all(): Element[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

const captures = (options: unknown) => options === true || !!(options as { capture?: boolean } | undefined)?.capture;

let focused: Element | null;
let documentNode: Element;
let windowNode: Element;
let root: Element;

/** Sends an event down from the window to `target`, for the listeners that capture, and up again for the others. */
function send(target: Element, type: string, fields: object = {}) {
  let stopped = false;
  const event = {
    type, target, button: 0, pointerId: 1, clientX: 10, clientY: 10, detail: 1, code: '', defaultPrevented: false,
    preventDefault: () => (event.defaultPrevented = true), stopPropagation: () => (stopped = true), ...fields,
  };
  const path: Element[] = [];
  for (let at: Element | null = target; at; at = at.parent) path.push(at);
  const up = [...path, documentNode, windowNode];
  for (const [nodes, capture] of [[[...up].reverse(), true], [up, false]] as const) {
    for (const node of nodes) {
      if (stopped) break;
      for (const [wanted, run, options] of [...node.listeners]) if (wanted === type && captures(options) === capture) run(event);
    }
  }
  return event;
}
function press(target: Element): void {
  for (const type of ['pointerdown', 'pointerup', 'click']) send(target, type);
}
/** A finger: its click comes after the release, and goes to what is on top under it by then. */
function touch(target: Element, under: () => Element): void {
  for (const type of ['pointerdown', 'pointerup']) send(target, type, { pointerType: 'touch' });
  send(under(), 'click', { pointerType: 'touch' });
}
const key = (target: Element, code: string, fields = {}) => send(target, 'keydown', { code, ...fields });

function setup(state = { sound: 100, music: 60, on: true, muted: false }) {
  const did: unknown[] = [];
  const audio: AudioHandlers = {
    sound: { volume: () => state.sound, setVolume: (v) => did.push(['sound', v]), sample: () => did.push('sample') },
    music: {
      on: () => state.on, setOn: (v) => did.push(['music', v]),
      volume: () => state.music, setVolume: (v) => did.push(['musicVolume', v]),
    },
  };
  const other = vi.fn();
  const handlers = new Proxy({ audio, onMute: (m: boolean) => did.push(['muted', m]), pairing: undefined, picture: undefined } as object, {
    get: (own, name) => (name in own ? (own as Record<string | symbol, unknown>)[name] : other),
  });
  const ui = createUi(root as unknown as HTMLElement, handlers as Parameters<typeof createUi>[1]);
  ui.setMuted(state.muted);
  const tools = root.all().find((n) => n.className === 'raf-tools')!;
  const opener = tools.children.find((n) => n.attributes['aria-label'] === 'Settings')!;
  const panel = root.all().find((n) => n.attributes.role === 'dialog' && n.attributes['aria-label'] === 'Settings')!;
  const buttons = panel.all().filter((n) => n.tag === 'button');
  const [soundSwitch, musicSwitch] = buttons;
  const close = buttons.at(-1)!;
  const heading = panel.all().find((n) => n.tag === 'h3')!;
  const [soundSlider, musicSlider] = panel.all().filter((n) => n.tag === 'input');
  return { ui, did, other, tools, opener, panel, heading, backdrop: panel.parent!, soundSwitch, musicSwitch, close, soundSlider, musicSlider };
}
function drag(slider: Element, value: number): void {
  slider.value = String(value);
  send(slider, 'input');
}

beforeEach(() => {
  focused = null;
  documentNode = new Element('#document');
  windowNode = new Element('#window');
  root = new Element('div');
  vi.stubGlobal('window', Object.assign(windowNode, {
    matchMedia: (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {} }), setTimeout, clearTimeout, location: { search: '' },
  }));
  vi.stubGlobal('document', Object.assign(documentNode, {
    createElement: (tag: string) => new Element(tag), createElementNS: (_ns: string, tag: string) => new Element(tag),
    createTextNode: (text: string) => Object.assign(new Element('#text'), { own: text }),
    documentElement: new Element('html'), fullscreenEnabled: true, body: new Element('body'),
  }));
  vi.stubGlobal('navigator', { userAgent: '', maxTouchPoints: 0, language: 'en-US' });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  setLang('en-US');
});
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the sound group of the settings', () => {
  it('is behind the Settings button, which has taken the place of three', () => {
    const { tools } = setup();
    expect(tools.children.map((n) => n.attributes['aria-label'] ?? n.textContent)).toEqual([t('tool.settings'), t('tool.quit'), t('pvp.switchSide')]);
  });

  it('opens and closes, and gives the focus back', () => {
    const { opener, backdrop, close, soundSwitch } = setup();
    expect(backdrop.hidden).toBe(true);
    const ways: (() => void)[] = [
      () => press(close), () => press(backdrop), () => key(soundSwitch, 'Escape'), () => send(close, 'click', { detail: 0 }),
    ];
    for (const leave of ways) {
      press(opener);
      expect([backdrop.hidden, focused]).toEqual([false, soundSwitch]);
      leave();
      expect([backdrop.hidden, focused]).toEqual([true, opener]);
    }
    send(opener, 'click', { detail: 0 }); // with the keyboard
    expect(backdrop.hidden).toBe(false);
  });

  describe.each(['the title', 'a match'])('over %s', (where) => {
    type Panel = ReturnType<typeof setup>;
    /** What lies under a finger on the gear: the panel or what is around it, once it is open. */
    const overGear = ({ backdrop, opener }: Panel) => () => (backdrop.hidden ? opener : backdrop);
    const WAYS: [string, (panel: Panel) => void][] = [
      ['Close', ({ close, backdrop, opener }) => touch(close, () => (backdrop.hidden ? opener.parent! : close))],
      ['Escape', ({ soundSwitch }) => void key(soundSwitch, 'Escape')],
      ['a tap beside it', ({ backdrop }) => touch(backdrop, () => backdrop)],
      ['the gear', (panel) => touch(panel.opener, overGear(panel))],
    ];

    it.each(WAYS)('opens each time a finger taps the gear, 20 times over, closed by %s', (_, leave) => {
      const panel = setup();
      if (where === 'a match') panel.ui.showHud();
      else panel.ui.showTitle();
      const open = () => [!panel.backdrop.hidden, panel.opener.classList.contains('raf-open')];
      const language = panel.panel.all().find((n) => n.className.includes('raf-lang'))!;
      for (let i = 0; i < 20; i++) {
        touch(panel.opener, overGear(panel));
        expect(open(), `opened, ${i}`).toEqual([true, true]);
        if (i % 5 === 1) touch(language, () => language);
        expect(open(), `still open, ${i}`).toEqual([true, true]);
        leave(panel);
        expect(open(), `closed, ${i}`).toEqual([false, false]);
      }
    });

    it('opens after it was closed in every way in turn', () => {
      const panel = setup();
      if (where === 'a match') panel.ui.showHud();
      else panel.ui.showTitle();
      for (const [name, leave] of [...WAYS, ...WAYS].reverse()) {
        touch(panel.opener, overGear(panel));
        expect(panel.backdrop.hidden, `before ${name}`).toBe(false);
        leave(panel);
        expect(panel.backdrop.hidden, name).toBe(true);
      }
    });
  });

  // The click of a finger goes to what is under it once the dialog is gone.
  describe('the click after a tap that closes a dialog', () => {
    /** A button or a link of the screen under a dialog. */
    function behind() {
      const node = root.appendChild(new Element('a'));
      const activated = vi.fn();
      node.addEventListener('click', activated);
      return { node, activated };
    }
    const dialog = (name: string) => root.all().find((n) => n.attributes['aria-label'] === name && n.attributes.role)!;
    const buttonsOf = (panel: Element) => panel.all().filter((n) => n.tag === 'button');

    type Panel = ReturnType<typeof setup>;
    /** Each dialog with the number of its buttons that close it, and how it is opened. */
    const DIALOGS: [string, number, (panel: Panel) => { backdrop: Element; buttons: Element[] }][] = [
      ['Settings', 1, ({ opener, backdrop, close }) => {
        touch(opener, () => backdrop);
        return { backdrop, buttons: [close] };
      }],
      ['the difficulties', 1, ({ ui }) => {
        ui.showTitle();
        press(root.all().find((n) => n.tag === 'button' && n.attributes['aria-label'] === t('levels.title'))!);
        const panel = dialog(t('levels.title'));
        return { backdrop: panel.parent!, buttons: buttonsOf(panel) };
      }],
      ['the question before a new match', 2, ({ ui, tools }) => {
        ui.showHud();
        touch(tools.children[1], () => dialog(t('confirm.quit')));
        const panel = dialog(t('confirm.quit'));
        return { backdrop: panel.parent!, buttons: buttonsOf(panel) };
      }],
    ];

    it.each(DIALOGS)('activates nothing behind %s', (_, count, open) => {
      const panel = setup();
      for (let i = 0; i < count; i++) {
        const { backdrop, buttons } = open(panel);
        const under = behind();
        expect(backdrop.hidden).toBe(false);
        for (const type of ['pointerdown', 'pointerup']) send(buttons[i], type, { pointerType: 'touch' });
        expect(backdrop.hidden).toBe(true);
        const click = send(under.node, 'click', { pointerType: 'touch' });
        expect(under.activated).not.toHaveBeenCalled();
        expect(click.defaultPrevented).toBe(true); // a link is not followed either
        // The next press is its own, and so is its click.
        press(under.node);
        expect(under.activated).toHaveBeenCalledTimes(1);
        under.node.remove();
      }
    });

    it('lets the keyboard through, also when the tap got no click of its own', () => {
      const { opener, backdrop, close } = setup();
      touch(opener, () => backdrop);
      for (const type of ['pointerdown', 'pointerup']) send(close, type); // a second finger sends no click
      const under = behind();
      send(under.node, 'click', { detail: 0 });
      expect(under.activated).toHaveBeenCalledTimes(1);
    });

    it('is no longer owed at the next press, when the release got none', () => {
      const { opener, backdrop } = setup();
      for (const type of ['pointerdown', 'pointerup']) send(opener, type, { pointerType: 'touch' }); // no click follows
      expect(backdrop.hidden).toBe(false);
      const under = behind(); // a button that listens to clicks only
      for (const type of ['pointerdown', 'pointerup']) send(under.node, type, { pointerType: 'touch' });
      send(under.node, 'click', { pointerType: 'touch', detail: 1 });
      expect(under.activated).toHaveBeenCalledTimes(1);
    });

    it('leaves each dialog button acting once', () => {
      const { ui, tools, other } = setup();
      ui.showHud();
      for (const leave of [press, (node: Element) => void send(node, 'click', { detail: 0 })]) {
        other.mockClear();
        press(tools.children[1]);
        leave(buttonsOf(dialog(t('confirm.quit')))[0]);
        expect(other).toHaveBeenCalledTimes(1);
      }
    });
  });

  it('opens at the first tap after one beside it had closed it', () => {
    const { opener, backdrop } = setup();
    for (let i = 0; i < 2; i++) {
      touch(opener, () => backdrop);
      expect(backdrop.hidden, `tap ${i}`).toBe(false);
      touch(backdrop, () => backdrop);
      expect(backdrop.hidden).toBe(true);
    }
  });

  it('stays open when a drag ends beside it', () => {
    const { opener, backdrop, musicSlider } = setup();
    press(opener);
    send(musicSlider, 'pointerdown');
    send(backdrop, 'click');
    expect(backdrop.hidden).toBe(false);
  });

  it('keeps the focus inside, and the keys away from the match, which goes on', () => {
    const { ui, opener, soundSwitch, close, other } = setup();
    ui.showHud();
    press(opener);
    expect(ui.paused()).toBe(false);
    expect(key(close, 'Tab').defaultPrevented).toBe(true);
    expect(focused).toBe(soundSwitch);
    key(soundSwitch, 'Tab', { shiftKey: true });
    expect(focused).toBe(close);
    for (const code of ['Space', 'Enter', 'ArrowLeft', 'KeyW']) {
      expect(key(soundSwitch, code).defaultPrevented, code).toBe(false);
      expect(send(soundSwitch, 'keyup', { code }).defaultPrevented, code).toBe(false);
    }
    expect(ui.stick()).toEqual({ x: 0, y: 0 });
    expect(other).not.toHaveBeenCalled();
    press(close);
    expect(key(root, 'KeyW').defaultPrevented).toBe(true); // the game has them again
  });

  it('hands on each switch and slider at once, with one sample as the effects slider is let go', () => {
    const { did, soundSwitch, musicSwitch, soundSlider, musicSlider } = setup();
    press(soundSwitch);
    press(soundSwitch);
    press(musicSwitch);
    drag(soundSlider, 40);
    drag(soundSlider, 45);
    send(soundSlider, 'change');
    drag(musicSlider, 0);
    send(musicSlider, 'change');
    expect(did).toEqual([
      ['muted', true], ['muted', false], ['music', false], ['sound', 40], ['sound', 45], 'sample', ['musicVolume', 0],
    ]);
    expect(soundSlider.parent!.children.at(-1)!.textContent).toBe('45');
  });

  it('shows what is set, and in the heading when nothing can be heard', () => {
    const first = setup({ sound: 35, music: 80, on: false, muted: true });
    expect([first.soundSlider.value, first.musicSlider.value]).toEqual(['35', '80']);
    expect([first.soundSwitch.textContent, first.musicSwitch.textContent]).toEqual(['Sound off', 'Music off']);
    expect(first.heading.textContent).toBe('Audio off');
    press(first.musicSwitch);
    expect([first.musicSwitch.textContent, first.heading.textContent]).toEqual(['Music on', 'Audio']);
    drag(first.musicSlider, 0);
    expect(first.heading.textContent).toBe('Audio off');
    setLang('zh-TW');
    expect([first.musicSwitch.textContent, first.heading.textContent]).toEqual(['音樂開', '聲音關']);
    expect(first.soundSlider.attributes['aria-label']).toBe('音效音量');
  });

  it('has sliders that the zoom lock leaves to one finger, and not to two', () => {
    const { soundSlider, musicSlider, panel } = setup();
    for (const slider of [soundSlider, musicSlider]) {
      expect(slider).toMatchObject({ type: 'range', min: '0', max: '100', step: '5' });
      for (const type of ['pointerdown', 'pointermove', 'touchstart', 'touchend']) {
        expect(send(slider, type, { touches: [{}] }).defaultPrevented, type).toBe(false);
      }
      expect(send(slider, 'touchmove', { touches: [{}] }).defaultPrevented).toBe(false);
      expect(send(slider, 'touchmove', { touches: [{}, {}] }).defaultPrevented).toBe(true);
    }
    expect(send(panel, 'touchmove', { touches: [{}] }).defaultPrevented).toBe(true);
  });
});
