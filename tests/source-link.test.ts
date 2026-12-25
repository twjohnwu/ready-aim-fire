import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMenus, sourceUrl } from '../src/ui/menus';

const REPOSITORY = 'https://github.com/someone/game';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

/** As much of an element as the title screen touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  textContent = '';
  href = '';
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(): void {}
  all(name: string): Node[] {
    return [...(this.className === name ? [this] : []), ...this.children.flatMap((c) => c.all(name))];
  }
}

afterEach(() => void vi.unstubAllGlobals());

describe('the link to the source', () => {
  it('leads to the exact commit, or to the repository when there is none', () => {
    expect(sourceUrl(REPOSITORY, COMMIT)).toBe(`${REPOSITORY}/tree/${COMMIT}`);
    expect(sourceUrl(REPOSITORY, '')).toBe(REPOSITORY);
  });

  it('is on the title screen, with the licence and the notices beside it', () => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('document', { createElement: () => new Node() });
    const root = new Node();
    const installer = { mode: () => 'none', install: () => {} } as never;
    createMenus(root as unknown as HTMLElement, () => {}, () => {}, installer).showTitle();
    expect(root.all('raf-source').map((link) => link.href)).toEqual([
      sourceUrl(__REPOSITORY_URL__, __BUILD_COMMIT__), './LICENSE.txt', './THIRD-PARTY-NOTICES.txt',
    ]);
    expect(__BUILD_COMMIT__).toMatch(/^([0-9a-f]{40}|[0-9a-f]{64})?$/); // SHA-1 or SHA-256
  });
});
