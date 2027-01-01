// What is shown and told of a drawbridge and its boats, how deep water looks, and the test range that has one.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, MAP_W, type SimEvent, type Terrain } from '../src/contract';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { BoxTerrain } from '../src/render/boxes';
import { hitVictim } from '../src/render/camera';
import { DrawbridgeView, RAISE_SECONDS, SAIL_SECONDS, SLIDE_SECONDS } from '../src/render/drawbridge';
import type { Look } from '../src/render/looks';
import { Res } from '../src/render/res';
import { DEEP_WATER, shade } from '../src/render/skins';
import { VoxelTerrain } from '../src/render/voxels';
import { Waiting } from '../src/render/waiting';
import { createDuel, type Duel } from '../src/sim';
import { MAPS } from '../src/sim/maps';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, startsConnected } from '../src/sim/terrain';
import type { HitBanner } from '../src/ui/banner';
import { IDLE, ofType, stepWhile, throwOnto } from './helpers';
import { cellOf, drawbridge, ON_LOW, RANGE, range } from './range';

afterEach(() => {
  setLang('en-US');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const STILL = { player: IDLE, computer: IDLE };
const OPENS = 9; // see drawbridge.test.ts
const SINK_SECONDS = 2.2; // see sinking.ts

function match(laid: Parameters<typeof drawbridge>[0] = {}): Duel {
  range([], undefined, [], [], Block.Wood, drawbridge(laid));
  return createDuel({ seed: 1, map: RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
}

/** The picture beside a match, told of each event as it happens. */
function watch(duel: Duel) {
  const { state } = duel;
  const sprites: number[] = [];
  const res = new Res();
  const view = new DrawbridgeView(res, { glow: { sprite: (x: number) => void sprites.push(x) } } as never);
  const shown = view.load(state);
  const tell = (events: readonly SimEvent[]) => {
    for (const e of events) {
      if (e.type === 'terrainChanged') {
        const seen = view.seen(e, state);
        seen.cells.forEach((cell, i) => [shown.height[cell], shown.kind[cell]] = [seen.height[i], seen.kind[i]]);
      } else view.handle(e, shown);
    }
    view.sync(state);
  };
  const run = (seconds: number) => {
    for (const { cell, height, kind } of view.update(seconds)) [shown.height[cell], shown.kind[cell]] = [height, kind];
    view.root.updateMatrixWorld(true);
  };
  const until = (turn: number) => {
    const events: SimEvent[] = [];
    while (state.turnNumber < turn) {
      const { turnNumber } = state;
      duel.endMove(state.turn);
      duel.setAim(state.turn, Math.PI, 0.3);
      if (!duel.fire(state.turn)) duel.passTurn(state.turn);
      stepWhile(() => state.turnNumber === turnNumber, () => events.push(...duel.step(1 / 60, STILL)));
    }
    tell(events);
    return events;
  };
  const [low, high] = view.root.getObjectsByProperty('name', 'half');
  const box = (root: THREE.Object3D) => new THREE.Box3().setFromObject(root.children[0]);
  const boat = view.root.getObjectByName('boat')!;
  return { view, shown, tell, run, until, box, low, high, boat, sprites };
}
const kindsAt = (t: Terrain, cells: readonly number[]) => [...new Set(cells.map((cell) => t.kind[cell]))];

describe('the picture of a bridge that is made anew', () => {
  it('leaves nothing of the one before with the renderer', () => {
    const { state } = match();
    const res = new Res();
    const view = new DrawbridgeView(res, { glow: { sprite: () => {} } } as never);
    const { owned } = res as unknown as { owned: { dispose(): void }[] };
    view.load(state);
    const [kept, boat] = [owned.length, view.root.getObjectByName('boat')!.children[0] as THREE.Mesh];
    const gone = vi.spyOn(boat.geometry, 'dispose');
    for (let i = 0; i < 3; i++) view.load(state);
    expect([owned.length, gone.mock.calls.length, owned.includes(boat.geometry)]).toEqual([kept, 1, false]);
    expect(owned).toContain(res.box);
    res.dispose();
  });
});

describe('the two halves', () => {
  it('go up to stand where the walls of the rules are, over open water, and the deck is there again once they are down', () => {
    const duel = match();
    const { state } = duel;
    const { until, run, box, low, high, shown } = watch(duel);
    const deck = state.spans!.flatMap(({ cells }) => cells);
    expect([low.children[0].visible, kindsAt(shown, deck).includes(Block.Water)]).toEqual([false, false]);
    until(OPENS);
    expect(kindsAt(shown, deck)).toEqual([Block.Water]);
    run(0);
    run(RAISE_SECONDS / 2);
    const half = box(low).max.y;
    run(RAISE_SECONDS);
    for (const [i, root] of [low, high].entries()) {
      const { hinge, top } = state.drawbridge!.halves[i];
      const [x, zs] = [hinge[0] % MAP_W, hinge.map((cell) => Math.floor(cell / MAP_W))];
      const { min, max } = box(root);
      expect(root.children[0].visible).toBe(true);
      expect(max.y).toBeCloseTo(top, 5);
      expect([min.x >= x - 1e-6, max.x <= x + 1 + 1e-6], `${i}`).toEqual([true, true]);
      expect([min.z, max.z].map((v) => Math.round(v * 1000) / 1000)).toEqual([Math.min(...zs), Math.max(...zs) + 1]);
      expect(half).toBeLessThan(top);
    }
    until(OPENS + 4);
    expect([kindsAt(state.terrain, deck).includes(Block.Water), kindsAt(shown, deck)]).toEqual([false, [Block.Water]]);
    run(RAISE_SECONDS / 2);
    expect(kindsAt(shown, deck)).toEqual([Block.Water]);
    run(RAISE_SECONDS);
    expect([low.children[0].visible, high.children[0].visible]).toEqual([false, false]);
    expect(deck.map((cell) => shown.height[cell])).toEqual(deck.map((cell) => state.terrain.height[cell]));
    expect(kindsAt(shown, deck)).toEqual(kindsAt(state.terrain, deck));
  });

  it('stand at once in a match that is taken over while it is open, and one that has fallen is not there', () => {
    const duel = match({ points: 1 });
    throwOnto(duel, 'player', [{ x: 43.5, y: 3.6, z: 16.5 }]);
    const first = watch(duel);
    first.until(OPENS + 1);
    const { low, high, box, run, boat, shown } = watch(duel);
    run(0);
    expect([low.visible, high.visible]).toEqual([false, true]);
    expect(box(high).max.y).toBeCloseTo(duel.state.drawbridge!.halves[1].top, 5);
    expect(boat.visible).toBe(true);
    expect(kindsAt(shown, duel.state.passage!.boat!.cells)).toEqual([Block.Water]);
  });

  it('has lights that blink from the announcement on, and not of a hidden one until it opens', () => {
    for (const how of ['marked', 'hidden'] as const) {
      const { until, run, view, sprites } = watch(match({ modes: { pvp: how } }));
      const blinks = () => {
        sprites.length = 0;
        for (let i = 0; i < 8; i++) view.blink(i / 8);
        return sprites.length > 0;
      };
      until(OPENS - 3);
      expect(blinks()).toBe(false);
      until(OPENS - 2);
      expect(blinks(), how).toBe(how === 'marked');
      until(OPENS);
      run(1);
      expect(blinks()).toBe(true);
      vi.restoreAllMocks();
    }
  });
});

describe('the boat in the picture', () => {
  const at = (boat: THREE.Object3D) => {
    const { min, max } = new THREE.Box3().setFromObject(boat);
    return [min.x, max.x, min.z, max.z].map((v) => Math.round(v * 100) / 100);
  };
  it('covers its cells, goes on to the next, and is gone with the closing', () => {
    const duel = match();
    const { until, run, boat } = watch(duel);
    expect(boat.visible).toBe(false);
    for (let turn = OPENS; turn < OPENS + 4; turn++) {
      until(turn);
      run(SAIL_SECONDS);
      const cells = duel.state.passage!.boat!.cells;
      const [xs, zs] = [cells.map((cell) => cell % MAP_W), cells.map((cell) => Math.floor(cell / MAP_W))];
      expect(at(boat), `${turn}`).toEqual([Math.min(...xs), Math.max(...xs) + 1, Math.min(...zs), Math.max(...zs) + 1]);
    }
    until(OPENS + 4);
    run(SAIL_SECONDS);
    expect(boat.visible).toBe(false);
  });

  it('sinks where it is, and is drawn no more when it is under', () => {
    const duel = match({ boat: { lane: [45, 46], from: 2, to: 36, points: 1 } });
    const { until, run, tell, boat } = watch(duel);
    until(OPENS + 1);
    run(SAIL_SECONDS);
    const [, y] = boat.position.toArray();
    tell(throwOnto(duel, 'computer', [{ x: 46, y: 4, z: 14 }]));
    run(1);
    expect([boat.visible, boat.position.y < y - 0.4]).toEqual([true, true]);
    run(2);
    expect(boat.visible).toBe(false);
  });
});

describe('a boat that is sunk on its way', () => {
  it('goes down where the rules have it, with the splashes, and does not sail on', () => {
    const duel = match({ boat: { lane: [45, 46], from: 2, to: 36, points: 1 } });
    const { until, run, tell, boat } = watch(duel);
    until(OPENS + 1);
    run(SAIL_SECONDS / 4);
    const { cells } = duel.state.passage!.boat!;
    const place = (among: readonly number[]) => among.reduce((sum, cell) => sum + Math.floor(cell / MAP_W) + 0.5, 0) / among.length;
    expect(boat.position.z).toBeLessThan(place(cells) - 1); // still far from there
    const events = throwOnto(duel, 'computer', [{ x: 46, y: 4, z: 14 }]);
    expect(ofType(events, 'boatSunk')[0].cells).toEqual(cells);
    tell(events);
    const seen = [boat.position.z];
    for (let i = 0; i < 4; i++) {
      run(SAIL_SECONDS / 8);
      seen.push(boat.position.z);
    }
    expect(seen.map((z) => Math.abs(z - place(cells)) < 0.6), `${seen} for ${place(cells)}`).toEqual(seen.map(() => true)); // it leans over as it sinks
  });
});

describe('a vehicle that slides off', () => {
  it('is seen to go from where it was to where it is', () => {
    const duel = match();
    const { state } = duel;
    const { until, run, view } = watch(duel);
    until(OPENS - 1);
    const from = { x: ON_LOW.x, z: ON_LOW.z };
    Object.assign(state.computer, from);
    until(OPENS);
    expect(view.slide(state.computer)).toMatchObject(from);
    run(SLIDE_SECONDS / 2);
    const { x } = view.slide(state.computer);
    expect(x < from.x && x > state.computer.x).toBe(true);
    run(SLIDE_SECONDS);
    expect(view.slide(state.computer)).toBe(state.computer);
    expect(view.slide(state.player)).toBe(state.player);
  });

  it('counts as moving until it is there, as do the halves, the boat and one that goes down; settle() ends each', () => {
    const duel = match();
    const { state } = duel;
    const { until, run, view } = watch(duel);
    expect(view.moving).toBe(false);
    until(OPENS);
    run(10);
    expect(view.moving).toBe(false);
    const boat = view.root.getObjectByName('boat')!;
    const { x, y, z } = state.computer;
    const begin: [SimEvent, number][] = [
      [{ type: 'slid', side: 'computer', from: { x: x + 2, y, z }, to: { x, y, z } }, SLIDE_SECONDS],
      [{ type: 'boatSunk', cells: [...state.passage!.boat!.cells], sunk: 1 }, SINK_SECONDS],
    ];
    for (const [event, seconds] of begin) {
      view.handle(event, state.terrain);
      run(seconds - 0.05);
      expect(view.moving, event.type).toBe(true);
      run(0.1);
      expect(view.moving, event.type).toBe(false);
    }
    expect(boat.visible).toBe(false);
    view.load(state);
    for (const [event] of begin) view.handle(event, state.terrain);
    view.settle();
    run(0);
    expect([view.moving, view.slide(state.computer)]).toEqual([false, state.computer]);
  });

  it('waits where it was while something of its side has yet to be seen, and gets no close look', () => {
    const duel = match();
    const { state } = duel;
    const waiting = new Waiting();
    waiting.saw(state);
    const { x, y, z } = state.computer;
    const slid: SimEvent = { type: 'slid', side: 'computer', from: { x, y, z }, to: { x: 40.5, y: 3, z: 16.5 } };
    Object.assign(state.computer, slid.to);
    waiting.take(slid, 'landed', false);
    expect(waiting.pictured(state, state.terrain).computer.x).toBe(x);
    const hurt: SimEvent = { type: 'damage', side: 'computer', amount: 1000, cause: 'bridge', part: null, crit: false, halved: false, hpAfter: 1, by: 'field' };
    expect([hitVictim([hurt], state), hitVictim([{ ...hurt, cause: 'direct', by: 'player' } as SimEvent], state)]).toEqual([null, 'computer']);
  });
});

describe('what is told of it', () => {
  it.each<[Lang, string, string, string]>([
    ['en-US', 'Slid off the bridge', 'The bridge opens in 2 turns', 'Boats sunk: 1 of 3'],
    ['zh-TW', '滑下橋面', '再過 2 個回合橋會打開', '已擊沉 1／3 艘船'],
  ])('in %s', (lang, banner, opens, sunk) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const [banners, toasts]: [HitBanner[], string[]] = [[], []];
    createAnnouncer((text) => void toasts.push(text), undefined, (one) => void banners.push(one)).announce([
      { type: 'bridgeAnnounced', turns: 2 }, { type: 'boatSunk', cells: [1], sunk: 1 },
      { type: 'damage', side: 'player', amount: 1000, cause: 'bridge', part: null, crit: false, halved: false, hpAfter: 1, by: 'field' },
    ]);
    expect([banners.map(({ label }) => t(label)), toasts]).toEqual([[banner], [opens, sunk]]);
  });

  it('is heard: a bell, the halves, and a boat that goes down', () => {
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
    expect([
      heard({ type: 'bridgeAnnounced', turns: 2 }), heard({ type: 'bridgeOpened', boat: [] }), heard({ type: 'bridgeClosed' }),
      heard({ type: 'boatSunk', cells: [1], sunk: 1 }), heard({ type: 'boatMoved', from: [], to: [] }),
    ]).toEqual([true, true, true, true, false]);
  });
});

describe('deep water', () => {
  /** Mean brightness of the sheet of water over these cells, 0 to 255. */
  function brightness(view: BoxTerrain | VoxelTerrain, cells: readonly number[]): number {
    let [sum, n] = [0, 0];
    if (view instanceof BoxTerrain) {
      const { mesh, slot } = (view as unknown as { water: { mesh: THREE.InstancedMesh; slot: Int16Array } }).water;
      const color = new THREE.Color();
      for (const cell of cells) {
        if (slot[cell] < 0) continue;
        mesh.getColorAt(slot[cell], color);
        const { r, g, b } = color.convertLinearToSRGB();
        [sum, n] = [sum + 255 * (r + g + b) / 3, n + 1];
      }
      return n ? sum / n : -1;
    }
    const { mesh } = (view as unknown as { water: { mesh: THREE.Mesh } }).water;
    if (!mesh.visible) return -1;
    const [position, color] = ['position', 'aColor'].map((name) => (mesh.geometry.getAttribute(name) as THREE.BufferAttribute).array);
    const quads = mesh.geometry.drawRange.count / 6;
    for (let q = 0; q < quads; q++) {
      const mean = (k: number) => [0, 1, 2, 3].reduce((all, v) => all + position[(q * 4 + v) * 4 + k], 0) / 4 * mesh.scale.x;
      if (!cells.includes(cellOf(Math.floor(mean(0)), Math.floor(mean(2))))) continue;
      [sum, n] = [sum + (color[q * 16] + color[q * 16 + 1] + color[q * 16 + 2]) / 3, n + 1];
    }
    return n ? sum / n : -1;
  }
  const pool = (x0: number) => Array.from({ length: 36 }, (_, i) => cellOf(x0 + (i % 6), 10 + Math.floor(i / 6)));
  const [SHALLOW, DEEP] = [pool(20), pool(40)];
  function drawn(View: typeof BoxTerrain | typeof VoxelTerrain, look?: Look) {
    const terrain: Terrain = { height: new Uint8Array(MAP_W * 40).fill(3), kind: new Uint8Array(MAP_W * 40).fill(Block.Grass), crater: new Uint8Array(MAP_W * 40) };
    for (const cell of [...SHALLOW, ...DEEP]) [terrain.height[cell], terrain.kind[cell]] = [2, Block.Water];
    const view = new View(new Res());
    view.load(terrain, look, [], [], DEEP);
    return { view, terrain };
  }

  it.each([['high', VoxelTerrain], ['low', BoxTerrain]] as const)('is clearly darker than the rest, on %s quality, and of the colour of the theme', (_, View) => {
    const { view } = drawn(View);
    const deep = brightness(view, DEEP);
    expect(deep).toBeGreaterThan(0);
    if (view instanceof VoxelTerrain) expect(deep).toBeLessThan(0.7 * brightness(view, SHALLOW));
    else expect(deep).toBeLessThan(110); // a colour of its own; the other water has that of its tile
    const other = brightness(drawn(View, { deepWater: shade(DEEP_WATER, 0.5) }).view, DEEP);
    expect(other).toBeLessThan(deep - 8);
  });

  it.each([['high', VoxelTerrain], ['low', BoxTerrain]] as const)('comes and goes with a deck over it, on %s quality', (_, View) => {
    const { view, terrain } = drawn(View);
    const lay = (height: number, kind: Block) => {
      for (const cell of DEEP) [terrain.height[cell], terrain.kind[cell]] = [height, kind];
      view.update(terrain, DEEP);
      view.animate(terrain, 1);
    };
    lay(3, Block.Stone);
    expect(brightness(view, DEEP)).toBe(-1);
    lay(2, Block.Water);
    expect(brightness(view, DEEP)).toBeGreaterThan(0);
  });
});

describe('the test range', () => {
  it('has a drawbridge over deep water, with a lane for its boats, whose openings come as those of its trains', () => {
    const { make } = MAPS[TEST_RANGE];
    try {
      installTestRange('marked');
      for (let seed = 1; seed <= 20; seed++) {
        const world = generateMap(TEST_RANGE, mulberry32(seed));
        const { bridge, modes } = world.drawbridge!;
        expect([modes.pvp, bridge.boat.places.length, bridge.boat.points, startsConnected(world)]).toEqual(['marked', 4, 3, true]);
        expect(bridge.halves.flatMap(({ span }) => world.spans![span].cells).every((cell) => world.deep!.includes(cell))).toBe(true);
      }
      const duel = createDuel({ seed: 2, map: TEST_RANGE, playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
      const events: SimEvent[] = [];
      for (let i = 0; duel.state.turnNumber < 12 && duel.state.phase !== 'over'; i++) {
        if (i > 60_000) throw new Error('no such turn');
        for (const v of [duel.state.player, duel.state.computer]) v.hp = v.maxHp;
        const { turn, phase } = duel.state;
        if (phase === 'move') {
          duel.endMove(turn);
          duel.setAim(turn, turn === 'player' ? -Math.PI / 2 : Math.PI / 2, 0.3); // away from each other
          duel.fire(turn);
        }
        events.push(...duel.step(1 / 60, STILL));
      }
      expect(ofType(events, 'bridgeOpened').length).toBeGreaterThan(0);
    } finally {
      MAPS[TEST_RANGE].make = make;
    }
  });
});
