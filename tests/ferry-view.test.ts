// What is shown, heard and told of the ferry: its model over open water, who goes with it, its horn, its notices and its lines in the guidebook.
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Block, type HudView, type Sim, type SimEvent, type Terrain } from '../src/contract';
import { createSound } from '../src/game/sound';
import { createAnnouncer } from '../src/game/toasts';
import { setLang, t, type Lang } from '../src/i18n';
import { createRenderer } from '../src/render';
import { BoxTerrain } from '../src/render/boxes';
import { FERRY_SECONDS, FerryView, RAIL_HEIGHT, ROLL_SECONDS } from '../src/render/ferry';
import { Res } from '../src/render/res';
import { Waiting } from '../src/render/waiting';
import { createDuel, type Duel } from '../src/sim';
import { spotAt } from '../src/sim/ferryplan';
import { refreshVehicle } from '../src/sim/vehicle';
import { IDLE, ofType, stepWhile } from './helpers';

const pictured = vi.hoisted(() => ({ scene: null as unknown }));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      pictured.scene = scene;
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  setLang('en-US');
  vi.unstubAllGlobals();
});

const STILL = { player: IDLE, computer: IDLE };
const NORTH = { x: 0, z: -1 };

/** A match on Shanghai and the picture beside it, told of each event as it happens. */
function watch(still = false) {
  const duel: Duel = createDuel({
    seed: 1, map: 'shanghai', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' },
  });
  const { state } = duel;
  const res = new Res();
  const view = new FerryView(res, () => still);
  const shown = view.load(state, state.terrain);
  const tell = (events: readonly SimEvent[]) => {
    for (const e of events) {
      if (e.type === 'terrainChanged') {
        const seen = view.seen(e);
        seen.cells.forEach((cell, i) => ([shown.height[cell], shown.kind[cell]] = [seen.height[i], seen.kind[i]]));
      } else view.handle(e, state);
    }
    return events;
  };
  const board = () => {
    Object.assign(state.player, { x: 32.5, z: 25.6 });
    refreshVehicle(state.player, state.terrain);
    const events: SimEvent[] = [];
    stepWhile(() => state.phase === 'move', () => events.push(...duel.step(1 / 60, { ...STILL, player: NORTH })));
    return tell(events);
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
  return { duel, state, res, view, shown, board, until, box };
}
const kindsAt = (t: Terrain, cells: readonly number[]) => [...new Set(cells.map((cell) => t.kind[cell]))];

describe('the picture of the ferry', () => {
  it('is a flat deck where the rules have it, with low rails at its sides, a small cabin outside of them and open ends', () => {
    const { state, view, box } = watch();
    const ferry = state.ferry!;
    const { min, max } = box();
    const spot = spotAt(ferry, 1);
    expect([min.z, max.z]).toEqual([19, 24]);
    expect(min.x).toBeCloseTo(30, 5);
    expect(max.x).toBeGreaterThan(35); // the cabin is beside the deck
    expect(max.y).toBeLessThan(ferry.height + 2.5);
    expect(min.y).toBeLessThan(2); // the hull is in the water
    // Nothing but the rails is higher than the deck where a vehicle can be.
    const ray = new THREE.Raycaster();
    for (let x = 30.3; x < 34.8; x += 0.5) for (let z = 19.1; z < 24; z += 0.5) {
      ray.set(new THREE.Vector3(x, 20, z), new THREE.Vector3(0, -1, 0));
      const [hit] = ray.intersectObject(view.root, true);
      expect(hit.point.y, `${x}, ${z}`).toBeLessThan(ferry.height + 0.1);
    }
    expect(RAIL_HEIGHT).toBeLessThan(1);
    expect([view.topAt(spot.x, spot.z), view.topAt(spot.x, 18.5)]).toEqual([ferry.height, null]);
  });

  it('has the water in the whole lane at all times, also as the rules lay the deck elsewhere', () => {
    const { state, shown, until } = watch();
    const { lane } = state.ferry!;
    expect(kindsAt(state.terrain, lane)).toContain(Block.Wood);
    for (const turn of [2, 3, 4, 5, 9]) {
      until(turn);
      expect([turn, kindsAt(shown, lane)]).toEqual([turn, [Block.Water]]);
    }
  });

  it('goes to its next place in a while, with who is aboard, and the controls wait for that', () => {
    const { state, view, board, until } = watch();
    const boarded = ofType([...board()], 'boarded');
    expect([boarded.length, view.moving]).toEqual([1, true]);
    view.update(ROLL_SECONDS);
    expect(view.moving).toBe(false);
    until(3);
    const place = () => view.root.children[0].position.z;
    expect([view.moving, place(), view.ride(state.player).z]).toEqual([true, 21.5, 21.5]);
    view.update(FERRY_SECONDS / 2);
    expect(place()).toBeCloseTo(21, 5);
    expect(view.ride(state.player).z).toBeCloseTo(21, 5);
    expect(view.ride(state.computer)).toBe(state.computer);
    view.update(FERRY_SECONDS);
    expect([view.moving, place(), view.ride(state.player)]).toEqual([false, 20.5, state.player]);
  });

  /** What a shot does to the player where it stands. */
  const hits: [string, SimEvent][] = [
    ['damage', { type: 'damage', side: 'player', amount: 5, hpAfter: 40, crit: false, cause: 'direct', by: 'computer' } as SimEvent],
    ['an impact', { type: 'impact', pos: { x: 32.5, y: 4, z: 21.5 }, shell: 'shell', on: 'vehicle', radius: 1, struck: 'player', vehicle: 'howitzer', by: 'computer' }],
    ['a beam', { type: 'beam', side: 'computer', from: { x: 41.5, y: 4, z: 6.5 }, to: { x: 32.5, y: 4, z: 21.5 }, result: 'vehicle' }],
    ['a split', { type: 'transform', side: 'player', to: 'runnerBike' }],
  ];
  it.each(hits)('has who boards in the middle of the deck by the time that %s is seen there', (_name, e) => {
    const { state, view, board } = watch();
    board();
    view.meet({ type: 'impact', pos: { x: 5, y: 3, z: 5 }, shell: 'shell', on: 'ground', radius: 1, by: 'computer' });
    view.meet({ type: 'damage', side: 'computer', amount: 5, hpAfter: 40, crit: false, cause: 'direct', by: 'player' } as SimEvent);
    expect([view.moving, view.ride(state.player).z > state.player.z + 1]).toEqual([true, true]);
    view.meet(e);
    expect([view.moving, view.ride(state.player)]).toEqual([false, state.player]);
  });

  it('is at its next place, with who is aboard, by the time that the fire of that one is seen to take its points', () => {
    const { duel, state, view, board } = watch();
    board();
    view.update(ROLL_SECONDS);
    Object.assign(state.player, { hp: 1, burnStacks: 1, burnTurnsLeft: 3 });
    const events: SimEvent[] = [];
    const place = () => view.root.children[0].position.z;
    const seen: unknown[] = [];
    state.turnNumber = 2; // the next turn is the one as which begins it sails
    state.turn = 'computer';
    state.phase = 'aim';
    duel.fire('computer');
    stepWhile(() => state.phase !== 'over', () => events.push(...duel.step(1 / 60, STILL)));
    for (const e of events) {
      view.meet(e);
      if (e.type === 'damage') seen.push([e.side, e.cause, view.moving, place(), view.ride(state.player)]);
      view.handle(e, state);
      if (e.type === 'ferryMoved') seen.push([view.moving, place()]);
    }
    expect(seen).toEqual([[true, 21.5], ['player', 'burn', false, 20.5, state.player]]);
    // What strikes the one ashore is nothing to it.
    const other = watch();
    other.board();
    other.until(3);
    other.view.meet({ type: 'damage', side: 'computer', amount: 5, hpAfter: 40, crit: false, cause: 'burn', by: 'player' } as SimEvent);
    expect(other.view.moving).toBe(true);
  });

  it('has who is aboard at the stop of each of two sails, as what comes between them is seen', () => {
    const { duel, state, view, board } = watch();
    board();
    view.update(ROLL_SECONDS);
    Object.assign(state, { turnNumber: 2, turn: 'computer', phase: 'aim' });
    Object.assign(state.player, { burnStacks: 1, burnTurnsLeft: 4, paralysis: 'paralysed' }); // it loses the next turn, and burns in both
    duel.fire('computer');
    const events: SimEvent[] = [];
    stepWhile(() => state.turnNumber < 4, () => events.push(...duel.step(1 / 60, STILL)));
    expect([ofType(events, 'ferryMoved').length, ofType(events, 'damage').filter(({ cause }) => cause === 'burn').length, state.player.z]).toEqual([2, 2, 19.5]);
    const place = () => view.root.children[0].position.z;
    const seen: number[][] = [];
    for (const e of events) {
      view.meet(e);
      if (e.type === 'damage') seen.push([place(), view.ride(state.player).z]);
      view.handle(e, state);
      if (e.type === 'ferryMoved') seen.push([place(), view.ride(state.player).z]);
    }
    expect(seen).toEqual([[21.5, 21.5], [20.5, 20.5], [20.5, 20.5], [19.5, 19.5]]);
    expect(view.ride(state.player)).toBe(state.player);
  });

  it('is told by the renderer of a hit before that is drawn', () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
    const { duel, state } = watch();
    const load = vi.spyOn(FerryView.prototype, 'load');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const view = load.mock.contexts[0] as FerryView;
    Object.assign(state.player, { x: 32.5, z: 25.6 });
    refreshVehicle(state.player, state.terrain);
    const events: SimEvent[] = [];
    stepWhile(() => state.phase === 'move', () => events.push(...duel.step(1 / 60, { ...STILL, player: NORTH })));
    renderer.handle(events, state);
    renderer.frame(state, 1 / 60);
    expect(view.moving).toBe(true);
    renderer.handle([hits[0][1]], state);
    expect(view.moving).toBe(false);
  });

  it('is at its place at once when it is settled, when motion is reduced, and in a match that is taken over', () => {
    const { view, until } = watch();
    until(3);
    view.settle();
    expect([view.moving, view.root.children[0].position.z]).toEqual([false, 20.5]);
    const calm = watch(true);
    calm.until(3);
    calm.view.update(0);
    expect([calm.view.moving, calm.view.root.children[0].position.z]).toEqual([false, 20.5]);
    calm.until(5);
    calm.view.load(calm.state, calm.state.terrain);
    expect([calm.view.moving, calm.view.root.children[0].position.z]).toEqual([false, 18.5]);
  });

  it('leaves nothing of the one before with the renderer, and is not there on a map without one', () => {
    const { res, view, state } = watch();
    const { owned } = res as unknown as { owned: unknown[] };
    const kept = owned.length;
    for (let i = 0; i < 3; i++) view.load(state, state.terrain);
    expect(owned).toHaveLength(kept);
    const { state: other } = createDuel({ seed: 1, map: 'downtown', playerVehicle: 'howitzer', computerVehicle: 'howitzer', playerShell: 'shell', pvp: { computerShell: 'shell' } });
    expect(view.load(other, other.terrain)).toBe(other.terrain);
    expect([view.root.children.length, view.topAt(32, 20), view.moving]).toEqual([0, null, false]);
  });

  it('carries marks and the pieces of a blast on its deck, not in the water under it', () => {
    const { state, res, view, shown } = watch();
    const terrain = new BoxTerrain(res);
    terrain.load(shown, undefined);
    const wet = terrain.shownTop(shown, 32.5, 21.5);
    terrain.afloat = (x, z) => view.topAt(x, z);
    expect([wet < state.ferry!.height, terrain.shownTop(shown, 32.5, 21.5)]).toEqual([true, state.ferry!.height]);
    expect(terrain.shownTop(shown, 32.5, 17.5)).toBe(wet);
  });

  it('has who boards still ashore while that is not seen yet, and aboard once it is', () => {
    const { state, board } = watch();
    Object.assign(state.player, { x: 32.5, z: 25.6 });
    const waiting = new Waiting();
    waiting.saw(state);
    const [e] = ofType([...board()], 'boarded');
    waiting.take(e, 'landed', false);
    expect(waiting.pictured(state, state.terrain).player.z).toBe(25.6);
    waiting.open('landed');
    expect(waiting.next()?.event).toBe(e);
    expect(waiting.pictured(state, state.terrain).player.z).toBe(21.5);
  });
});

describe('what is told of the ferry', () => {
  /** What the game itself does with a match that the URL names; the player only does what `act` has the rules do. */
  async function inGame(query: string, act: (game: {
    sim: Sim; hud: () => HudView; frames: (n: number) => void; driven: { side: string; motion: unknown }[]; quit: () => void;
  }) => void): Promise<void> {
    const seen = { hud: null as HudView | null, quit: () => {} };
    const driven: { side: string; motion: unknown }[] = [];
    vi.resetModules();
    vi.doMock('../src/game/sound', () => ({
      createSound: () => ({ play() {}, effect() {}, drive: (side: string, motion: unknown) => void driven.push({ side, motion }), muted: () => false, setMuted() {} }),
    }));
    vi.doMock('../src/ui', () => ({
      createUi: (_root: unknown, { onQuit }: { onQuit: () => void }) => {
        seen.quit = onQuit;
        return new Proxy({ updateHud: (view: HudView) => void (seen.hud = view), stick: () => ({ x: 0, y: 0 }), paused: () => false }, {
          get: (of, name) => of[name as keyof typeof of] ?? (() => {}),
        });
      },
    }));
    try {
      let frame: (time: number) => void = () => {};
      const page = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), location: { search: `${query}&shell=shell&enemy=howitzer&seed=1&q=low` } });
      vi.stubGlobal('window', page);
      vi.stubGlobal('location', page.location);
      vi.stubGlobal('document', new EventTarget());
      vi.stubGlobal('requestAnimationFrame', (then: typeof frame) => void (frame = then));
      const { startGame } = await import('../src/game/game');
      startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
      const { sim } = (page as unknown as { __raf: { sim: Sim } }).__raf;
      let now = 0;
      const frames = (n: number) => {
        for (let i = 0; i < n; i++) frame((now += 1000 / 60));
      };
      act({ sim, hud: () => seen.hud!, frames, driven, quit: () => seen.quit() });
    } finally {
      vi.doUnmock('../src/game/sound');
      vi.doUnmock('../src/ui');
      vi.resetModules();
    }
  }

  it('lets the player drive off without energy, and tells of no extra cost while driving is free', () => inGame('?vehicle=quarryback&map=shanghai', ({ sim, hud, frames }) => {
    const told = () => {
      frames(3);
      return [hud().canDrive, (hud().player as unknown as { movement: { energyFactor: number } }).movement.energyFactor];
    };
    const { player, ferry } = sim.state;
    player.wheelsHit.fill(true);
    player.energy = 0;
    const [can, cost] = told();
    expect([can, (cost as number) > 1]).toEqual([false, true]);
    Object.assign(player, spotAt(ferry!, 1));
    sim.state.aboard = { side: 'player', since: 0 };
    expect(told()).toEqual([true, 0]);
  }));

  it('starts no engine of who is carried to its next place as the turn of that one begins', () => inGame('?vehicle=howitzer&map=shanghai', ({ sim, frames, driven }) => {
    const { state } = sim;
    Object.assign(state.player, spotAt(state.ferry!, 1), { y: state.ferry!.height });
    state.aboard = { side: 'player', since: 0 };
    frames(3);
    sim.endMove();
    sim.setAim(Math.PI / 2, 1.2);
    sim.fire();
    stepWhile(() => state.turnNumber < 3, () => {
      driven.length = 0; // what is left is of the frame in which it sails
      frames(1);
    }, 'no such turn', 20_000);
    frames(200);
    expect([state.phase, state.player.z, driven.length > 0]).toEqual(['move', 20.5, true]);
    expect(driven.filter(({ side, motion }) => side === 'player' && motion !== null)).toEqual([]);
  }));

  it.each([['shanghai', 'ferry'], ['taipei', 'skyShow']])('is not kept once the player is back at the title: %s, %s', (map, name) => inGame(`?vehicle=howitzer&map=${map}`, ({ frames, quit }) => {
    frames(3);
    const root = (pictured.scene as THREE.Scene).getObjectByName(name)!;
    const meshes: THREE.Mesh[] = [];
    root.traverse((node) => void ('isMesh' in node && meshes.push(node as THREE.Mesh)));
    const [own] = meshes.filter(({ geometry }) => geometry.type !== 'BoxGeometry');
    let freed = 0;
    own.geometry.addEventListener('dispose', () => freed++);
    expect(root.children.length).toBeGreaterThan(0);
    quit();
    expect([root.children.length, freed]).toEqual([0, 1]);
  }));

  const sails = (more: Partial<Extract<SimEvent, { type: 'ferryMoved' }>>): SimEvent => ({ type: 'ferryMoved', from: [], to: [], ...more });

  it.each<[Lang, string, string]>([
    ['zh-TW', '汽笛響起：渡輪離岸了，船上的車輛靠岸前不能行駛', '渡輪靠岸了，停留一輪'],
    ['en-US', 'The horn sounds: the ferry leaves. Nobody aboard can drive until it lands', 'The ferry has landed and waits for one round'],
  ])('says in %s that it leaves and that it has landed, and nothing in between', (lang, leaves, lands) => {
    setLang(lang);
    vi.stubGlobal('performance', { now: () => 0 });
    const toasts: string[] = [];
    createAnnouncer((text) => void toasts.push(text)).announce([sails({ leaves: true }), sails({}), sails({ arrives: true })]);
    expect(toasts).toEqual([leaves, lands]);
  });

  it.each<[Lang, RegExp[]]>([
    ['zh-TW', [/停一輪/, /一次只載一輛/, /不能行駛/, /打不沉/, /電腦不會搭/]],
    ['en-US', [/waits at a pier for one round/, /one vehicle at a time/, /cannot drive/, /cannot be sunk/, /computer never boards/]],
  ])('explains it in the guidebook in %s', (lang, says) => {
    setLang(lang);
    for (const said of says) expect(t('guide.case.water.ferry')).toMatch(said);
  });

  it('sounds a horn as it leaves, and none on the water or as it lands', () => {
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
    expect([sails({ leaves: true }), sails({}), sails({ arrives: true })].map(heard)).toEqual([true, false, false]);
  });
});
