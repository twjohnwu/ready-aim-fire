import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t } from '../src/i18n';
import { createUi } from '../src/ui';
import type { AudioHandlers } from '../src/ui/audio';
import { install, type FakeElement } from './fakedom';
import { sheet } from './sheet';

let page: ReturnType<typeof install>;
let root: FakeElement;

const send = (target: FakeElement, type: string, fields: object = {}) => page.send(target, type, { ...fields });
const press = (target: FakeElement) => page.press(target);
/** A finger: its click comes after the release, and goes to what is on top under it by then. */
const touch = (target: FakeElement, under: () => FakeElement) => page.touch(target, under);
const key = (target: FakeElement, code: string, fields = {}) => page.key(code, fields, target);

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
  const newMatch = root.all('raf-settings-quit')[0];
  return { ui, did, other, tools, opener, newMatch, panel, heading, backdrop: panel.parent!, soundSwitch, musicSwitch, close, soundSlider, musicSlider };
}
function drag(slider: FakeElement, value: number): void {
  slider.value = String(value);
  send(slider, 'input');
}

beforeEach(() => {
  page = install();
  root = page.root;
  setLang('en-US');
});
afterEach(() => {
  setLang('zh-TW');
  page.reset();
  vi.unstubAllGlobals();
});

describe('the sound group of the settings', () => {
  it('is behind the Settings button, which has taken the place of three', () => {
    const { tools } = setup();
    expect(tools.children.filter((n) => !n.classes().includes('raf-paused-label')).map((n) => n.attributes['aria-label'] ?? n.textContent)).toEqual([t('tool.settings'), t('pvp.switchSide')]);
  });

  it('opens and closes, and gives the focus back to the keyboard', () => {
    const { opener, backdrop, close, soundSwitch } = setup();
    expect(backdrop.hidden).toBe(true);
    // Closed by a pointer, the gear does not keep the focus: Enter and Space would go to it (`ownKeys`).
    const ways: [() => void, FakeElement | null][] = [
      [() => touch(close, () => root), null], [() => press(backdrop), null],
      // Also where no click comes after the release.
      [() => page.release(close), null], [() => { opener.focus(); page.release(opener); }, null],
      [() => key(soundSwitch, 'Escape'), opener], [() => send(close, 'click', { detail: 0 }), opener],
    ];
    for (const [leave, focused] of ways) {
      press(opener);
      expect([backdrop.hidden, page.focused]).toEqual([false, soundSwitch]);
      leave();
      expect([backdrop.hidden, page.focused]).toEqual([true, focused]);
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
      const node = root.appendChild(page.document.createElement('a'));
      const activated = vi.fn();
      node.addEventListener('click', activated);
      return { node, activated };
    }
    const dialog = (name: string) => root.all().find((n) => n.attributes['aria-label'] === name && n.attributes.role)!;
    const buttonsOf = (panel: FakeElement) => panel.all().filter((n) => n.tag === 'button');

    type Panel = ReturnType<typeof setup>;
    /** Each dialog with the number of its buttons that close it, and how it is opened. */
    const DIALOGS: [string, number, (panel: Panel) => { backdrop: FakeElement; buttons: FakeElement[] }][] = [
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
      ['the question before a new match', 2, ({ ui, opener, newMatch, backdrop: settings }) => {
        ui.showHud();
        touch(opener, () => settings);
        touch(newMatch, () => dialog(t('confirm.quit')));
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
      const { ui, opener, newMatch, other } = setup();
      ui.showHud();
      // press() sends no click to a button whose dialog the release has hidden; one that comes all the same
      // must not act again.
      const clickAnyway = (node: FakeElement) => {
        for (const type of ['pointerdown', 'pointerup', 'click']) send(node, type);
      };
      for (const leave of [press, clickAnyway, (node: FakeElement) => void send(node, 'click', { detail: 0 })]) {
        other.mockClear();
        press(opener);
        press(newMatch);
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

  it('forgets a press beside it as it closes: a click there with no press of its own leaves it open', () => {
    const { opener, backdrop } = setup();
    press(opener);
    press(backdrop);
    expect(backdrop.hidden).toBe(true);
    send(opener, 'click', { detail: 0 }); // open again, with the keyboard
    send(backdrop, 'click');
    expect(backdrop.hidden).toBe(false);
  });

  it('keeps the focus inside, and the keys away from the match, which waits', () => {
    const { ui, opener, soundSwitch, close, other } = setup();
    ui.showHud();
    press(opener);
    expect(ui.paused()).toBe(true);
    expect(page.focused).toBe(soundSwitch); // where it starts, so the way back below is a real move
    key(soundSwitch, 'Tab', { shiftKey: true });
    expect(page.focused).toBe(close);
    expect(key(close, 'Tab').defaultPrevented).toBe(true);
    expect(page.focused).toBe(soundSwitch);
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
    const { did, opener, backdrop, soundSwitch, musicSwitch, soundSlider, musicSlider } = setup();
    press(opener);
    expect(backdrop.hidden).toBe(false);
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
    expect([first.soundSwitch.attributes['aria-label'], first.musicSwitch.attributes['aria-label']]).toEqual(['Sound off', 'Music off']);
    expect(first.heading.textContent).toBe('Audio off');
    press(first.opener);
    expect(first.backdrop.hidden).toBe(false);
    press(first.musicSwitch);
    expect([first.musicSwitch.attributes['aria-label'], first.heading.textContent]).toEqual(['Music on', 'Audio']);
    drag(first.musicSlider, 0);
    expect(first.heading.textContent).toBe('Audio off');
    setLang('zh-TW');
    expect([first.musicSwitch.attributes['aria-label'], first.heading.textContent]).toEqual(['音樂開', '聲音關']);
    expect(first.soundSlider.attributes['aria-label']).toBe('音效音量');
  });

  it.each([['en-US', ['Sound', 'Music'], ['Sound on', 'Sound off', 'Music on', 'Music off']],
    ['zh-TW', ['音效', '音樂'], ['音效開', '音效關', '音樂開', '音樂關']]] as const)(
    'has one round button with a picture after each name, crossed out while it is off, in %s', (lang, names, [soundOn, soundOff, musicOn, musicOff]) => {
      const { did, opener, panel, soundSwitch, musicSwitch } = setup();
      setLang(lang);
      send(opener, 'click', { detail: 0 });
      const rows = panel.all('raf-audio-row');
      expect(rows.map((n) => n.children[0].textContent)).toEqual(names);
      expect(rows.map((n) => n.all('raf-btn'))).toEqual([[soundSwitch], [musicSwitch]]);
      expect([soundSwitch.all('raf-art-speaker').length, musicSwitch.all('raf-art-note').length]).toEqual([1, 1]);
      const state = (node: FakeElement) => [node.attributes['aria-label'], node.classes().includes('raf-off'), node.textContent];
      const byKey = (node: FakeElement) => void send(node, 'click', { detail: 0 });
      for (const [node, on, off] of [[soundSwitch, soundOn, soundOff], [musicSwitch, musicOn, musicOff]] as const) {
        for (const act of [press, byKey]) {
          expect(state(node)).toEqual([on, false, '']);
          act(node);
          expect(state(node)).toEqual([off, true, '']);
          expect(node.svgs()).toBe(1); // the same picture, under the ring
          act(node);
        }
        expect(state(node)).toEqual([on, false, '']);
      }
      expect(did).toEqual([...[true, false, true, false].map((v) => ['muted', v]), ...[false, true, false, true].map((v) => ['music', v])]);
    },
  );

  it('shows the ring only over what is off, on a button no smaller than a finger', () => {
    const rule = (selector: string) => sheet().split(`\n${selector} {`)[1]?.split('}')[0] ?? '';
    const { soundSwitch } = setup();
    expect(soundSwitch.all('raf-art')[0].innerHTML.match(/<g class="raf-ban">/g)).toHaveLength(1);
    expect(rule('.raf-audio-switch:not(.raf-off) .raf-ban')).toMatch(/display: none;/);
    expect(rule('.raf-audio-switch')).toMatch(/flex: none;[^]*border-radius: 50%;/);
    expect(rule('.raf-audio-switch')).not.toMatch(/(width|height):/); // the 48px of every button stand
    expect(rule('.raf-btn')).toMatch(/min-width: 48px;\s*min-height: 48px;/);
    expect(rule('.raf-audio-name')).toMatch(/white-space: nowrap;/);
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
