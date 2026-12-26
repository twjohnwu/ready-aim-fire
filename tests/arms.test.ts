// @ts-expect-error: this project has no types for Node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, ShellId, UiHandlers } from '../src/contract';
import { setLang, t, TABLES, type Lang } from '../src/i18n';
import { SHELLS } from '../src/sim/data';
import { AIM_ART, ARMS_ART, fireArt, SHELL_ART, shellArt } from '../src/ui/arms';
import { createHud, type Hud } from '../src/ui/hud';

/** As much of an element as the HUD touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  innerHTML = '';
  hidden = false;
  disabled = false;
  style = { setProperty: () => {} };
  attributes: Record<string, string> = {};
  private text = '';
  classList = {
    toggle: (name: string, on: boolean) => {
      this.className = [...this.classes().filter((n) => n !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  classes = () => this.className.split(' ');
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = []; // as on a page: what was drawn inside is gone
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  all(name: string): Node[] {
    const own = this.classes().includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

const IDS = Object.keys(SHELLS) as ShellId[];
const LANGS: Lang[] = ['en-US', 'zh-TW'];
const side = { id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
const handlers = { onEndMove: vi.fn(), onFire: vi.fn(), onChangeShell: vi.fn(), onPass: vi.fn(), onAimDelta: vi.fn() };

let root: Node;
let hud: Hud;
let view: HudView;

const one = (name: string) => root.all(name)[0];
const art = (name: string) => one(name).all('raf-art').map((n) => n.innerHTML);
const label = () => one('raf-shell').attributes['aria-label'];

function show(change: Partial<HudView>): void {
  view = { ...view, ...change };
  hud.update(view);
}
const move = () => show({ phase: 'move', canAim: false, canDrive: true });
const aim = () => show({ phase: 'aim', canAim: true, canDrive: false });

/** A press by one finger; without `up` it stays down. */
function finger(name: string, pointerId = 1, up = true): void {
  for (const type of up ? ['pointerdown', 'pointerup'] : ['pointerdown']) {
    one(name).dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId, clientX: 5, clientY: 5 }));
  }
}

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: () => new Node() }));
  setLang('en-US');
  for (const handler of Object.values(handlers)) handler.mockClear();
  root = new Node();
  hud = createHud(root as unknown as HTMLElement, handlers as unknown as UiHandlers);
  hud.show();
  view = {
    player: side, computer: { ...side, z: 20 }, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0,
    canAim: false, canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 5,
  } as unknown as HudView;
  hud.update(view);
});
afterEach(() => {
  setLang('en-US');
  vi.unstubAllGlobals();
});

describe('the pictures of the shells', () => {
  it('are there for every shell, each a different one', () => {
    expect(IDS.filter((id) => !SHELL_ART[id]), 'shells without a picture').toEqual([]);
    expect(new Set(IDS.map((id) => SHELL_ART[id])).size).toBe(IDS.length);
    for (const id of IDS) expect(shellArt(id)).toMatch(/^<svg [^>]*shape-rendering="crispEdges" aria-hidden="true"><rect .*<\/svg>$/);
  });

  it('are drawn as the plain shell where one is missing', () => {
    const unknown = 'new' as ShellId;
    expect([shellArt(unknown), fireArt(unknown)]).toEqual([shellArt('shell'), fireArt('shell')]);
  });

  it('have a colour for every pixel', () => {
    for (const picture of [AIM_ART, ARMS_ART, ...IDS.map(fireArt)]) expect(picture).not.toContain('undefined');
  });
});

describe('the round button', () => {
  it('is Aim and then Fire, with nothing but the colour class between them', () => {
    const but = (name: string, own: string) => one(name).classes().filter((c) => c !== own);
    expect(but('raf-end-move', 'raf-end-move')).toEqual(but('raf-fire', 'raf-fire'));
    // `raf-main` is silent while a scene holds the match, and `raf-fire` has the sound of the gun.
    for (const name of ['raf-end-move', 'raf-fire']) expect(one(name).classes()).toEqual(expect.arrayContaining(['raf-main', 'raf-round']));
    for (const other of ['raf-primary', 'raf-yes', 'raf-back', 'raf-no', 'raf-leave', 'raf-mode', 'raf-tool']) {
      expect(root.all('raf-main').filter((n) => n.classes().includes(other))).toEqual([]);
    }
    const shown = () => ['raf-end-move', 'raf-fire'].map((name) => !one(name).hidden);
    expect(shown()).toEqual([true, false]);
    aim();
    expect(shown()).toEqual([false, true]);
    show({ phase: 'flight', canAim: false });
    expect(shown()).toEqual([false, false]);
  });

  it('is blue with a crosshair, then red with the loaded shell', () => {
    expect(art('raf-end-move')).toEqual([AIM_ART]);
    expect(art('raf-fire')).toEqual([fireArt('shell')]);
    expect(AIM_ART).toContain('#2f6f9f');
    expect(fireArt('shell')).toContain('#b8332a');
    for (const id of IDS) expect(fireArt(id)).toContain(SHELL_ART[id]);
  });

  it.each([['move', move], ['aim', aim]])('shows the new shell at once after a swap in the %s phase, in place of the old one', (_name, phase) => {
    phase();
    for (const id of ['beam', 'rooster', 'molotov', ...IDS] as ShellId[]) {
      show({ playerShell: id });
      expect(art('raf-fire')).toEqual([fireArt(id)]); // one picture, never two
      expect(art('raf-shell')).toEqual([ARMS_ART, shellArt(id)]);
    }
  });

  it('keeps its picture and translates its word as the language changes in a match', () => {
    show({ playerShell: 'lance' });
    for (const lang of [...LANGS, ...LANGS]) {
      setLang(lang);
      expect(art('raf-end-move')).toEqual([AIM_ART]);
      expect(art('raf-fire')).toEqual([fireArt('lance')]);
      expect(one('raf-end-move').textContent).toBe(TABLES[lang]['action.aim']);
      expect(one('raf-fire').textContent).toBe(TABLES[lang]['action.fire']);
      expect(one('raf-pass').textContent).toBe(TABLES[lang]['action.pass']);
    }
  });

  it('acts on the release of a second finger, at once', () => {
    finger('raf-stick', 1, false);
    finger('raf-end-move', 2);
    expect(handlers.onEndMove).toHaveBeenCalledTimes(1);
    aim();
    finger('raf-fire', 2);
    expect(handlers.onFire).toHaveBeenCalledTimes(1);
    expect(handlers.onEndMove).toHaveBeenCalledTimes(1);
  });
});

describe('the swap button', () => {
  it('has the swaps left as its text, and the name of the shell only in its label', () => {
    for (const lang of LANGS) {
      setLang(lang);
      for (const [id, count] of [['beam', 4], ['rooster', 3]] as [ShellId, number][]) {
        show({ playerShell: id, shellChangesLeft: count });
        const swaps = t('picker.left', { count });
        const seen = one('raf-shell').children.filter((n) => !n.hidden).map((n) => n.textContent).join('');
        expect(seen).toBe(swaps);
        expect(label()).toBe(`${t('picker.title')}, ${t(`shell.${id}.name`)}, ${swaps}`);
      }
    }
  });

  it('keeps its label and its pictures right as the language changes', () => {
    show({ playerShell: 'molotov' });
    for (const lang of ['zh-TW', 'en-US'] as const) {
      setLang(lang);
      expect(label()).toContain(TABLES[lang]['shell.molotov.name']);
      expect(label()).toContain(t('picker.left', { count: 5 }));
      expect(art('raf-shell')).toEqual([ARMS_ART, shellArt('molotov')]);
    }
  });

  it('says that the beam cools', () => {
    show({ playerShell: 'beam', beamCooldown: 1 });
    const cools = t('hud.cooling', { turns: 1 });
    expect([one('raf-shell').textContent, label()].map((text) => text.includes(cools))).toEqual([true, true]);
    show({ beamCooldown: 0 });
    expect(label()).not.toContain(cools);
  });

  it('opens the picker in both phases, and is off without swaps or out of turn', () => {
    const picker = one('raf-picker');
    for (const phase of [move, aim]) {
      phase();
      finger('raf-shell');
      expect(picker.hidden).toBe(false);
      picker.hidden = true;
    }
    for (const change of [{ shellChangesLeft: 0 }, { shellChangesLeft: 2, turn: 'computer' as const }]) {
      show(change);
      expect(one('raf-shell').disabled).toBe(true);
      finger('raf-shell');
      expect(picker.hidden).toBe(true);
    }
  });
});

describe('the size of these buttons', () => {
  // Not through Vite, which gives tests an empty stylesheet.
  const sheet: string = readFileSync(new URL('../src/ui/ui.css', import.meta.url), 'utf8');
  const px = (selector: string, property: string) =>
    Number(new RegExp(`\\n\\${selector} \\{[^}]*\\n  ${property}: (\\d+)px`).exec(sheet)![1]);

  it('is one circle, no smaller than the square it was, and a swap button that a finger hits', () => {
    expect([px('.raf-round', 'width'), px('.raf-round', 'height')]).toEqual([108, 108]);
    expect(sheet).toMatch(/\.raf-round \{[^}]*border-radius: 50%/);
    expect(sheet).toMatch(/\.raf-round::after \{[^}]*inset: 0;/); // the corners too
    const heights = [...sheet.matchAll(/\n *\.raf-shell \{[^}]*\n +height: (\d+)px/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(2); // the second on short screens
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    for (const name of ['end-move', 'fire']) expect(sheet).not.toMatch(new RegExp(`\\.raf-${name}\\b`)); // no shape of their own
  });
});
