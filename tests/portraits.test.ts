import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPortraits, type PortraitRenderer } from '../src/render/portraits';
import { isAmmo } from '../src/render/voxmodels/ammo';
import { VEHICLES } from '../src/sim/data';
import { createMenus } from '../src/ui/menus';
import { createPictures, type Picture } from '../src/ui/pictures';
import { SHELL_ORDER } from '../src/ui/shell-order';

const vehicles = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
const shells = [...SHELL_ORDER]; // as the cards show them

/** As much of an element as the menus touch. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  scrollTop = 0;
  hidden = false;
  alt = '';
  src = '';
  private text = '';
  style = { setProperty: () => {} };
  constructor(readonly tag = 'div') {
    super();
  }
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
  setAttribute(): void {}
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all((node) => node.className.split(' ').includes(selector.slice(1)))[0] ?? null;
  }
  all(match: (node: Node) => boolean): Node[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))];
  }
}

const has = (name: string) => (node: Node) => node.className.split(' ').includes(name);
const click = (node: Node) => void node.dispatchEvent(new Event('click'));
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) })); // reduced motion: a press acts at once
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('document', { createElement: (tag: string) => new Node(tag) });
});
afterEach(() => void vi.unstubAllGlobals());

function menus(picture?: Picture) {
  const root = new Node();
  const installer = { mode: () => 'none', install: () => {} } as never;
  const made = createMenus(root as unknown as HTMLElement, () => {}, () => {}, installer, undefined, createPictures(picture));
  made.showTitle();
  click(root.all(has('raf-primary'))[0]);
  // The cards of what there is, not that of what is left to chance.
  const cards = () => root.all(has('raf-card')).filter((node) => !has('raf-card-random')(node));
  const images = () => cards().map((card) => card.all((n) => n.tag === 'img'));
  const back = () => click(root.all(has('raf-back'))[0]);
  return { cards, images, back, redraw: made.redraw };
}

describe('pictures on the cards', () => {
  it('are shown on every vehicle and shell card, named, and asked for once each', async () => {
    const picture = vi.fn<Picture>(async (kind, id) => `data:${kind}/${id}`);
    const screen = menus(picture);
    const check = (kind: string, ids: string[]) => {
      expect(screen.images().map((list) => list.map((image) => image.src))).toEqual(ids.map((id) => [`data:${kind}/${id}`]));
      for (const card of screen.cards()) {
        expect(card.all((n) => n.tag === 'img')[0].alt).toBe(card.all((n) => n.tag === 'strong')[0].textContent);
      }
    };
    screen.redraw(); // before any has arrived
    await settle();
    check('vehicle', vehicles);
    click(screen.cards()[0]);
    await settle();
    check('shell', shells);
    screen.back();
    check('vehicle', vehicles); // at once
    click(screen.cards()[0]);
    check('shell', shells);
    expect(picture.mock.calls.length).toBe(vehicles.length + shells.length);
  });

  it.each([
    ['without a maker', undefined],
    ['when it has none', async () => null],
    ['when it fails', () => Promise.reject(new Error('no'))],
    ['when it throws', () => { throw new Error('no'); }],
  ] as [string, Picture | undefined][])('are left out %s', async (_, picture) => {
    const plain = menus().cards().map((card) => card.textContent);
    const screen = menus(picture);
    await settle();
    expect(screen.images().flat()).toEqual([]);
    expect(screen.cards().map((card) => card.textContent)).toEqual(plain);
    expect(screen.cards().flatMap((card) => card.all(has('raf-picture'))).every((slot) => slot.hidden)).toBe(true);
    screen.redraw();
    if (picture) expect(screen.cards().flatMap((card) => card.all(has('raf-picture')))).toEqual([]);
  });
});

describe('the portraits', () => {
  function setup(fail = false) {
    const frames: (() => void)[] = [];
    const seen = { made: 0, disposed: 0, lost: 0, drawn: 0, geometries: new Set<unknown>(), freed: new Set<unknown>() };
    const renderer = (): PortraitRenderer => {
      seen.made++;
      if (fail) throw new Error('no WebGL');
      return {
        domElement: { toDataURL: () => `data:${seen.drawn}` },
        setSize: () => {},
        render(scene, camera) {
          seen.drawn++;
          scene.updateMatrixWorld(true);
          const box = new THREE.Box3();
          scene.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            box.expandByObject(o);
            for (const r of [o.geometry, o.material] as THREE.BufferGeometry[]) {
              if (seen.geometries.has(r)) continue;
              seen.geometries.add(r);
              r.addEventListener('dispose', () => seen.freed.add(r));
            }
          });
          expect(box.isEmpty()).toBe(false);
          let reach = 0;
          for (let i = 0; i < 8; i++) {
            const p = new THREE.Vector3(
              i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z,
            ).project(camera);
            expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThanOrEqual(1);
            reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
          }
          expect(reach).toBeGreaterThan(0.9);
        },
        dispose: () => void seen.disposed++,
        forceContextLoss: () => void seen.lost++,
      };
    };
    const picture = createPortraits({ renderer, nextFrame: (run) => void frames.push(run) });
    return { picture, frames, seen };
  }

  it('draws every model, one a frame, inside the view, then frees it all', async () => {
    const { picture, frames, seen } = setup();
    const asked = [...vehicles.map((id) => picture('vehicle', id)), ...shells.map((id) => picture('shell', id))];
    expect(seen.made).toBe(0);
    let count = 0;
    while (frames.length > 0) {
      expect(frames.length).toBe(1);
      frames.shift()!();
      expect(seen.drawn).toBe(++count);
    }
    expect((await Promise.all(asked)).every((url) => url?.startsWith('data:'))).toBe(true);
    expect(count).toBe(asked.length);
    expect([seen.made, seen.disposed, seen.lost]).toEqual([1, 1, 1]);
    expect(seen.freed.size).toBe(seen.geometries.size);
  });

  it('draws the beam as a voxel model, which the shots in a match do not use', async () => {
    let meshes: THREE.Mesh[] = [];
    const picture = createPortraits({
      renderer: () => ({
        domElement: { toDataURL: () => 'data:beam' },
        setSize: () => {},
        render: (scene) => scene.traverse((o) => void (o instanceof THREE.Mesh && meshes.push(o))),
        dispose: () => {},
        forceContextLoss: () => {},
      }),
      nextFrame: (run) => void setTimeout(run, 0),
    });
    expect(await picture('shell', 'beam')).toBe('data:beam');
    expect(meshes.length).toBe(1);
    const { geometry } = meshes[0];
    expect(geometry).not.toBeInstanceOf(THREE.BoxGeometry);
    expect(geometry.getAttribute('color').count).toBeGreaterThan(500);
    expect(isAmmo('beam')).toBe(false);
  });

  it('gives no picture, and does not try again, without a renderer', async () => {
    const { picture, frames, seen } = setup(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const asked = [picture('vehicle', vehicles[0]), picture('shell', shells[0])];
    while (frames.length > 0) frames.shift()!();
    expect(await Promise.all(asked)).toEqual([null, null]);
    expect(seen.made).toBe(1);
    warn.mockRestore();
  });
});
