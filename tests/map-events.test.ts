// What a player sees, hears and reads of the salvos, fuel tanks, trains and burning ground of a map.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectileState, SimEvent } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, TABLES, type Lang } from '../src/i18n';
import { BoxTerrain } from '../src/render/boxes';
import { CameraRig } from '../src/render/camera';
import { Res } from '../src/render/res';
import { heldUntil } from '../src/render/scene';
import { PUSH_LEAST } from '../src/sim/train';
import { BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE } from '../src/sim/damage';
import { BURNING_TURNS } from '../src/sim/burning';
import { FUEL_ENERGY } from '../src/sim/fuel';
import { SHELL_POINTS } from '../src/sim/collapse';
import { FIREBALLS } from '../src/sim/projectile';
import { GUARDED_ROUNDS, SALVO_TURNS } from '../src/sim/barrage';
import type { HudView, UiHandlers } from '../src/contract';
import { createUi, type OverlayHandlers } from '../src/ui';
import { createHud } from '../src/ui/hud';
import { install } from './fakedom';
import { rig as match } from './helpers';

const LANGS = Object.keys(TABLES) as Lang[];
const hurt = (cause: 'salvo' | 'train'): SimEvent => (
  { type: 'damage', side: 'player', amount: 100, cause, part: null, crit: false, halved: false, hpAfter: 900, by: 'field' }
);

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  setLang('zh-TW'); // while the page of a UI that listens is still there
  vi.unstubAllGlobals();
});

describe('the hit banner', () => {
  it.each(['salvo', 'train'] as const)('has a text of its own for the damage of a %s', (cause) => {
    const banners: string[] = [];
    createAnnouncer(() => {}, undefined, (b) => banners.push(b.label)).announce([hurt(cause)]);
    expect(banners).toEqual([`banner.${cause}`]);
    for (const lang of LANGS) expect(TABLES[lang]).toHaveProperty([`banner.${cause}`]);
  });
});

describe('the events that wait for a map scene', () => {
  const phase: SimEvent = { type: 'phase', turn: 'player', phase: 'move' };
  const salvo: SimEvent = { type: 'salvoLanded', barrage: 'guns', cells: [5] };
  const train: SimEvent = { type: 'trainPassed', track: 'line', direction: 1 };

  it('are all from the first salvo or train on, and at the landing the train still waits', () => {
    const events = [phase, salvo, hurt('salvo'), train, hurt('train')];
    expect(heldUntil('landed', events)).toEqual(events.slice(1));
    expect(heldUntil('passed', events)).toEqual(events.slice(3));
    expect(heldUntil('landed', [phase, train])).toEqual([train]);
    expect(heldUntil('passed', [phase, salvo])).toEqual([]);
  });
});

describe('the camera after a shot that broke a fuel tank', () => {
  it('stays on the player\'s shot, whatever the tank throws', () => {
    const { state } = match('howitzer', 'abrams').sim;
    const ground = new BoxTerrain(new Res());
    ground.load(state.terrain);
    const shot = (id: number, x: number, fragment: boolean) => (
      { id, pos: { x, y: 5, z: 20 }, vel: { x: 0, y: 0, z: 0 }, shell: 'molotov', fragment } as ProjectileState
    );
    const tank = { ...shot(2, 60, true), fuel: 7 };
    const rig = new CameraRig(ground);
    rig.mode = 'barrel';
    Object.assign(state, { phase: 'flight', projectiles: [shot(1, 20, false)] });
    const look = () => {
      const camera = rig.update(state, 0.3, 0) as THREE.PerspectiveCamera;
      return camera.position.x;
    };
    for (let i = 0; i < 6; i++) look();
    const before = look();
    state.projectiles.push(tank);
    for (let i = 0; i < 6; i++) look();
    expect(look()).toBeCloseTo(before, 3);
    state.projectiles = [tank];
    for (let i = 0; i < 6; i++) look();
    expect(look()).toBeCloseTo(before, 3);
  });
});

describe('the pushed line of the HUD', () => {
  it.each([
    ['zh-TW', '被列車撞開，本回合無法移動'],
    ['en-US', "Shoved by the train: no driving this turn"],
  ] as const)('reads as asked in %s', (lang, text) => {
    expect((TABLES[lang] as Record<string, string>)['hud.pushed']).toBe(text);
  });
});

describe('a vehicle that a train has pushed', () => {
  it('is told so in the move phase that it loses, and not before or after', () => {
    const page = install({ rect: { width: 10, height: 10 } });
    const { state } = match('abrams', 'abrams').sim;
    const hud = createHud(page.root as unknown as HTMLElement, {} as UiHandlers);
    hud.show();
    const told = (pushed: boolean, turn: 'player' | 'computer', phase: 'move' | 'flight') => {
      hud.update({
        player: { ...state.player, pushed }, computer: state.computer, turn, phase, difficulty: 'hard', pvp: false,
        quietTurns: 0, canAim: false, canDrive: false, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0,
        playerShell: 'shell', shellChangesLeft: 1, computerShell: 'shell',
      } as HudView);
      return page.root.all('raf-broken').filter((n) => !n.hidden).map((n) => n.textContent);
    };
    expect(told(true, 'player', 'move')).toEqual([t('hud.pushed')]);
    expect(told(true, 'computer', 'flight')).toEqual([]);
    expect(told(false, 'player', 'move')).toEqual([]);
    page.reset();
  });
});

// ---------- sound ----------

/** Counts the sources that are started, with their pitch. */
function audio() {
  const started: number[] = [];
  const loops: { stopped: boolean }[] = [];
  const node = () => {
    const self = {
      pitch: 0, stopped: false, loop: false, type: '', buffer: null, onended: null as null | (() => void),
      gain: {
        value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {},
      },
      frequency: {
        value: 0, setValueAtTime(v: number) { self.pitch ||= v; }, exponentialRampToValueAtTime() {}, setTargetAtTime() {},
      },
      connect() {}, disconnect() {},
      start() {
        started.push(self.pitch);
        if (self.loop) loops.push(self);
      },
      stop() { self.stopped = true; },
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
  started.length = 0;
  return { sound, started, loops };
}

describe('the sounds of the map', () => {
  it.each([
    ['a train announced', { type: 'trainAnnounced', track: 'line', direction: 1, turns: 2 }],
    ['a tank taken', { type: 'fuelTaken', side: 'player', cell: 1, energy: 10 }],
    ['a tank broken', { type: 'fuelBroken', cell: 1 }],
  ] as [string, SimEvent][])('has one for %s', (_name, event) => {
    const { sound, started } = audio();
    sound.play([event]);
    expect(started.length).toBeGreaterThan(0);
  });

  it.each(['shellsFall', 'trainRun'] as const)('has one for %s', (name) => {
    const { sound, started } = audio();
    sound.effect(name);
    expect(started.length).toBeGreaterThan(0);
  });

  it('loops while ground burns, starts once, and stops when it is out or hushed', () => {
    const { sound, loops } = audio();
    sound.burning(true);
    const [fire] = loops;
    const count = loops.length;
    sound.burning(true);
    expect([loops.length, fire.stopped]).toEqual([count, false]);
    sound.burning(false);
    expect(loops.every((loop) => loop.stopped)).toBe(true);
    sound.burning(true);
    expect(loops.slice(count).map((loop) => loop.stopped)).toEqual(loops.slice(0, count).map(() => false)); // lit anew
    sound.effect('hush');
    expect(loops.every((loop) => loop.stopped)).toBe(true);
  });
});

describe('the guidebook', () => {
  function cases(lang: Lang) {
    const page = install();
    const handlers = {
      onStart: vi.fn(), onRestart: vi.fn(), onResultMenu: vi.fn(), onQuit: vi.fn(), onMute: vi.fn(),
      pairing: { onPairing: vi.fn(), onLink: vi.fn() },
      audio: {
        sound: { volume: () => 50, setVolume: () => {}, sample: () => {} },
        music: { on: () => true, setOn: () => {}, volume: () => 50, setVolume: () => {} },
      },
    } as unknown as OverlayHandlers;
    const ui = createUi(page.root as unknown as HTMLElement, handlers);
    setLang(lang);
    ui.showTitle();
    void page.click(page.root.all('raf-to-guide')[0]);
    const screen = () => page.root.all('raf-screen')[0];
    void page.click(screen().all('raf-guide-tab').find((n) => n.textContent === t('guide.tab.cases'))!);
    return screen().textContent;
  }

  it.each(LANGS)('says what fuel tanks, burning grass, map shells and trains do, in figures of the rules, in %s', (lang) => {
    const text = cases(lang);
    const damage = BASE_DAMAGE.shell;
    for (const line of [
      t('guide.case.fuel.body', { energy: FUEL_ENERGY, balls: FIREBALLS }),
      t('guide.case.burning.body', { turns: BURNING_TURNS - 1 }),
      t('guide.case.salvo.body', {
        turns: SALVO_TURNS, radius: BLAST_RADIUS.shell, damage: damage * BLAST_SHARE, points: SHELL_POINTS, rounds: GUARDED_ROUNDS,
      }),
      t('guide.case.train.body', { turns: SALVO_TURNS, damage, push: PUSH_LEAST, first: 7 }),
    ]) {
      expect(line).not.toMatch(/\{\w+\}|guide\./);
      expect(text).toContain(line.replaceAll('\n\n', '')); // whose paragraphs are elements of their own
    }
  });

  it('says when a vehicle on burning grass catches fire: at the end of its move or of the shot, not as it stops', () => {
    expect(cases('en-US')).toContain('if it has driven there when its move ends (a dodge: when the shot is over)');
    expect(cases('zh-TW')).toContain('在移動結束（閃避則是砲擊結束）時還在火上');
  });

  it('says that only a vehicle that a train has really shoved loses its next move', () => {
    // The second sentence begins a paragraph, before which the text of the page has no space.
    expect(cases('en-US')).toContain('(it stays if there is no room).Only a vehicle that was actually shoved cannot drive in its next move phase');
    expect(cases('zh-TW')).toContain('（前方沒有空位就留在原地）。只有真的被推開的車輛，下一次移動階段才無法行駛');
  });
});

