import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapId } from '../src/contract';
import { setLang, t } from '../src/i18n';
import { MAP_IDS } from '../src/sim/terrain';
import { createMenus } from '../src/ui/menus';
import { install, type FakeElement } from './fakedom';
import { sheet } from './sheet';

let page: ReturnType<typeof install>;
beforeEach(() => {
  page = install();
  setLang('en-US');
});
afterEach(() => {
  setLang('zh-TW');
  page.reset();
  vi.unstubAllGlobals();
});

/** The vehicle screen against the computer on easy, where the picker is. */
function picker(): FakeElement {
  const root = page.document.createElement('div') as unknown as FakeElement;
  page.root.appendChild(root);
  createMenus(root as unknown as HTMLElement, () => {}, () => {}, { mode: () => 'none', install: () => {} } as never).showTitle();
  page.press(root.all('raf-start')[0]);
  return root.all('raf-screen')[0];
}

/** Row 1 open country and works, row 2 cities. */
const ROWS: MapId[][] = [
  ['battlefield', 'beach', 'farm', 'forest', 'railway', 'highway', 'warehouse', 'airport'],
  ['tokyo', 'london', 'taipei', 'hongkong', 'paris', 'downtown', 'dubai', 'shanghai'],
];
/** The maps of the registry that the list does not name follow it. */
const SHOWN = [...ROWS.flat(), ...MAP_IDS.filter((id) => !ROWS.flat().includes(id))];
const mapName = (id: MapId) => t(`map.${id}.name`);

describe('the order of the map picker', () => {
  it('is that of the list, with what it does not name after it in the order of the registry', () => {
    const grid = picker().all('raf-maps')[0];
    expect(grid.all('raf-map').map((n) => n.textContent)).toEqual(SHOWN.map(mapName));
  });

  it('has every map of the registry exactly once', () => {
    const shown = picker().all('raf-map-name').map((n) => n.textContent);
    for (const id of MAP_IDS) expect(shown.filter((name) => name === mapName(id)), id).toHaveLength(1);
    expect(shown).toHaveLength(MAP_IDS.length + 1);
  });

  it('has "Random" alone before the grid, in the group of the maps', () => {
    const [box] = picker().all('raf-map-choice');
    const [grid] = box.all('raf-maps');
    const random = box.all('raf-map')[0];
    expect(random.textContent).toBe('Random');
    expect(random.classes()).toContain('raf-map-random');
    expect(grid.contains(random)).toBe(false);
    expect(box.children.indexOf(random)).toBeLessThan(box.children.indexOf(grid));
    expect(box.getAttribute('role')).toBe('group');
    expect(box.getAttribute('aria-label')).toBe(t('menu.map'));
  });
});

describe('the grid of the map picker', () => {
  const code = () => sheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const MEDIA = /@media([^{]*)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;

  /** What the stylesheet says of exactly this selector, in `css`: without one given, outside every @media. */
  const rule = (selector: string, css = code().replace(MEDIA, '')) => {
    const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)];
    return Object.fromEntries(rules.filter(([, name]) => name.trim() === selector)
      .flatMap(([, , body]) => body.split(';').map((line) => line.split(/:(.*)/s).map((s) => s.trim())).filter(([name]) => name)));
  };

  /** The columns of the grid at this size: the CSS is not laid out here, so the rules that bear on it are read. */
  const columnsAt = (width: number, height: number) => {
    if (height > width) return Number(rule('.raf-upright .raf-maps')['--cols']);
    let columns = rule('.raf-maps')['--cols'];
    for (const [, query, body] of code().matchAll(MEDIA)) {
      const cols = rule('.raf-maps', body)['--cols'];
      if (!cols) continue;
      const [, max] = /^\(max-width: (\d+)px\)$/.exec(query.trim())!;
      if (width <= Number(max)) columns = cols;
    }
    return Number(columns);
  };

  it('has 8 equal columns, and 4 on an upright phone', () => {
    const grid = rule('.raf-maps');
    expect([grid.display, grid['grid-template-columns'], grid['--cols']]).toEqual(['grid', 'repeat(var(--cols), minmax(0, 1fr))', '8']);
    expect(rule('.raf-upright .raf-maps')).toEqual({ '--cols': '4' });
  });

  it('takes 4 columns just where 8 would make a name smaller than 9px', () => {
    expect([columnsAt(553, 320), columnsAt(554, 320)]).toEqual([4, 8]);
    // --col and the font size as the next test reads them.
    const size = (width: number) => ((width - 24 - 7 * 3) / 8 - 6) / 6.4;
    expect(size(553)).toBeLessThan(9);
    expect(size(554)).toBeGreaterThanOrEqual(9);
  });

  it('keeps a label on one line', () => {
    expect(rule('.raf-maps .raf-map')['white-space']).toBe('nowrap');
  });

  // Safe areas: those of a phone with a notch, held the way it is at that size.
  it.each([
    ['480x320', 480, 4, 0], ['533x320', 533, 4, 0],
    ['568x320', 568, 8, 0], ['844x390', 844, 8, 47], ['390x844', 390, 4, 0], ['360x740', 360, 4, 0], ['1280x800', 1280, 8, 0],
  ])('has room for the longest name in both languages at %s', (screen, width, columns, side) => {
    expect(columnsAt(width, Number(screen.split('x')[1]))).toBe(columns);
    const grid = rule('.raf-maps');
    const button = rule('.raf-maps .raf-map');
    // The padding of a menu on both sides, and the gaps between the columns.
    const [, edge] = /\+ (\d+)px\)$/.exec(rule('.raf-screen').padding)!;
    const gap = Number.parseFloat(grid.gap.split(' ')[1]);
    const column = (width - 2 * side - 2 * Number(edge) - (columns - 1) * gap) / columns;
    expect(grid['--col']).toBe(
      `calc((100vw - var(--safe-l) - var(--safe-r) - ${2 * Number(edge)}px - (var(--cols) - 1) * ${gap}px) / var(--cols))`,
    );
    const [, max, taken, per] = /^min\((\d+)px, calc\(\(var\(--col\) - (\d+)px\) \/ ([\d.]+)\)\)$/.exec(button['font-size'])!;
    const size = Math.min(Number(max), (column - Number(taken)) / Number(per));
    expect(size).toBeGreaterThan(9);
    const inner = column - 2 * Number.parseFloat(button['border-width']);
    const spacing = Number.parseFloat(button['letter-spacing']); // in em
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      for (const id of MAP_IDS) {
        // The widest of the monospace fonts takes 0.62 em for a Latin letter; a Chinese character takes 1 em.
        const ems = [...mapName(id)].reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 0.62 : 1) + spacing, 0);
        expect(ems * size, `${lang} ${id}`).toBeLessThanOrEqual(inner);
      }
    }
  });
});

// The CSS is not laid out here, so the width left for the heading is worked out from the rules that bear on it.
describe('the heading of the choosing screens', () => {
  const code = () => sheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const MEDIA = /@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g;
  /** The declarations of the rules whose selector list has exactly this one, outside every @media. */
  const rule = (selector: string) => Object.fromEntries([...code().replace(MEDIA, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(([, names]) => names.split(',').some((name) => name.trim() === selector))
    .flatMap(([, , body]) => body.split(';').map((line) => line.split(/:(.*)/s).map((s) => s.trim())).filter(([name]) => name)));
  const px = (value: string) => Number.parseFloat(value);

  it.each([[480, 0], [568, 0], [844, 47]])('stays on one line and clear of Back and the gear at %s px wide', (width, side) => {
    const head = rule('.raf-screen.raf-select .raf-menu-head');
    const [, pad] = /^0 (\d+)px$/.exec(head.padding)!;
    const [, edge] = /\+ (\d+)px\)$/.exec(rule('.raf-screen').padding)!;
    const start = Number(edge) + Number(pad); // from the safe area, on either side
    // Back: its offset in the corner and its widest.
    const [, left] = /\+ (\d+)px\)$/.exec(rule('.raf-corner').left)!;
    expect(start).toBeGreaterThanOrEqual(Number(left) + px(rule('.raf-tool')['max-width']) + 4);
    // The gear: as wide as a button is at least, or as its picture with what is round it.
    const [, right] = /\+ (\d+)px\)$/.exec(rule('.raf-screen:not([hidden]) ~ .raf-tools').right)!;
    const gear = Math.max(px(rule('.raf-btn')['min-width']), px(rule('.raf-art-gear').width));
    expect(start).toBeGreaterThanOrEqual(Number(right) + gear + 4);
    // An h2 is one and a half times the text around it; 0.62 em for a Latin letter, 1 em for a Chinese one.
    const size = 1.5 * px(rule('.raf')['font-size']);
    for (const lang of ['en-US', 'zh-TW'] as const) {
      setLang(lang);
      for (const key of ['menu.pickVehicle', 'menu.pickShell'] as const) {
        const ems = [...t(key)].reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 0.62 : 1), 0);
        expect(ems * size, `${lang} ${key}`).toBeLessThanOrEqual(width - 2 * side - 2 * start);
      }
    }
  });
});
