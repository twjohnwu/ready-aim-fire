import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, ShellId, UiHandlers } from '../src/contract';
import { setLang, t, TABLES, type Lang } from '../src/i18n';
import { SHELLS } from '../src/sim/data';
import { AIM_ART, ARMS_ART, fireArt, SHELL_ART, shellArt } from '../src/ui/arms';
import { createHud, type Hud } from '../src/ui/hud';
import { install, type FakeElement } from './fakedom';
import { sheet as readSheet } from './sheet';

const IDS = Object.keys(SHELLS) as ShellId[];
const LANGS: Lang[] = ['en-US', 'zh-TW'];
const side = { id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
const handlers = { onEndMove: vi.fn(), onFire: vi.fn(), onChangeShell: vi.fn(), onPass: vi.fn(), onAimDelta: vi.fn() };

let page: ReturnType<typeof install>;
let root: FakeElement;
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

/** A press by one finger; without `up` it stays down. Raw events: also on a button that is off. */
function finger(name: string, pointerId = 1, up = true): void {
  for (const type of up ? ['pointerdown', 'pointerup'] : ['pointerdown']) {
    page.send(one(name), type, { pointerId });
  }
}

beforeEach(() => {
  page = install({ rect: { width: 10, height: 10 } });
  setLang('en-US');
  for (const handler of Object.values(handlers)) handler.mockClear();
  root = page.root;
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
  page.reset();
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
  const sheet: string = readSheet();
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

describe('the tag of a paralysed vehicle', () => {
  const tags = () => root.all('raf-paralysed');

  it('is up for the side that is paralysed, and not for one that is immune', () => {
    const shown = () => tags().map((n) => !n.hidden);
    expect(tags()).toHaveLength(2);
    const up = () => tags().filter((n) => !n.hidden).map((n) => n.textContent);
    expect(shown()).toEqual([false, false]);
    show({ player: { ...view.player, paralysis: 'paralysed' } });
    expect(up()).toEqual([TABLES['en-US']['hud.paralysedSelf']]);
    show({ player: { ...view.player, paralysis: 'immune' }, computer: { ...view.computer, paralysis: 'paralysed' } });
    expect(up()).toEqual([TABLES['en-US']['hud.paralysed']]);
    setLang('zh-TW');
    expect(up()).toEqual([TABLES['zh-TW']['hud.paralysed']]);
    show({ computer: { ...view.computer, paralysis: null } });
    expect(shown()).toEqual([false, false]);
  });
});

describe('the buttons while a scene holds the match', () => {
  const off = (...names: string[]) => names.map((name) => one(name).disabled);
  const BUTTONS = ['raf-end-move', 'raf-fire', 'raf-pass', 'raf-shell', 'raf-fine'];

  it('are off, and on again as it lets go', () => {
    expect(off(...BUTTONS)).toEqual(BUTTONS.map(() => false));
    hud.update(view, true);
    expect(off(...BUTTONS)).toEqual(BUTTONS.map(() => true));
    setLang('zh-TW'); // draws the same view again
    expect(off(...BUTTONS)).toEqual(BUTTONS.map(() => true));
    finger('raf-end-move');
    expect(handlers.onEndMove).not.toHaveBeenCalled();
    hud.update(view);
    expect(off(...BUTTONS)).toEqual(BUTTONS.map(() => false));
    finger('raf-end-move');
    expect(handlers.onEndMove).toHaveBeenCalledOnce();
  });

  it('drop a press whose release never comes', () => {
    finger('raf-end-move', 1, false);
    hud.update(view, true);
    hud.update(view);
    finger('raf-end-move', 2);
    expect(handlers.onEndMove).toHaveBeenCalledOnce();
  });

  it('are those of an open picker too: no shell is chosen in vain', () => {
    finger('raf-shell');
    const cards = () => root.all('raf-card').filter((n) => !n.disabled).length;
    expect(cards()).toBe(IDS.length - 1); // all but the loaded one
    hud.update(view, true);
    expect([cards(), one('raf-picker').hidden]).toEqual([0, false]);
    hud.update(view);
    expect(cards()).toBe(IDS.length - 1);
  });
});
