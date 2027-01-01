// What is shown and told of bridges and deep water, and the test range that has both.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Lang } from '../src/i18n';
import { setLang, t } from '../src/i18n';
import type { SimEvent } from '../src/contract';
import { createTally } from '../src/awards/tally';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createAnnouncer } from '../src/game/toasts';
import { createRenderer } from '../src/render';
import { Sinking } from '../src/render/sinking';
import { Waiting } from '../src/render/waiting';
import { createDuel, createSim } from '../src/sim';
import { BUILDING_POINTS } from '../src/sim/collapse';
import { MAPS } from '../src/sim/maps';
import { SPAN_POINTS } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { cracksOf } from '../src/sim/span';
import { generateMap, startsConnected } from '../src/sim/terrain';
import type { HitBanner } from '../src/ui/banner';
import { throwOnto } from './helpers';
import { ON_SPAN, RANGE, range, strip } from './range';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    render(): void {}
  },
}));

afterEach(() => {
  setLang('en-US');
  vi.restoreAllMocks();
});

const drowned: SimEvent = { type: 'damage', side: 'computer', amount: 4000, cause: 'drowned', part: null, crit: false, halved: false, hpAfter: 0, by: 'player' };
const matchOn = (computerVehicle: 'runner' | 'abrams' = 'abrams') => {
  range([], undefined, [], [], undefined, strip());
  return createSim({ seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle, playerShell: 'shell' });
};

describe('what is told of a vehicle that has drowned', () => {
  it.each<[Lang, string]>([['en-US', 'Drowned'], ['zh-TW', '落水']])('is a banner, in %s', (lang, text) => {
    setLang(lang);
    const banners: HitBanner[] = [];
    vi.stubGlobal('performance', { now: () => 0 });
    createAnnouncer(() => {}, undefined, (banner) => void banners.push(banner))
      .announce([{ ...drowned, cause: 'blast', hpAfter: 4000 } as SimEvent, drowned]);
    vi.unstubAllGlobals();
    expect(banners.map(({ label, tone, who }) => [t(label), tone, who])).toEqual([[text, 'kill', 'banner.who.computer']]);
  });

  it('it goes down under the water, and does not burn there; the other one stays', () => {
    const { state } = matchOn();
    const sinking = new Sinking();
    sinking.load(state);
    const root = new THREE.Group();
    sinking.shift(state.computer, root);
    expect([root.position.y, sinking.has('computer')]).toEqual([0, false]);
    sinking.begin('computer');
    const depths = [1, 1, 1].map((seconds) => {
      sinking.update(seconds);
      root.position.set(0, 0, 0);
      sinking.shift(state.computer, root);
      root.updateMatrixWorld();
      return new THREE.Vector3(state.computer.x, state.computer.y, state.computer.z).applyMatrix4(root.matrixWorld).sub(new THREE.Vector3(state.computer.x, state.computer.y, state.computer.z));
    });
    expect(depths[0].y).toBeLessThan(-0.5);
    expect(depths[2].y).toBeCloseTo(-5, 6);
    for (const { x, z } of depths) expect(Math.hypot(x, z)).toBeLessThan(1e-6);
    expect(sinking.seen({ ...state.computer, hp: 0, burnStacks: 2 })).toMatchObject({ hp: state.computer.maxHp, burnStacks: 0 });
    expect(sinking.has('player')).toBe(false);
  });
});

describe('a match that a falling deck decides', () => {
  it('both wrecks go down, also that of the winner, which the blast had made before the deck fell', () => {
    range([], undefined, [], [], undefined, strip({ points: 1 }));
    const duel = createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    const { state } = duel;
    const update = vi.spyOn(Sinking.prototype, 'update');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    Object.assign(state.player, { x: 47, z: ON_SPAN.z, hp: 100 });
    Object.assign(state.computer, { x: 43.7, z: ON_SPAN.z });
    renderer.loadMatch(state);
    const events = throwOnto(duel, 'player', [{ x: 48.9, y: 3.6, z: ON_SPAN.z }]);
    const told = events.flatMap((e) => (e.type === 'damage' ? [[e.side, e.cause]] : []));
    expect([told, state.winner]).toEqual([[['player', 'blast'], ['computer', 'drowned']], 'player']);
    renderer.handle(events, state);
    renderer.frame(state, 1 / 60);
    const sinking = update.mock.instances[0] as unknown as Sinking;
    expect([sinking.has('player'), sinking.has('computer')]).toEqual([true, true]);
    renderer.dispose();
  });
});

describe('what waits for its cue', () => {
  it('is the place of a vehicle that comes ashore, and the end of a Kamikaze Tank that drowns', () => {
    const { state } = matchOn('runner');
    const waiting = new Waiting();
    waiting.saw(state);
    const { x, y, z, hp } = state.computer;
    const to = { x: 41.5, y: 3, z: 10.5 };
    const ashore: SimEvent = { type: 'ashore', side: 'computer', from: { x, y, z }, to };
    Object.assign(state.computer, to, { hp: 0 });
    waiting.take(ashore, 'landed', false);
    waiting.take(drowned, 'landed', false);
    const seen = () => waiting.pictured(state, state.terrain).computer;
    expect([seen().x, seen().hp]).toEqual([x, hp]);
    waiting.open('landed');
    const shown: SimEvent[] = [];
    for (let due = waiting.next(); due; due = waiting.next()) {
      shown.push(due.event);
      waiting.show(due.event, state.terrain);
    }
    expect(shown).toEqual([ashore, drowned]);
    expect([seen().x, seen().hp]).toEqual([to.x, 0]);
  });
});

describe('a damaged deck', () => {
  it('has the more cracks the fewer points it has left', () => {
    const [span] = matchOn().state.spans!;
    const cracks = [0, 1, 2, 3].map((lost) => cracksOf({ ...span, lost }).length);
    expect(cracks).toEqual([0, 15, 30, 0]);
    expect(SPAN_POINTS).toBe(BUILDING_POINTS);
  });
});

describe('a kill by drowning', () => {
  it('counts as damage of the shot that did it, but as no direct hit and no instant kill', () => {
    const tally = createTally({ vehicle: 'abrams', computerVehicle: 'abrams', mode: 'hard' });
    const { add } = tally.count(
      [{ type: 'fired', side: 'player', shell: 'shell', proc: false }, { type: 'phase', turn: 'player', phase: 'flight' }, drowned],
      { turnNumber: 3, hp: 1, maxHp: 1, harmed: 0 },
    );
    expect(add).toEqual({ 'shell.shell': 1, damage: 10000 });
  });
});

describe('the test range', () => {
  it('has deep water with a span of three points and one that nothing breaks', () => {
    const { make } = MAPS[TEST_RANGE];
    try {
      installTestRange('marked');
      for (let seed = 1; seed <= 20; seed++) {
        const world = generateMap(TEST_RANGE, mulberry32(seed));
        expect(world.spans!.map(({ points, unbreakable }) => [points, unbreakable])).toEqual([[3, undefined], [3, true], [3, undefined], [3, undefined]]); // the last two are a drawbridge
        expect([world.deep!.length > 60, startsConnected(world)]).toEqual([true, true]);
      }
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });
});
