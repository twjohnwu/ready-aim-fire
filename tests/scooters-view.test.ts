// What is seen and read of the scooter wave of Taipei; its sounds are in tram-view.test.ts.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_D, type SimEvent } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { type Lang, setLang, t, TABLES } from '../src/i18n';
import { hitVictim } from '../src/render/camera';
import { type HazardFx, Hazards } from '../src/render/hazards';
import { MapScene } from '../src/render/mapscene';
import { Res } from '../src/render/res';
import { buildRun, RUN_LENGTH } from '../src/render/runs';
import { tracksOf } from '../src/render/tracks';
import { SCOOTERS, SIDE_ROAD } from '../src/sim/maps/taipei';
import { rig } from './helpers';

const LANGS = Object.keys(TABLES) as Lang[];
const fx = () => ({ haze: vi.fn(), glow: { sprite: vi.fn(), bloom: vi.fn(), ember: vi.fn() } });
const passed: SimEvent = { type: 'trainPassed', track: 'scooters', direction: -1, kind: 'scooters' };
const hurt: SimEvent = { type: 'damage', side: 'player', amount: 300, cause: 'scooters', part: null, crit: false, halved: false, hpAfter: 1, by: 'field' };

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the scooters', () => {
  it('are a swarm as wide as the road, in one mesh', () => {
    const swarm = buildRun(new Res(), 'scooters');
    const box = new THREE.Box3().setFromObject(swarm);
    const wide = SIDE_ROAD[1] - SIDE_ROAD[0] + 1;
    expect(box.max.x).toBeLessThanOrEqual(wide / 2);
    expect(box.min.x).toBeGreaterThanOrEqual(-wide / 2);
    expect(box.max.x - box.min.x).toBeGreaterThan(wide - 2);
    expect(box.max.z).toBeLessThanOrEqual(0.3);
    expect(box.min.z).toBeGreaterThanOrEqual(-RUN_LENGTH.scooters - 0.3);
    let meshes = 0;
    swarm.traverse((of) => void (meshes += Number(of instanceof THREE.Mesh)));
    expect(meshes).toBe(1);
  });

  it('ride up the side road from bottom to top, and what they do is seen as they are there; who is hit stays', () => {
    const { state } = rig('abrams', 'abrams').sim;
    Object.assign(state.player, { x: 31.5, z: 25.5 });
    const scene = new MapScene(new Res(), fx() as never);
    let cueAt = NaN;
    scene.onCue = () => void (cueAt = scene.train.position.z);
    expect(scene.begin([passed, hurt], state, tracksOf('taipei'))).toEqual(['passed', 'passed']);
    const places: number[] = [];
    for (let i = 0; i < 400 && scene.playing; i++) {
      scene.update(1 / 60);
      expect(scene.slide(state.player)).toBe(state.player);
      if (!scene.train.visible) continue;
      expect(scene.train.children.map((of) => of.visible)).toEqual([false, false, true]);
      expect([scene.train.position.x, scene.train.scale.x]).toEqual([32, 1]);
      places.push(scene.train.position.z);
    }
    expect(places.every((z, i) => i === 0 || z < places[i - 1])).toBe(true);
    expect([places[0] > MAP_D - 2, places.at(-1)! < 0]).toEqual([true, true]);
    expect(cueAt).toBeGreaterThan(25);
    expect(cueAt).toBeLessThan(29);
    expect(Math.cos(scene.train.rotation.y)).toBeCloseTo(-1, 9); // its front, which is at +z, ahead
  });

  it('are told of by green lights along the road, which has no rails, but not when they are a secret', () => {
    const { state } = rig('abrams', 'abrams').sim;
    const hazards = new Hazards(new Res(), fx() as unknown as HazardFx, 'low');
    const [rails, , , , , posts, lamps] = hazards.root.children as THREE.InstancedMesh[];
    const run = { track: 'scooters', direction: -1 as const, arrives: 5 };
    hazards.load({ ...state, trains: [{ ...run, hidden: true }] }, [SCOOTERS]);
    expect([rails.count, posts.count]).toEqual([0, 0]);
    hazards.sync({ ...state, trains: [{ ...run, hidden: false }] });
    hazards.animate(0, 0.1);
    expect(posts.count).toBeGreaterThan(8);
    expect((lamps.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0x2cff6a);
  });

  it.each(LANGS)('are told of a round ahead, with a banner of their own for whom they hit, in %s', (lang) => {
    setLang(lang);
    const [told, banners]: string[][] = [[], []];
    createAnnouncer((text) => told.push(text), undefined, ({ label, symbol }) => banners.push(label, symbol))
      .announce([{ type: 'trainAnnounced', track: 'scooters', direction: -1, turns: 2, kind: 'scooters' }, hurt]);
    expect(told).toEqual([t('toast.scootersAnnounced', { turns: 2 })]);
    expect(told[0]).not.toMatch(/\{|toast\./);
    expect(banners).toEqual(['banner.scooters', 'badge.scooters']);
    for (const key of banners) expect(TABLES[lang]).toHaveProperty([key]);
  });

  it('are no shot: the camera does not look for whom it hit', () => {
    const { state } = rig('abrams', 'abrams').sim;
    for (const cause of ['scooters', 'tram'] as const) expect(hitVictim([{ ...hurt, side: 'computer', cause } as SimEvent], state)).toBeNull();
  });
});
