// What tanks do in the picture alone: the exhaust of the Tiger II, and the hull that rocks back as a tank fires.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block, type MatchState, Side, SimEvent, VehicleId, VehicleState } from '../src/contract';
import { createRenderer, type SceneRenderer } from '../src/render';
import { Cutscenes } from '../src/render/cutscenes';
import { Effects, MAX_PUFFS, MAX_WAFTS } from '../src/render/effects';
import { Firing } from '../src/render/firing';
import { Plating } from '../src/render/plating';
import type { Quality } from '../src/render/quality';
import { VehicleView } from '../src/render/vehicle';
import { VEHICLES } from '../src/sim/data';
import { cellAt } from '../src/sim/terrain';
import { aimAt, IDLE, rig } from './helpers';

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

const FRAME = 1 / 60;
const IDS = Object.keys(VEHICLES) as VehicleId[];
const TANKS: VehicleId[] = ['tiger2', 'abrams', 'runner', 'quarryback'];
const SIDES: Side[] = ['player', 'computer'];

/** The colours of exhaust.ts. */
const SOOT = [0x74746f, 0xc4c4c0];
const WARM = 0xd6d6d2;

interface Puff { at: THREE.Vector3; way: THREE.Vector3; life: number; strength: number }

/** What the effects keep of each puff; one without a life is gone. */
interface Slot { x: number; y: number; z: number; vx: number; vz: number; age: number; life: number }

/** A match in the renderer with every puff of an exhaust that it draws, told from the others by their colours. */
function stage(id: VehicleId, quality: Quality = 'high', foe: VehicleId = 'abrams') {
  vi.stubGlobal('location', { search: `?q=${quality}` });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const dark: Puff[] = [];
  const warm: Puff[] = [];
  const ways = new Set<number>();
  /** Puffs of an exhaust that took the place of one still in the air. */
  const cut = { count: 0 };
  const pool = Effects.prototype as unknown as { puff: (...args: number[]) => void };
  const { puff } = pool;
  vi.spyOn(pool, 'puff').mockImplementation(function (this: unknown, ...args) {
    const [x, y, z, vx, vy, vz, life, , color, , strength] = args;
    const one = { at: new THREE.Vector3(x, y, z), way: new THREE.Vector3(vx, vy, vz), life, strength };
    if (SOOT.includes(color) || color === WARM) ways.add(vx);
    if (SOOT.includes(color)) dark.push(one);
    else if (color === WARM) warm.push(one);
    const place = args[11];
    if (place >= MAX_PUFFS && (this as { puffs: Slot[] }).puffs[place].life > 0) cut.count++;
    puff.apply(this, args);
  });
  let fx: Effects | null = null;
  const draw = Effects.prototype.update;
  vi.spyOn(Effects.prototype, 'update').mockImplementation(function (this: Effects, ...args) {
    fx = this;
    draw.apply(this, args);
  });
  const effects = () => fx as unknown as Pick<Effects, 'haze'> & { puffs: Slot[]; smokePuffs: { mesh: THREE.InstancedMesh } };
  /** The puffs of an exhaust that are in the air now. */
  const inAir = () => effects().puffs.filter(({ vx, life }) => life > 0 && ways.has(vx));
  const views: Partial<Record<Side, VehicleView>> = {};
  const { update } = VehicleView.prototype;
  vi.spyOn(VehicleView.prototype, 'update').mockImplementation(function (this: VehicleView, v, ...rest) {
    views[v.side] = this;
    update.call(this, v, ...rest);
  });
  const { sim } = rig(id, foe);
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 400 });
  renderer = createRenderer(canvas as unknown as HTMLCanvasElement);
  renderer.loadMatch(sim.state);
  /** Plays on with the stick pushed `x` of the way to one side. */
  const play = (seconds: number, x = 0, each: () => void = () => {}) => {
    for (let n = Math.round(seconds / FRAME); n > 0; n--) {
      const events = sim.step(FRAME, { x, z: 0 });
      renderer!.handle(events, sim.state);
      renderer!.frame(sim.state, FRAME);
      each();
    }
  };
  /** Draws a match that stands still. */
  const wait = (seconds: number, state: MatchState = sim.state) => {
    for (let n = Math.round(seconds / FRAME); n > 0; n--) renderer!.frame(state, FRAME);
  };
  /** One frame of a match in which `side` has driven `by` blocks; `dt` is how long it takes. */
  const roll = (side: Side, by = side === 'player' ? 0.1 : -0.1, dt = FRAME) => {
    sim.state[side].x += by;
    sim.state[side].energy -= Math.abs(by);
    renderer!.frame(sim.state, dt);
  };
  const forget = () => void (dark.length = warm.length = 0);
  return { sim, canvas, cut, dark, warm, views, effects, inAir, play, wait, roll, forget };
}

const fired = (side: Side): SimEvent => ({ type: 'fired', side, shell: 'shell', proc: false });
const hurt = (side: Side, hpAfter: number, halved = false): SimEvent => (
  { type: 'damage', side, amount: 50, cause: 'direct', part: null, crit: false, halved, hpAfter, by: side === 'player' ? 'computer' : 'player' }
);
/** How far what rocks is from rest. */
function unrest({ root }: VehicleView): number {
  const { position, quaternion } = root.children[0];
  return position.length() + Math.abs(quaternion.x) + Math.abs(quaternion.y) + Math.abs(quaternion.z);
}

let renderer: SceneRenderer | null = null;
beforeEach(() => void (renderer = null));
afterEach(() => {
  renderer?.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the exhaust of the Tiger II', () => {
  it.each(['high', 'low'] as Quality[])('puffs as it sets out, from the pipes at its rear, %s quality', (quality) => {
    const { sim, dark, views, play, wait } = stage('tiger2', quality);
    wait(1);
    expect(dark.length).toBe(0);
    play(2 * FRAME, 1);
    expect(sim.state.player.energy).toBeLessThan(100);
    expect(dark.length).toBeGreaterThanOrEqual(2);
    const { x, y, z, heading } = sim.state.player;
    views.player!.root.updateMatrixWorld(true);
    for (const { at, way, life } of dark) {
      const [dx, dz] = [at.x - x, at.z - z];
      // Behind the middle as far as the pipes are, one on each side, and as high as their mouths.
      expect(-(dx * Math.sin(heading) + dz * Math.cos(heading))).toBeCloseTo(1.97, 0);
      expect(Math.abs(dx * Math.cos(heading) - dz * Math.sin(heading))).toBeCloseTo(0.5, 0);
      expect(at.y - y).toBeCloseTo(1.55, 1);
      expect(way.y).toBeGreaterThan(0);
      expect(way.x * Math.sin(heading) + way.z * Math.cos(heading)).toBeLessThan(0); // away from the hull
      expect(life).toBeGreaterThanOrEqual(1.6);
      expect(life).toBeLessThanOrEqual(2);
    }
  });

  it('sends a thick puff up slowly, which hangs where it was blown out, and a thinner trail', () => {
    const { sim: { state }, dark, wait, roll, forget } = stage('tiger2');
    state.player.heading = Math.PI / 2;
    wait(1);
    state.player.energy -= 0.1;
    wait(FRAME);
    expect(dark.length).toBe(8);
    for (const { way, strength } of dark) {
      expect(way.y).toBeGreaterThanOrEqual(0.8);
      expect(way.y).toBeLessThanOrEqual(1.2);
      expect(-way.x).toBeGreaterThanOrEqual(0.5);
      expect(-way.x).toBeLessThanOrEqual(0.9);
      expect(strength).toBeGreaterThanOrEqual(0.55);
      expect(strength).toBeLessThanOrEqual(0.6);
    }
    forget();
    for (let n = 0; n < 20; n++) roll('player');
    expect(dark.length).toBe(2);
    for (const { strength } of dark) {
      expect(strength).toBeGreaterThanOrEqual(0.45);
      expect(strength).toBeLessThanOrEqual(0.5);
    }
  });

  it.each<[Quality]>([['high'], ['low']])('never cuts a puff short in 10 s of driving or of idling, %s quality', (quality) => {
    const { cut, dark, warm, inAir, wait, roll } = stage('tiger2', quality);
    let most = 0;
    wait(1);
    for (let n = 0; n < 600; n++) {
      roll('player'); // at its full speed
      most = Math.max(most, inAir().length);
    }
    expect(dark.length).toBeGreaterThan(40);
    const breaths = warm.length;
    for (let n = 0; n < 600; n++) {
      wait(FRAME);
      most = Math.max(most, inAir().length);
    }
    expect(warm.length - breaths).toBeGreaterThan(15);
    expect(most).toBeLessThanOrEqual(MAX_WAFTS);
    expect(cut.count).toBe(0);
  });

  it('goes with the tilt of the hull', () => {
    const { sim, dark, views, play, wait } = stage('tiger2');
    wait(0.1);
    const { rock } = views.player!;
    play(FRAME, 1);
    const level = Math.max(...dark.map(({ at }) => at.y));
    dark.length = 0;
    wait(0.6);
    rock.call(views.player!, sim.state.player.heading + Math.PI, 0, 0.3); // on its nose: the rear is in the air
    play(FRAME, 1);
    expect(dark.length).toBeGreaterThanOrEqual(8); // the whole burst
    expect(Math.min(...dark.map(({ at }) => at.y))).toBeGreaterThan(level + 0.5);
  });

  it('trails more the faster it drives, and nothing dark at rest', () => {
    const trail = (stick: number) => {
      const { dark, play, wait, forget } = stage('tiger2');
      play(0.2, stick); // it has set out
      forget();
      play(0.8, stick);
      const n = dark.length;
      play(FRAME);
      forget();
      wait(2);
      expect(dark.length).toBe(0);
      renderer!.dispose();
      vi.restoreAllMocks();
      return n;
    };
    const [slow, fast] = [trail(0.4), trail(1)];
    expect(slow).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(1.5 * slow);
  });

  it('breathes at idle, and not while it drives', () => {
    const { warm, play, wait, forget } = stage('tiger2');
    wait(3);
    expect(warm.length).toBeGreaterThan(3);
    expect(warm.length).toBeLessThanOrEqual(12);
    for (const { strength } of warm) {
      expect(strength).toBeGreaterThanOrEqual(0.45);
      expect(strength).toBeLessThanOrEqual(0.55);
    }
    forget();
    play(0.8, 1);
    expect(warm.length).toBe(0);
  });

  it('has far fewer puffs in low quality, and half as much shimmer', () => {
    const count = (quality: Quality) => {
      const { dark, warm, play, wait } = stage('tiger2', quality);
      wait(1);
      for (let n = 0; n < 2; n++) {
        play(0.9, 1);
        play(0.6);
      }
      renderer!.dispose();
      vi.restoreAllMocks();
      return [dark.length, warm.length];
    };
    const [[high, highWarm], [low, warm]] = [count('high'), count('low')];
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThanOrEqual(0.6 * high);
    expect(warm).toBeGreaterThan(0);
    expect(warm).toBeLessThan(highWarm);
  });

  it.each<[Quality, number]>([['high', 24], ['low', 12]])('breathes from both pipes, up and fading, %s quality', (quality, puffs) => {
    const { warm, inAir, effects, wait, forget } = stage('tiger2', quality);
    wait(1);
    forget();
    let peak = 0;
    const heights: number[] = [];
    for (let n = 0; n < 360; n++) {
      wait(FRAME);
      for (const puff of inAir()) {
        peak = Math.max(peak, effects().smokePuffs.mesh.geometry.getAttribute('aFade').getX(effects().puffs.indexOf(puff)));
        heights.push(puff.y);
      }
      expect(inAir().length).toBeLessThanOrEqual(6);
    }
    // Two of them every half second, or every second.
    expect(Math.abs(warm.length - puffs)).toBeLessThanOrEqual(2);
    expect(new Set(warm.map(({ at }) => at.x.toFixed(2) + at.z.toFixed(2))).size).toBe(2);
    expect(peak).toBeGreaterThanOrEqual(0.45);
    expect(peak).toBeLessThanOrEqual(0.52);
    for (const { life, way } of warm) {
      expect(life).toBeCloseTo(1.1);
      expect(way.y).toBeCloseTo(0.9);
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.4);
  });

  /** How far behind the rear edge of the hull a puff is; below 0 over the hull or ahead of that edge. */
  const behind = ({ x, z }: { x: number; z: number }, v: VehicleState) => (
    -((x - v.x) * Math.sin(v.heading) + (z - v.z) * Math.cos(v.heading)) - 1.96
  );

  it.each<[string, number[]]>([
    ['forward', [1]],
    ['forward slowly', [0.4]],
    ['backward', [-1]],
    ['forward and stops short', [1, 0]],
    ['backward and stops short', [-1, 0]],
    ['forward and then backward', [1, -1]],
  ])('keeps its smoke off the hull as it drives %s', (_, legs) => {
    const { sim: { state }, dark, inAir, effects, wait } = stage('tiger2');
    const v = state.player;
    v.heading = Math.PI / 2;
    wait(1);
    let [most, checked] = [0, 0];
    for (const way of legs) {
      for (let n = 0; n < 80; n++) { // long enough for a puff to thicken
        v.x += way * v.speed * FRAME;
        v.energy -= Math.abs(way) * v.speed * FRAME;
        wait(FRAME);
        for (const puff of inAir().filter(({ vx, vz }) => dark.some((d) => d.way.x === vx && d.way.z === vz))) {
          const opacity = effects().smokePuffs.mesh.geometry.getAttribute('aFade').getX(effects().puffs.indexOf(puff));
          most = Math.max(most, opacity);
          checked++;
          if (behind(puff, v) < 0.3) expect(opacity).toBeLessThan(0.1);
          if (behind(puff, v) < 0.6) expect(opacity).toBeLessThan(0.3);
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(most).toBeGreaterThan(0.25); // it is still to be seen
    expect(most).toBeLessThanOrEqual(0.6);
    for (const { way } of dark) expect(way.x).toBeLessThan(0); // none of it towards the turret
  });

  it('starts a puff small and nearly clear, which grows and then fades', () => {
    const { sim: { state }, dark, inAir, effects, wait, roll } = stage('tiger2');
    wait(1);
    roll('player');
    const puff = inAir().find(({ vx }) => dark.some(({ way }) => way.x === vx))!;
    const i = () => effects().puffs.indexOf(puff);
    const placed = new THREE.Matrix4();
    const seen: [size: number, opacity: number][] = [];
    while (puff.life > 0) {
      const { mesh } = effects().smokePuffs;
      mesh.getMatrixAt(i(), placed);
      seen.push([placed.getMaxScaleOnAxis(), mesh.geometry.getAttribute('aFade').getX(i())]);
      wait(FRAME);
    }
    const peak = Math.max(...seen.map(([, opacity]) => opacity));
    const at = seen.findIndex(([, opacity]) => opacity === peak);
    expect(seen[0][1]).toBeLessThan(0.02);
    expect(seen[at][0]).toBeGreaterThan(1.5 * seen[0][0]);
    expect(seen.at(-1)![1]).toBeLessThan(0.05);
  });

  it.each(IDS.filter((id) => id !== 'tiger2'))('is not there for the %s', (id) => {
    const { sim, dark, warm, play, wait } = stage(id);
    const from = sim.state.player.x;
    wait(1);
    play(0.5, 1);
    expect(sim.state.player.x).not.toBe(from);
    expect([dark.length, warm.length]).toEqual([0, 0]);
  });

  /**
   * What a Tiger on `side` blows out while another stands there: as it drives on after `change`, and what of it from before that is
   * still in the air one frame later, of its own and of the other one's.
   */
  function drift(side: Side, change: (state: MatchState, views: Partial<Record<Side, VehicleView>>) => void) {
    const { sim: { state }, dark, warm, views, inAir, wait, roll, forget } = stage('tiger2', 'high', 'tiger2');
    const other = side === 'player' ? 'computer' : 'player';
    const isNear = ({ x, z }: { x: number; z: number }) => (
      Math.hypot(x - state[side].x, z - state[side].z) < Math.hypot(x - state[other].x, z - state[other].z)
    );
    state.turn = side;
    wait(1); // both shimmer
    for (let n = 0; n < 10; n++) roll(side);
    expect(inAir().filter(isNear).length).toBeGreaterThan(7);
    expect(inAir().filter((p) => !isNear(p)).length).toBeGreaterThan(0);
    change(state, views);
    forget();
    wait(FRAME);
    const [own, others] = [inAir().filter(isNear).length, inAir().filter((p) => !isNear(p)).length];
    wait(1);
    for (let n = 0; n < 30; n++) roll(side);
    return { own, others, blown: [...dark, ...warm].filter(({ at }) => isNear(at)).length };
  }

  it.each(SIDES)('gives nothing of the %s away in a sandstorm, and is gone at once when it is destroyed, broken down or not drawn', (side) => {
    const without = drift(side, () => {});
    expect(without.own).toBeGreaterThan(7);
    expect(without.blown).toBeGreaterThan(8);
    const gone: [change: Parameters<typeof drift>[1], forBoth?: boolean][] = [
      [(state) => void (state.storm = { begins: state.turnNumber, hidden: false }), true],
      [(state) => void (state[side].hp = 0)],
      [(state) => void (state[side].brokenDown = true)],
      [(_, views) => void (views[side]!.root.visible = false)],
    ];
    for (const [change, forBoth = false] of gone) {
      renderer!.dispose();
      vi.restoreAllMocks();
      const { own, others, blown } = drift(side, change);
      expect([own, blown]).toEqual([0, 0]);
      expect(others > 0).toBe(!forBoth);
    }
  });

  it('leaves all other smoke in the air as it goes', () => {
    const { sim: { state }, effects, inAir, wait, roll } = stage('tiger2');
    wait(0.1);
    for (let n = 0; n < 5; n++) roll('player');
    effects().haze(state.player.x, 5, state.player.z, 0.3, 0x3a3634, 50, 0.5, 0.1);
    state.player.hp = 0;
    wait(FRAME);
    expect(inAir().length).toBe(0);
    expect(effects().puffs.filter(({ life }) => life === 50).length).toBe(1);
  });

  it('is gone once the match is over, and does not come back', () => {
    const { sim: { state }, warm, inAir, wait, roll, forget } = stage('tiger2', 'high', 'tiger2');
    wait(1);
    for (let n = 0; n < 5; n++) roll('player');
    expect(inAir().length).toBeGreaterThan(8);
    state.phase = 'over';
    forget();
    wait(FRAME);
    expect(inAir().length).toBe(0);
    wait(3);
    expect(warm.length).toBe(0);
  });

  it('takes no place in the pool from other smoke, and is drawn along with a full load of it', () => {
    const { effects, warm, inAir, wait, roll, forget } = stage('tiger2');
    wait(0.1);
    forget();
    for (let n = 0; n < MAX_PUFFS; n++) effects().haze(8, 5, 8, 0.3, 0x3a3634, 50, 0.5, 0);
    wait(3);
    expect(warm.length).toBeGreaterThan(3);
    const { puffs, smokePuffs: { mesh } } = effects();
    expect(puffs.filter(({ life }) => life === 50).length).toBe(MAX_PUFFS);
    for (let n = 0; n < 5; n++) roll('player');
    const blown = inAir();
    expect(blown.length).toBeGreaterThan(8);
    const placed = new THREE.Matrix4();
    for (const puff of blown) {
      const i = puffs.indexOf(puff);
      expect(i).toBeLessThan(mesh.count); // what is behind the count is not drawn
      mesh.getMatrixAt(i, placed);
      expect(placed.getMaxScaleOnAxis()).toBeGreaterThan(0.05);
      expect(mesh.geometry.getAttribute('aFade').getX(i)).toBeGreaterThan(0);
    }
  });

  describe.each(SIDES)('in a frame that holds much of the driving of the %s', (side) => {
    const sign = side === 'player' ? 1 : -1;

    it.each<[Quality, number, number]>([['high', 8, 0.75], ['low', 2, 0.9]])('has the start and a trail along the way, %s quality', (quality, start, every) => {
      const { sim: { state }, dark, wait, roll } = stage('tiger2', quality, 'tiger2');
      state.turn = side;
      state[side].heading = sign * Math.PI / 2; // one pipe is no farther along than the other
      wait(1);
      const from = state[side].x;
      roll(side, sign * 3.2, 0.25);
      expect(dark.length).toBe(start + Math.floor(3.2 / every));
      const along = dark.slice(start).map(({ at }) => sign * (at.x - from) + 1.97); // as far as the pipes have come
      expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(1.2);
      expect(Math.min(...along)).toBeGreaterThan(-0.1);
      expect(Math.max(...along)).toBeLessThan(3.3);
    });

    it('never has more than its own places hold', () => {
      const { sim: { state }, dark, inAir, wait, roll } = stage('tiger2', 'high', 'tiger2');
      state.turn = side;
      wait(1);
      roll(side, sign * 30, 0.25);
      expect(dark.length).toBe(MAX_WAFTS);
      expect(inAir().length).toBeGreaterThanOrEqual(MAX_WAFTS);
    });
  });

  it('shimmers on a ferry, but makes no smoke as it drives there, which costs no energy', () => {
    const { sim: { state }, dark, warm, wait } = stage('tiger2');
    state.aboard = { side: 'player', since: 0 };
    wait(1);
    for (let n = 0; n < 60; n++) {
      state.player.x += 0.06;
      wait(FRAME);
    }
    expect(dark.length).toBe(0);
    wait(2);
    expect(warm.length).toBeGreaterThan(3);
  });

  describe('while a shot is being loaded', () => {
    /** The opponent's Tiger 1 s into the loading, for which the rules have made `change` of the match: its warm air, and what is in the air. */
    function loading(shell: 'shell' | 'beam', change: (state: MatchState) => void = () => {}) {
      const { sim, dark, warm, inAir, wait, forget } = stage('mangonel', 'high', 'tiger2');
      sim.endMove();
      wait(1);
      forget();
      renderer!.handle([{ type: 'fired', side: 'player', shell, proc: false }], sim.state);
      change(sim.state);
      wait(1);
      expect(renderer!.windingUp()).toBe(true);
      const seen = { warm: warm.length, dark: dark.length, inAir: inAir().length };
      renderer!.dispose();
      vi.restoreAllMocks();
      return seen;
    }

    it('is as for any other shot if that is a beam, and tells nothing of what it will do', () => {
      const usual = loading('shell');
      expect(usual.warm).toBeGreaterThan(1);
      expect(loading('beam')).toEqual(usual);
      for (const result of [
        ({ computer }) => void (computer.hp = 0),
        ({ computer }) => void (computer.brokenDown = true),
        (state) => void ((state.phase = 'over'), (state.winner = 'player')),
        ({ computer }) => void ((computer.x += 2), (computer.y -= 1)),
        (state) => void ((state.turn = 'computer'), (state.phase = 'move'), (state.computer.x += 1), (state.computer.energy -= 5)),
      ] as ((state: MatchState) => void)[]) expect(loading('beam', result)).toEqual(usual);
    });

    it.each(['shell', 'beam'] as const)('is gone at once in a storm and with a tank that is not drawn, for a %s', (shell) => {
      for (const hides of [
        (state) => void (state.storm = { begins: state.turnNumber, hidden: false }),
        (_, views) => void (views.computer!.root.visible = false),
      ] as Parameters<typeof drift>[1][]) {
        const { sim, warm, views, inAir, wait, forget } = stage('mangonel', 'high', 'tiger2');
        sim.endMove();
        wait(1);
        renderer!.handle([{ type: 'fired', side: 'player', shell, proc: false }], sim.state);
        expect(inAir().length).toBeGreaterThan(0);
        hides(sim.state, views);
        forget();
        wait(FRAME);
        expect(inAir().length).toBe(0);
        wait(1);
        expect(renderer!.windingUp()).toBe(true);
        expect(warm.length).toBe(0);
        renderer!.dispose();
        vi.restoreAllMocks();
      }
    });
  });

  it('forgets what ran before, for a new match that loads a beam before its first frame', () => {
    const { warm, dark, wait, forget } = stage('mangonel', 'high', 'tiger2');
    wait(1);
    expect(warm.length).toBeGreaterThan(0);
    const { sim } = rig('mangonel', 'abrams');
    sim.endMove();
    renderer!.loadMatch(sim.state);
    renderer!.handle([{ type: 'fired', side: 'player', shell: 'beam', proc: false }], sim.state);
    forget();
    wait(1, sim.state);
    expect(renderer!.windingUp()).toBe(true);
    expect([warm.length, dark.length]).toEqual([0, 0]);
  });

  it('sets out to the rear when energy drops with no way made and no speed', () => {
    const { sim: { state }, dark, wait } = stage('tiger2');
    state.player.heading = Math.PI / 2;
    wait(1);
    state.player.speed = 0;
    state.player.energy -= 0.1;
    wait(FRAME);
    expect(dark.length).toBeGreaterThanOrEqual(8);
    for (const { at, way } of dark) {
      expect([...at.toArray(), ...way.toArray()].every(Number.isFinite)).toBe(true);
      expect(way.x).toBeLessThan(0);
    }
  });

  it.each<[string, (state: MatchState) => void, dt?: number]>([
    ['a push over a few blocks', ({ player }) => void (player.x += 3)],
    ['a shove by less than a step', ({ player }) => void (player.x += 0.3)],
    ['a drop off a deck', ({ player }) => void ((player.x += 0.3), (player.y -= 2))],
    ['the place that it gets on a ferry', (state) => void ((state.phase = 'aim'), (state.player.x += 0.3), (state.player.energy -= 0.1))],
    ['a ferry that takes it along', (state) => void ((state.turnNumber += 2), (state.aboard = { side: 'player', since: 0 }), (state.player.x += 0.5))],
    ['a shove aboard a ferry', (state) => void ((state.aboard = { side: 'player', since: 0 }), (state.player.x += 0.3))],
    ['a drop aboard a ferry', (state) => void ((state.aboard = { side: 'player', since: 0 }), (state.player.x += 0.3), (state.player.y -= 2))],
    ['a place aboard that costs nothing', (state) => void ((state.aboard = { side: 'player', since: 0 }), (state.player.x += 0.5))],
    ['a move aside that costs nothing', (state) => void ((state.turn = 'computer'), (state.phase = 'flight'), (state.player.x += 0.5))],
    ['energy that drops in the move of the other side', (state) => void ((state.turn = 'computer'), (state.phase = 'move'), (state.player.x += 0.1), (state.player.energy -= 0.1))],
    ['a dodge', (state) => void ((state.turn = 'computer'), (state.phase = 'flight'), (state.player.x += 0.1), (state.player.energy -= 0.1))],
    ['a frame without time', ({ player }) => void ((player.x += 0.1), (player.energy -= 0.1)), 0],
  ])('takes %s for no drive', (_, move, dt = FRAME) => {
    const { sim: { state }, dark, wait } = stage('tiger2');
    wait(1);
    move(state);
    renderer!.frame(state, dt);
    wait(0.5);
    expect(dark.length).toBe(0);
  });
});

describe.each(['high', 'low'] as Quality[])('the recoil of the hull, %s quality', (quality) => {
  /** Position and rotation in the world of the hull as it is drawn, and of the ring, which marks where the vehicle is. */
  function places({ root }: VehicleView, { x }: VehicleState) {
    root.updateMatrixWorld(true);
    const ring = root.children.at(-1)!;
    let hull = root.children[0];
    if (hull.position.x !== x) hull = hull.children[0]; // it is in what rocks
    return { hull: [...hull.matrixWorld.elements], ring: [...ring.matrixWorld.elements] };
  }

  /** Fires and draws the 0.5 s after it, with the rules held still; tells how the hull is drawn in each frame. */
  function fire(id: VehicleId) {
    const { sim, views, wait } = stage(id, quality);
    const { state } = sim;
    sim.endMove();
    wait(0.5);
    const before = places(views.player!, state.player);
    const rules = JSON.stringify(state);
    renderer!.handle([{ type: 'fired', side: 'player', shell: 'shell', proc: false }], state);
    const seen: ReturnType<typeof places>[] = [];
    for (let n = 0; n < 30; n++) {
      wait(FRAME);
      seen.push(places(views.player!, state.player));
    }
    expect(JSON.stringify(state)).toBe(rules);
    return { v: state.player, before, seen };
  }

  /** The farthest that the hull was thrown before the recoil was made stronger. */
  const BEFORE: Record<string, number> = { tiger2: 0.1425, abrams: 0.1218, runner: 0.1013, quarryback: 0.1427 };

  it.each(TANKS)('throws the %s far enough to be seen, and tips it by 4 degrees at most', (id) => {
    const { sim, views, wait } = stage(id, quality);
    sim.endMove();
    wait(0.5);
    const body = views.player!.root.children[0];
    const from = places(views.player!, sim.state.player).hull;
    renderer!.handle([fired('player')], sim.state);
    const [far, tipped]: number[][] = [[], []];
    for (let n = 0; n < 30; n++) {
      wait(FRAME);
      const { hull } = places(views.player!, sim.state.player);
      far.push(Math.hypot(hull[12] - from[12], hull[14] - from[14]));
      tipped.push(2 * Math.acos(Math.min(1, body.quaternion.w)));
    }
    const most = Math.max(...far);
    expect(most).toBeGreaterThanOrEqual(1.8 * BEFORE[id]);
    expect(far.indexOf(most) * FRAME).toBeLessThanOrEqual(0.08);
    expect(far[11]).toBeGreaterThan(0.3 * most); // still on the way home after 0.2 s
    expect(Math.max(...tipped)).toBeLessThanOrEqual(THREE.MathUtils.degToRad(4) + 1e-9);
    expect(Math.max(...tipped)).toBeGreaterThan(THREE.MathUtils.degToRad(3.9));
  });

  it.each(TANKS)('throws the %s back from where its gun points, and has it exactly in place after 0.4 s', (id) => {
    const { v, before, seen } = fire(id);
    const back = seen.map(({ hull }) => -(
      (hull[12] - before.hull[12]) * Math.sin(v.yaw) + (hull[14] - before.hull[14]) * Math.cos(v.yaw)
    ));
    const most = Math.max(...back);
    expect(back[0]).toBeGreaterThan(0.02);
    expect(most).toBeGreaterThan(0.06);
    expect(most).toBeLessThanOrEqual(0.3);
    // Back, then home without swinging over.
    const turn = back.indexOf(most);
    expect(turn * FRAME).toBeLessThan(0.1);
    for (let n = turn + 1; n < back.length; n++) expect(back[n]).toBeLessThanOrEqual(back[n - 1] + 1e-9);
    expect(Math.min(...back)).toBeGreaterThanOrEqual(-1e-9);
    // The front goes up: the hull's own forward axis points above the horizon, or down for a gun that points astern.
    expect(seen[turn].hull[9] * Math.cos(v.yaw - v.heading)).toBeGreaterThan(0.01);
    for (const { hull } of seen.slice(Math.round(0.4 / FRAME) - 1)) expect(hull).toEqual(before.hull);
    for (const { ring } of seen) expect(ring).toEqual(before.ring);
  });

  it.each(TANKS)('leaves the %s exactly in place after 20 shots in a row, each fired while it still rocks', (id) => {
    const { sim: { state }, views, wait } = stage(id, quality);
    wait(0.5);
    const before = places(views.player!, state.player);
    for (let n = 0; n < 20; n++) {
      renderer!.handle([fired('player')], state);
      wait(0.1);
      expect(places(views.player!, state.player)).not.toEqual(before);
    }
    wait(0.3);
    expect(places(views.player!, state.player)).toEqual(before);
    expect(unrest(views.player!)).toBe(0);
  });

  it.each<[string, VehicleId, SimEvent[]]>([
    ['is destroyed', 'tiger2', [hurt('player', 0)]],
    ['loses the match with points left', 'abrams', [{ type: 'over', winner: 'computer' }]],
    ['comes apart', 'runner', [hurt('player', 0), { type: 'transform', side: 'player', to: 'runnerBike' }]],
    ['breaks down', 'tiger2', [{ type: 'breakdown', side: 'player' }]],
  ])('ends at once when the vehicle %s', (_, id, events) => {
    const { sim: { state }, views, wait } = stage(id, quality);
    wait(0.1);
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    const view = views.player!;
    expect(unrest(view)).toBeGreaterThan(0.01);
    renderer!.handle(events, state);
    for (let n = 0; n < 20; n++) {
      expect(unrest(view)).toBe(0);
      expect(view.piece('barrel')!.position.length()).toBe(0);
      wait(FRAME);
    }
  });

  it.each<[string, VehicleId, VehicleId]>([['changes', 'runner', 'runnerBike'], ['is built anew', 'tiger2', 'tiger2']])(
    'ends at once when the model %s without an event', (_, id, to) => {
      const { sim: { state }, views, wait } = stage(id, quality);
      wait(0.1);
      renderer!.handle([fired('player')], state);
      wait(2 * FRAME);
      const view = views.player!;
      expect(unrest(view)).toBeGreaterThan(0.01);
      if (to === id) view.build(to);
      else state.player.id = to;
      for (let n = 0; n < 20; n++) {
        wait(FRAME);
        expect(unrest(view)).toBe(0);
        expect(view.piece('barrel')!.position.length()).toBe(0);
      }
    },
  );

  it('goes on when it is the other one that is destroyed', () => {
    const { sim: { state }, views, wait } = stage('tiger2', quality);
    wait(0.1);
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    renderer!.handle([hurt('computer', 0), { type: 'over', winner: 'player' }], state);
    wait(FRAME);
    expect(unrest(views.player!)).toBeGreaterThan(0.01);
  });

  it('ends at once when the winner goes down into the water after all', () => {
    const { sim: { state }, views, wait } = stage('tiger2', quality);
    wait(0.1);
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    expect(unrest(views.player!)).toBeGreaterThan(0.01);
    state.player.hp = 0; // a wreck that wins, on a deck that has fallen
    state.terrain.kind[cellAt(state.player.x, state.player.z)] = Block.Water;
    renderer!.handle([{ type: 'over', winner: 'player' }], state);
    for (let n = 0; n < 20; n++) {
      expect(unrest(views.player!)).toBe(0);
      wait(FRAME);
    }
  });

  it('ends at once as the runner begins to come apart, while it is still drawn whole', () => {
    const { sim: { state }, views, wait } = stage('runner', quality);
    wait(0.1);
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    const view = views.player!;
    expect(unrest(view)).toBeGreaterThan(0.01);
    renderer!.handle([{ type: 'transform', side: 'player', to: 'runnerBike' }], state);
    state.player.id = 'runnerBike';
    for (let n = 0; n < 10; n++) {
      expect(view.id).toBe('runner');
      expect(unrest(view)).toBe(0);
      wait(FRAME);
    }
  });

  // The model that is built for the bike stands at rest by itself: only the call tells that the shot's sequence is over too.
  it('ends the sequence when the model changes without the runner coming apart on show', () => {
    const { sim: { state }, wait } = stage('runner', quality);
    wait(0.1);
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    const cancel = vi.spyOn(Firing.prototype, 'cancel');
    // At the end of a match no runner comes apart, and the loser here is the other side.
    renderer!.handle([{ type: 'transform', side: 'player', to: 'runnerBike' }, { type: 'over', winner: 'player' }], state);
    expect(cancel).toHaveBeenCalledWith('player');
  });

  it('builds a model at rest, though the one before was rocking', () => {
    const { views, wait } = stage('tiger2', quality);
    wait(0.1);
    const view = views.player!;
    view.rock(0, 0.2, 0.05);
    expect(unrest(view)).toBeGreaterThan(0.01);
    view.build('tiger2');
    expect(unrest(view)).toBe(0);
  });

  it('takes the iron cover along', () => {
    const { sim: { state }, views, wait } = stage('tiger2', quality);
    const update = vi.spyOn(Plating.prototype, 'update');
    wait(0.1);
    renderer!.handle([fired('player'), hurt('player', 50, true)], state);
    for (let n = 0; n < 30; n++) {
      wait(FRAME);
      if (n === 2) expect(unrest(views.player!)).toBeGreaterThan(0.01);
      const [cover] = (update.mock.contexts.at(-1) as Plating).root.children;
      const hull = views.player!.root.children[0].children[0];
      for (const obj of [cover, hull]) obj.updateWorldMatrix(true, false);
      cover.matrixWorld.elements.forEach((e, i) => expect(e).toBeCloseTo(hull.matrixWorld.elements[i], 9));
    }
  });

  it.each(IDS.filter((id) => !TANKS.includes(id)))('leaves the hull of the %s where it is', (id) => {
    const { before, seen } = fire(id);
    for (const { hull } of seen) expect(hull).toEqual(before.hull);
  });
});

it('follows the time of a slow-motion scene, as the barrel does', () => {
  const { sim, views, wait } = stage('tiger2');
  wait(0.1);
  renderer!.handle([{ type: 'fired', side: 'player', shell: 'shell', proc: false }], sim.state);
  const away = () => {
    const { root } = views.player!;
    root.updateMatrixWorld(true);
    return [root.children[0].position.length(), views.player!.piece('barrel')!.position.length()];
  };
  vi.spyOn(Cutscenes.prototype, 'advance').mockImplementation((dt) => dt / 10);
  wait(1); // 0.1 s of the scene
  expect(Math.min(...away())).toBeGreaterThan(0.01);
  wait(4);
  expect(away()[0]).toBe(0);
});

it('leaves the rules as they are without a picture, over a drive and a shot', () => {
  const { sim, play } = stage('tiger2');
  const { sim: alone } = rig('tiger2', 'abrams');
  const both = (seconds: number, x: number) => {
    play(seconds, x);
    for (let n = Math.round(seconds / FRAME); n > 0; n--) alone.step(FRAME, x === 0 ? IDLE : { x, z: 0 });
  };
  both(0.8, 1);
  for (const one of [sim, alone]) {
    one.endMove();
    aimAt(one);
    one.fire();
  }
  both(1, 0);
  expect(JSON.stringify(sim.state)).toBe(JSON.stringify(alone.state));
});

it.each(['dodge', 'kill'] as const)('ends the recoil of a vehicle that the scene of a %s takes', (scene) => {
  const { sim, views, wait } = stage('howitzer', 'high', 'mortar');
  const { state } = sim;
  state.playerShell = 'lance';
  sim.endMove();
  aimAt(sim);
  sim.fire();
  const [shot] = state.projectiles;
  shot.proc = scene === 'kill';
  for (let n = 0; n < 600 && Math.hypot(shot.pos.x - state.computer.x, shot.pos.z - state.computer.z) > 2; n++) {
    sim.step(FRAME, IDLE);
    wait(FRAME);
  }
  renderer!.handle([fired('computer')], state);
  wait(1.15); // it has just let go
  const barrel = views.computer!.piece('barrel')!;
  expect(barrel.position.length()).toBeGreaterThan(0.05);
  state.projectiles = []; // it has come to its end
  renderer!.handle(scene === 'dodge' ? [{ type: 'dodged', side: 'computer' }] : [
    { type: 'procEffect', shell: 'lance', pos: { ...shot.pos } }, { ...hurt('computer', 0), cause: 'kill' } as SimEvent,
  ], state);
  expect(renderer!.inScene()).toBe(true);
  expect(barrel.position.length()).toBe(0);
});

describe('a graphics context that comes back', () => {
  const again = (canvas: EventTarget) => {
    for (const name of ['lost', 'restored']) canvas.dispatchEvent(new Event(`webglcontext${name}`, { cancelable: true }));
  };

  it('finds neither recoil nor exhaust from before', () => {
    const { sim: { state }, canvas, dark, views, inAir, wait, roll, forget } = stage('tiger2');
    wait(0.1);
    for (let n = 0; n < 5; n++) roll('player');
    renderer!.handle([fired('player')], state);
    wait(2 * FRAME);
    expect(unrest(views.player!)).toBeGreaterThan(0.01);
    expect(inAir().length).toBeGreaterThan(7);
    forget();
    again(canvas);
    expect(unrest(views.player!)).toBe(0);
    expect(inAir().length).toBe(0);
    wait(0.2);
    expect([unrest(views.player!), inAir().length, dark.length]).toEqual([0, 0, 0]);
  });

  it('still lets a machine go that was being loaded, whose shot the game waits for', () => {
    const { sim: { state }, canvas, wait } = stage('mangonel');
    const cues: string[] = [];
    renderer!.onSceneCue((cue) => void cues.push(cue));
    renderer!.handle([fired('player')], state);
    wait(0.2);
    again(canvas);
    expect(renderer!.windingUp()).toBe(true);
    wait(1.5);
    expect(cues).toEqual(['released']);
  });
});
