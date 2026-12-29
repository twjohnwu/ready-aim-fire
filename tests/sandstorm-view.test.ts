// What a player sees, hears and reads of the sandstorm of Dubai.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, SimEvent } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, type Lang, t, TABLES } from '../src/i18n';
import { AimLine } from '../src/render/aimline';
import { Markers } from '../src/render/markers';
import { Res } from '../src/render/res';
import { StormView } from '../src/render/sandstorm';
import { Sky } from '../src/render/sky';
import { createDuel } from '../src/sim';

const LANGS = Object.keys(TABLES) as Lang[];
const CLEAR = 0x9a6a80;

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the air in the sandstorm', () => {
  function air(storm: MatchState['storm'], map: 'dubai' | 'farm' = 'dubai') {
    const { state } = createDuel({ seed: 1, map, playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    if (map === 'dubai') state.storm = storm;
    const res = new Res();
    const [fog, sun] = [new THREE.Fog(CLEAR), new THREE.DirectionalLight(0xffffff, 1.5)];
    const view = new StormView(res, { sky: new Sky(res), fog, sun }, 'low');
    view.load(state, CLEAR, 1.5, 'haze');
    const camera = new THREE.PerspectiveCamera();
    const run = (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) view.update(state, 1 / 60, camera, i / 60);
    };
    const look = () => ({ dust: view.mesh.visible, fog: fog.color.getHex(), light: sun.intensity });
    return { state, run, look };
  }
  const calm = { dust: false, fog: CLEAR, light: 1.5 };

  it('is as ever without one, and on a map that has none', () => {
    for (const { run, look } of [air(null), air(null, 'farm')]) {
      expect(look()).toEqual(calm);
      run(1);
      expect(look()).toEqual(calm);
    }
  });

  it('turns to sand a little when one is told of, more when it is there, and clears after it', () => {
    const { state, run, look } = air(null);
    state.storm = { begins: state.turnNumber + 2, hidden: false };
    run(3);
    const coming = look();
    state.turnNumber += 2;
    run(3);
    const there = look();
    expect([coming.dust, there.dust]).toEqual([true, true]);
    expect(coming.light).toBeLessThan(calm.light);
    expect(there.light).toBeLessThan(coming.light);
    expect(new Set([calm.fog, coming.fog, there.fog]).size).toBe(3);
    state.storm = null;
    run(4);
    expect(look()).toEqual(calm);
  });

  it('shows nothing of a hidden one before it is there', () => {
    const { state, run, look } = air(null);
    state.storm = { begins: state.turnNumber + 2, hidden: true };
    run(3);
    expect(look()).toEqual(calm);
    state.turnNumber += 2;
    run(3);
    expect(look().dust).toBe(true);
  });

  it('is all there at once in a match that is taken over in the middle of it', () => {
    expect(air({ begins: 1, hidden: false }).look()).toMatchObject({ dust: true });
  });
});

describe('the aim line', () => {
  it('that was drawn is gone once the storm is there, and the ring where the shot would come down too', () => {
    const duel = createDuel({ seed: 1, map: 'dubai', playerVehicle: 'trebuchet', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const line = new AimLine(new Res());
    const [dots, ring] = line.root.children as [THREE.InstancedMesh, THREE.Mesh];
    const drawn = () => {
      line.set(duel.preview('player'));
      line.update(1);
      return [dots.count > 5, ring.visible];
    };
    expect(drawn()).toEqual([true, true]);
    duel.state.storm = { begins: 1, hidden: false };
    expect(drawn()).toEqual([false, false]);
    expect(dots.count).toBe(0);
  });
});

describe('the marks over the ground', () => {
  it('of the opponent and of the last shot, which may have come down on it, are gone while the storm is there', () => {
    const { state } = createDuel({ seed: 1, map: 'dubai', playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'lance', pvp: { computerShell: 'lance' } });
    const marks = new Markers(new Res());
    const seen = () => {
      marks.update(state, new THREE.PerspectiveCamera(), 400, 1, true);
      return marks.root.children.map(({ visible }) => visible);
    };
    marks.landed(state.computer);
    expect(seen()).toEqual([true, true]);
    state.storm = { begins: 3, hidden: false };
    expect(seen()).toEqual([true, true]);
    state.storm = { begins: 1, hidden: false };
    expect(seen()).toEqual([false, false]);
    state.storm = null;
    expect(seen()).toEqual([true, true]);
  });
});

describe('what is said of it', () => {
  it.each(LANGS)('is a notice as it is told of, as it comes and as it is over, and a page of the guide, in %s', (lang) => {
    setLang(lang);
    const said: string[] = [];
    const { announce } = createAnnouncer((text) => said.push(text));
    const events: SimEvent[] = [
      { type: 'spell', kind: 'storm', stage: 'announced', turns: 2 }, { type: 'spell', kind: 'storm', stage: 'begun' }, { type: 'spell', kind: 'storm', stage: 'over' },
    ];
    announce(events);
    expect(said).toEqual([t('toast.stormAnnounced', { turns: 2 }), t('toast.stormBegun'), t('toast.stormOver')]);
    for (const text of [...said, t('guide.case.storm.body', { turns: 2, lasts: 2 })]) expect(text).not.toMatch(/\{\w+\}|guide\.|toast\./);
  });

  it.each(LANGS)('says nothing of the computer as it comes, which two players hear too, in %s', (lang) => {
    setLang(lang);
    const said: string[] = [];
    createAnnouncer((text) => said.push(text)).announce([{ type: 'spell', kind: 'storm', stage: 'begun' }]);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/computer|電腦/i);
  });
});
