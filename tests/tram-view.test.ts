// What is seen, heard and read of the tram of Hong Kong; and what is heard of the scooters of Taipei.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, MapId, Side, SimEvent } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { type Lang, setLang, t, TABLES } from '../src/i18n';
import { type HazardFx, Hazards } from '../src/render/hazards';
import { MapScene } from '../src/render/mapscene';
import { Res } from '../src/render/res';
import { buildRun, RUN_LENGTH, TRAM_HEIGHT } from '../src/render/runs';
import { tracksOf } from '../src/render/tracks';
import { OPEN_GROUND } from '../src/sim/maps/builder';
import { SIGN_BOTTOM, TRAM } from '../src/sim/maps/hongkong';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { drawRun, firstRun } from '../src/sim/train';
import { createUi, type OverlayHandlers } from '../src/ui';
import { install } from './fakedom';
import { rig } from './helpers';

const LANGS = Object.keys(TABLES) as Lang[];
const fx = () => ({ haze: vi.fn(), glow: { sprite: vi.fn(), bloom: vi.fn(), ember: vi.fn() } });
const announced = (kind?: 'tram' | 'scooters'): SimEvent => ({ type: 'trainAnnounced', track: 'any', direction: 1, turns: 2, ...(kind && { kind }) });
const passed: SimEvent = { type: 'trainPassed', track: 'tram', direction: 1, kind: 'tram' };

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

/** The sound of the game on a context that only counts the pitches begun. */
function audio() {
  const started: number[] = [];
  const node = () => {
    const quiet = { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} };
    const self = {
      pitch: 0, type: '', buffer: null, loop: false, onended: null, gain: quiet,
      frequency: { ...quiet, setValueAtTime(v: number) { self.pitch ||= v; } },
      connect() {}, disconnect() {}, start: () => void started.push(self.pitch), stop() {},
    };
    return self;
  };
  class Context {
    state = 'running';
    currentTime = 0;
    sampleRate = 8;
    destination = {};
    createGain = node;
    createOscillator = node;
    createBufferSource = node;
    createBiquadFilter = node;
    createDynamicsCompressor = node;
    createBuffer = () => ({ getChannelData: () => new Float32Array(8) });
  }
  const page = new EventTarget();
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { language: 'en-US' });
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  const sound = createSound();
  page.dispatchEvent(new Event('click'));
  return (make: (of: typeof sound) => void): number[] => {
    started.length = 0;
    make(sound);
    return [...started];
  };
}

describe('the tram, seen', () => {
  it('is as long as told, narrower than its two lanes and lower than the signs, with its front ahead', () => {
    const box = new THREE.Box3().setFromObject(buildRun(new Res(), 'tram'));
    expect(box.max.z).toBeCloseTo(0, 0);
    expect(box.min.z).toBeCloseTo(-RUN_LENGTH.tram, 5);
    expect(box.max.x - box.min.x).toBeLessThan(2);
    expect([box.min.y, box.max.y]).toEqual([0, TRAM_HEIGHT]);
    expect(OPEN_GROUND + TRAM_HEIGHT).toBeLessThan(SIGN_BOTTOM);
  });

  it.each([1, -1] as const)('crosses the whole street, way %i, as itself and no other', (direction) => {
    const { state } = rig('abrams', 'abrams').sim;
    const scene = new MapScene(new Res(), fx() as never);
    const stages: string[] = [];
    scene.onBegin = (stage) => stages.push(stage);
    expect(scene.begin([{ ...passed, direction }], state, tracksOf('hongkong'))).toEqual(['passed']);
    const places: number[] = [];
    for (let i = 0; i < 400 && scene.playing; i++) {
      scene.update(1 / 60);
      if (!scene.train.visible) continue;
      expect(scene.train.children.map((of) => of.visible)).toEqual([false, true, false]);
      expect([scene.train.position.z, scene.train.scale.x]).toEqual([20, 1]);
      places.push(scene.train.position.x * direction);
    }
    expect(stages).toEqual(['tram']);
    expect(places.every((x, i) => i === 0 || x > places[i - 1])).toBe(true);
    expect(places.at(-1)! - places[0]).toBeGreaterThan(60);
    expect(scene.train.visible).toBe(false);
  });

  it('leaves one that it could not shove where it stands, while it passes', () => {
    const { state } = rig('abrams', 'abrams').sim;
    const at = { x: 62.6, y: 3, z: 20 };
    Object.assign(state.player, at, { pushed: true });
    const scene = new MapScene(new Res(), fx() as never);
    scene.begin([passed, { type: 'pushed', side: 'player', from: at, to: at }], state, tracksOf('hongkong'));
    for (let i = 0; i < 400 && scene.playing; i++) {
      scene.update(1 / 60);
      const { x, y, z } = scene.slide(state.player);
      expect({ x, y, z }).toEqual(at);
    }
  });

  it('has the red lights of a train along its track once it is told of, and no second pair of rails', () => {
    const { state } = rig('abrams', 'abrams').sim;
    const hazards = new Hazards(new Res(), fx() as unknown as HazardFx, 'low');
    const [rails, , , , , posts, lamps] = hazards.root.children as THREE.InstancedMesh[];
    const run = { track: 'tram', direction: 1 as const, arrives: 5 };
    hazards.load({ ...state, trains: [{ ...run, hidden: true }] }, [TRAM]);
    expect([rails.count, posts.count]).toEqual([0, 0]);
    hazards.sync({ ...state, trains: [{ ...run, hidden: false }] });
    hazards.animate(0, 0.1);
    expect(posts.count).toBeGreaterThan(8);
    expect((lamps.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xff2418);
  });
});

describe('the tram, read and heard', () => {
  it.each(LANGS)('is told of a round ahead, in other words than a train is, and has a banner of its own, in %s', (lang) => {
    setLang(lang);
    const [told, banners]: string[][] = [[], []];
    const announcer = createAnnouncer((text) => told.push(text), undefined, ({ label, symbol }) => banners.push(label, symbol));
    announcer.announce([announced()]);
    expect(told).toEqual([t('toast.trainAnnounced', { turns: 2 })]);
    expect(told[0]).toMatch(/2/);
    expect(told[0]).not.toMatch(/\{|toast\./);
    told.length = 0;
    announcer.announce([announced('tram'), { type: 'damage', side: 'player', amount: 500, cause: 'tram', part: null, crit: false, halved: false, hpAfter: 1, by: 'field' }]);
    expect(told).toEqual([t('toast.tramAnnounced', { turns: 2 })]);
    expect(told[0]).toMatch(/2/);
    expect(told[0]).not.toMatch(/\{|toast\./);
    expect(banners).toEqual(['banner.tram', 'badge.tram']);
    for (const key of banners) expect(TABLES[lang]).toHaveProperty([key]);
  });

  it('rings a bell where a train sounds its horn, the scooters rev up, and each of the three passes with a sound of its own', () => {
    const hear = audio();
    const ahead = [announced(), announced('tram'), announced('scooters')].map((e) => hear((sound) => sound.play([e])));
    const passes = (['trainRun', 'tramRun', 'scootersRun'] as const).map((name) => hear((sound) => sound.effect(name)));
    for (const three of [ahead, passes]) {
      expect(three.every((pitches) => pitches.length > 0)).toBe(true);
      expect(new Set(three.map(String)).size).toBe(3);
    }
    expect(Math.max(...ahead[1])).toBeGreaterThan(1000);
  });
});

const HANDLERS = {
  onResultMenu: () => {},
  audio: { sound: { volume: () => 50, setVolume() {}, sample() {} }, music: { on: () => true, setOn() {}, volume: () => 50, setVolume() {} } },
} as unknown as OverlayHandlers;

// Last, as the overlay goes on hearing a change of language.
describe('the tram, looked up', () => {
  it.each(LANGS)('is what the HUD names to one that it has shoved, and the train on every other map, in %s', (lang) => {
    const page = install();
    const ui = createUi(page.root as unknown as HTMLElement, HANDLERS);
    const { state } = rig('abrams', 'abrams').sim;
    const told = (map: MapId, turn: Side) => {
      ui.showHud();
      ui.showMap(map);
      ui.updateHud({
        player: { ...state.player, pushed: true }, computer: { ...state.computer, pushed: true }, turn, phase: 'move', difficulty: 'hard', pvp: false,
        quietTurns: 0, canAim: false, canDrive: false, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0,
        playerShell: 'shell', shellChangesLeft: 1, computerShell: 'shell',
      } as HudView);
      return page.root.all('raf-broken').filter((n) => !n.hidden).map((n) => n.textContent);
    };
    setLang(lang);
    const [tram, train] = lang === 'zh-TW' ? [/^被電車撞開/, /^被列車撞開/] : [/^Shoved by the tram/, /^Shoved by the train/];
    for (const turn of ['player', 'computer'] as const) {
      expect(told('hongkong', turn)).toEqual([expect.stringMatching(tram)]);
      expect(told('railway', turn)).toEqual([expect.stringMatching(train)]);
    }
    told('hongkong', 'player');
    setLang(lang === 'zh-TW' ? 'en-US' : 'zh-TW'); // the name of the pusher outlives a change of language
    expect(page.root.all('raf-broken').filter((n) => !n.hidden).map((n) => n.textContent)).toEqual([t('hud.pushed.tram')]);
    page.reset();
  });

  it.each(LANGS)('is in the guidebook under the trains, with the scooters, in figures of the rules, in %s', (lang) => {
    const page = install();
    const ui = createUi(page.root as unknown as HTMLElement, HANDLERS);
    setLang(lang);
    ui.showTitle();
    void page.click(page.root.all('raf-to-guide')[0]);
    const screen = () => page.root.all('raf-screen')[0];
    void page.click(screen().all('raf-guide-tab').find((n) => n.textContent === t('guide.tab.cases'))!);
    const { textContent } = screen().all('raf-guide-case').find((n) => n.textContent.startsWith(t('guide.case.train')))!;
    for (const line of [
      t('guide.case.train.tram', { turns: 2, damage: 500, push: 3 }), t('guide.case.train.scooters', { turns: 2, damage: 300 }),
    ]) {
      expect(line).not.toMatch(/\{\w+\}|guide\./);
      expect(textContent).toContain(line.replaceAll('\n\n', '')); // whose paragraphs are elements of their own
    }
    // The first turn is that of the maps with trains, by what their own tracks draw at the earliest.
    let first = Infinity;
    for (const map of ['railway', 'tokyo'] as const) {
      for (const track of generateMap(map, mulberry32(1)).tracks!) first = Math.min(first, drawRun([{ ...track, hidden: false }], firstRun(track, () => 0), () => 0).arrives);
    }
    expect(textContent).toContain(lang === 'en-US' ? `no train comes before turn ${first}.` : `最早在第 ${first} 回合才會有車`);
    expect(first).toBe(7);
    page.reset();
  });
});
