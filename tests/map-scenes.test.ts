// The picture of a map's salvos, trains, fuel tanks and fires: what is drawn from the state, what is played out before
// it is shown, and that the match waits for it.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Block, MAP_W, type HudView, type MatchConfig, type MatchState, type Side, type Sim, type SimEvent, type VehicleId, type VehicleState,
} from '../src/contract';
import { startGame } from '../src/game/game';
import { readParams } from '../src/game/params';
import { installTestRange, TEST_RANGE } from '../src/game/testrange';
import type { SceneRenderer } from '../src/render';
import { Aftermath } from '../src/render/aftermath';
import { Breakdown } from '../src/render/breakdown';
import { CameraRig } from '../src/render/camera';
import type { SceneCue } from '../src/render/scene';
import { FLAMES, Hazards, type HazardFx } from '../src/render/hazards';
import { LEAD, MapScene, PASS_SECONDS } from '../src/render/mapscene';
import { Markers } from '../src/render/markers';
import { Res } from '../src/render/res';
import { RELEASE_AT, Split } from '../src/render/split';
import { tracksOf } from '../src/render/tracks';
import { VehicleView } from '../src/render/vehicle';
import { Waiting } from '../src/render/waiting';
import { createSim } from '../src/sim';
import { VEHICLES } from '../src/sim/data';
import { MAPS } from '../src/sim/maps';
import { Builder } from '../src/sim/maps/builder';
import { mulberry32 } from '../src/sim/rng';
import { generateMap, generatorOf, MAP_IDS, SPAWN_Z } from '../src/sim/terrain';
import { rig as match } from './helpers';
import { cellOf, guns, HOUSE, line, range, TREE } from './range';

const seen = vi.hoisted(() => ({
  sim: null as unknown,
  scene: null as unknown, hud: null as unknown, banners: [] as string[],
  sounds: [] as string[], fires: [] as boolean[], told: [] as unknown[],
}));

vi.mock('../src/game/sound', () => ({
  createSound: () => ({
    play: (events: { type: string }[]) => {
      seen.sounds.push(...events.map((e) => e.type));
      seen.told.push(...events);
    },
    effect: (name: string) => void seen.sounds.push(name),
    burning: (on: boolean) => void seen.fires.push(on),
    muted: () => false,
    setMuted: () => {},
  }),
}));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(scene: unknown): void {
      seen.scene = scene;
    }
  },
}));
vi.mock('../src/sim', async (original) => {
  const real = await original<typeof import('../src/sim')>();
  return { ...real, createSim: (config: MatchConfig) => (seen.sim = real.createSim(config)) };
});
vi.mock('../src/ui', () => ({
  createUi: () => {
    const nothing = () => {};
    return {
      showTitle: nothing, showHud: nothing, toast: nothing, showResult: nothing, showError: nothing, setMuted: nothing,
      awardNotice: nothing, showMap: nothing,
      updateHud: (view: unknown) => (seen.hud = view),
      hitBanner: (banner: { label: string }) => void seen.banners.push(banner.label),
      stick: () => ({ x: 0, y: 0 }), paused: () => false,
    };
  },
}));

const FRAME = 1000 / 60; // ms
const AWAY = Math.PI; // off the map, at nothing
let nextFrame: (time: number) => void;
let now = 0;
const frames = (n: number) => {
  for (let i = 0; i < n; i++) nextFrame((now += FRAME));
};

beforeEach(() => {
  now = 0;
  seen.hud = null;
  seen.banners = [];
  seen.sounds = [];
  seen.fires = [];
  seen.told = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  vi.stubGlobal('location', { search: '?q=low' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function begin(vehicle: VehicleId = 'abrams', enemy: VehicleId = 'abrams') {
  const query = `vehicle=${vehicle}&enemy=${enemy}&shell=lance&seed=1&map=farm&q=low`;
  const page = Object.assign(new EventTarget(), { location: { search: `?${query}` } });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
  const { sim, renderer } = (page as unknown as { __raf: { sim: Sim; renderer: SceneRenderer } }).__raf;
  frames(3);
  return { sim, renderer };
}

/** Plays on, the player shooting at nothing, until `done`. */
function until(sim: Sim, done: () => boolean): void {
  for (let n = 0; !done(); n++) {
    if (n > 20_000) throw new Error('condition not reached');
    const { state } = sim;
    if (state.turn === 'player' && state.phase === 'move') {
      sim.endMove();
      sim.setAim(AWAY, 0.3);
      sim.fire();
    }
    frames(1);
  }
}

const count = (name: string) => seen.sounds.filter((s) => s === name).length;

/** The marks of salvos that are in the picture. */
function marks(): number {
  let n = 0;
  (seen.scene as THREE.Scene).traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.geometry.type !== 'RingGeometry' || !mesh.parent!.visible) return;
    const material = mesh.material as THREE.MeshBasicMaterial;
    if (!material.depthTest && material.color.getHex() === 0xff2418) n++;
  });
  return n;
}

describe('a salvo in a match', () => {
  const CELLS = [cellOf(32, 8), cellOf(36, 8)];

  it('is marked until it lands, and the match waits for its shells', () => {
    range([guns(CELLS)]);
    const { sim, renderer } = begin();
    expect(marks()).toBe(2);
    until(sim, () => renderer.inScene());
    expect(sim.state.turnNumber).toBe(3);
    const step = vi.spyOn(sim, 'step');
    frames(20);
    expect([marks(), count('shellsFall'), count('salvoLanded'), count('impact') > 0 ? 1 : 0]).toEqual([2, 1, 0, 1]);
    const impacts = count('impact'); // those of the shots before it
    frames(60);
    expect([count('salvoLanded'), count('shellsFall'), count('impact') - impacts]).toEqual([1, 1, 2]);
    expect(step).not.toHaveBeenCalled();
    until(sim, () => !renderer.inScene());
    frames(2);
    expect(step).toHaveBeenCalled();
    // The next one, which is announced as this one lands, has its marks.
    expect(marks()).toBe(sim.state.salvos.flatMap((s) => s.cells).length);
    expect([count('salvoLanded'), count('shellsFall')]).toEqual([1, 1]);
  });

  it('that is hidden has no mark, and is still seen to land', () => {
    range([guns(CELLS, { modes: { easy: 'hidden', hard: 'hidden' } })]);
    const { sim, renderer } = begin();
    expect(marks()).toBe(0);
    until(sim, () => renderer.inScene());
    expect(marks()).toBe(0);
    until(sim, () => !renderer.inScene());
    expect([count('shellsFall'), count('salvoLanded')]).toEqual([1, 1]);
  });
});

describe('a Kamikaze Tank that the fire splits as a turn begins', () => {
  const HIT = cellOf(40, 8);

  /** The player burns to the last as turn 3 begins, with which a salvo hits the computer, which has `hp` left. */
  function split(hp?: number) {
    range([guns([HIT])]);
    const { sim, renderer } = begin('runner');
    const { state } = sim;
    until(sim, () => state.turnNumber === 2 && state.phase === 'flight' && state.projectiles.length === 0);
    expect(state.player.id).toBe('runner');
    Object.assign(state.player, { hp: 1, burnStacks: 1, burnTurnsLeft: 2 });
    Object.assign(state.computer, { x: 40.5, z: 8.5, ...(hp && { hp }) });
    frames(1);
    const before = state.computer.hp;
    seen.banners = [];
    until(sim, () => state.turnNumber === 3);
    expect([renderer.inScene(), state.player.id, state.computer.hp < before]).toEqual([true, 'runnerBike', true]);
    return { sim, renderer, before };
  }
  const hud = () => seen.hud as HudView;

  it('comes apart while the shells are still falling, and what they do is told only as they strike', () => {
    const { sim, renderer, before } = split();
    let [falling, apart] = [0, 0];
    for (; count('salvoLanded') === 0; falling++) {
      if (falling > 200) throw new Error('the shells do not land');
      expect([seen.banners.includes('banner.salvo'), hud().computer.hp], `frame ${falling}`).toEqual([false, before]);
      if (count('transform') > 0) {
        apart++;
        expect(hud().player.id).toBe('runnerBike');
      } else expect(hud().player.id).toBe('runner');
      frames(1);
    }
    expect(falling).toBeGreaterThan(60);
    expect(apart).toBeGreaterThan(10); // the bike was out by then, and told of
    expect([count('salvoLanded'), count('transform'), seen.banners.filter((b) => b === 'banner.salvo').length]).toEqual([1, 1, 1]);
    expect(hud().computer.hp).toBe(sim.state.computer.hp);
    until(sim, () => !renderer.inScene());
    expect([count('salvoLanded'), count('transform')]).toEqual([1, 1]);
  });

  it('is told of too when the salvo ends the match, and that only as it lands', () => {
    expect(split(1).sim.state.phase).toBe('over');
    frames(40);
    expect([count('salvoLanded'), count('over')]).toEqual([0, 0]);
    frames(60);
    expect([count('salvoLanded'), count('over'), count('transform')]).toEqual([1, 1, 1]);
  });
});

/** What the vehicles, the smoke, the arrow, the camera and the wreck are drawn from, by the last frame. */
function watch() {
  const drawn = {
    models: {} as Record<string, string | null>, smoke: [] as VehicleState[], arrow: null as MatchState | null, camera: null as MatchState | null,
    arcs: [] as VehicleState[], modes: [] as string[], shells: [] as number[],
  };
  const { update } = VehicleView.prototype;
  vi.spyOn(VehicleView.prototype, 'update').mockImplementation(function (this: VehicleView, v, ...rest) {
    update.call(this, v, ...rest);
    drawn.models[v.side] = this.id;
  });
  const told = <T extends object, K extends keyof T>(of: T, name: K, hear: (self: never, args: never) => void) => {
    const real = of[name] as (...args: unknown[]) => unknown;
    vi.spyOn(of, name as never).mockImplementation(function (this: unknown, ...args: unknown[]) {
      hear(this as never, args as never);
      return real.apply(this, args);
    } as never);
  };
  told(Aftermath.prototype, 'update', (_self, [player, computer]: VehicleState[]) => (drawn.smoke = [player, computer]));
  told(Breakdown.prototype, 'update', (_self, [player, computer]: VehicleState[]) => (drawn.arcs = [player, computer]));
  told(Markers.prototype, 'update', (_self, [state]: MatchState[]) => (drawn.arrow = state));
  told(CameraRig.prototype, 'update', (self: CameraRig, [state]: MatchState[]) => {
    drawn.camera = state;
    drawn.modes.push(self.mode);
  });
  return drawn;
}

describe('what a salvo or a train does is not seen before it is there', () => {
  const HIT = cellOf(40, 8);
  const track = () => line({ lanes: [SPAWN_Z - 1, SPAWN_Z + 1] });
  const cases: ['salvo' | 'train', number][] = [['salvo', 3], ['train', 5]];
  const cue = { salvo: 'salvoLanded', train: 'trainPassed' } as const;

  /** The turn has begun with which this comes, on the `side`, which has 1 HP left. */
  function struck(what: 'salvo' | 'train', turn: number, side: 'player' | 'computer', vehicle: VehicleId = 'abrams', hp = 1) {
    if (what === 'salvo') range([guns([HIT])]);
    else range([], undefined, [], [track()]);
    const { sim, renderer } = begin(vehicle);
    const { state } = sim;
    until(sim, () => state.turnNumber === turn - 1 && state.phase === 'flight' && state.projectiles.length === 0);
    const drawn = watch();
    const other = side === 'player' ? 'computer' : 'player';
    Object.assign(state[side], what === 'salvo' ? { x: 40.5, z: 8.5, hp } : { x: 30.5, z: SPAWN_Z + 0.5, hp });
    Object.assign(state[other], { x: 20.5, z: 34.5, hp: state[other].maxHp });
    frames(2);
    const before = structuredClone(seen.hud) as HudView;
    until(sim, () => state.turnNumber === turn);
    expect(renderer.inScene()).toBe(true);
    return { sim, renderer, drawn, before };
  }

  it.each(cases)('a Kamikaze Tank that a %s splits stays one until then, and so do its HP and its smoke', (what, turn) => {
    const { sim, drawn } = struck(what, turn, 'player', 'runner');
    expect(sim.state.player.id).toBe('runnerBike');
    let n = 0;
    for (; count(cue[what]) === 0; n++) {
      if (n > 200) throw new Error('it never comes');
      const { player } = seen.hud as HudView;
      expect([drawn.models.player, player.id, player.hp], `frame ${n}`).toEqual(['runner', 'runner', 1]);
      for (const v of [drawn.smoke[0], drawn.arcs[0], drawn.camera!.player]) expect([v.id, v.hp], `frame ${n}`).toEqual(['runner', 1]);
      frames(1);
    }
    expect(n).toBeGreaterThan(20);
    for (let i = 0; drawn.models.player !== 'runnerBike'; i++) {
      if (i > 300) throw new Error('it stays a runner');
      frames(1);
    }
    expect(drawn.smoke[0].hp).toBe(sim.state.player.hp);
  });

  it.each(cases)('a %s that destroys: no wreck, the arrow stays, and the match goes on until then', (what, turn) => {
    const { sim, drawn, before } = struck(what, turn, 'computer');
    expect([sim.state.phase, sim.state.computer.hp]).toEqual(['over', 0]);
    for (let n = 0; count(cue[what]) === 0; n++) {
      if (n > 200) throw new Error('it never comes');
      const { computer, player, phase, turn: whose, canDrive, quietTurns } = seen.hud as HudView;
      expect([computer.hp, phase, whose, canDrive, quietTurns], `frame ${n}`).toEqual([1, 'move', 'player', true, before.quietTurns]);
      expect(player.pushed).toBe(false);
      expect([drawn.smoke[1].hp, drawn.arrow!.computer.hp, drawn.camera!.computer.hp, drawn.camera!.phase, drawn.arrow!.phase], `frame ${n}`)
        .toEqual([1, 1, 1, 'move', 'move']);
      expect(drawn.modes.at(-1)).toBe('top'); // as in any turn of the player that begins
      expect(count('over')).toBe(0);
      frames(1);
    }
    frames(120);
    expect([count('over'), (seen.hud as HudView).phase, drawn.arrow!.computer.hp, drawn.modes.at(-1)]).toEqual([1, 'over', 0, 'barrel']);
  });

  it('that the player is pushed: the HUD has it when the train is there, and lets it drive until then as in any turn', () => {
    const { sim } = struck('train', 5, 'player', 'abrams', 3000);
    expect(sim.state.player.pushed).toBe(true);
    for (let n = 0; count('trainPassed') === 0; n++) {
      if (n > 200) throw new Error('it never comes');
      const { player, canDrive } = seen.hud as HudView;
      expect([player.pushed, canDrive], `frame ${n}`).toEqual([false, true]);
      frames(1);
    }
    expect([(seen.hud as HudView).player.pushed, (seen.hud as HudView).canDrive]).toEqual([true, false]);
  });

  it('a crater: neither the ground, the level of who stands there, nor a fire that it puts out', () => {
    range([guns([HIT])], undefined, [], [], Block.Grass);
    const { sim } = begin();
    const { state } = sim;
    until(sim, () => state.turnNumber === 2 && state.phase === 'flight' && state.projectiles.length === 0);
    const drawn = watch();
    Object.assign(state.computer, { x: 40.5, z: 8.5 });
    state.burning = [{ cell: HIT, until: 9 }];
    frames(2);
    until(sim, () => state.turnNumber === 3);
    expect([state.terrain.height[HIT], state.computer.y, state.burning]).toEqual([2, 2, []]);
    for (; count('salvoLanded') === 0; frames(1)) {
      expect([drawn.camera!.terrain.height[HIT], drawn.arrow!.terrain.height[HIT], drawn.smoke[1].y, seen.fires.at(-1)]).toEqual([3, 3, 3, true]);
    }
    frames(60);
    expect([drawn.camera!.terrain.height[HIT], drawn.smoke[1].y, seen.fires.at(-1)]).toEqual([2, 2, false]);
  });

  it.each([['a tree', TREE], ['a building', cellOf(HOUSE.x0 + 2, HOUSE.z0 + 1)]])('the shells of a salvo come down to where they go off, under %s too', (_name, cell) => {
    range([guns([cell])]);
    const { sim, renderer } = begin();
    const heights: number[] = [];
    const { update } = MapScene.prototype;
    vi.spyOn(MapScene.prototype, 'update').mockImplementation(function (this: MapScene, ...args) {
      const out = update.apply(this, args);
      if (this.shells.count > 0) heights.push(this.shells.instanceMatrix.array[13]);
      return out;
    });
    until(sim, () => renderer.inScene());
    until(sim, () => count('salvoLanded') > 0);
    expect(heights.length).toBeGreaterThan(20);
    expect(Math.min(...heights)).toBeGreaterThan(3);
    expect(Math.min(...heights)).toBeLessThan(5);
  });
});

/**
 * Everything that can come at once as a turn begins, on either side or both: in every frame the HUD, the models, their
 * smoke, the camera, the flames and the sound are at the same moment, that of the last cue (src/render/README.md).
 */
describe('several hazards as one turn begins', () => {
  type Hazard = 'fire' | 'ground' | 'salvo' | 'train';
  type Kind = 'plain' | 'splits' | 'dies';
  type Hits = Partial<Record<Hazard, readonly Side[]>>;
  const SIDES = ['player', 'computer'] as const;
  const HITS: readonly (readonly Side[])[] = [['player'], ['computer'], ['player', 'computer']];
  const KINDS: readonly Kind[] = ['plain', 'splits', 'dies'];
  const LANE = SPAWN_Z + 0.5;
  const AT = { player: 30.5, computer: 12.5 } as const; // the train is at the second one before a bike is out
  const SPARE = cellOf(50, 34);
  const under = (v: VehicleState) => cellOf(Math.floor(v.x), Math.floor(v.z));

  /** The turn has begun with which all of these come. */
  function strike(hits: Hits, kind: Kind, elsewhere = [SPARE]) {
    range([], undefined, [], [line({ lanes: [SPAWN_Z - 1, SPAWN_Z + 1], rounds: [9, 9] })], Block.Grass);
    const isHit = (side: Side) => Object.values(hits).some((sides) => sides.includes(side));
    const vehicle = (side: Side): VehicleId => (kind === 'splits' && isHit(side) ? 'runner' : 'abrams');
    const { sim, renderer } = begin(vehicle('player'), vehicle('computer'));
    const { state } = sim;
    // Burning ground lights the side whose turn it is; the other one too when that one loses its turn.
    const turn = hits.ground?.length === 1 && hits.ground[0] === 'computer' && !hits.salvo && !hits.train ? 4 : 3;
    until(sim, () => state.turnNumber === turn - 1 && state.phase === 'flight' && state.projectiles.length === 0);
    const drawn = watch();
    const scene: { map: MapScene | null; split: Split | null; hazards: Hazards | null } = { map: null, split: null, hazards: null };
    const started: Record<Side, boolean> = { player: false, computer: false };
    const { update } = MapScene.prototype;
    vi.spyOn(MapScene.prototype, 'update').mockImplementation(function (this: MapScene, ...args) {
      scene.map = this;
      return update.apply(this, args);
    });
    const { update: part, start } = Split.prototype;
    vi.spyOn(Split.prototype, 'update').mockImplementation(function (this: Split, ...args) {
      scene.split = this;
      return part.apply(this, args);
    });
    vi.spyOn(Split.prototype, 'start').mockImplementation(function (this: Split, ...args) {
      started[args[0].side] = true;
      return start.apply(this, args);
    });
    const { animate } = Hazards.prototype;
    vi.spyOn(Hazards.prototype, 'animate').mockImplementation(function (this: Hazards, ...args) {
      scene.hazards = this;
      return animate.apply(this, args);
    });
    for (const side of SIDES) {
      const v = state[side];
      const isDoomed = kind !== 'plain' && isHit(side);
      Object.assign(v, {
        x: AT[side], z: hits.train?.includes(side) ? LANE : 34.5, y: 3, hp: isDoomed ? 1 : v.maxHp, energy: 100, burnStacks: 0, burnTurnsLeft: 0,
        ...(hits.fire?.includes(side) && { burnStacks: 1, burnTurnsLeft: 4 }),
      });
    }
    if (hits.ground?.length === 2) state.player.paralysis = 'paralysed';
    state.burning = [...(hits.ground ?? []).map((side) => under(state[side])), ...elsewhere].sort((a, b) => a - b).map((cell) => ({ cell, until: 9 }));
    state.salvos = hits.salvo ? [{ barrage: 'guns', cells: hits.salvo.map((side) => under(state[side])).sort((a, b) => a - b), lands: turn, hidden: false }] : [];
    state.trains = hits.train ? [{ track: 'line', direction: 1, arrives: turn, hidden: false }] : [];
    frames(2);
    const before = structuredClone({ player: state.player, computer: state.computer, burning: state.burning.map(({ cell }) => cell), terrain: state.terrain });
    seen.told = [];
    let events: SimEvent[] = [];
    const { step } = sim;
    vi.spyOn(sim, 'step').mockImplementation((dt, input) => {
      const out = step.call(sim, dt, input);
      events.push(...out);
      return out;
    });
    for (let n = 0; state.turnNumber < turn; n++) {
      if (n > 300) throw new Error('the turn does not begin');
      events = [];
      seen.told = [];
      frames(1);
    }
    return { sim, renderer, drawn, scene, started, before, events: [...events] };
  }

  /** Which of the events of the step are to be told by now, by the one rule. */
  function due(events: readonly SimEvent[], given: { landed: boolean; passed: boolean; out: Record<Side, boolean> }): SimEvent[] {
    const salvo = events.findIndex((e) => e.type === 'salvoLanded');
    const train = events.findIndex((e) => e.type === 'trainPassed');
    const comes = (i: number) => (train >= 0 && i >= train ? given.passed : salvo >= 0 && i >= salvo ? given.landed : true);
    if (events.some((e, i) => e.type === 'over' && comes(i))) return [...events];
    const waits: Record<Side, boolean> = { player: false, computer: false };
    return events.filter((e, i) => {
      if (!('side' in e)) return comes(i);
      waits[e.side] ||= !comes(i) || (e.type === 'transform' && !given.out[e.side]);
      return !waits[e.side];
    });
  }

  /** What these events have made of a vehicle: a Kamikaze Tank keeps its bar until it is the bike. */
  function after(v: VehicleState, events: readonly SimEvent[]): Pick<VehicleState, 'id' | 'hp' | 'burnStacks' | 'pushed'> {
    const now = { id: v.id, hp: v.hp, burnStacks: v.burnStacks, pushed: v.pushed };
    for (const e of events) {
      if (!('side' in e) || e.side !== v.side) continue;
      if (e.type === 'damage' && (e.hpAfter > 0 || now.id !== 'runner')) now.hp = e.hpAfter;
      if (e.type === 'burn') now.burnStacks = e.stacks;
      if (e.type === 'pushed' || e.type === 'turnSkipped') now.pushed = e.type === 'pushed'; // the move that it lost was this one
      if (e.type === 'transform') Object.assign(now, { id: e.to, hp: VEHICLES[e.to].maxHp, burnStacks: 0 });
    }
    return now;
  }

  function play(hits: Hits, kind: Kind): { waited: number } {
    const { sim, renderer, drawn, scene, started, before, events } = strike(hits, kind);
    const { state } = sim;
    const isOut = (side: Side) => {
      const run = (scene.split as unknown as { runs: Partial<Record<Side, { t: number }>> }).runs[side];
      return started[side] && (!run || run.t >= RELEASE_AT);
    };
    const check = (say: string, whole = false) => {
      const awaits = scene.map!.awaits;
      const told = whole ? events : due(events, { landed: awaits !== 'landed', passed: awaits === null, out: { player: isOut('player'), computer: isOut('computer') } });
      const names = (list: readonly unknown[]) => list.map((e) => (e as SimEvent).type).sort().join();
      expect(names(seen.told.filter((e) => events.includes(e as SimEvent))), `${say}: told`).toBe(names(told));
      const hud = seen.hud as HudView;
      for (const side of SIDES) {
        const now = after(before[side], told);
        const of = ({ id, hp, burnStacks, pushed }: VehicleState) => ({ id, hp, burnStacks, pushed });
        const at = SIDES.indexOf(side);
        expect(of(hud[side]), `${say}: HUD, ${side}`).toEqual(now);
        expect(drawn.models[side], `${say}: model, ${side}`).toBe(now.id);
        for (const v of [drawn.smoke[at], drawn.arcs[at], drawn.camera![side], drawn.arrow![side]]) expect(of(v), `${say}: picture, ${side}`).toEqual(now);
      }
      const cells = told.reduce<number[]>((lit, e) => (e.type === 'groundOut' ? lit.filter((cell) => !e.cells.includes(cell)) : lit), before.burning);
      const height = before.terrain.height.slice();
      for (const e of told) if (e.type === 'terrainChanged') e.cells.forEach((cell, i) => (height[cell] = e.height[i]));
      expect(drawn.camera!.terrain.height, `${say}: ground`).toEqual(height);
      const flames = scene.hazards!.root.children.filter((o) => o instanceof THREE.InstancedMesh).slice(-2)[0];
      expect([flames.count, seen.fires.at(-1)], `${say}: flames`).toEqual([cells.length, cells.length > 0]);
      expect(cells.map((_, i) => flames.instanceMatrix.array[i * 16 + 13]), `${say}: foot of the flames`).toEqual(cells.map((cell) => height[cell]));
      const isOver = told.some((e) => e.type === 'over');
      expect([hud.phase === 'over', drawn.camera!.phase === 'over'], `${say}: the end`).toEqual([isOver, isOver]);
    };
    const { step } = sim;
    vi.spyOn(sim, 'step').mockImplementation(() => []); // the turn itself is of no interest here
    let waited = 0;
    check('at once');
    for (; renderer.inScene(); waited++) {
      if (waited > 300) throw new Error('the scene does not end');
      frames(1);
      check(`frame ${waited}`, !renderer.inScene());
    }
    frames(1);
    check('in the end', true);
    for (const side of SIDES) expect((seen.hud as HudView)[side].hp).toBe(state[side].hp);
    sim.step = step;
    // Each hits those that it should, unless the match was over before.
    const hurt = (side: Side) => events.some((e) => e.type === 'damage' && e.side === side);
    if (!events.some((e) => e.type === 'over')) for (const side of SIDES) expect(hurt(side)).toBe(Object.values(hits).some((sides) => sides.includes(side)));
    return { waited };
  }

  const say = (hits: Hits) => Object.entries(hits).map(([hazard, sides]) => `${hazard} on ${sides.length === 2 ? 'both' : sides[0]}`).join(', ');
  const each = (all: Hits[]) => all.flatMap((hits) => KINDS.map((kind) => [say(hits), kind, hits] as const));
  const HAZARDS: readonly Hazard[] = ['fire', 'ground', 'salvo', 'train'];
  const single = each(HAZARDS.flatMap((hazard) => HITS.map((sides) => ({ [hazard]: sides }))));
  const pairs = HAZARDS.flatMap((a, i) => HAZARDS.slice(i + 1).map((b) => [a, b] as const));
  // Burning ground cannot be on the computer alone as the player's turn begins, with which salvos and trains come.
  const several = each([
    ...pairs.flatMap(([a, b]) => HITS.flatMap((one) => HITS.map((two) => ({ [a]: one, [b]: two })))),
    ...HITS.map((sides) => ({ fire: sides, salvo: sides, train: sides })),
    ...HITS.map((sides) => ({ fire: HITS[2], ground: ['player'] as const, salvo: sides, train: HITS[2] })),
  ].filter((hits: Hits) => hits.ground?.length !== 1 || hits.ground[0] !== 'computer' || (!hits.salvo && !hits.train)));

  it('are so many combinations', () => {
    expect([single.length, several.length]).toEqual([36, 162]);
  });

  it.each(single)('%s, a vehicle that %s: nothing is ahead of its cue', (_say, kind, hits) => {
    play(hits, kind);
  });

  it.each(several)('%s, vehicles of the kind %s: nothing is ahead of its cue', (_say, kind, hits) => {
    play(hits, kind);
  });

  it('a salvo and a train on the same vehicle: the bar drops as the shells land, and again as the train is there', () => {
    const { scene, before, events } = strike({ salvo: ['player'], train: ['player'] }, 'plain');
    const [landed, passed] = events.flatMap((e) => (e.type === 'damage' ? [e.hpAfter] : []));
    expect(passed).toBeLessThan(landed);
    const bars: number[] = [];
    for (let n = 0; n < 200; n++, frames(1)) {
      const { hp } = (seen.hud as HudView).player;
      if (bars.at(-1) !== hp) bars.push(hp);
      expect(hp, `frame ${n}`).toBe({ landed: before.player.hp, passed: landed, none: passed }[scene.map!.awaits ?? 'none']);
    }
    expect(bars).toEqual([before.player.hp, landed, passed]);
  });

  it('a fire that splits one Kamikaze Tank and a train that splits the other: each bike comes out on its own, on the HUD and in the picture', () => {
    const { drawn } = strike({ fire: ['player'], train: ['computer'] }, 'splits');
    const out: Record<Side, number> = { player: 0, computer: 0 };
    for (let n = 1; n < 200; n++, frames(1)) {
      for (const side of SIDES) {
        expect((seen.hud as HudView)[side].id, `frame ${n}, ${side}`).toBe(drawn.models[side]);
        if (drawn.models[side] === 'runnerBike') out[side] ||= n;
      }
    }
    expect(out.player).toBeGreaterThan(30);
    expect(out.computer).toBeGreaterThan(out.player + 20);
  });

  it('a salvo that digs up burning grass before a train: the flames and their crackle go as it lands', () => {
    const { scene } = strike({ ground: ['player'], salvo: ['player'], train: ['computer'] }, 'plain', []);
    const flames = () => scene.hazards!.root.children.filter((o) => o instanceof THREE.InstancedMesh).slice(-2)[0].count;
    let between = 0;
    for (let n = 0; scene.map!.awaits !== null; n++, frames(1)) {
      if (n > 200) throw new Error('the train does not come');
      const isBurning = scene.map!.awaits === 'landed';
      if (!isBurning) between++;
      expect([flames() > 0, seen.fires.at(-1)], `frame ${n}`).toEqual([isBurning, isBurning]);
    }
    expect(between).toBeGreaterThan(20);
  });
});

describe('a train in a match', () => {
  const track = () => line({ lanes: [SPAWN_Z - 1, SPAWN_Z + 1] });

  it('sounds its horn once, then crosses, and only then is the hit told', () => {
    range([], undefined, [], [track()]);
    const { sim, renderer } = begin();
    until(sim, () => sim.state.trains.length > 0);
    frames(2);
    expect([count('trainAnnounced'), count('trainRun')]).toEqual([1, 0]);
    until(sim, () => sim.state.turnNumber === 4);
    let before: HudView | null = null;
    until(sim, () => {
      if (!renderer.inScene()) before = structuredClone(seen.hud) as HudView;
      return renderer.inScene();
    });
    expect(sim.state.turnNumber).toBe(5);
    expect(sim.state.player.pushed).toBe(true);
    seen.banners = [];
    frames(3);
    expect([count('trainRun'), count('trainPassed'), seen.banners]).toEqual([0, 0, []]);
    expect((seen.hud as HudView).player.hp).toBe(before!.player.hp);
    until(sim, () => !renderer.inScene());
    frames(2);
    expect([count('trainRun'), count('trainPassed'), seen.banners]).toEqual([1, 1, ['banner.train']]);
    const hud = seen.hud as HudView;
    expect([hud.player.hp, hud.player.pushed, hud.canDrive]).toEqual([sim.state.player.hp, true, false]);
  });
});

it('the aim line follows what changes on its way while the player aims, and is not worked out anew for anything else', () => {
  range([], undefined, [TREE + MAP_W]);
  const { sim } = begin('trebuchet');
  const { state } = sim;
  Object.assign(state.player, { x: 12.5, z: 10.5 });
  sim.endMove();
  sim.setAim(Math.PI / 2, 0.02);
  frames(2);
  const preview = vi.spyOn(sim, 'preview');
  frames(5);
  expect(preview).not.toHaveBeenCalled();
  const told = (...events: SimEvent[]) => {
    const { step } = sim;
    vi.spyOn(sim, 'step').mockImplementationOnce((dt, input) => [...step.call(sim, dt, input), ...events]);
    preview.mockClear();
    frames(3);
    return preview.mock.calls.length;
  };
  const stopped = sim.preview().landing!.x;
  state.terrain.height[TREE] = 3; // felled
  state.terrain.kind[TREE] = Block.Wood;
  expect(told({ type: 'terrainChanged', cells: [TREE], height: [3], kind: [Block.Wood], crater: [0] })).toBe(1);
  expect(sim.preview().landing!.x).toBeGreaterThan(stopped + 1);
  expect(told({ type: 'swordLanded', cell: TREE })).toBe(1);
  expect(told({ type: 'swordBroken', cell: TREE, cause: 'blast' })).toBe(1);
  expect(told({ type: 'fuelBroken', cell: TREE + MAP_W })).toBe(0);
  expect(told({ type: 'groundLit', cells: [5], until: 9 }, { type: 'sceneryBroken', cell: 5, kind: 'bush', cause: 'fire' })).toBe(0);
  expect(told({ type: 'sceneryBroken', side: 'player', cell: 5, kind: 'sheep', cause: 'blast' })).toBe(0);
  expect(told({ type: 'sceneryBroken', cell: 5, kind: 'deer', cause: 'blast' })).toBe(1); // it stops a shot
});

it('the fire loop is on while ground burns', () => {
  range([]);
  const { sim } = begin();
  expect(seen.fires.at(-1)).toBe(false);
  sim.state.burning = [{ cell: cellOf(30, 30), until: 9 }];
  frames(2);
  expect(seen.fires.at(-1)).toBe(true);
  sim.state.burning = [];
  frames(2);
  expect(seen.fires.at(-1)).toBe(false);
});

// ---------- drawn from the state ----------

const fx = () => ({ haze: vi.fn(), glow: { sprite: vi.fn(), bloom: vi.fn(), ember: vi.fn() } });

describe('what is drawn from the state, in low quality', () => {
  const track = line();
  const loaded = () => {
    const { state } = match('abrams', 'abrams').sim;
    Object.assign(state, {
      fuel: [cellOf(10, 10), cellOf(20, 20)],
      salvos: [
        { barrage: 'guns', cells: [cellOf(5, 5)], lands: 3, hidden: false },
        { barrage: 'more', cells: [cellOf(6, 6)], lands: 3, hidden: true },
      ],
      trains: [{ track: 'line', direction: 1, arrives: 5, hidden: false }],
      burning: [{ cell: cellOf(8, 8), until: 4 }, { cell: cellOf(9, 8), until: 4 }],
    } satisfies Partial<MatchState>);
    const hazards = new Hazards(new Res(), fx() as unknown as HazardFx, 'low');
    hazards.load(state, [track]);
    hazards.animate(0.1, 0.1);
    return { state, hazards };
  };
  const meshes = (hazards: Hazards) => hazards.root.children.filter((o) => o instanceof THREE.InstancedMesh);
  const counts = (hazards: Hazards) => {
    const [rails, sleepers, body, band, spout, posts, lampsA, lampsB, outer, inner] = meshes(hazards).map((m) => m.count);
    return { rails, sleepers, tanks: [body, band, spout], posts, lamps: lampsA + lampsB, flames: [outer, inner] };
  };
  const visibleMarks = (hazards: Hazards) => hazards.root.children.filter((o) => o.type === 'Group' && o.visible).length;

  it('has rails, tanks, the marks of an announced salvo, the lights of an announced train and every fire', () => {
    const { hazards } = loaded();
    const drawn = counts(hazards);
    expect([drawn.rails, drawn.sleepers]).toEqual([2 * MAP_W, 2 * MAP_W]);
    expect(drawn.tanks).toEqual([2, 2, 2]);
    expect(drawn.posts).toBeGreaterThan(8);
    expect(drawn.lamps).toBe(drawn.posts);
    expect(drawn.flames).toEqual([2 * FLAMES.low / 2, 2 * FLAMES.low / 2]);
    expect(visibleMarks(hazards)).toBe(1);
  });

  it('has a tank and a mark under a tree or a building on the ground there', () => {
    const { state, hazards } = loaded();
    const cells = [cellOf(12, 8), cellOf(13, 8), cellOf(14, 8)];
    for (const [i, kind] of [Block.Leaf, Block.Brick, Block.Grass].entries()) {
      state.terrain.height[cells[i]] = i < 2 ? 9 : 3;
      state.terrain.kind[cells[i]] = kind;
    }
    state.fuel = [...cells];
    state.salvos = [{ barrage: 'guns', cells: [...cells], lands: 3, hidden: false }];
    hazards.sync(state);
    const [, , body] = meshes(hazards);
    expect([0, 1, 2].map((i) => body.instanceMatrix.array[i * 16 + 13])).toEqual(Array(3).fill(expect.closeTo(3.19, 5)));
    const rings = hazards.root.children.filter((o) => o.type === 'Group' && o.visible);
    expect(rings.map(({ position }) => position.y)).toEqual(Array(3).fill(expect.closeTo(3.12, 5)));
  });

  it('drops the marks and the lights once the salvo and the train are gone, and the fires once they are out', () => {
    const { state, hazards } = loaded();
    Object.assign(state, { salvos: [], trains: [], burning: [], fuel: [] });
    hazards.sync(state);
    hazards.animate(0.2, 0.1);
    expect(counts(hazards)).toMatchObject({ tanks: [0, 0, 0], posts: 0, lamps: 0, flames: [0, 0] });
    expect(visibleMarks(hazards)).toBe(0);
  });
});

// ---------- the scene ----------

describe('a map scene', () => {
  const salvo: SimEvent = { type: 'salvoLanded', barrage: 'guns', cells: [cellOf(30, 20)] };
  const track = line({ lanes: [SPAWN_Z - 1, SPAWN_Z + 1] });
  const passed: SimEvent = { type: 'trainPassed', track: 'line', direction: 1 };

  function staged() {
    const { state } = match('abrams', 'abrams').sim;
    const scene = new MapScene(new Res(), fx() as never);
    const cues: SceneCue[] = [];
    const stages: string[] = [];
    scene.onCue = (cue) => cues.push(cue);
    scene.onBegin = (stage) => stages.push(stage);
    const v = state.player;
    const from = { x: v.x, y: v.y, z: v.z };
    v.x += 5;
    const pushed: SimEvent = { type: 'pushed', side: 'player', from, to: { x: v.x, y: v.y, z: v.z } };
    const events: SimEvent[] = [{ type: 'phase', turn: 'player', phase: 'move' }, salvo, passed, pushed];
    return { state, scene, cues, stages, from, events };
  }

  /** The scene with the list of what waits for it, as the renderer has them; `shown` is what no longer waits. */
  function played(events: SimEvent[], state: MatchState, scene: MapScene, before = state) {
    const waiting = new Waiting();
    const shown: SimEvent[] = [];
    waiting.saw(before);
    const drain = () => {
      for (let due = waiting.next(); due; due = waiting.next()) {
        shown.push(due.event);
        waiting.show(due.event, state.terrain);
      }
    };
    const comes = scene.begin(events, state, [track]);
    events.forEach((e, i) => waiting.take(e, comes[i], false));
    drain();
    const { onCue } = scene;
    scene.onCue = (cue) => {
      onCue(cue);
      waiting.open(cue);
      drain();
    };
    const drawn = () => {
      const v = waiting.pictured(state, state.terrain).player;
      return waiting.holds('player') ? v : scene.slide(v);
    };
    return { waiting, shown, comes, drain, drawn };
  }

  it('lets the shells land before the train comes, and slides the pushed vehicle with it', () => {
    const { state, scene, cues, stages, from, events } = staged();
    const before = { ...state, player: { ...state.player, ...from } };
    const { shown, comes, drawn } = played(events, state, scene, before);
    expect(comes).toEqual([null, 'landed', 'passed', 'passed']);
    expect([scene.awaits, shown]).toEqual(['landed', events.slice(0, 1)]);
    const places: number[] = [];
    for (let i = 0; i < 400 && scene.playing; i++) {
      scene.update(1 / 60);
      places.push(drawn().x);
      if (scene.awaits === 'passed') expect(shown).toEqual(events.slice(0, 2));
    }
    expect([cues, stages]).toEqual([['landed', 'passed'], ['salvo', 'train']]);
    expect(shown).toEqual(events);
    expect(places[Math.round(LEAD * 60)]).toBeCloseTo(from.x, 6);
    expect(places.every((x, i) => i === 0 || x >= places[i - 1])).toBe(true);
    expect(new Set(places).size).toBeGreaterThan(3); // not in one go
    expect(places.at(-1)).toBeCloseTo(state.player.x, 6);
    // Well under what a match waits for a scene.
    expect(places.length / 60).toBeLessThan(LEAD + PASS_SECONDS + 1.3);
    expect(drawn()).toBe(state.player);
  });

  it('that is cut off gives no more cues, and what waited for them is shown at once', () => {
    const { state, scene, cues, events } = staged();
    const { waiting, shown, drain, drawn } = played(events, state, scene);
    scene.update(0.1);
    expect([waiting.any, shown.length]).toEqual([true, 1]);
    scene.cancel();
    waiting.cut();
    drain();
    expect(shown).toEqual(events);
    expect([scene.playing, scene.awaits, waiting.any, cues]).toEqual([false, null, false, []]);
    expect(drawn()).toBe(state.player);
  });

  it('shows of a vehicle what has been told, and the rest of it as it was', () => {
    const { state, scene } = staged();
    const v = state.player;
    Object.assign(v, { hp: 3000, y: 3, burnStacks: 0, brokenDown: false, paralysis: 'paralysed', wheelsHit: v.wheelsHit.map(() => false) });
    const before = structuredClone(state);
    const hurt = (cause: 'burn' | 'salvo' | 'train', hpAfter: number): SimEvent => (
      { type: 'damage', side: 'player', amount: 1, cause, part: null, crit: false, halved: false, hpAfter }
    );
    const cell = cellOf(Math.floor(v.x), Math.floor(v.z));
    const events: SimEvent[] = [
      hurt('burn', 2800), salvo, { type: 'terrainChanged', cells: [cell], height: [2], kind: [Block.Dirt], crater: [1] }, hurt('salvo', 1800),
      { type: 'wheelHit', side: 'player', wheel: 0 }, passed, hurt('train', 800), { type: 'burn', side: 'player', stacks: 1 },
      { type: 'breakdown', side: 'player' }, { type: 'turnSkipped', side: 'player' },
    ];
    state.terrain.height[cell] = 2;
    Object.assign(v, { hp: 800, y: 2, burnStacks: 1, brokenDown: true, paralysis: 'immune', wheelsHit: v.wheelsHit.map((_, i) => i === 0) });
    const { drawn } = played(events, state, scene, before);
    const parts = () => {
      const { hp, y, burnStacks, brokenDown, paralysis, wheelsHit } = drawn();
      return [hp, y, burnStacks, brokenDown, paralysis, wheelsHit[0]];
    };
    expect(parts()).toEqual([2800, 3, 0, false, 'paralysed', false]);
    while (scene.awaits === 'landed') scene.update(1 / 60);
    expect(parts()).toEqual([1800, 2, 0, false, 'paralysed', true]);
    while (scene.awaits === 'passed') scene.update(1 / 60);
    expect(parts()).toEqual([800, 2, 1, true, 'immune', true]);
  });

  it('takes nothing where there is neither salvo nor train', () => {
    const { state, scene, events } = staged();
    expect(scene.begin(events.slice(0, 1), state, [track])).toEqual([null]);
    expect(scene.playing).toBe(false);
  });
});

// ---------- the maps and the test range ----------

it('every map lays its tracks at the same places whatever it draws by chance', () => {
  for (const map of MAP_IDS) {
    const tracks = JSON.stringify(tracksOf(map));
    for (let seed = 1; seed <= 20; seed++) expect(JSON.stringify(generatorOf(map)(mulberry32(seed)).tracks), map).toBe(tracks);
  }
});

it('the picture has the tracks of a map whose generator is in terrain.ts too', () => {
  const { land } = Builder.prototype;
  const laid = line();
  vi.spyOn(Builder.prototype, 'land').mockImplementation(function (this: Builder, ...args) {
    if (this.tracks.length === 0) this.tracks.push(laid);
    return land.apply(this, args);
  });
  expect(MAPS.city.make).toBeUndefined();
  expect(generateMap('city', mulberry32(1)).tracks).toEqual([laid]);
  expect(tracksOf('city')).toEqual([laid]);
});

it('the test range is asked for by the URL, and has a battery, tracks and fuel tanks', () => {
  expect(readParams('?testrange=hidden').testrange).toBe('hidden');
  expect(readParams('?testrange=1').testrange).toBeUndefined();
  vi.stubEnv('DEV', false); // as in a build
  try {
    expect(readParams('?testrange=hidden&seed=4')).toMatchObject({ testrange: undefined, seed: 4 });
  } finally {
    vi.unstubAllEnvs();
  }
  const real = MAPS[TEST_RANGE].make!;
  try {
    installTestRange('marked');
    const b = MAPS[TEST_RANGE].make!(mulberry32(1));
    expect([b.barrages.length, b.tracks.length, b.fuel?.length]).toEqual([1, 2, 4]);
    expect(tracksOf(TEST_RANGE)).toHaveLength(2);
  } finally {
    MAPS[TEST_RANGE].make = real as never;
  }
});

it.each([['a build', false], ['development', true]])('the page of %s plays the test range that is asked for: %s', (_name, isDev) => {
  const row = MAPS[TEST_RANGE];
  const real = row.make;
  const generated = vi.fn(real!);
  row.make = generated as never;
  vi.stubEnv('DEV', isDev);
  try {
    const page = Object.assign(new EventTarget(), { location: { search: '?testrange=marked&vehicle=abrams&enemy=abrams&seed=1&q=low' } });
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, {} as HTMLElement);
    const { state } = seen.sim as Sim;
    // A build does not give the match away: on hell it knows what the player is not told.
    expect((page as unknown as { __raf?: { sim: Sim } }).__raf?.sim).toBe(isDev ? seen.sim : undefined);
    expect('__raf' in page).toBe(isDev);
    const usual = createSim({ playerVehicle: 'abrams', computerVehicle: 'abrams', playerShell: 'shell', seed: 1 }).state; // draws its map
    expect(row.make === generated).toBe(!isDev);
    if (isDev) expect([state.map, state.fuel.length, tracksOf(state.map).length]).toEqual([TEST_RANGE, 4, 2]);
    else expect([state.map, state.fuel, [...state.terrain.height]]).toEqual([usual.map, usual.fuel, [...usual.terrain.height]]);
    // On that map itself too: the generator that the game has for it.
    const { barrages, tracks } = generateMap(TEST_RANGE, mulberry32(1));
    expect([barrages?.length ?? 0, tracks?.length ?? 0]).toEqual(isDev ? [1, 2] : [0, 0]);
    expect(generated.mock.calls.length > 0).toBe(!isDev);
  } finally {
    vi.unstubAllEnvs();
    row.make = real;
  }
});
