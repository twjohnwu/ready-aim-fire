// What a player sees, hears and reads of the fountain show of Dubai.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, SimEvent } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, type Lang, t, TABLES } from '../src/i18n';
import { FountainView } from '../src/render/fountain';
import { Res } from '../src/render/res';
import { fountainOf } from '../src/render/tracks';
import { createDuel } from '../src/sim';
import { FOUNTAIN } from '../src/sim/maps/dubai';
import { MAP_IDS } from '../src/sim/terrain';

const LANGS = Object.keys(TABLES) as Lang[];

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe.each(['high', 'low'] as const)('the fountain, %s quality', (quality) => {
  function show(fountain: MatchState['fountain']) {
    const { state } = createDuel({ seed: 1, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    state.fountain = fountain;
    const view = new FountainView(new Res(), { glow: { sprite() {} } }, quality);
    view.load(state, fountainOf('dubai'));
    const [jets, lamps] = view.root.children as THREE.InstancedMesh[];
    const run = (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) view.update(state, i / 60);
    };
    /** The box of all that stands there. */
    const box = () => {
      const all = new THREE.Box3();
      const m = new THREE.Matrix4();
      const unit = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
      for (let i = 0; i < jets.count; i++) {
        jets.getMatrixAt(i, m);
        all.union(unit.clone().applyMatrix4(m));
      }
      return all;
    };
    return { state, run, box, seen: () => [jets.count > 0, lamps.count > 0] };
  }

  it('has nothing on the lake, then lights, then the jets, and nothing again', () => {
    const { state, run, seen, box } = show(null);
    run(0.1);
    expect(seen()).toEqual([false, false]);
    state.fountain = { begins: state.turnNumber + 2, hidden: false };
    run(0.1);
    expect(seen()).toEqual([false, true]);
    state.turnNumber += 2;
    run(2);
    expect(seen()).toEqual([true, false]);
    // As the rules have the wall.
    const { min, max } = box();
    expect([max.y, min.y]).toEqual([expect.closeTo(FOUNTAIN.top, 1), expect.closeTo(FOUNTAIN.top - 10, 1)]);
    expect(min.x).toBeGreaterThanOrEqual(FOUNTAIN.x0);
    expect(max.x).toBeLessThanOrEqual(FOUNTAIN.x1 + 1);
    expect(min.z).toBeGreaterThanOrEqual(FOUNTAIN.z0);
    expect(max.z).toBeLessThanOrEqual(FOUNTAIN.z1 + 1);
    state.fountain = null;
    run(2);
    expect(seen()).toEqual([false, false]);
  });

  it('shows nothing of a hidden one before it rises', () => {
    const { state, run, seen } = show({ begins: 3, hidden: true });
    run(0.5);
    expect(seen()).toEqual([false, false]);
    state.turnNumber = 3;
    run(2);
    expect(seen()).toEqual([true, false]);
  });

  it('is drawn at its full height from the first frame in which it takes shots to the last, and in none after that', () => {
    const { state, run, seen, box } = show({ begins: 3, hidden: false });
    run(0.5);
    expect(seen()[0]).toBe(false);
    for (state.turnNumber = 3; state.turnNumber < 5; state.turnNumber++) {
      run(1 / 60);
      expect([box().max.y, box().min.y]).toEqual([expect.closeTo(FOUNTAIN.top, 5), expect.closeTo(FOUNTAIN.top - 10, 5)]);
    }
    run(1 / 60);
    expect(seen()[0]).toBe(false);
  });

  it('stands at once in a match that is taken over while it does', () => {
    const { run, box } = show({ begins: 1, hidden: false });
    run(1 / 60);
    expect(box().max.y).toBeCloseTo(FOUNTAIN.top, 1);
  });
});

it('no other map has one', () => {
  for (const map of MAP_IDS) expect(fountainOf(map), map).toEqual(map === 'dubai' ? FOUNTAIN : null);
});

describe('what is said of it', () => {
  it.each(LANGS)('is a notice for each stage and for a shot that is lost, and a page of the guide, in %s', (lang) => {
    setLang(lang);
    const said: string[] = [];
    const { announce } = createAnnouncer((text) => said.push(text));
    const events: SimEvent[] = [
      { type: 'spell', kind: 'fountain', stage: 'announced', turns: 2 }, { type: 'spell', kind: 'fountain', stage: 'begun' },
      { type: 'shotLost', pos: { x: 32, y: 5, z: 20 }, shell: 'shell', fragment: false, fountain: true }, { type: 'spell', kind: 'fountain', stage: 'over' },
    ];
    announce(events);
    expect(said).toEqual([t('toast.fountainAnnounced', { turns: 2 }), t('toast.fountainBegun'), t('toast.shotLostInFountain'), t('toast.fountainOver')]);
    for (const text of [...said, t('guide.case.fountain.body', { turns: 2, lasts: 2, high: 10 })]) expect(text).not.toMatch(/\{\w+\}|guide\.|toast\./);
  });
});
