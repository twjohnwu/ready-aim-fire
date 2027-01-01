import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AWARDS } from '../src/awards/table';
import type { HudView, ShellId, VehicleId } from '../src/contract';
import { setLang, t, TABLES, type Lang, type MessageKey } from '../src/i18n';
import { createPortraits } from '../src/render/portraits';
import { SALVO_TURNS } from '../src/sim/barrage';
import { BUILDING_POINTS } from '../src/sim/collapse';
import {
  BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, DODGE_COST, killChance, SHOCK_CHANCE, shockRadius,
} from '../src/sim/damage';
import { SHELLS, VEHICLES } from '../src/sim/data';
import { BEAM_COOLDOWN } from '../src/sim/match';
import { FIREBALLS, swordsFrom } from '../src/sim/projectile';
import { SPAN_POINTS } from '../src/sim/maps/builder';
import { LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS, SMALL_CRATER_RADIUS } from '../src/sim/terrain';
import { createUi, type OverlayHandlers } from '../src/ui';
import { shortLine, woodenLine } from '../src/ui/facts';
import type { Picture } from '../src/ui/pictures';
import { SHELL_ORDER } from '../src/ui/shell-order';
import { install, type FakeElement } from './fakedom';
import { sheet } from './sheet';

vi.mock('../src/ui/record', () => ({ loadRecord: () => ({ wins: 0, losses: 0 }), addResult: () => ({ wins: 1, losses: 0 }) }));
const search = vi.hoisted(() => ({ stop: 0 }));
vi.mock('../src/ui/pairing', () => ({
  createPairing: () => ({ render: () => {}, stop: () => void search.stop++, suspend: () => {}, resume: () => {} }),
}));

const LANGS = Object.keys(TABLES) as Lang[];
/** A text as the page has it, whose paragraphs are elements of their own. */
const joined = (text: string) => text.replaceAll('\n\n', '');
const vehicleIds = Object.values(VEHICLES).map((v) => v.id);
const shellIds = Object.values(SHELLS).map((s) => s.id);

function load(picture?: Picture) {
  const page = install();
  setLang('en-US');
  const handlers = {
    picture,
    onStart: vi.fn(), onRestart: vi.fn(), onResultMenu: vi.fn(), onQuit: vi.fn(), onMute: vi.fn(),
    pairing: { onPairing: vi.fn(), onLink: vi.fn() },
    audio: {
      sound: { volume: () => 50, setVolume: () => {}, sample: () => {} },
      music: { on: () => true, setOn: () => {}, volume: () => 50, setVolume: () => {} },
    },
  };
  const ui = createUi(page.root as unknown as HTMLElement, handlers as unknown as OverlayHandlers);
  const one = (name: string) => page.root.all(name)[0];
  const press = (name: string) => void page.click(one(name));
  const screen = () => one('raf-screen');
  const onGuide = () => screen().classes().includes('raf-guide');
  const back = () => void page.click(screen().all('raf-open')[0]);
  const fromSettings = () => {
    press('raf-settings');
    press('raf-settings-guide');
  };
  const tab = (name: string) => void page.click(screen().all('raf-guide-tab').find((n) => n.textContent === name)!);
  const entries = () => screen().all('raf-guide-entry');
  const figure = (id: string, name: string) => entries().find((n) => n.attributes['data-id'] === id)!
    .querySelector(`[data-figure="${name}"]`)!.textContent;
  return { page, ui, handlers, one, press, screen, onGuide, back, fromSettings, tab, entries, figure };
}

beforeEach(() => {
  install(); // the listeners of earlier overlays still hear a change of language
  search.stop = 0;
});
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the way into the guidebook and back', () => {
  it('is the book button of the title, and closing it returns there', () => {
    const { ui, press, onGuide, back, screen, one } = load();
    ui.showTitle();
    expect(one('raf-to-guide').attributes['aria-label']).toBe('Guidebook');
    press('raf-to-guide');
    expect(onGuide()).toBe(true);
    back();
    expect(screen().classes()).toContain('raf-title');
  });

  it('is not in Settings on the title, which has its own button, whatever was open before', () => {
    const { ui, press, one, back } = load();
    const offered = () => {
      press('raf-settings');
      const shown = !one('raf-settings-guide').hidden;
      press('raf-settings');
      return shown;
    };
    ui.showTitle();
    expect(offered()).toBe(false);
    press('raf-to-guide');
    back();
    expect(offered()).toBe(false);
    ui.showTwoPlayers([]);
    expect(offered()).toBe(true);
    ui.showTitle();
    expect(offered()).toBe(false);
    ui.showTwoPlayers([]);
    press('raf-settings');
    expect(one('raf-settings-guide').hidden).toBe(false);
    ui.showTitle(); // under the open panel
    expect([one('raf-settings-dialog').hidden, one('raf-settings-guide').hidden]).toEqual([false, true]);
  });

  it('is in Settings on every other menu, and closing it returns to where it was', () => {
    const { ui, press, onGuide, back, fromSettings, screen, page } = load();
    const menus = [
      () => {
        ui.showTitle();
        press('raf-to-awards');
      },
      () => {
        ui.showTitle();
        press('raf-start');
      },
      () => {
        ui.showTitle();
        press('raf-start');
        void page.click(screen().all('raf-card')[0]);
      },
      () => ui.showTwoPlayers([]),
    ];
    for (const bring of menus) {
      bring();
      const before = [screen().className, screen().textContent];
      screen().scrollTop = 40;
      fromSettings();
      expect(onGuide()).toBe(true);
      back();
      expect([screen().className, screen().textContent]).toEqual(before);
      expect(screen().scrollTop).toBe(40);
    }
  });

  it('leaves a connection being made as it is', () => {
    const { ui, fromSettings, back, screen } = load();
    ui.showPairing('guest');
    fromSettings();
    back();
    expect(screen().classes()).toContain('raf-pairing');
    expect(search.stop).toBe(0);
  });

  it('counts as a menu while it is open over a result', () => {
    const { ui, fromSettings, back, screen, handlers } = load();
    ui.showHud();
    ui.showResult('player', [], { vehicle: 'howitzer', shell: 'shell' });
    fromSettings();
    expect(handlers.onResultMenu).toHaveBeenLastCalledWith(true);
    back();
    expect(handlers.onResultMenu).toHaveBeenLastCalledWith(false);
    expect(screen().classes()).toContain('raf-result');
  });

  it('is closed during a match', () => {
    const { ui, press, one, screen } = load();
    ui.showHud();
    press('raf-settings');
    expect(one('raf-settings-guide').hidden).toBe(true);
    expect(screen().hidden).toBe(true);
  });

  it('opens nothing where a match began under the open Settings panel', () => {
    const { ui, press, screen, one, page } = load();
    ui.showTwoPlayers([]);
    press('raf-settings');
    expect(one('raf-settings-guide').hidden).toBe(false);
    ui.showHud(true);
    expect(one('raf-settings-guide').hidden).toBe(true); // no dead button on the panel that stays open
    page.send(one('raf-settings-guide'), 'click'); // and it opens nothing even so
    expect(screen().hidden).toBe(true);
    expect(screen().all('raf-guide-tab')).toEqual([]);
  });

  it('is offered on the open Settings panel as soon as a menu takes the place of a match', () => {
    const { ui, press, one } = load();
    const offered = () => !one('raf-settings-guide').hidden;
    ui.showHud();
    press('raf-settings');
    for (const [name, menu] of [
      ['the result', () => ui.showResult('player')],
      ['the two-player screen', () => ui.showTwoPlayers([])], ['a connection screen', () => ui.showPairing('host')],
      ['the wait', () => ui.versus.showWait(() => {})],
    ] as const) {
      menu();
      expect(offered(), name).toBe(true);
      ui.showHud(true);
      expect(offered(), name).toBe(false);
    }
  });

  it.each(['a peer that is ready', 'the guidebook and Back', 'a change of language'])(
    'keeps the awards of a result where they were scrolled to, over %s', (over) => {
      const { ui, screen, fromSettings, back } = load();
      const list = () => screen().all('raf-result-list')[0];
      const earned = [{ id: AWARDS[0].id, level: 1 }, { id: AWARDS[1].id, level: 1 }];
      if (over === 'the guidebook and Back') ui.showResult('player', earned);
      else ui.versus.showVersusResult({ won: true, record: { wins: 1, losses: 0 }, earned }, { onRematch() {}, onChange() {}, onLeave() {} });
      const before = list();
      before.scrollTop = 30;
      screen().scrollTop = 7;
      if (over === 'a peer that is ready') ui.versus.setPeer({ ready: true, away: false });
      else if (over === 'a change of language') setLang('zh-TW');
      else {
        fromSettings();
        back();
      }
      if (over === 'a peer that is ready') expect(list()).toBe(before); // filled in place
      else expect(list()).not.toBe(before);
      expect([screen().scrollTop, list().scrollTop]).toEqual([7, 30]);
    },
  );

  it('is inert while the page is about to be loaded anew', () => {
    const { ui, press, onGuide, fromSettings } = load();
    ui.showTitle();
    ui.lock(true);
    press('raf-to-guide');
    expect(onGuide()).toBe(false);
    ui.lock(false);
    ui.showTwoPlayers([]);
    press('raf-settings');
    ui.lock(true);
    press('raf-settings-guide');
    expect(onGuide()).toBe(false);
    ui.lock(false);
    fromSettings();
    expect(onGuide()).toBe(true);
  });

  it('gives way to an update that is counting down', () => {
    const { ui, onGuide, fromSettings, handlers } = load();
    ui.showHud();
    const update = vi.fn();
    ui.offerUpdate({ seconds: 5, update });
    ui.showResult('player', [], { vehicle: 'howitzer', shell: 'shell' });
    fromSettings();
    expect(update).toHaveBeenCalledTimes(1);
    expect(onGuide()).toBe(false);
    expect(handlers.onResultMenu).not.toHaveBeenCalled();
  });
});

describe('what the guidebook shows', () => {
  function open() {
    const loaded = load();
    loaded.ui.showTitle();
    loaded.press('raf-to-guide');
    return loaded;
  }
  const ids = (list: FakeElement[]) => list.map((n) => n.attributes['data-id']).sort();

  it('has four tabs, which are buttons that say which is chosen', () => {
    const { screen, tab, page } = open();
    const tabs = () => screen().all('raf-guide-tab');
    expect(tabs().map((n) => n.textContent)).toEqual(['Vehicles', 'Shells', 'Special cases', 'Difficulty']);
    for (const [at, name] of ['Vehicles', 'Shells', 'Special cases', 'Difficulty'].entries()) {
      tab(name);
      expect(tabs().every((n) => n.tag === 'button' && n.attributes.role === 'tab')).toBe(true);
      expect(tabs().map((n) => n.attributes['aria-selected'])).toEqual([0, 1, 2, 3].map((i) => String(i === at)));
      if (at > 0) expect(page.focused).toBe(tabs()[at]);
    }
  });

  it.each(LANGS)('has every vehicle and shell of the rules in full, in %s', (lang) => {
    const { entries, tab, screen } = open();
    setLang(lang);
    expect(ids(entries())).toEqual([...vehicleIds].sort());
    for (const node of entries()) {
      const id = node.attributes['data-id'] as keyof typeof VEHICLES;
      for (const key of [`vehicle.${id}.name`, `vehicle.${id}.desc`] as const) {
        expect(node.textContent).toContain(joined(t(key, { cost: DODGE_COST })));
      }
      expect(node.textContent).not.toMatch(/\{\w+\}/);
    }
    tab(t('guide.tab.shells'));
    expect(ids(entries())).toEqual([...shellIds].sort());
    for (const node of entries()) {
      const id = node.attributes['data-id'] as keyof typeof SHELLS;
      for (const key of [`shell.${id}.name`, `shell.${id}.desc`, `shell.${id}.quote`] as const) {
        expect(node.textContent).toContain(joined(t(key)));
      }
    }
    tab(t('guide.tab.cases'));
    expect(entries()).toHaveLength(15);
    for (const node of entries()) expect(node.textContent).not.toMatch(/\{\w+\}/);
    for (const [kind, hits] of [['Shell', 3], ['Split', 2], ['Bomb', 1]] as const) {
      expect(screen().textContent).toContain(t(`guide.value.falls${kind}`, { hits }));
    }
    tab(t('guide.tab.difficulty'));
    expect(screen().all('raf-level')).toHaveLength(3);
  });

  it.each([['en-US', /half.*one block/], ['zh-TW', /一半.*一格/]] as const)(
    'says in %s that a gap takes at most half, so that one block stays whole until the last hit', (lang, words) => {
      const { tab, screen } = open();
      setLang(lang);
      tab(t('guide.tab.cases'));
      expect(TABLES[lang]['guide.case.buildings.body']).toMatch(words);
      expect(TABLES[lang]['guide.case.buildings.body']).toContain('{points}');
      expect(screen().textContent).toContain(joined(t('guide.case.buildings.body', { points: BUILDING_POINTS })));
    });

  it.each([
    ['en-US', /third/, /half.*single block/, /water.*blocked.*field/],
    ['zh-TW', /第三次/, /一半.*一格/, /落水.*攔截.*場外/],
  ] as const)('promises in %s no gap that the rules do not dig, and no damage from a shot that is lost', (lang, third, half, lost) => {
    for (const shell of ['shell', 'boulder'] as const) {
      expect(TABLES[lang][`shell.${shell}.desc`]).toMatch(third);
      expect(TABLES[lang][`shell.${shell}.desc`]).toMatch(half);
    }
    expect(TABLES[lang]['guide.case.buildings.body']).toMatch(lost);
  });

  it('has the same guidebook texts in every language', () => {
    const keys = (lang: Lang) => Object.keys(TABLES[lang]).filter((key) => key.startsWith('guide.')).sort();
    for (const lang of LANGS) expect(keys(lang)).toEqual(keys('en-US'));
  });

  it.each([
    ['en-US', ['camels', 'café tables and chairs', 'parasols'], /Camels do not count as animals/],
    ['zh-TW', ['駱駝', '咖啡桌椅', '陽傘'], /不把駱駝算作動物/],
  ] as const)('names in %s the harmless things of the later maps, and that a camel is no animal for the award', (lang, names, camel) => {
    for (const name of names) expect(TABLES[lang]['guide.case.animals.body']).toContain(name);
    expect(TABLES[lang]['guide.case.animals.body']).toMatch(camel);
  });

  const bodies = (lang: Lang) => Object.entries(TABLES[lang]).filter(([key]) => /^guide\.case\.\w+\.|\.desc$/.test(key));

  it('parts its texts into as many paragraphs in every language, none of them long', () => {
    const counts = (lang: Lang) => Object.fromEntries(bodies(lang).map(([key, text]) => [key, text.split('\n\n').length]));
    for (const lang of LANGS) {
      expect(counts(lang)).toEqual(counts('en-US'));
      for (const [key, text] of bodies(lang)) {
        for (const part of text.split('\n\n')) {
          expect(part, key).toBe(part.trim());
          expect(part.length, `${lang} ${key}: ${part}`).toBeLessThanOrEqual(lang === 'en-US' ? 270 : 100);
        }
      }
    }
  });

  it('breaks no sentence between two paragraphs or lines', () => {
    for (const lang of LANGS) {
      for (const [key, text] of bodies(lang)) {
        for (const line of text.split('\n')) expect(line, `${lang} ${key}`).not.toMatch(/[,，、]\s*$/);
        for (const part of text.split('\n\n')) expect(part, `${lang} ${key}`).not.toMatch(/^(But|And|Rising)\b|^(但|而)/i);
      }
    }
  });

  it.each(LANGS)('has each paragraph as an element of its own, on every tab, in %s', (lang) => {
    const { tab, screen, entries } = open();
    setLang(lang);
    const shown = () => screen().querySelectorAll('p').map((n) => n.textContent);
    expect(shown()).toEqual(vehicleIds.flatMap((id) => t(`vehicle.${id}.desc`).split('\n\n')));
    tab(t('guide.tab.shells'));
    expect(shown()).toEqual(SHELL_ORDER.flatMap((id) => t(`shell.${id}.desc`).split('\n\n')));
    tab(t('guide.tab.cases'));
    const roof = entries().find((n) => n.textContent.startsWith(t('guide.case.roof')))!.querySelectorAll('p');
    expect(roof.map((n) => n.textContent)).toEqual(t('guide.case.roof.body', { points: SPAN_POINTS }).split('\n\n'));
    expect(roof.length).toBeGreaterThan(1);
    expect(shown().join('')).not.toContain('\n');
    tab(t('guide.tab.difficulty'));
    expect(screen().all('raf-levels-same').map((n) => n.textContent)).toEqual([t('levels.same'), t('levels.same.maps')]);
  });

  it('sets the paragraphs of a text apart', () => {
    expect(sheet()).toMatch(/\.raf-guide-entry p \+ p \{\s*margin-top: [1-9]/);
  });

  it.each([
    ['en-US', ['Wheels', 'Mangonel', 'Paralysis', 'The deep 1910 crater']],
    ['zh-TW', ['輪子受損', '投石車', '麻痺', '一九一零的深坑']],
  ] as const)('has no special case in %s for what the vehicles and shells tell', (lang, gone) => {
    const { tab, entries } = open();
    setLang(lang);
    tab(t('guide.tab.cases'));
    const titles = entries().map((n) => n.querySelector('h3')!.textContent);
    for (const title of gone) expect(titles).not.toContain(title);
    expect(Object.keys(TABLES[lang]).filter((key) => /^guide\.case\.(wheels|mangonel|paralysis|crater)\b/.test(key))).toEqual([]);
  });

  it.each([['en-US', 'Status display', 'Its energy bar'], ['zh-TW', '狀態顯示', '電腦的能量條']] as const)(
    'names in %s the row of the difficulties on what is shown of the computer', (lang, label, old) => {
      const { tab, screen } = open();
      setLang(lang);
      tab(t('guide.tab.difficulty'));
      const rows = screen().querySelectorAll('small').map((n) => n.textContent);
      expect(rows.filter((row) => row === label)).toHaveLength(3);
      expect(rows).not.toContain(old);
    });

  it.each([
    ['en-US', /drops one bomb a round, near itself\./, /On Hell one of them can aim at you instead, even from far away.*near where you stood at the start of the round/],
    ['zh-TW', /每輪在自己附近投一顆炸彈/, /地獄難度會有一架改成瞄準你，就算離你很遠也一樣.*那一輪開始時你所在位置的附近/],
  ] as const)('says in %s that helicopters bomb near themselves and that one can aim at the player on hell, without the figures', (lang, usual, aimed) => {
    const parts = TABLES[lang]['guide.case.salvo.helicopters'].split('\n\n');
    expect(parts).toHaveLength(6); // one is of the 1910 that strikes one
    expect(parts[0]).toMatch(usual);
    expect(parts[5]).toMatch(aimed);
    expect(parts[0]).not.toMatch(/\{reach\}|blocks|格/);
    expect(parts[5]).not.toMatch(/\{\w+\}|\d|blocks|格/);
  });

  it('reads its figures from the rules', () => {
    const { tab, figure, screen } = open();
    const redraw = () => {
      setLang('zh-TW');
      setLang('en-US');
    };
    const { maxHp } = VEHICLES.howitzer;
    const damage = BASE_DAMAGE.lance;
    const radius = BLAST_RADIUS.boulder;
    try {
      expect(figure('howitzer', 'hp')).toBe(String(maxHp));
      VEHICLES.howitzer.maxHp = 12345;
      redraw();
      expect(figure('howitzer', 'hp')).toBe('12345');
      tab('Shells');
      expect(figure('lance', 'damage')).toBe(String(damage));
      BASE_DAMAGE.lance = 4321;
      BLAST_RADIUS.boulder = 7;
      redraw();
      expect(figure('lance', 'damage')).toBe('4321');
      expect(figure('boulder', 'blast')).toContain('7');
      expect(screen().classes()).toContain('raf-guide');
    } finally {
      VEHICLES.howitzer.maxHp = maxHp;
      BASE_DAMAGE.lance = damage;
      BLAST_RADIUS.boulder = radius;
    }
  });
});

describe('what a Mangonel changes', () => {
  function open(lang: Lang) {
    const loaded = load();
    loaded.ui.showTitle();
    loaded.press('raf-to-guide');
    setLang(lang);
    const mangonel = t('vehicle.mangonel.name');
    return { ...loaded, mangonel };
  }

  it.each(LANGS)('has both crater radii of the 1910 bomb, and one where they are the same, in %s', (lang) => {
    const { tab, figure, mangonel } = open(lang);
    tab(t('guide.tab.shells'));
    const both = figure('bomb1910', 'crater');
    expect(both.startsWith(String(LARGE_CRATER_RADIUS))).toBe(true);
    expect(both).toContain(`${mangonel} ${MEDIUM_CRATER_RADIUS}`);
    for (const id of ['shell', 'boulder']) expect(figure(id, 'crater')).toBe(String(SMALL_CRATER_RADIUS));
  });

  it.each(LANGS)('has both shock radii of the hammer, in %s', (lang) => {
    const { tab, figure, mangonel } = open(lang);
    tab(t('guide.tab.shells'));
    const shock = figure('mjolnir', 'shock');
    expect(shock).toContain(String(shockRadius('ballista')));
    expect(shock).toContain(`${mangonel} ${shockRadius('mangonel')}`);
  });

  it.each(LANGS)('has the swords and fireballs that each pellet becomes, in %s', (lang) => {
    const { tab, figure, mangonel } = open(lang);
    tab(t('guide.tab.shells'));
    const swords = swordsFrom('ballista');
    expect(figure('sword', 'blades')).toContain(
      t('guide.value.blades', { blades: swords, each: BASE_DAMAGE.sword / swords }),
    );
    for (const [id, name, count] of [['sword', 'blades', swordsFrom('mangonel')], ['molotov', 'fireballs', FIREBALLS]] as const) {
      const value = figure(id, name);
      expect(value).toContain(mangonel);
      expect(value).toContain(t(`guide.value.${name}Pellet`, { value: '', vehicle: mangonel, count }));
    }
  });

  it.each(LANGS)('says that each pellet rolls for an instant kill of its own, in %s', (lang) => {
    const { tab, figure, entries, mangonel } = open(lang);
    const rolled = shellIds.filter((id) => killChance('mangonel', id) > 0);
    const own = entries().find((n) => n.attributes['data-id'] === 'mangonel')!.querySelectorAll('li').map((n) => n.textContent);
    expect(own).toContain(t('guide.ability.killPellet', {
      shell: t('shell.rooster.name'), chance: killChance('mangonel', 'rooster') * 100,
    }));
    tab(t('guide.tab.shells'));
    const note = t('guide.value.killPellet', { value: '', vehicle: mangonel });
    for (const id of shellIds) expect(figure(id, 'kill').includes(note), id).toBe(rolled.includes(id));
  });
});

it.each([
  ['en-US', `horn sounds ${SALVO_TURNS} turns ahead`], ['zh-TW', `提前 ${SALVO_TURNS} 回合鳴笛`],
] as const)('says how many turns ahead the horn of the barges sounds, in %s', (lang, says) => {
  const { ui, press, tab, screen } = load();
  ui.showTitle();
  press('raf-to-guide');
  setLang(lang);
  tab(t('guide.tab.cases'));
  expect(SALVO_TURNS).toBe(2); // told as the turn begins that is so many before theirs: see runBarges()
  expect(screen().textContent).toContain(says);
});

describe('what is said about the dodge', () => {
  // The rule (sim/damage.ts): some energy is needed, and a dodge spends what there is, up to DODGE_COST.
  it.each([
    ['en-US', /up to 5\b/, /energy left/],
    ['zh-TW', /最多\D*5(?!\d)/, /需有能量/],
  ] as const)('is that it takes at most that much energy, in %s', (lang, most, some) => {
    const { ui, press, entries } = load();
    ui.showTitle();
    press('raf-to-guide');
    setLang(lang);
    const entry = (id: string) => entries().find((n) => n.attributes['data-id'] === id)!;
    for (const id of ['howitzer', 'mortar']) {
      const line = entry(id).querySelectorAll('li')[0].textContent;
      expect(line).toMatch(most);
      expect(line).toMatch(some);
    }
  });
});

describe('the pictures of the guidebook', () => {
  /** The real maker of pictures on a stand-in renderer. Each picture says whose it is. */
  function setup() {
    const queued: (() => void)[] = [];
    const seen = { drawn: [] as string[], made: 0, freed: 0 };
    const real = createPortraits({
      renderer: () => {
        seen.made++;
        return {
          domElement: { toDataURL: () => 'data:' }, setSize: () => {}, render: () => {},
          dispose: () => {}, forceContextLoss: () => void seen.freed++,
        };
      },
      nextFrame: (run) => void queued.push(run),
    });
    const loaded = load((...asked) => real(...asked).then((url) => {
      if (!url) return url;
      seen.drawn.push(`${asked[0]}:${asked[1]}`);
      return `${asked[0]}:${asked[1]}`;
    }));
    const settle = () => new Promise((done) => setTimeout(done, 0));
    const frame = async () => {
      queued.shift()?.();
      await settle();
    };
    const drain = async () => {
      await settle();
      for (let i = 0; queued.length > 0; i++) {
        if (i > 500) throw new Error('the pictures never run out');
        await frame();
      }
    };
    /** What each card or entry shows: the source of its picture. */
    const sources = (nodes: FakeElement[]) => nodes.map((n) => (
      n.all('raf-picture')[0]?.children[0] as unknown as { src: string } | undefined
    )?.src);
    const own = (kind: string, ids: string[]) => ids.map((id) => `${kind}:${id}`);
    const entryIds = () => loaded.entries().map((n) => n.attributes['data-id']);
    const openGuide = () => {
      loaded.ui.showTitle();
      loaded.press('raf-to-guide');
    };
    return { ...loaded, queued, seen, frame, drain, sources, own, entryIds, openGuide };
  }

  it('gives every entry its own picture, in places of one size', async () => {
    const { openGuide, tab, entries, entryIds, drain, sources, own } = setup();
    openGuide();
    for (const [name, kind, ids] of [['Vehicles', 'vehicle', vehicleIds], ['Shells', 'shell', shellIds]] as const) {
      tab(name);
      // The place is there before the picture is.
      expect(entries().map((n) => n.all(`raf-picture-${kind}`).length)).toEqual(ids.map(() => 1));
      await drain();
      expect(sources(entries())).toEqual(own(kind, entryIds()));
    }
  });

  it('draws what the open tab waits for, not what was left', async () => {
    const { openGuide, tab, entryIds, frame, seen, own } = setup();
    openGuide();
    await frame();
    tab('Shells');
    const shells = entryIds();
    seen.drawn.length = 0;
    for (let i = 0; i < shells.length; i++) await frame();
    expect(seen.drawn).toEqual(own('shell', shells));
  });

  it.each([
    ['after Back', (s: ReturnType<typeof setup>) => s.back()],
    ['on a tab without pictures', (s: ReturnType<typeof setup>) => s.tab('Special cases')],
    ['on the difficulties', (s: ReturnType<typeof setup>) => s.tab('Difficulty')],
  ])('draws nothing more %s, and frees the renderer at the next frame', async (_, leave) => {
    const loaded = setup();
    const { openGuide, frame, queued, seen } = loaded;
    openGuide();
    await frame();
    leave(loaded);
    const drawn = seen.drawn.length;
    await frame();
    expect(queued).toHaveLength(0);
    expect(seen.drawn).toHaveLength(drawn);
    expect(seen.freed).toBe(seen.made);
  });

  it('draws what was left when it is shown again', async () => {
    const { openGuide, back, tab, entries, entryIds, frame, drain, sources, own } = setup();
    openGuide();
    await frame();
    tab('Shells');
    tab('Vehicles');
    back();
    await frame();
    openGuide();
    await drain();
    expect(sources(entries())).toEqual(own('vehicle', entryIds()));
  });

  it.each(['picker', 'guidebook'])('are all there in the pickers and the guidebook, the %s first', async (first) => {
    const { page, ui, press, screen, back, tab, entries, entryIds, drain, sources, own, openGuide, one } = setup();
    const picker = async () => {
      ui.showTitle();
      press('raf-start');
      await drain();
      const cards = screen().all('raf-card').slice(1); // after the random one
      expect(sources(cards)).toEqual(own('vehicle', Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id)));
      void page.click(cards[0]);
      await drain();
      expect(sources(screen().all('raf-card')).every((src) => src?.startsWith('shell:'))).toBe(true);
      ui.showHud();
      const side = { id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
      ui.updateHud({
        player: side, computer: side, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0, canAim: false,
        canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 1,
      } as unknown as HudView);
      void page.click(one('raf-shell'));
      await drain();
      const inMatch = sources(one('raf-picker').all('raf-card'));
      expect(inMatch).toHaveLength(shellIds.length);
      expect(inMatch.every((src) => src?.startsWith('shell:'))).toBe(true);
    };
    const guide = async () => {
      openGuide();
      await drain();
      expect(sources(entries())).toEqual(own('vehicle', entryIds()));
      tab('Shells');
      await drain();
      expect(sources(entries())).toEqual(own('shell', entryIds()));
      back();
    };
    for (const visit of first === 'picker' ? [picker, guide] : [guide, picker]) await visit();
  });
});

describe('the line on a card', () => {
  const lines = () => [
    ...shellIds.map((id) => [`shell.${id}.short` as MessageKey, shortLine(id)] as const),
    ...vehicleIds.flatMap((vehicle) => shellIds.map((id) => [`shell.${id}.short` as MessageKey, shortLine(id, vehicle)] as const)),
  ];

  /** What the rules say of a shell thrown by this vehicle, the figures that its line has to name. */
  function figuresOf(vehicle: VehicleId, shell: ShellId): number[] {
    const damage = BASE_DAMAGE[shell] * (shell === 'bomb1910' ? BLAST_SHARE : 1);
    const kill = Math.round(killChance(vehicle, shell) * 100);
    const split = vehicle === 'mangonel';
    switch (shell) {
      case 'lance': case 'rooster': return [damage, kill];
      case 'boulder': return [damage, BLAST_RADIUS.boulder, kill];
      case 'shell': return [damage, BLAST_RADIUS.shell];
      case 'mjolnir': return [damage, shockRadius(vehicle), SHOCK_CHANCE * 100];
      case 'sword': return split ? [damage, swordsFrom(vehicle)] : [swordsFrom(vehicle), damage / swordsFrom(vehicle)];
      case 'beam': return [damage, BEAM_COOLDOWN];
      case 'bomb1910': return split ? [damage, BLAST_RADIUS.bomb1910, MEDIUM_CRATER_RADIUS] : [BLAST_RADIUS.bomb1910, damage];
      case 'molotov': return [damage, FIREBALLS];
    }
  }

  it.each(LANGS)('names in %s the figures of the vehicle that throws the shell', (lang) => {
    setLang(lang);
    const sorted = (list: number[]) => [...list].sort((a, b) => a - b);
    for (const vehicle of vehicleIds) {
      for (const shell of shellIds) {
        const line = shortLine(shell, vehicle);
        // 1910 is the name of a shell, which no line repeats.
        expect(sorted((line.match(/\d+/g) ?? []).map(Number)), `${vehicle} ${shell}: ${line}`).toEqual(sorted(figuresOf(vehicle, shell)));
        // The pellets of a Mangonel share the damage; the beam does not break up.
        expect(/共傷|shared/.test(line), `${vehicle} ${shell}: ${line}`).toBe(vehicle === 'mangonel' && shell !== 'beam');
      }
    }
  });

  it('is that of the chosen vehicle in the swap menu, whose cards before a match show the quotes', () => {
    const { ui, press, screen, page, one } = load();
    const expected = (vehicle: VehicleId) => SHELL_ORDER.map((id) => shortLine(id, vehicle));
    const texts = (node: FakeElement) => node.all('raf-short').map((n) => n.textContent);
    ui.showTitle();
    press('raf-start');
    void page.click(screen().all('raf-card').find((n) => n.textContent.includes(VEHICLES.mangonel.nameEn))!);
    expect(texts(screen())).toEqual(SHELL_ORDER.map((id) => t('menu.quote', { quote: t(`shell.${id}.quote`) })));
    ui.showHud();
    const side = { id: 'trebuchet', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
    ui.updateHud({
      player: side, computer: { ...side, id: 'mangonel' }, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0,
      canAim: false, canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 1,
    } as unknown as HudView);
    void page.click(one('raf-shell'));
    expect(texts(one('raf-picker'))).toEqual(expected('trebuchet'));
    setLang('zh-TW');
    expect(texts(one('raf-picker'))).toEqual(expected('trebuchet'));
  });

  it.each(LANGS)('is there for every item in %s, within its length', (lang) => {
    setLang(lang);
    for (const [key, line] of lines()) {
      expect(TABLES[lang], key).toHaveProperty([key]);
      expect(line, key).not.toMatch(/\{\w+\}/);
      if (lang === 'en-US') expect(line.length, line).toBeLessThanOrEqual(40);
      else {
        // 16 Chinese characters; the figures and marks between them come on top.
        expect(line.match(/\p{Script=Han}/gu)!.length, line).toBeLessThanOrEqual(16);
        expect([...line].length, line).toBeLessThanOrEqual(24);
      }
    }
  });

  it.each(LANGS)('of a vehicle is its history, from the text that the guidebook reads, in %s', (lang) => {
    const { ui, press, screen, one } = load();
    setLang(lang);
    const selectable = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
    expect(selectable).toHaveLength(9);
    const table = TABLES[lang] as Record<MessageKey, string>;
    const kept = selectable.map((id) => [`vehicle.${id}.desc`, table[`vehicle.${id}.desc`]] as const);
    try {
      for (const [key, text] of kept) table[key] = `${text} (${key})`; // a second copy of a text would miss this
      const expected = selectable.map((id) => [t(`vehicle.${id}.desc`)]);
      ui.showTitle();
      press('raf-start');
      const [random, ...cards] = screen().all('raf-card');
      expect(cards.map((card) => card.all('raf-short').map((n) => n.textContent))).toEqual(expected);
      expect(cards.map((card) => card.all('raf-wooden').map((n) => n.textContent)))
        .toEqual(selectable.map((id) => (VEHICLES[id].wooden ? [woodenLine(id)] : [])));
      expect(random.all('raf-short').map((n) => n.textContent)).toEqual([t('random.note')]);
      ui.showTitle();
      press('raf-to-guide');
      const entries = one('raf-screen').all('raf-guide-entry');
      expect(selectable.map((id) => entries.find((n) => n.attributes['data-id'] === id)!
        .all('raf-guide-desc').map((n) => n.textContent))).toEqual(expected);
    } finally {
      for (const [key, text] of kept) table[key] = text;
    }
  });

  it.each(LANGS)('of a shell before a match is its quote, from the text that the guidebook reads, in %s', (lang) => {
    const { ui, press, screen, page, one } = load();
    setLang(lang);
    const table = TABLES[lang] as Record<MessageKey, string>;
    const kept = shellIds.map((id) => [`shell.${id}.quote`, table[`shell.${id}.quote`]] as const);
    try {
      for (const [key, text] of kept) table[key] = `${text} (${key})`; // a second copy of a text would miss this
      const expected = SHELL_ORDER.map((id) => t('menu.quote', { quote: t(`shell.${id}.quote`) }));
      ui.showTitle();
      press('raf-start');
      void page.click(screen().all('raf-card')[1]); // a vehicle, after the random one
      const cards = screen().all('raf-card');
      expect(cards.map((card) => card.all('raf-short').map((n) => n.textContent))).toEqual(expected.map((text) => [text]));
      ui.showTitle();
      press('raf-to-guide');
      void page.click(one('raf-screen').all('raf-guide-tab').find((n) => n.textContent === t('guide.tab.shells'))!);
      const entries = one('raf-screen').all('raf-guide-entry');
      expect(SHELL_ORDER.map((id) => entries.find((n) => n.attributes['data-id'] === id)!
        .querySelectorAll('em').map((n) => n.textContent))).toEqual(expected.map((text) => [text]));
    } finally {
      for (const [key, text] of kept) table[key] = text;
    }
  });

  it('is all the text of a card: of a vehicle its history alone, of a shell its quote and no description', () => {
    const { ui, press, screen, page, one } = load();
    const bare = (cards: FakeElement[], kind: 'vehicle' | 'shell') => {
      expect(cards.length).toBeGreaterThan(0);
      for (const card of cards) {
        for (const id of shellIds) {
          if (kind !== 'shell') break;
          expect(card.textContent).not.toContain(t(`shell.${id}.desc`));
        }
        if (kind === 'shell') expect(shellIds.filter((id) => card.textContent.includes(t(`shell.${id}.quote`)))).toHaveLength(1);
        if (kind === 'vehicle') expect(vehicleIds.filter((id) => card.textContent.includes(t(`vehicle.${id}.desc`)))).toHaveLength(1);
        expect(card.all('raf-short')).toHaveLength(1);
      }
    };
    ui.showTitle();
    press('raf-start');
    bare(screen().all('raf-card').slice(1), 'vehicle'); // after the random one
    void page.click(screen().all('raf-card')[1]);
    bare(screen().all('raf-card'), 'shell');
    ui.showHud();
    const side = { id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
    ui.updateHud({
      player: side, computer: side, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0, canAim: false,
      canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 1,
    } as unknown as HudView);
    const picker = one('raf-picker').all('raf-card');
    expect(picker).toHaveLength(shellIds.length);
    for (const card of picker) {
      expect(card.textContent).not.toMatch(/instant kill|Breaks into|stay as obstacles/);
      for (const id of shellIds) {
        expect(card.textContent).not.toContain(t(`shell.${id}.desc`));
        expect(card.textContent).not.toContain(t(`shell.${id}.quote`));
      }
    }
  });
});

describe('the result on a short screen', () => {
  it('has the notice of an update and its button on one row, in a stylesheet for low screens only', () => {
    const css = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    const low = css.slice(css.indexOf('@media (max-height: 480px)'));
    expect(low).toMatch(/\.raf-result \.raf-update \{[^}]*flex-direction: row/);
    expect(low).toMatch(/\.raf-result \.raf-update \.raf-primary \{[^}]*min-height: 48px/);
  });
});

describe('the controls of the guidebook', () => {
  it('are no smaller than a finger, and it sets no layer of its own', () => {
    const css = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.raf-btn \{[^}]*min-height: 48px/);
    for (const [, body] of css.matchAll(/\.raf-guide[^{}]*\{([^{}]*)\}/g)) expect(body).not.toMatch(/z-index|min-height/);
  });
});
