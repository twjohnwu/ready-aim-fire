// What is shown, heard and told of the barges: their models over open water, how they come and go, their stacks, the horn, the notices and the guidebook.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_D, MAP_W, type SimEvent, type Terrain } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { BargesView, SLIDE_SECONDS } from '../src/render/barges';
import { Effects } from '../src/render/effects';
import { Res } from '../src/render/res';
import { DEBRIS_OF } from '../src/render/terrain';
import { BARGES as MOORED, FERRY as BOAT } from '../src/render/themes/shanghai';
import { createDuel } from '../src/sim';
import { firstVisit } from '../src/sim/bargeplan';
import { deckAt } from '../src/sim/ferryplan';
import { BARGES, STACKS } from '../src/sim/maps/shanghai';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {}
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  setLang('en-US');
  vi.unstubAllGlobals();
});

const STILL = { player: IDLE, computer: IDLE };

/** A match on Shanghai and the picture beside it, told of each event as it happens. */
function watch(still = false) {
  const duel = createDuel({
    seed: 1, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'bomb1910', pvp: { computerShell: 'shell' },
  });
  const { state } = duel;
  const res = new Res();
  const view = new BargesView(res, () => still);
  const shown = view.load(state, state.terrain);
  const tell = (events: SimEvent[]): SimEvent[] => {
    for (const e of events) {
      if (e.type === 'terrainChanged') {
        const seen = view.seen(e);
        seen.cells.forEach((cell, i) => ([shown.height[cell], shown.kind[cell]] = [seen.height[i], seen.kind[i]]));
      } else view.handle(e);
    }
    return events;
  };
  const until = (turn: number) => {
    const events: SimEvent[] = [];
    while (state.turnNumber < turn) {
      const { turnNumber } = state;
      duel.endMove(state.turn);
      duel.setAim(state.turn, Math.PI / 2, 1.2);
      duel.fire(state.turn);
      stepWhile(() => state.turnNumber === turnNumber, () => events.push(...duel.step(1 / 60, STILL)));
    }
    return tell(events);
  };
  const box = () => {
    view.root.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(view.root);
  };
  return { duel, state, res, view, shown, tell, until, box, first: firstVisit(state.barges!) };
}
const kindsAt = (terrain: Terrain, cells: readonly number[]) => [...new Set(cells.map((cell) => terrain.kind[cell]))];

describe('the picture of the barges', () => {
  it('is as the rules have them: a low deck, containers on each stack, and nothing in the lane of the ferry', () => {
    const { state, view, until, first, box } = watch();
    expect(view.root.visible).toBe(false);
    until(first);
    view.settle();
    const { deck, top, cells, stacks } = state.barges!;
    const { min, max } = box();
    expect([view.root.visible, min.x, max.x, min.z, max.z]).toEqual([true, BARGES[0][0], BARGES[3][1] + 1, 18, 22]);
    expect(max.y).toBeCloseTo(top, 0);
    const ray = new THREE.Raycaster();
    const stacked = stacks.flat();
    for (let z = 15; z < 25; z++) for (let x = 0; x < MAP_W; x++) {
      ray.set(new THREE.Vector3(x + 0.3, 20, z + 0.35), new THREE.Vector3(0, -1, 0));
      const [hit] = ray.intersectObject(view.root, true);
      const cell = z * MAP_W + x;
      const at = `${x}, ${z}`;
      if (!cells.includes(cell)) expect(hit, at).toBeUndefined();
      else expect(Math.abs(hit.point.y - (stacked.includes(cell) ? top : deck)), at).toBeLessThan(0.4);
      expect(view.topAt(x + 0.5, z + 0.5), at).toBe(!cells.includes(cell) ? null : stacked.includes(cell) ? top : deck);
    }
  });

  it('has the water under them at all times, while the rules have metal there', () => {
    const { state, shown, until, first } = watch();
    const { cells } = state.barges!;
    for (const turn of [first, first + 1, first + 2]) {
      until(turn);
      expect([turn, kindsAt(state.terrain, cells), kindsAt(shown, cells)]).toEqual([turn, [turn < first + 2 ? Block.Metal : Block.Water], [Block.Water]]);
    }
  });

  it('slides in from both ends of the river, the controls wait for that, and slides out the same way', () => {
    const { view, until, first } = watch();
    const [west, east] = view.root.children;
    until(first);
    // All of it is beyond the edge of the field still.
    expect([view.moving, view.root.visible, west.position.x + BARGES[1][1] + 1 <= 0, east.position.x + BARGES[2][0] >= MAP_W]).toEqual([true, true, true, true]);
    view.update(SLIDE_SECONDS / 2);
    const [half] = [west.position.x];
    expect([half < 0, east.position.x]).toEqual([true, -half]);
    view.update(SLIDE_SECONDS);
    expect([view.moving, west.position.x + 0, east.position.x]).toEqual([false, 0, 0]);
    until(first + 2);
    expect([view.moving, west.position.x + 0]).toEqual([true, 0]);
    view.update(SLIDE_SECONDS / 2);
    expect([west.position.x < 0, east.position.x > 0, view.root.visible]).toEqual([true, true, true]);
    view.update(SLIDE_SECONDS);
    expect([view.moving, view.root.visible]).toEqual([false, false]);
  });

  it('leans a stack that is hit, drops one that is gone, and has all of them again the next time', () => {
    const { duel, state, view, tell, until, first } = watch();
    until(first);
    const { deck, top, cells } = state.barges!;
    const over = (i: number) => [STACKS[i][0] + 2, 20] as const;
    view.handle({ type: 'stackHit', stack: 5, left: 2 });
    expect([view.moving, view.topAt(...over(5))]).toEqual([false, top]);
    const events = tell(throwOnto(duel, 'player', [{ x: over(1)[0], y: top, z: 20 }]));
    expect(ofType(events, 'stackGone').map(({ stack }) => stack)).toContain(1);
    expect([view.topAt(...over(1)), view.topAt(...over(5))]).toEqual([deck, top]);
    const groups = [...view.root.children].flatMap(({ children }) => children);
    expect([groups.filter(({ visible }) => !visible).length, groups.filter(({ rotation, visible }) => visible && rotation.x !== 0).length]).toEqual([ofType(events, 'stackGone').length, 1]);
    view.handle({ type: 'bargesCame' });
    view.settle();
    expect([groups.every(({ visible }) => visible), groups.every(({ rotation }) => Math.abs(rotation.x) === 0), cells.length > 0]).toEqual([true, true, true]);
  });

  it('is there at once when motion is reduced, and in a match that is taken over, less what is gone', () => {
    const { state, view, until, first } = watch(true);
    until(first);
    view.update(0);
    expect([view.moving, view.root.children[0].position.x + 0]).toEqual([false, 0]);
    state.stacks = state.stacks!.map((_, i) => (i === 3 ? 3 : 0));
    view.load(state, state.terrain);
    expect([view.moving, view.root.visible, view.topAt(STACKS[3][0] + 1, 20), view.topAt(STACKS[4][0] + 1, 20)]).toEqual([false, true, 3, 8]);
  });

  it('leaves nothing of the one before with the renderer, and is not there on another map', () => {
    const { res, view, state } = watch();
    const { owned } = res as unknown as { owned: unknown[] };
    const kept = owned.length;
    for (let i = 0; i < 3; i++) view.load(state, state.terrain);
    expect(owned).toHaveLength(kept);
    const { state: other } = createDuel({ seed: 1, map: 'downtown', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    expect(view.load(other, other.terrain)).toBe(other.terrain);
    expect([view.root.children.length, view.topAt(5, 20), view.moving]).toEqual([0, null, false]);
  });

  it('is told by the renderer of each step, which has the controls wait', () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
    const { state } = watch();
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    expect(renderer.moving()).toBe(false);
    renderer.handle([{ type: 'bargesCame' }], state);
    expect(renderer.moving()).toBe(true);
    for (let i = 0; i < 180; i++) renderer.frame(state, 1 / 60);
    expect(renderer.moving()).toBe(false);
    renderer.handle([{ type: 'stackHit', stack: 0, left: 1 }, { type: 'stackGone', stack: 0, cells: [...state.barges!.stacks[0]] }], state);
    renderer.frame(state, 1 / 60);
    renderer.handle([{ type: 'bargesLeft' }], state);
    renderer.settle();
    expect(renderer.moving()).toBe(false);
  });

  /** The renderer on a match whose barges have come. */
  function pictured() {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
    const { state, until, first } = watch();
    until(first);
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    return { state, renderer };
  }

  it('throws up bits of metal where a shot strikes a stack or a deck, and of wood where it strikes the ferry', () => {
    const explode = vi.spyOn(Effects.prototype, 'explode');
    const { state, renderer } = pictured();
    const { top, deck } = state.barges!;
    const hit = (x: number, y: number, z: number) => {
      explode.mockClear();
      renderer.handle([{ type: 'impact', pos: { x, y, z }, shell: 'shell', on: 'ground', radius: 2, by: 'player' }], state);
      return explode.mock.calls[0][2];
    };
    const ferry = deckAt(state.ferry!, state.turnNumber)[0];
    expect(hit((ferry % MAP_W) + 0.5, deck, Math.floor(ferry / MAP_W) + 0.5)).toEqual(DEBRIS_OF[Block.Wood]);
    expect([hit(STACKS[1][0] + 2, top, 20.5), hit(BARGES[0][0] + 0.5, deck, 18.5)]).toEqual([DEBRIS_OF[Block.Metal], DEBRIS_OF[Block.Metal]]);
  });

  it('splashes a lost stack in the open water beside its hull, on both sides', () => {
    const land = vi.spyOn(Effects.prototype, 'land');
    const { state, renderer } = pictured();
    const { cells, stacks } = state.barges!;
    for (const [i, stack] of stacks.entries()) {
      land.mockClear();
      renderer.handle([{ type: 'stackGone', stack: i, cells: [...stack] }], state);
      const places = land.mock.calls.map(([pos]) => pos);
      expect(places.map(({ x, z }) => cells.includes(Math.floor(z) * MAP_W + Math.floor(x))), `stack ${i}`).toEqual([false, false]);
      expect(places.map(({ y, z }) => [y, z]), `stack ${i}`).toEqual([[2.2, 17.5], [2.2, 22.5]]);
    }
  });

  it('meets none of the boats that are moored beyond the field', () => {
    for (const z of [BOAT.z]) expect(z + 1).toBeLessThanOrEqual(BARGES[0][2]);
    expect(MOORED.every((x) => x > MAP_W) && MAP_D > 0).toBe(true);
  });
});

describe('what is told of the barges', () => {
  it.each<[Lang, string[]]>([
    ['zh-TW', ['低沉的汽笛響起：2 回合後有載滿貨櫃的駁船開到河中央', '駁船停在河中央，貨櫃擋住平射，停留一輪']],
    ['en-US', ['A deep horn sounds: barges with containers lie mid-river in 2 turns', 'Barges lie mid-river for one round: their containers stop flat shots']],
  ])('says in %s that they come and that they are there, and nothing as they go', (lang, says) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const toasts: string[] = [];
    createAnnouncer((text) => void toasts.push(text)).announce([{ type: 'bargesAnnounced', turns: 2 }, { type: 'bargesCame' }, { type: 'bargesLeft' }]);
    expect(toasts).toEqual(says);
  });

  it.each<[Lang, RegExp[]]>([
    ['zh-TW', [/每隔 2 到 3 輪/, /停留一輪/, /最早第 3 輪/, /高拋可以越過/, /3 點/, /打不壞/, /地獄難度沒有預告/, /一九一零的砲彈撞上駁船或貨櫃會立刻爆炸，這是 3 秒引信唯一的例外/]],
    ['en-US', [/Every 2 to 3 rounds/, /for one round/, /round 3 at the earliest/, /high arc goes over/, /3 points/, /cannot be broken/, /on Hell there is no warning/, /1910 bomb that strikes a barge or a container explodes at once: this is the one exception/]],
  ])('explains them in the guidebook in %s', (lang, says) => {
    setLang(lang);
    for (const said of says) expect(t('guide.case.water.barges')).toMatch(said);
  });

  it.each<[Lang, RegExp]>([
    ['zh-TW', /東方明珠塔會沿著河岸向東倒下.*被壓毀.*不會留下神風機車/],
    ['en-US', /Pearl Tower in Shanghai falls to the east along its bank.*destroys whoever is under it or has any of the hull where it lands.*no motorbike/],
  ])('says in %s in the guidebook how the tower of Shanghai falls', (lang, said) => {
    setLang(lang);
    expect(t('guide.case.roof.body', { points: 3 })).toMatch(said);
  });

  it('sounds a horn two turns before, and a splash for a stack that is gone', () => {
    let voices = 0;
    const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
    const node = () => ({ gain: param(), frequency: param(), Q: param(), buffer: null, type: '', connect() {}, start: () => void voices++, stop() {} });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    vi.stubGlobal('AudioContext', class {
      state = 'running'; sampleRate = 8; currentTime = 0; destination = {};
      resume = () => Promise.resolve();
      createOscillator = node; createGain = node; createBufferSource = node; createBiquadFilter = node; createDynamicsCompressor = node;
      createBuffer = (_: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
    });
    const sound = createSound();
    window.dispatchEvent(new Event('pointerup'));
    const heard = (e: SimEvent) => {
      voices = 0;
      sound.play([e]);
      return voices > 0;
    };
    expect([{ type: 'bargesAnnounced', turns: 2 }, { type: 'bargesCame' }, { type: 'bargesLeft' }, { type: 'stackGone', stack: 0, cells: [1] }].map((e) => heard(e as SimEvent))).toEqual([true, false, false, true]);
  });
});
