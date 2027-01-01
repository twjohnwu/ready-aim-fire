// Three.js scene of one match. The game calls frame() every tick; rendering happens there.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W } from '../contract';
import type {
  CreateRenderer, MatchState, Renderer, Side, SimEvent, Terrain, Vec3, VehicleId, VehicleState,
} from '../contract';
import { VEHICLES } from '../sim/data';
import { deckTop, isHeldUp, isOverDeck } from '../sim/deck';
import { cracksOf } from '../sim/span';
import { cellAt, inMap, middleOf, OPEN_GROUND } from '../sim/terrain';
import type { Track } from '../sim/train';
import { motionReduced } from '../ui/motion';
import { Aftermath } from './aftermath';
import { AimLine } from './aimline';
import { seenPreview } from './beyond';
import { BoxTerrain } from './boxes';
import { Breakdown } from './breakdown';
import { CameraRig, hitVictim } from './camera';
import { Falling } from './collapse';
import { Cutscenes } from './cutscenes';
import { DrawbridgeView } from './drawbridge';
import { BargesView } from './barges';
import { FerryView } from './ferry';
import { HydrantView } from './hydrants';
import { Dressing } from './dressing';
import { type Blow, Effects } from './effects';
import { Exhaust } from './exhaust';
import { Firing, type FireCue } from './firing';
import { Fires } from './fires';
import { footOf, heldIn } from './foot';
import { GroundMarks } from './ground';
import { Hazards } from './hazards';
import { HelicopterView } from './helicopters';
import type { HungFx } from './hung';
import { DESTROY_AFTER } from './killscenes';
import { Lights } from './lights';
import { FountainView } from './fountain';
import { MapEvents } from './mapevents';
import { StormView } from './sandstorm';
import { ToppledView } from './toppled';
import { MapScene, type MapStage } from './mapscene';
import { GroundMarkers } from './markers';
import { Overhead } from './overhead';
import type { Frame, Part } from './part';
import { Plating } from './plating';
import { Projectiles } from './projectiles';
import { pickQuality } from './quality';
import { Res } from './res';
import { heldUntil, isResult, killAt, type ResultCue, type SceneCue } from './scene';
import { SceneryView } from './scenery';
import { Shock } from './shock';
import { Sinking } from './sinking';
import { Sky } from './sky';
import { SkyShow } from './kit/sky';
import { HIT_BEAT, KILL_BEAT, SPLIT_SECONDS, Split } from './split';
import { Surround } from './surround';
import { Swords } from './swords';
import { DEBRIS_OF, type TerrainView } from './terrain';
import { skyOf, THEMES } from './themes';
import { Timber } from './timber';
import { bigTreeOf, fountainOf, tracksOf } from './tracks';
import { VehicleView } from './vehicle';
import { VoxelTerrain } from './voxels';
import { Waiting } from './waiting';
import { WarView } from './war';
import { WeatherView } from './weather';

export { type FireCue, type ResultCue, type SceneCue };

/**
 * Whether what is to be seen is staged: filmed in slow motion, looked at from close by, or waited for by the rules. With
 * 'none' everything is shown as it is told, and nothing asks the game to wait.
 */
export type Staging = 'full' | 'none';

/** What the scene offers on top of the contract's Renderer. */
export interface SceneRenderer extends Renderer {
  /**
   * `laid`: the terrain as the match began, which the surroundings go by; left out, that of the state. `staging` holds
   * until the next match; left out, it is 'full', whatever the match before had.
   */
  loadMatch(state: MatchState, laid?: Terrain, staging?: Staging): void;
  /** `real`: the seconds since the last frame, where `dt` is held to a limit; the shake of the camera goes by them. */
  frame(state: MatchState, dt: number, real?: number): void;
  /** True while a slow-motion scene plays, a runner comes apart or a salvo or a train of the map is seen to come. */
  inScene(): boolean;
  /** True while a vehicle that has fired is still being loaded; the rules have to wait for the 'released' cue. */
  windingUp(): boolean;
  /** True while a large building comes down; the rules have to wait for it. */
  collapsing(): boolean;
  /** True until a drawbridge, its boat and who slides off it, or a ferry and who is aboard, or barges, are seen where the rules have them; the controls of a turn have to wait. */
  moving(): boolean;
  /** Puts them there at once. */
  settle(): void;
  /** Takes falling pieces and trees, and what is left of a runner, out of the picture at once. */
  clearFalling(): void;
  /** Frees what only some maps have, the ferry, the barges and what moves in the sky, once no match is left to show it in. */
  clearMap(): void;
  /** Ends a playing scene, a wind-up or a large collapse at once and blanks the picture until the next frame(). */
  endScene(): void;
  /** The cue the playing scene has yet to reach to show its result; null when there is none. */
  sceneAwaits(): ResultCue | null;
  /** Whether this event, one of those last handled, has yet to be seen: a cue is to come first (README.md, "What waits"). */
  waits(event: SimEvent): boolean;
  /** The match as the picture has it: without what the events that wait have done to the vehicles, the ground and the turn. */
  pictured(state: MatchState): MatchState;
  /** `listener` hears each cue of a scene and the release of a loaded shot, from within frame(). */
  onSceneCue(listener: (cue: SceneCue | FireCue) => void): void;
  /** `listener` hears a runner's sequence begin, before its 'split' cue, from within frame(). */
  onSplitBegin(listener: () => void): void;
  /** `listener` hears a salvo's shells begin to fall, and a train begin to run, from within frame(). */
  onMapStage(listener: (stage: MapStage) => void): void;
  /** `listener` hears the airliner of a map set out on a pass, from within frame(). */
  onFlyover(listener: () => void): void;
  /** How far the camera was shaken in the last frame, in blocks per axis; 0 while the player aims in the top view. */
  shake(): number;
  /** How far that has moved the picture on the screen in the last frame, in blocks to the right and down: against the camera. One object, filled anew. */
  sway(): Readonly<{ x: number; y: number }>;
  /** The strongest blow that came with that frame; null for none. */
  blow(): Blow | null;
  /** Ends the shake at once: a picture that was drawn shaken is drawn again from where the camera rests. */
  stopShake(): void;
}

/** How strong the light from the sky is. */
const SKY_LIGHT = 1.6;
/** A point farther than this from a struck vehicle was not where it was struck. */
const HIT_REACH = 4;

const other = (side: Side): Side => (side === 'player' ? 'computer' : 'player');

/** How long, and how far in blocks, a struck vehicle's model shakes. */
const HIT_SECONDS = 0.3;
/** And in which one that has lost its deck is seen to come down. */
const DROP_SECONDS = 0.6;
const HIT_SHAKE = 0.12;

/** Dust off a building that cracks: at most about so many puffs, and their colour. */
const CRACK_CLOUDS = 12;
/** What the top view looks at. */
const MIDDLE: Vec3 = { x: MAP_W / 2, y: OPEN_GROUND, z: MAP_D / 2 };
/** Splashes at most where a span of a bridge goes down. */
const SPLASHES = 8;
const CRACK_DUST = 0x9c9388;

/** Debris colours of each vehicle: its hull and turret boxes. */
const VEHICLE_DEBRIS = new Map((Object.keys(VEHICLES) as VehicleId[]).map((id) => [
  id, VEHICLES[id].parts.filter((p) => p.role === 'body' || p.role === 'turret').map((p) => p.color),
]));

type Impact = Extract<SimEvent, { type: 'impact' }>;
type Damage = Extract<SimEvent, { type: 'damage' }>;

/** A pellet of a Mangonel is small whatever it is of, and so is what a Molotov or a fuel tank scatters. */
function blowOf({ barrage, by, shell, radius }: Impact, state: MatchState): Blow {
  if (barrage !== undefined) return 'heavy';
  if ((by !== 'field' && state[by].id === 'mangonel') || (shell === 'molotov' && radius > 0)) return 'small';
  return shell === 'bomb1910' || shell === 'mjolnir' ? 'heavy' : 'shell';
}

function blowOfDamage({ cause, crit, by }: Damage, state: MatchState): Blow {
  if (by !== 'field' && state[by].id === 'mangonel') return 'small'; // a pellet, also one that is critical
  if (cause === 'kill') return 'huge';
  if (cause === 'burn') return 'small';
  return crit || cause === 'salvo' || cause === 'train' || cause === 'tram' ? 'heavy' : 'shell';
}

/** `more`: parts that come after the scene's own, with nothing else here to know of them. */
export const createRenderer = (canvas: Parameters<CreateRenderer>[0], more: readonly Part[] = []): SceneRenderer => {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const res = new Res();
  const scene = new THREE.Scene();
  const fog = new THREE.Fog(THEMES.downtown.mood[0], 500, 900);
  scene.fog = fog;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x666666, SKY_LIGHT);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(-0.5, 1, 0.35);

  const sky = new Sky(res);
  const terrain: TerrainView = pickQuality() === 'high' ? new VoxelTerrain(res) : new BoxTerrain(res);
  const surround = new Surround(res);
  const ground = new GroundMarks(res, terrain, surround);
  // Asked with every blow, also where the scene is drawn without a page, as in tests.
  const fx = new Effects(res, ground, () => typeof window !== 'undefined' && motionReduced());
  const shots = new Projectiles(res, fx, surround);
  const cuts = new Cutscenes(res, fx);
  const firing = new Firing(res, fx);
  const aim = new AimLine(res);
  const marks = new GroundMarkers(res);
  const fires = new Fires(fx.glow);
  const after = new Aftermath(fx, fires);
  const sinking = new Sinking();
  const falling = new Falling(res, fx, pickQuality());
  const dressing = new Dressing(res, pickQuality());
  const scenery = new SceneryView(res, fx, pickQuality());
  const war = new WarView(res, pickQuality());
  // The big tree falls as the others do, as the model that stood there.
  const timber = new Timber(fx, { tree: (cell, height) => dressing.takeTree(cell) ?? terrain.tree(cell, height) }, res.box, pickQuality());
  const broken = new Breakdown(res, fx, pickQuality());
  const shock = new Shock(res, fx, pickQuality());
  const split = new Split(res, fx, pickQuality());
  const swords = new Swords(res, fx, pickQuality());
  const plating = new Plating(res, pickQuality());
  const weather = new WeatherView(res, pickQuality());
  const storm = new StormView(res, { sky, fog, sun }, pickQuality(), motionReduced);
  const lights = new Lights(res, pickQuality());
  const skyShow = new SkyShow(res, pickQuality());
  const hazards = new Hazards(res, fx, pickQuality(), (cell) => overhead.topOver(cell));
  const mapEvents = new MapEvents(res);
  const fountain = new FountainView(res, fx, pickQuality());
  const mapped = new MapScene(res, fx);
  const bridge = new DrawbridgeView(res, fx, motionReduced);
  const ferry = new FerryView(res, motionReduced);
  const barges = new BargesView(res, motionReduced);
  const toppled = new ToppledView(res, pickQuality() === 'high');
  terrain.afloat = (x, z) => ferry.topAt(x, z) ?? barges.topAt(x, z);
  terrain.afloatKind = (x, z) => (barges.topAt(x, z) === null ? Block.Wood : Block.Metal);
  const hydrants = new HydrantView(res, fx, pickQuality(), motionReduced);
  const helicopters = new HelicopterView(res, fx, motionReduced, (cell) => timber.shown.height[cell]);
  mapped.dropsFrom = (place, barrage) => helicopters.dropsFrom(place, barrage);
  /** What lands there is a ship. */
  const shipFx: HungFx = { haze: fx.haze.bind(fx), jolt: (amount, _blow, at) => fx.jolt(amount, 'huge', at) };
  const overhead = new Overhead(res, pickQuality() === 'high', shipFx, motionReduced);
  const waiting = new Waiting();
  let tracks: readonly Track[] = [];
  const rig = new CameraRig(terrain, surround, shots.shown);
  const ringGeo = res.own(new THREE.RingGeometry(0.85, 1, 24));
  const vehicles: Record<Side, VehicleView> = {
    player: new VehicleView(res, 'player', ringGeo),
    computer: new VehicleView(res, 'computer', ringGeo),
  };
  const exhaust = new Exhaust(fx, vehicles, pickQuality());
  /** In the order in which they are loaded, updated and cleared: the glow has room for so many lights, and the first come get it. */
  const parts: readonly Part[] = [marks, fires, hazards, exhaust, ...more];
  scene.add(
    hemi, sun, sky.mesh, terrain.group, surround.group, vehicles.player.root, vehicles.computer.root, shots.root, fx.root, aim.root,
    cuts.root, firing.root, ground.mesh, weather.mesh, falling.root, timber.root, broken.root, shock.root,
    split.root, swords.root,
    plating.root, lights.root, mapped.shells, mapped.train, scenery.root, dressing.root,
    war.root, bridge.root, ferry.root, barges.root, toppled.root, overhead.root, skyShow.root, mapEvents.root, storm.mesh, fountain.root, hydrants.root, helicopters.root, helicopters.shadows,
  );
  // Last, though made earlier: what is drawn first goes by the order in which objects are made, not by their place here.
  for (const { root } of parts) if (root) scene.add(root);

  let loaded = false;
  let staging: Staging = 'full';
  /** The one place that says whether anything is staged: a scene, a close look, a machine that is loaded first, a wait of the rules. */
  const stages = (): boolean => staging === 'full';
  let time = 0;
  let aiming = false;
  /** How far the camera is shaken in this frame. */
  let shake = 0;
  const sway = { x: 0, y: 0 };
  /** The camera of the last frame, null once that is off the screen, and where it would have been without the shake. */
  let taken: THREE.Camera | null = null;
  const rest = new THREE.Vector3();
  const moved = new THREE.Vector3();
  const axis = new THREE.Vector3();
  /** What the shake of this camera does to the picture: as it goes right and up, the picture goes left and down. */
  function swing({ position, quaternion }: THREE.Camera): void {
    moved.subVectors(position, rest);
    sway.x = -moved.dot(axis.set(1, 0, 0).applyQuaternion(quaternion));
    sway.y = moved.dot(axis.set(0, 1, 0).applyQuaternion(quaternion)); // down the screen
  }
  function steady(): void {
    shake = sway.x = sway.y = 0;
  }
  /** Where each vehicle that has lost its deck fell from, measured from where it is now, and for how many seconds it has been falling. */
  const dropped: Record<Side, { by: Vec3; since: number } | null> = { player: null, computer: null };
  /** Seconds of shaking left on each vehicle. */
  const shaking: Record<Side, number> = { player: 0, computer: 0 };
  /** Vehicles that already got a blast in the events being handled. */
  const struck: Record<Side, boolean> = { player: false, computer: false };
  const from = new THREE.Vector3();
  const at = new THREE.Vector3();
  const eye = new THREE.Vector3();
  const look = new THREE.Vector3();
  /** Where the last blast or beam of the events being handled ended, and where to burn. */
  const strike = new THREE.Vector3();
  let haveStrike = false;
  /** The last beam: the cell it ended in and the way it went. */
  const ray = { cell: -1, x: 0, z: 0 };
  const point = new THREE.Vector3();
  const burnAt = new THREE.Vector3();
  /** The cues that the scenes have come to in this frame, in their order. */
  const given: { cue: SceneCue; sides?: readonly Side[] }[] = [];
  cuts.onCue = split.onCue = mapped.onCue = (cue: SceneCue, sides?: readonly Side[]) => void given.push({ cue, sides });
  let hear: (cue: SceneCue | FireCue) => void = () => {};
  /** How long the hit of the events being handled is seen before a runner comes apart. */
  let beat = HIT_BEAT;
  /** The end of the match has been shown. */
  let ended = false;
  /** The effect of the instant kill that is or was filmed for this shot. */
  let kill: SimEvent | null = null;
  /** The events being handled hold an instant kill: that is what gets the scene. */
  let killAhead = false;
  /** One shot, one scene: the other pellets of a volley that are stopped get the plain effect. */
  let filmed = false;
  /** The shot being loaded is a beam: the state already has its result, which is not to be seen yet. */
  let beamLoaded = false;

  /** Canvas height in CSS pixels, for sizes that are set in screen pixels. */
  let viewHeight = 400;

  function resize(): void {
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    if (!width || !height) return;
    viewHeight = height;
    gl.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    gl.setSize(width, height, false);
    rig.resize(width / height);
  }
  resize();

  // Three.js stops drawing while the context is lost, and on its return sets itself up again and
  // uploads geometries, textures and programs from what is kept here: only the size is set anew.
  // Meanwhile the scene stands still and is told nothing: a match that goes on is to be loaded again.
  let lost = false;
  const onContextLost = (event: Event) => {
    event.preventDefault(); // without it the browser does not restore the context
    lost = true;
  };
  const onContextRestored = () => {
    lost = false;
    resize();
    exhaust.clear();
    if (!firing.windingUp) firing.cancel(); // the game waits for a shot that is being loaded
  };
  // Optional: the tests stand a bare object in for the canvas.
  canvas.addEventListener?.('webglcontextlost', onContextLost);
  canvas.addEventListener?.('webglcontextrestored', onContextRestored);

  /** Middle of a vehicle, at turret height. */
  function centre(v: VehicleState, lift = 0): { x: number; y: number; z: number } {
    return { x: v.x, y: v.y + VEHICLES[v.id].pivot[1] + lift, z: v.z };
  }

  /** The floor for what is drawn about something at this height: the deck that that is on, or the ground. */
  const floorOf = ({ terrain: t }: Pick<MatchState, 'terrain'>, level: number) => (x: number, z: number): number => (
    inMap(x, z) && isOverDeck(t, cellAt(x, z), level) ? deckTop(t, cellAt(x, z)) : terrain.shownTop(t, x, z)
  );

  /** Something large comes down, and the rules are to wait for it. */
  const isCollapsing = (): boolean => stages() && (falling.collapsing || overhead.moving);

  /** Films the scene that has just begun. */
  function film(state: MatchState): void {
    filmed = true;
    if (cuts.views) rig.stage(cuts.views, state);
  }

  /** Shows the thrown-back beam as a slow-motion scene; false if it has to be the plain effect. */
  function filmReflection(e: Extract<SimEvent, { type: 'beam' }>, state: MatchState): boolean {
    const side = other(e.side);
    const floor = floorOf(state, state[side].y);
    // A match that ends here shows the final explosion instead.
    if (!stages() || e.result !== 'reflected' || state.phase === 'over') return false;
    if (!cuts.reflect(e, state[side], state[e.side], floor)) return false;
    film(state);
    return true;
  }

  /** Shows a shot being shot down as a slow-motion scene; false if it has to be the plain effect. */
  function filmInterception(side: Side, state: MatchState): boolean {
    if (!stages() || filmed || killAhead) return false;
    const v = state[side];
    const floor = floorOf(state, v.y);
    const shot = shots.stopped(state.projectiles, other(side), v.x, v.z);
    if (!shot || state.phase === 'over' || !cuts.intercept(shot, v, state[other(side)], floor)) return false;
    film(state);
    return true;
  }

  /** Shows a dodge as a slow-motion scene, unless this shot has or gets another. */
  function filmDodge(side: Side, state: MatchState): void {
    if (!stages() || filmed || killAhead || state.phase === 'over') return;
    const v = state[side];
    const floor = floorOf(state, v.y);
    const shot = shots.stopped(state.projectiles, other(side), v.x, v.z, true);
    if (!shot) return;
    firing.cancel(side);
    vehicles[side].update(v, 0, time); // the after-images stand where the rules have it now
    cuts.dodge(shot, v, state[other(side)], floor, (material) => vehicles[side].shadow(material));
    film(state);
  }

  /** Shows the first instant kill of a shot as a slow-motion scene; false if it has to be the plain effect. */
  function filmKill(events: SimEvent[], state: MatchState): boolean {
    if (!stages()) return false;
    const effect = events.find((e) => e.type === 'procEffect');
    const hurt = events.find((e) => e.type === 'damage' && e.cause === 'kill');
    if (kill || effect?.type !== 'procEffect' || hurt?.type !== 'damage') return false;
    const v = state[hurt.side];
    const shot = shots.struckAt(effect.pos, effect.shell);
    // The state already has the bike of a runner that was struck; the runner is still what is drawn.
    const id = vehicles[v.side].id ?? v.id;
    const victim = { ...v, id, hp: hurt.hpAfter + hurt.amount, maxHp: VEHICLES[id].maxHp };
    const floor = floorOf(state, v.y);
    if (!shot || !cuts.kill(shot, victim, state[other(v.side)], floor)) return false;
    firing.cancel(v.side);
    kill = effect;
    film(state);
    return true;
  }

  /** The match with its vehicles as they are drawn. */
  function drawnFrom(state: MatchState): MatchState {
    const { player, computer, ...rest } = waiting.pictured(state, timber.shown);
    const at = (v: VehicleState) => ferry.ride(bridge.slide(waiting.holds(v.side) ? v : mapped.slide(v)));
    return { ...rest, player: at(player), computer: at(computer) };
  }

  /** Where a fuel tank lies: on a deck, or on the ground, as those of a deck do that has come down. */
  const lyingAt = ({ terrain: t }: MatchState, cell: number): Vec3 => ({ ...middleOf(cell), y: isHeldUp(t, cell) ? deckTop(t, cell) : footOf(t, cell) });

  /** The hit has been seen: what was filmed gives way to the runner, unless the picture is on it already. */
  function filmSplit(side: Side, state: MatchState): void {
    cuts.cancel();
    const shot = split.shot(side);
    if (shot && !rig.dwell(side, SPLIT_SECONDS)) rig.stageGun(shot, state);
  }

  /** Shows what no longer waits. */
  function showDue(state: MatchState): void {
    for (let due = waiting.next(); due; due = waiting.next()) {
      const { event, begins } = due;
      ferry.meet(event);
      const { player, computer } = drawnFrom(state);
      const now = { ...state, player, computer };
      if (begins && event.type === 'transform') {
        firing.cancel(event.side);
        split.start(now[event.side], floorOf(state, now[event.side].y), beat);
      } else {
        handleOne(event, now);
        waiting.show(event, timber.shown);
      }
    }
  }

  /** Shows what has waited for the cues that have been given since, and tells the game of each. */
  function follow(state: MatchState): void {
    for (const { cue, sides } of given.splice(0)) {
      if (isResult(cue)) waiting.open(cue, sides);
      struck.player = struck.computer = haveStrike = false;
      showDue(state);
      hear(cue);
    }
  }

  /** Off the top of what has got cracks. */
  function dust(cells: readonly number[], top?: number): void {
    const stride = Math.ceil(cells.length / CRACK_CLOUDS);
    for (let k = 0; k < cells.length; k += stride) {
      const i = cells[k];
      fx.haze((i % MAP_W) + 0.5, (top ?? timber.shown.height[i]) + 0.2, Math.floor(i / MAP_W) + 0.5, 0.7, CRACK_DUST, 1, 0.6, 0.7);
    }
  }

  /** The middle one of these cells, on top of what the picture has there. */
  function midst(cells: readonly number[]): Vec3 {
    const cell = cells[cells.length >> 1];
    return { ...middleOf(cell), y: timber.shown.height[cell] };
  }

  /** Of the slab that was struck, as the rules or else the picture have it here, or of the terrain. */
  function debrisAt({ terrain: t }: MatchState, pos: Vec3, kind = overhead.kindAt(pos)): readonly number[] {
    return kind === null ? terrain.debrisAt(t, pos.x, pos.y, pos.z) : DEBRIS_OF[kind];
  }

  function handleOne(e: SimEvent, state: MatchState): void {
    // What comes of a shot is told only once it has left.
    if (firing.windingUp && e.type !== 'phase') firing.cancel();
    switch (e.type) {
      case 'fired':
        beamLoaded = e.shell === 'beam';
        if (stages()) firing.cancel(); // sides that take turns: the gun of the turn before is at rest by now
        firing.start(state[e.side], vehicles[e.side], floorOf(state, state[e.side].y), stages());
        if (e.side === 'player') marks.newShot();
        rig.newShot();
        if (stages() && firing.shot) rig.stageGun(firing.shot, state);
        filmed = false;
        kill = null;
        break;
      case 'impact': {
        // A bomb off the map lies on the ground there, which the rules do not have.
        const pos = e.shell === 'bomb1910' ? shots.shownAt(e.pos) : e.pos;
        const blow = blowOf(e, state);
        strike.set(pos.x, pos.y, pos.z);
        haveStrike = true;
        ray.cell = -1;
        // Molotov fireballs (the only molotov impacts with a radius) scatter after the landing.
        if (e.by === 'player' && !(e.shell === 'molotov' && e.radius > 0)) marks.landed(pos);
        if (e.struck) {
          struck[e.struck] = true;
          // A blade has no blast; the sparks and the damage's own debris show that it struck.
          if (e.shell !== 'sword') fx.explode(e.pos, e.radius, VEHICLE_DEBRIS.get(e.vehicle ?? state[e.struck].id), blow);
        } else if (e.shell === 'sword') {
          fx.spray(pos, 8, 2.5, 0.14, [...debrisAt(state, pos, e.slab)], 0.4, 9);
        } else {
          fx.explode(pos, e.radius, debrisAt(state, pos, e.slab), blow);
        }
        if (e.shell === 'molotov') fx.spray(e.pos, 30, 5, 0.3, [0xff8a1e, 0xffc23c], 0.9, 9);
        if (e.on === 'vehicle') fx.spray(e.pos, 20, 8, 0.14, [0xffffff, 0xffe08a], 0.4, 10);
        break;
      }
      case 'damage': {
        const v = state[e.side];
        if (e.hpAfter <= 0) firing.cancel(e.side);
        if (e.cause === 'drowned') {
          sinking.begin(e.side);
          after.clearSide(e.side);
          fx.land({ x: v.x, y: v.y + 0.3, z: v.z }, 'boulder', true, []);
          fx.number(centre(v, 1.2), e.amount, false);
          break;
        }
        const pos = centre(v, 0.4);
        fx.spray(pos, e.crit ? 60 : 34, e.crit ? 8 : 6, 0.3, [0xffc23c, 0xff5a1e, 0x4a4440, 0xd8d0c4], 0.8, 9);
        fx.jolt(e.crit ? 0.105 : 0.07, blowOfDamage(e, state), pos);
        if (e.cause !== 'burn') {
          // A splash, beam or reflected hit has no blast of its own on the vehicle.
          if (!struck[e.side]) fx.explode(pos, 1, VEHICLE_DEBRIS.get(v.id));
          struck[e.side] = true;
          shaking[e.side] = HIT_SECONDS;
          point.set(pos.x, pos.y, pos.z);
          if (haveStrike && point.distanceTo(strike) <= HIT_REACH) point.copy(strike);
          vehicles[e.side].soot(point, e.part, burnAt);
          after.hit(v, burnAt);
        }
        if (e.halved) plating.flash(e.side, v.id);
        fx.number(centre(v, 1.2), e.amount, e.crit);
        break;
      }
      case 'beam':
        strike.set(e.to.x, e.to.y, e.to.z);
        ray.cell = inMap(e.to.x, e.to.z) ? cellAt(e.to.x, e.to.z) : -1;
        ray.x = e.to.x - e.from.x;
        ray.z = e.to.z - e.from.z;
        haveStrike = true;
        if (!filmReflection(e, state)) fx.beam(e.from, e.to);
        if (e.result === 'terrain') fx.explode(e.to, 1, debrisAt(state, e.to, e.slab), 'shell');
        // The beam has no impact event; its end is where the shot landed.
        if (e.side === 'player' && e.result !== 'none') marks.landed(e.to);
        break;
      case 'shield': {
        if (cuts.bouncing) break; // the squad of the scene stands there
        const v = state[e.side];
        const foe = state[other(e.side)];
        const facing = Math.atan2(foe.x - v.x, foe.z - v.z);
        const reach = VEHICLES[v.id].radius + 0.7;
        fx.guard(
          e.side === 'player' ? 0 : 1, v.id,
          v.x + Math.sin(facing) * reach, v.y, v.z + Math.cos(facing) * reach, facing,
        );
        break;
      }
      case 'blocked': {
        if (filmInterception(e.side, state)) break;
        const v = state[e.side];
        const foe = state[other(e.side)];
        const gun = centre(v, 0.6);
        from.set(gun.x, gun.y, gun.z);
        if (!shots.nearest(from, 14, at)) {
          // The shot is already gone: aim a few blocks out towards the enemy.
          const facing = Math.atan2(foe.x - v.x, foe.z - v.z);
          at.set(gun.x + Math.sin(facing) * 4, gun.y + 2, gun.z + Math.cos(facing) * 4);
        }
        fx.intercept(from, at);
        break;
      }
      case 'procEffect':
        if (cuts.killing && e === kill) break; // drawn by the scene
        if (e.shell === 'lance') fx.lightPillar(e.pos);
        else if (e.shell === 'boulder') fx.meteor(e.pos);
        else if (e.shell === 'rooster') fx.flock(e.pos);
        else fx.explode(e.pos, 3, undefined, 'huge');
        break;
      case 'transform':
        firing.cancel(e.side);
        vehicles[e.side].build(e.to);
        after.clearSide(e.side);
        if (!split.playing) fx.explode(centre(state[e.side]), 2); // the sequence has its own
        break;
      case 'terrainChanged':
        timber.felled(
          toppled.seen(helicopters.seen(barges.seen(ferry.seen(bridge.seen(e, state))))), haveStrike ? strike : null, (cell) => (cell === ray.cell ? ray : shots.course(state.projectiles, cell)),
        );
        // As this event left it: the rules may be some craters ahead by now.
        terrain.update(timber.shown, e.cells);
        hazards.dug(timber.shown);
        mapEvents.dug(timber.shown);
        scenery.dug(timber.shown);
        after.crater(timber.shown, e.cells.filter((i) => timber.shown.crater[i] === 1));
        falling.dug(timber.shown, e.cells);
        falling.rose(timber.shown, e.cells);
        break;
      case 'collapse':
        if (helicopters.handle(e, state)) break;
        falling.collapse(timber.shown, e.cells);
        break;
      case 'buildingHit': {
        if (helicopters.handle(e, state)) break;
        terrain.crack(timber.shown, e.cells);
        dust(e.cells);
        fx.jolt(0.06, 'small', midst(e.cells)); // as all that is struck: the blast itself has shaken it
        break;
      }
      case 'buildingBitten':
        terrain.crack(timber.shown, e.left);
        falling.bite(timber.shown, e.cells);
        fx.jolt(0.06, 'small', midst(e.cells));
        break;
      case 'slabHit':
        overhead.handle(e);
        dust(e.cells, overhead.topOf(e.cells)); // the rules may be ahead
        fx.jolt(0.06, 'small', midst(e.cells));
        break;
      case 'slabFell':
        if (e.deckOf !== undefined) fx.jolt(0, 'huge', midst(e.cells));
        if (overhead.handle(e)) falling.drop(timber.shown, e);
        hazards.remark();
        break;
      case 'droppedOff':
        dropped[e.side] = motionReduced() ? null : { by: { x: e.from.x - e.to.x, y: e.from.y - e.to.y, z: e.from.z - e.to.z }, since: 0 };
        break;
      case 'dropStage': {
        const { bare, broken: pieces } = overhead.stage(e, timber.shown);
        if (bare.length > 0) terrain.leave(timber.shown, bare);
        falling.collapse(timber.shown, [...pieces]);
        hazards.remark();
        fx.jolt(0.15, 'huge', midst(e.cells));
        break;
      }
      case 'spanHit': {
        const span = state.spans?.find(({ cells }) => cells[0] === e.cells[0]);
        if (span) terrain.crack(timber.shown, cracksOf({ ...span, lost: span.points - e.left })); // the rules may be ahead
        dust(e.cells);
        fx.jolt(0.06, 'small', midst(e.cells));
        break;
      }
      case 'spanFell': {
        bridge.handle(e, timber.shown);
        falling.collapse(timber.shown, e.cells);
        const stride = Math.ceil(e.cells.length / SPLASHES);
        for (let k = 0; k < e.cells.length; k += stride) {
          const { x, z } = middleOf(e.cells[k]);
          fx.land({ x, y: timber.shown.height[e.cells[k]] + 0.2, z }, 'shell', true, []);
        }
        break;
      }
      case 'over': {
        // An instant kill ends the match in the middle of its own scene.
        if (!cuts.killing) cuts.cancel();
        split.cancel();
        broken.clear();
        ended = true;
        skyShow.celebrate();
        const wait = cuts.killing ? DESTROY_AFTER : 0;
        const v = state[other(e.winner)];
        firing.cancel(v.side);
        const isGone = sinking.has(v.side);
        sinking.takeWrecks(state); // shot on a span that then fell, the winner too
        if (sinking.has(e.winner)) firing.cancel(e.winner);
        if (isGone) break; // the water has it
        const c = centre(v);
        const debris = VEHICLE_DEBRIS.get(v.id);
        if (wait > 0) fx.later(wait, c.x, c.y, c.z, 5, debris, 'heavy');
        else fx.explode(c, 5, debris, 'heavy');
        fx.later(wait + 0.5, c.x, c.y + 0.5, c.z, 6, debris, 'heavy');
        for (let i = 0; i < 7; i++) {
          fx.later(
            wait + 0.15 + i * 0.14, c.x + Math.sin(i * 2.4) * 1.4, c.y + (i % 3) * 0.6, c.z + Math.cos(i * 2.4) * 1.4,
            2.5, debris,
          );
        }
        break;
      }
      case 'dodged':
        filmDodge(e.side, state);
        break;
      case 'phase':
      case 'wheelHit':
      case 'burn':
        // No one-off effect: the UI announces these, and wheels, flames and shots
        // are drawn from the state in frame().
        break;
      case 'breakdown':
        firing.cancel(e.side);
        broken.strike(state[e.side]);
        break;
      case 'shock':
        shock.strike(e.pos, e.radius, floorOf(state, e.pos.y));
        fx.jolt(0.06, state[state.turn].id === 'mangonel' ? 'small' : 'heavy', e.pos);
        break;
      case 'split': {
        // The heading of any sword in the air is near enough that of the one that split.
        const vel = state.projectiles.find((p) => p.shell === 'sword')?.vel;
        swords.split(e.pos, vel ? Math.atan2(vel.x, vel.z) : 0, state[state.turn].id === 'mangonel');
        break;
      }
      case 'swordBroken':
        swords.shatter(e.cell, state.terrain);
        break;
      case 'fuelTaken': {
        hazards.drop(e.cell);
        const at = lyingAt(state, e.cell);
        // Sparks that rise.
        fx.spray({ x: at.x, y: at.y + 0.4, z: at.z }, 24, 1.6, 0.16, [0xffffff, 0xffe45c, 0xffb02e], 0.9, -5);
        break;
      }
      case 'fuelBroken':
        hazards.drop(e.cell);
        fx.explode(lyingAt(state, e.cell), 1.2, [0xe0241c, 0xffd21c, 0x4a4440], 'heavy');
        break;
      case 'sceneryBroken':
        scenery.broke(e.cell, e.kind, e.cause);
        break;
      case 'fuelLost':
        hazards.drop(e.cell);
        break;
      case 'bridgeOpened':
      case 'bridgeClosed':
      case 'boatMoved':
      case 'slid':
        bridge.handle(e, timber.shown);
        break;
      case 'ferryMoved':
      case 'boarded':
        ferry.handle(e, state);
        break;
      case 'bargesCame':
      case 'bargesLeft':
        barges.handle(e);
        break;
      case 'stackHit':
        barges.handle(e);
        fx.jolt(0.06);
        break;
      case 'stackGone':
        barges.handle(e);
        for (const cell of barges.beside(e.cells)) {
          const { x, z } = middleOf(cell);
          fx.land({ x, y: timber.shown.height[cell] + 0.2, z }, 'shell', true, []);
        }
        break;
      case 'hydrantBurst':
      case 'jetEnded':
        hydrants.handle(e, timber.shown);
        break;
      case 'helicopterArrived':
      case 'helicopterMoved':
      case 'helicopterDown':
        helicopters.handle(e, state);
        break;
      case 'boatHit':
        fx.jolt(0.06, 'small', midst(e.cells));
        break;
      case 'boatSunk': {
        bridge.handle(e, timber.shown);
        for (let k = 0; k < e.cells.length; k += Math.ceil(e.cells.length / SPLASHES)) {
          const { x, z } = middleOf(e.cells[k]);
          fx.land({ x, y: timber.shown.height[e.cells[k]] + 0.2, z }, 'shell', true, []);
        }
        break;
      }
      case 'salvoLanded':
        hazards.landed(e.cells); // an impact for each shell follows
        if (e.fires) mapEvents.landed();
        break;
      case 'shotLost':
        if (e.fountain) fx.land(e.pos, 'shell', true, []);
        else hydrants.handle(e, timber.shown);
        break;
      case 'swordLanded': // the standing swords are drawn from the state in frame()
      case 'paralysed': // the arcs round the vehicle are drawn from the state in frame()
      case 'turnSkipped':
      case 'salvoAnnounced': // the marks, the lights and the fires are drawn from the state in frame()
      case 'trainAnnounced':
      case 'bridgeAnnounced':
      case 'bargesAnnounced':
      case 'bridgeSkipped': // its lights go out by the state
      case 'trainPassed': // the train and what it pushes are the map scene's
      case 'pushed':
      case 'ashore': // it stands on the bank from now on, by the state
      case 'groundLit':
      case 'groundOut':
      case 'spell': // what a map lets come is drawn from the state in frame()
        break;
    }
  }

  return {
    loadMatch(state, start, staged = 'full') {
      staging = staged;
      for (const part of parts) part.clear();
      const theme = THEMES[state.map];
      const [skyColor, sunColor, strength, bounce] = theme.mood;
      sky.set(skyColor, skyOf(theme));
      weather.set(theme.weather);
      fog.color.setHex(skyColor);
      sun.color.setHex(sunColor);
      sun.intensity = strength;
      const lift = pickQuality() === 'low' ? (theme.lowLight ?? 1) : 1;
      sun.intensity = strength * lift;
      hemi.intensity = SKY_LIGHT * lift;
      storm.load(state, skyColor, sun.intensity, skyOf(theme));
      hemi.color.setHex(theme.skylight ?? 0xffffff);
      hemi.groundColor.setHex(bounce);
      const arranged = (of: MatchState) => toppled.load(of, helicopters.load(of, barges.load(of, ferry.load(of, bridge.load(of)))));
      // The start of the match as the picture had it, before any wreck. First, as the views are to be left with the match as it is.
      const atStart = start && arranged({ ...state, terrain: start, helicopters: undefined });
      const seen = arranged(state);
      const laid = state.helicopters ? { ...state, terrain: seen } : state; // its wrecks are no part of what the map has laid out
      // The terrain renderer gets the picture's own copy, never the match's: it writes into what it draws (asGround()).
      timber.load(seen, theme.look);
      terrain.load(timber.shown, theme.look, [...state.cracked, ...(state.spans ?? []).flatMap(cracksOf)], [
        ...dressing.load(laid, bigTreeOf(state.map)), ...war.load(laid, theme.war), ...overhead.load(state),
      ], state.deep, state.objects);
      hydrants.load(state);
      lights.load(seen, terrain, theme.look?.lights);
      skyShow.load(state.map);
      surround.load(state.map, seen, state.deep, atStart);
      ground.load(seen);
      shaking.player = shaking.computer = 0;
      dropped.player = dropped.computer = null;
      vehicles.player.build(state.player.id);
      vehicles.computer.build(state.computer.id);
      shots.clear();
      fx.clear();
      tracks = tracksOf(state.map);
      mapped.cancel();
      cuts.cancel();
      firing.cancel();
      split.cancel();
      broken.clear();
      shock.clear();
      swords.clear();
      plating.clear();
      waiting.clear();
      waiting.saw(state);
      given.length = 0;
      ended = false;
      filmed = false;
      kill = null;
      after.clear();
      sinking.load(state);
      falling.load(seen, state.objects);
      const held = heldIn(state.terrain);
      const pictured = { ...state, terrain: timber.shown };
      for (const part of parts) part.load?.(pictured, tracks, held);
      mapEvents.load(state);
      fountain.load(state, fountainOf(state.map));
      scenery.load(pictured, held);
      aiming = false;
      steady();
      taken = null;
      aim.set(null);
      rig.blend = rig.view.eye ? 1 : 0;
      rig.reset();
      loaded = true;
      resize();
    },

    frame(state, dt, real = dt) {
      if (!loaded || lost) return;
      fx.passTime(real);
      const slow = cuts.advance(dt);
      // After a kill that ended the match the camera stays for the last explosions.
      if (rig.staged ? !cuts.playing && state.phase !== 'over' : !firing.onShow && !split.onShow) rig.unstage();
      time += slow;
      // Before the vehicles, so that a model switched on the beam's return is placed at once.
      cuts.update(slow);
      follow(state);
      mapped.update(slow);
      follow(state);
      if (cuts.awaits === null) {
        const side = split.update(dt);
        if (side) filmSplit(side, state);
        follow(state);
      }
      if (waiting.any && !cuts.awaits && !split.awaits && !mapped.awaits) waiting.cut(); // its scene is gone
      showDue(state);
      const deck = bridge.update(slow);
      if (deck.length > 0) {
        for (const { cell, ...column } of deck) for (const layer of ['height', 'kind', 'crater'] as const) timber.shown[layer][cell] = column[layer];
        terrain.update(timber.shown, deck.map(({ cell }) => cell));
      }
      ferry.update(slow);
      barges.update(slow);
      hydrants.update(timber.shown, slow, time);
      helicopters.update(slow);
      // The rules stand still meanwhile, so nothing is lost by leaving the vehicles as they are drawn.
      const loading = firing.windingUp;
      const secret = beamLoaded && loading;
      const drawn = drawnFrom(state);
      const [player, computer] = [sinking.seen(drawn.player), sinking.seen(drawn.computer)];
      sinking.update(slow);
      for (let i = 0; i < 2; i++) {
        const v = i === 0 ? player : computer;
        if (!secret) vehicles[v.side].update(v, slow, time);
        // Shaken from outside: the root is otherwise at the origin.
        shaking[v.side] = Math.max(0, shaking[v.side] - slow);
        const amp = (HIT_SHAKE * shaking[v.side]) / HIT_SECONDS;
        vehicles[v.side].root.position.set(Math.sin(time * 90) * amp, 0, Math.cos(time * 73) * amp);
        cuts.shift(v.side, vehicles[v.side].root.position);
        split.shift(v.side, vehicles[v.side].root.position);
        broken.lurch(v.side, vehicles[v.side].root.position);
        sinking.shift(v, vehicles[v.side].root);
        const fall = dropped[v.side];
        if (fall) {
          fall.since += slow;
          const left = 1 - (fall.since / DROP_SECONDS) ** 2; // faster and faster
          if (left <= 0) dropped[v.side] = null;
          else vehicles[v.side].root.position.add(point.set(fall.by.x, fall.by.y, fall.by.z).multiplyScalar(left));
        }
        ground.drive(i, v, slow, fx);
      }
      firing.update(slow);
      plating.update(vehicles, slow); // after it, for the cover rocks with the hull
      falling.update(slow);
      timber.update(slow);
      shots.loaded = firing.windingUp;
      shots.over = drawn.phase === 'over';
      rig.loading = firing.windingUp || firing.recoiling;
      terrain.bombs = state.projectiles.filter((p) => p.rolling).map((p) => p.pos); // before the camera asks
      // Some views hold still while an aim line is up.
      shake = aiming && !rig.view.shakesInAim ? 0 : fx.shake;
      let camera = rig.update(drawn, slow, 0);
      rest.copy(camera.position);
      if (shake > 0) camera = rig.update(drawn, 0, shake); // the same moment again, shaken
      taken = camera;
      if (shake > 0) swing(camera);
      else steady();
      rig.fog(fog);
      const barrel = rig.sight(drawn, eye, look);
      fx.lookAt(barrel ? look : MIDDLE);
      // Not the rules' own: that is ahead of the events a scene or a wind-up still holds back.
      terrain.clearView(timber.shown, barrel ? eye : null, look, player, computer);
      terrain.animate(timber.shown, dt); // real time: it also paces the chunk rebuilds
      overhead.update([player, computer], barrel ? eye : null, look, slow);
      dressing.update(timber.shown, terrain, slow);
      war.update(timber.shown, terrain, slow);
      scenery.animate(slow);
      sky.update(slow);
      surround.update(dt);
      skyShow.update(dt);
      ground.update(slow);
      weather.update(camera, time);
      storm.update(state, slow, camera, time);
      lights.update(timber.shown, terrain, time);
      fx.glow.begin(camera);
      // The rest of a volley hangs still while the rules wait, so a scene leaves it out.
      const still = rig.staged || split.playing || mapped.playing;
      const zoom = 1.8 - rig.blend * 0.8;
      shots.root.visible = !still;
      // Shots are drawn larger from high above.
      shots.update(
        state.projectiles, state.terrain, terrain, still ? 0 : slow, time, zoom, camera, viewHeight,
      );
      aim.update(time);
      if (!secret) after.update(player, computer, slow, time);
      // Neither a beam still being loaded nor a scene takes a sword, a tank or a mark away early, or puts one there.
      const settled = !secret && !waiting.ground && !mapped.playing ? { ...state, terrain: timber.shown } : null;
      const now: Frame = {
        drawn, settled, secret, slow, time, dt, camera, viewHeight,
        filming: rig.filming, barrel: rig.view.arrow && !rig.hitting,
      };
      for (const part of parts) part.update(now);
      if (settled) {
        swords.stand(state);
        mapEvents.sync(state);
        scenery.sync(settled);
        bridge.sync(state);
        hydrants.sync(state);
        helicopters.sync(state);
      }
      mapEvents.animate(time);
      fountain.update(state, time);
      bridge.blink(time);
      broken.update(player, computer, ended, slow, zoom);
      shock.update(slow, zoom);
      swords.update(slow);
      fx.update(slow, camera);
      fx.glow.end();
      gl.render(scene, camera);
      if (!loading) waiting.saw(state); // else it may have the result of the shot already
    },

    handle(events, state) {
      swords.hear(events); // all of them: a scene may hold some back, and stand() waits for it
      if (lost) return;
      showDue(state); // of a scene that was cut off since the last frame
      const comes: (ResultCue | null)[] = mapped.begin(events, state, tracks, stages());
      for (const e of events) if (e.type === 'salvoLanded' && e.fires) skyShow.launch(e.cells);
      struck.player = struck.computer = false;
      haveStrike = false;
      const at = killAt(events);
      killAhead = at >= 0 && kill === null;
      beat = at >= 0 ? KILL_BEAT : HIT_BEAT;
      // At the end of the match no runner comes apart.
      const ends = (cue: ResultCue | null) => events.some((e, i) => e.type === 'over' && comes[i] === cue);
      let killing = false;
      // What a thrown-back beam breaks, also by a fuel tank, it breaks at once: before anything else comes down in the step.
      const back = events.findIndex((e) => e.type === 'beam' && e.result === 'reflected');
      const next = events.findIndex((e, i) => i > back && e.type === 'impact');
      const isOfBeam = (e: SimEvent, i: number) => (
        e.type === 'sceneryBroken' && e.cause !== 'vehicle' && back >= 0 && i > back && (next < 0 || i < next)
      );
      events.forEach((e, i) => {
        const parts = stages() && e.type === 'transform' && !ends(comes[i]);
        if (i === at && comes[i] === null) {
          ferry.meet(e);
          killing = filmKill(events, state);
        }
        const bounces = cuts.bouncing && (
          e.type === 'shieldDown' || isOfBeam(e, i) || heldUntil('returned', [e]).length > 0
        );
        waiting.take(e, comes[i] ?? (killing ? 'killed' : bounces ? 'returned' : null), parts);
        showDue(state);
      });
      const stopped = cuts.awaits;
      if (stopped === 'burst' || stopped === 'downed' || stopped === 'missed') {
        for (const e of heldUntil(stopped, events)) waiting.tell(e, stopped);
      }
      // After the events, so that a shot fired in this batch does not end its own close look.
      const victim = stages() ? hitVictim(events.filter((_, i) => comes[i] === null), state) : null;
      if (victim) rig.hit(victim);
    },

    setView(mode) {
      rig.mode = mode;
    },

    setAimLine(preview) {
      aiming = preview !== null;
      aim.set(preview && seenPreview(surround, preview));
    },

    cameraYaw: () => rig.yaw(),
    shake: () => shake,
    sway: () => sway,
    blow: () => fx.blow,
    stopShake() {
      fx.stopShake();
      if (shake === 0) return;
      steady();
      if (!taken || lost) return;
      taken.position.copy(rest);
      gl.render(scene, taken);
    },
    contextLost: () => lost,
    inScene: () => cuts.playing || split.playing || mapped.playing,
    windingUp: () => firing.windingUp,
    collapsing: isCollapsing,
    moving: () => stages() && (bridge.moving || ferry.moving || barges.moving),
    settle() {
      bridge.settle();
      ferry.settle();
      barges.settle();
    },
    clearFalling() {
      falling.cancel();
      timber.cancel();
      split.cancel();
      mapped.cancel(); // what runs beside a match that waits for nothing
      scenery.settle();
      dressing.settle();
      overhead.settle();
    },
    clearMap() {
      ferry.clear();
      barges.clear();
      helicopters.clear();
      toppled.clear();
      skyShow.clear();
    },
    sceneAwaits: () => cuts.awaits ?? (split.awaits ? 'split' : mapped.awaits),
    waits: (event) => waiting.waits(event),
    pictured: (state) => waiting.pictured(state, timber.shown),
    onSceneCue(listener) {
      hear = firing.onCue = listener;
    },
    onMapStage(listener) {
      mapped.onBegin = listener;
    },
    onFlyover(listener) {
      skyShow.onPass = listener;
    },
    onSplitBegin(listener) {
      split.onBegin = listener;
    },

    endScene() {
      if (!cuts.playing && !firing.windingUp && !isCollapsing() && !split.playing && !mapped.playing && !waiting.any) return;
      if (split.playing) split.cancel(); // else only its pieces lie there
      mapped.cancel();
      given.length = 0;
      waiting.cut();
      falling.cancel();
      timber.cancel();
      overhead.settle();
      cuts.cancel();
      for (const { root } of Object.values(vehicles)) root.position.set(0, 0, 0); // back from a dodge
      if (firing.windingUp) firing.cancel();
      if (!lost) gl.clear(); // behind the title no further frame replaces the scene's last one
      taken = null;
    },

    resize,

    dispose() {
      loaded = false;
      taken = null;
      canvas.removeEventListener?.('webglcontextlost', onContextLost);
      canvas.removeEventListener?.('webglcontextrestored', onContextRestored);
      cuts.cancel();
      firing.cancel();
      split.cancel();
      mapped.cancel();
      timber.cancel();
      scene.clear();
      res.dispose();
      gl.dispose();
    },
  };
};
