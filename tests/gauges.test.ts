// @ts-expect-error: this project has no types for Node
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PITCH_MAX, PITCH_MIN, type HudView } from '../src/contract';
import { createGauges } from '../src/ui/gauges';

/** As much of an element as the gauges touch. The scale is 100px high, from y = 100 to y = 200. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  textContent = '';
  hidden = false;
  style: Record<string, string> = {};
  appendChild(child: Node): void {
    this.children.push(child);
  }
  setAttribute(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 100, right: 48, bottom: 200, width: 48, height: 100 };
  }
}

function setup() {
  const edge = new Node();
  const turn = vi.fn();
  const gauges = createGauges(edge as unknown as HTMLElement, new Node() as unknown as HTMLElement, turn);
  const elevation = edge.children[0];
  const scale = elevation.children[1];
  const tag = scale.children.at(-1)!;
  const send = (type: string, clientY = 150, pointerId = 1) =>
    void elevation.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId, clientY }));
  return { gauges, turn, tag, send };
}
const view = (pitchDeg: number) => ({ player: { x: 0, z: 0 }, computer: { x: 0, z: 10 }, yawDeg: 0, pitchDeg }) as HudView;

beforeEach(() => vi.stubGlobal('document', { createElement: () => new Node() }));
afterEach(() => vi.unstubAllGlobals());

describe('the number of the elevation scale', () => {
  it('shows the same value, and the drag turns by the same', () => {
    const { gauges, turn, tag, send } = setup();
    gauges.update(view(45));
    send('pointerdown', 100);
    send('pointermove', 200);
    expect(turn.mock.calls[0][1]).toBeCloseTo(PITCH_MAX - (45 * Math.PI) / 180);
    expect(turn.mock.calls[1][1]).toBeCloseTo(PITCH_MIN - PITCH_MAX);
    gauges.update(view(30));
    expect(tag.textContent).toBe('30.0°');
  });
});

// Not through Vite, which gives tests an empty stylesheet.
const sheet: string = readFileSync(new URL('../src/ui/ui.css', import.meta.url), 'utf8');
/** Every rule that reaches the number of the elevation scale, also one for some screens only. */
const TAG = [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
  selectors.split(',').map((s) => ({ selector: s.trim(), body }))
    .filter(({ selector }) => /\.raf-(scale|elevation)\b.*\.raf-pointer(?![\w-]|::)/.test(selector)));

describe('the place of that number', () => {
  it('is inside the bar, by one rule for both layouts', () => {
    expect(TAG.map((r) => r.selector)).toEqual(['.raf-scale .raf-pointer']);
    const declared = TAG[0].body.split(';').map((d) => d.trim()).filter(Boolean);
    expect(declared).toEqual(expect.arrayContaining(['left: 0', 'right: 0', 'text-align: center', 'transform: translateY(50%)']));
  });

  it('has nothing left of the tag that was lifted out while held', () => {
    const gone = ['raf', 'lifted'].join('-'); // not written out, so that this file passes too
    for (const dir of ['../src/', './']) {
      const root = new URL(dir, import.meta.url);
      for (const file of readdirSync(root, { recursive: true }) as string[]) {
        if (/\.(ts|css|md)$/.test(file)) expect(readFileSync(new URL(file, root), 'utf8'), file).not.toContain(gone);
      }
    }
  });
});
