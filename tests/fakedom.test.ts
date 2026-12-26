import { afterEach, describe, expect, it, vi } from 'vitest';
import { install, type FakeElement } from './fakedom';

afterEach(() => void vi.unstubAllGlobals());

/** A button on the page, and the types of the events it hears. */
function button() {
  const page = install();
  const node = page.root.appendChild(page.document.createElement('button'));
  const heard: string[] = [];
  for (const type of ['pointerdown', 'pointerup', 'click']) node.addEventListener(type, () => heard.push(type));
  return { page, node, heard };
}

describe('a press on the stand-in', () => {
  it('is pointerdown, pointerup and the click, in that order', () => {
    const { page, node, heard } = button();
    page.press(node);
    expect(heard).toEqual(['pointerdown', 'pointerup', 'click']);
  });

  it.each(['press', 'click', 'touch', 'release'] as const)('by %s is refused on a detached element', (act) => {
    const { page, node, heard } = button();
    node.remove();
    expect(() => page[act](node)).toThrow('detached');
    expect(heard).toEqual([]);
  });

  const AFTER_RELEASE: [string, (node: FakeElement) => void][] = [
    ['hides itself', (node) => void (node.hidden = true)],
    ['disables itself', (node) => void (node.disabled = true)],
    ['takes itself off the page', (node) => node.remove()],
  ];
  describe.each(['press', 'touch'] as const)('by %s', (act) => {
    it.each(AFTER_RELEASE)('sends no click to a button that %s on pointerup', (_, change) => {
      const { page, node, heard } = button();
      node.addEventListener('pointerup', () => change(node));
      page[act](node);
      expect(heard).toEqual(['pointerdown', 'pointerup']);
    });
  });

  it.each(AFTER_RELEASE)('by a finger sends no click to what is under it if that %s', (_, change) => {
    const { page, node } = button();
    const under = page.root.appendChild(page.document.createElement('button'));
    const clicked = vi.fn();
    under.addEventListener('click', clicked);
    node.addEventListener('pointerup', () => change(under));
    page.touch(node, () => under);
    expect(clicked).not.toHaveBeenCalled();
  });
});

describe('a key on the stand-in', () => {
  const UNREACHABLE: [string, string, (node: FakeElement) => void][] = [
    ['detached', 'detached', (node) => node.remove()],
    ['hidden', 'hidden', (node) => void (node.hidden = true)],
    ['disabled', 'disabled', (node) => void (node.disabled = true)],
    ['in a hidden ancestor', 'hidden', (node) => void (node.parent!.hidden = true)],
  ];
  it.each(UNREACHABLE)('is refused on a named target that is %s', (_, why, change) => {
    const { page, node } = button();
    const heard = vi.fn();
    node.addEventListener('keydown', heard);
    change(node);
    expect(() => page.key('Enter', {}, node)).toThrow(why);
    expect(heard).not.toHaveBeenCalled();
  });

  it('goes to what has the focus, or to the body, when no target is named', () => {
    const { page, node } = button();
    expect(page.key('Enter').target).toBe(page.document.body);
    node.focus();
    expect(page.key('Enter').target).toBe(node);
    node.remove();
    expect(page.key('Enter').target).toBe(page.document.body);
  });
});
