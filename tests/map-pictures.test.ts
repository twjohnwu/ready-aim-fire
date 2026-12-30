import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type MapId } from '../src/contract';
import { setLang } from '../src/i18n';
import { COLORS } from '../src/render/terrain';
import { createSim } from '../src/sim';
import { fingerprint } from '../src/sim/snapshot';
import { MAP_IDS } from '../src/sim/terrain';
import { mapCells } from '../src/ui/mappic';
import { createMenus } from '../src/ui/menus';
import { FakeElement, install } from './fakedom';
import { sheet } from './sheet';

let page: ReturnType<typeof install>;
/** The pixels of every picture that was drawn, in that order. */
let drawn: Uint8ClampedArray[];
beforeEach(() => {
  page = install();
  setLang('en-US');
  drawn = [];
});
afterEach(() => {
  setLang('zh-TW');
  page.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A canvas that keeps what is put on it; the stand-in DOM alone has none. */
function withCanvas(): void {
  vi.spyOn(FakeElement.prototype, 'getContext').mockImplementation((() => ({
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: ({ data }: { data: Uint8ClampedArray }) => drawn.push(data),
  })) as never);
}

/** The menus, and what opens the vehicle screen against the computer on easy, where the picker is. */
function menus() {
  const root = page.document.createElement('div') as unknown as FakeElement;
  page.root.appendChild(root);
  const made = createMenus(root as unknown as HTMLElement, () => {}, () => {}, { mode: () => 'none', install: () => {} } as never);
  return {
    open(): FakeElement {
      made.showTitle();
      page.press(root.all('raf-start')[0]);
      return root.all('raf-screen')[0];
    },
  };
}

const canvases = (node: FakeElement) => node.all().filter((n) => n.tag === 'canvas');

describe('the pictures of the map picker', () => {
  it('are one for every map, a pixel to a cell, and none for "Random"', () => {
    withCanvas();
    const screen = menus().open();
    const [grid] = screen.all('raf-maps');
    expect(grid.all('raf-map').map((button) => canvases(button).length)).toEqual(MAP_IDS.map(() => 1));
    for (const canvas of canvases(grid)) {
      expect(canvas).toMatchObject({ width: MAP_W, height: MAP_D });
      expect(canvas.getAttribute('aria-hidden')).toBe('true');
    }
    expect(drawn).toHaveLength(MAP_IDS.length);
    for (const data of drawn) expect(data.filter((_, i) => i % 4 === 3).every((alpha) => alpha === 255)).toBe(true);
    const [random] = screen.all('raf-map-random');
    expect(canvases(random)).toHaveLength(0);
    expect(random.textContent).toBe('Random');
  });

  it('are drawn once, however often the picker is drawn', () => {
    withCanvas();
    const made = menus();
    let screen = made.open();
    const first = canvases(screen);
    page.press(screen.all('raf-maps')[0].all('raf-map')[2]); // the screen is drawn anew
    screen = made.open(); // and opened again
    expect(canvases(screen)).toEqual(first);
    expect(drawn).toHaveLength(MAP_IDS.length);
  });

  it('are painted again once a context that was lost is back', () => {
    withCanvas();
    const made = menus();
    const [first, second] = canvases(made.open());
    const [before] = drawn;
    for (const { run } of first.listeners.filter(({ type }) => type === 'contextrestored')) run({} as never);
    expect(drawn).toHaveLength(MAP_IDS.length + 1);
    expect(drawn.at(-1)).toEqual(before);
    expect(canvases(made.open()).slice(0, 2)).toEqual([first, second]);
  });

  it('leave their places empty where there is no canvas', () => {
    const screen = menus().open();
    expect(canvases(screen)).toHaveLength(0);
    for (const place of screen.all('raf-map-picture')) expect(place.children).toHaveLength(0);
  });

  it('differ from map to map', () => {
    const seen = new Map<string, MapId>();
    for (const id of MAP_IDS) {
      const cells = mapCells(id);
      expect(cells).toHaveLength(MAP_W * MAP_D);
      expect(new Set(cells).size, id).toBeGreaterThan(1);
      const key = cells.join();
      expect(seen.get(key), `${id} looks like`).toBeUndefined();
      seen.set(key, id);
    }
  });

  it('show water, trees, decks and, darker, what is built', () => {
    const has = (map: MapId, colour: number) => mapCells(map).includes(colour);
    expect(has('forest', COLORS[Block.Leaf])).toBe(true);
    expect(has('shanghai', COLORS[Block.Water])).toBe(true);
    expect(has('shanghai', COLORS[Block.Wood])).toBe(true); // its piers
    // The walls of the warehouses are of metal, and stand: 0x7f91a6 at 0.65.
    expect(has('warehouse', 0x535e6c)).toBe(true);
    expect(has('warehouse', COLORS[Block.Metal])).toBe(false);
  });

  it('change nothing of a match that is running, nor of one made after', () => {
    for (const map of MAP_IDS) {
      const config = { playerVehicle: 'abrams', playerShell: 'shell', map, seed: 7 } as const;
      const running = createSim(config);
      const digest = () => fingerprint(running.state.terrain, running.state);
      const before = digest();
      for (const id of MAP_IDS) mapCells(id);
      expect(digest(), map).toBe(before);
      const later = createSim(config);
      expect(fingerprint(later.state.terrain, later.state), map).toBe(before);
    }
  });

  it('are sharp, as wide as their button allows, smaller on a low screen, and "?" for "Random"', () => {
    const code = sheet().replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => [...code.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
      .filter(([, name]) => name.trim() === selector).map(([, , body]) => body.replace(/\s+/g, ' ').trim());
    expect(rule('.raf-map-picture canvas')).toEqual(['display: block; width: 100%; image-rendering: pixelated;']);
    expect(rule('.raf-map-picture')).toEqual([
      'display: block; width: 100%; max-width: 96px; padding: 0 2px;', 'max-width: 64px;',
    ]);
    expect(code).toMatch(/@media \(max-height: 500px\) \{\s*\.raf-map-picture \{/);
    expect(rule('.raf-map-random .raf-map-picture::before')[0]).toContain("content: '?'");
    expect(rule('.raf-map-random .raf-map-picture:empty')[0]).toContain('display: flex');
  });
});
