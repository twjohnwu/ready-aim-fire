import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: a build script, without types
import { buildVersion } from '../scripts/build-version.mjs';
import packageText from '../package.json?raw';
import { t } from '../src/i18n';
import { createMenus, type Menus } from '../src/ui/menus';

/** Whether the stubbed connection screen shows a code. */
const code = vi.hoisted(() => ({ shown: false }));
vi.mock('../src/ui/pairing', () => ({
  createPairing: () => ({
    render: (root: Element) => {
      if (!code.shown) return;
      const node = document.createElement('div');
      node.className = 'raf-qr';
      root.appendChild(node);
    },
    stop: () => {},
  }),
}));

const versionOf = buildVersion as (version: string, hash?: string, dirty?: boolean) => string;

/** As much of an element as the title and awards screens touch. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  hidden = false;
  scrollTop = 0;
  style = { setProperty: () => {} };
  private text = '';
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all(selector.slice(1))[0] ?? null;
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

let root: Node;
let menus: Menus;
const screen = () => root.all('raf-screen')[0];
/** The first class of each part of the screen, from the top. */
const parts = () => screen().children.map((c) => c.className.split(' ').at(-1));

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) })); // reduced motion: a press acts at once
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('document', { createElement: () => new Node() });
  root = new Node();
  const installer = { mode: () => 'none', install: () => {} } as never;
  const pairing = { onPairing: () => {}, onLink: () => {} };
  code.shown = false;
  menus = createMenus(root as unknown as HTMLElement, () => {}, () => {}, installer, pairing);
  menus.showTitle();
});
afterEach(() => void vi.unstubAllGlobals());

describe('the title screen', () => {
  it('shows the version right above the start button', () => {
    const at = parts().indexOf('raf-version');
    expect(parts()[at + 1]).toBe('raf-primary');
    expect(screen().children[at].textContent.startsWith(__BUILD_VERSION__)).toBe(true);
    const { version } = JSON.parse(packageText) as { version: string };
    expect(__BUILD_VERSION__.replace(/\+? \([0-9a-f]+\)$/, '')).toBe(`v${version}`);
  });

  it('keeps the three links in one line at the foot', () => {
    expect(parts().at(-1)).toBe('raf-links');
    expect(root.all('raf-links')[0].all('raf-source')).toHaveLength(3);
  });

  it('puts the word for the difficulty before the modes', () => {
    const [label, ...modes] = root.all('raf-modes')[0].children;
    expect(label.textContent).toBe(t('menu.difficulty'));
    expect(modes).toHaveLength(3);
    expect(root.all('raf-modes')[0].attributes).toEqual({ role: 'group', 'aria-label': t('menu.difficulty') });
  });

  it('opens the awards from their button, in the top left corner', () => {
    expect(root.all('raf-to-awards')[0].className.split(' ')).toContain('raf-corner');
    root.all('raf-to-awards')[0].dispatchEvent(new Event('click'));
    expect(screen().className).toBe('raf-screen raf-awards');
  });
});

describe('the Back button', () => {
  const backs = () => screen().all('raf-back');
  const click = (name: string) => void screen().all(name)[0].dispatchEvent(new Event('click'));
  const inCorner = () => {
    expect(backs()).toHaveLength(1);
    expect(screen().all('raf-corner')).toEqual(backs());
  };

  it('is in the top left corner of the awards, vehicle, shell and two-player screens', () => {
    click('raf-to-awards');
    inCorner();
    menus.showTitle();
    click('raf-primary');
    inCorner();
    click('raf-card');
    inCorner();
    menus.showVersus();
    inCorner();
  });

  it('is in the corner of a connection screen without a code, and not over a code', () => {
    menus.showPairing('guest');
    inCorner();
    code.shown = true;
    menus.redraw();
    expect(backs()).toHaveLength(1);
    expect(screen().all('raf-corner')).toEqual([]);
    code.shown = false;
    menus.redraw();
    inCorner();
  });
});

describe('the version of a build', () => {
  it('is the one of the package, with the hash and a mark for a dirty tree', () => {
    expect(versionOf('1.0.0', 'abc1234')).toBe('v1.0.0 (abc1234)');
    expect(versionOf('1.0.0', 'abc1234', true)).toBe('v1.0.0+ (abc1234)');
    expect(versionOf('1.0.0')).toBe('v1.0.0');
    expect(versionOf('1.0.0', '', true)).toBe('v1.0.0');
  });
});
