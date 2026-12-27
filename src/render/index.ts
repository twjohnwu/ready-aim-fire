// Three.js scene of one match. The game calls frame() every tick; rendering happens there.
import * as THREE from 'three';
import { MAP_W } from '../contract';
import type {
  CreateRenderer, MatchState, Renderer, Side, SimEvent, VehicleId, VehicleState,
} from '../contract';
import { VEHICLES } from '../sim/data';
import { cellAt, inMap } from '../sim/terrain';
import { Aftermath } from './aftermath';
import { AimLine } from './aimline';
import { seenPreview } from './beyond';
import { BoxTerrain } from './boxes';
import { Breakdown } from './breakdown';
import { CameraRig, hitVictim } from './camera';
import { Falling } from './collapse';
import { Cutscenes } from './cutscenes';
import { Effects } from './effects';
import { Firing, type FireCue } from './firing';
import { GroundMarks } from './ground';
import { DESTROY_AFTER } from './killscenes';
import { Lights } from './lights';
import { Markers } from './markers';
import { Plating } from './plating';
import { Projectiles } from './projectiles';
import { pickQuality } from './quality';
import { Res } from './res';
import { heldUntil, killAt, type ResultCue, type SceneCue } from './scene';
import { Shock } from './shock';
import { Sky } from './sky';
import { HIT_BEAT, KILL_BEAT, SPLIT_SECONDS, Split } from './split';
import { Surround } from './surround';
import { Swords } from './swords';
import type { TerrainView } from './terrain';
import { skyOf, THEMES } from './themes';
import { Timber } from './timber';
import { VehicleView } from './vehicle';
import { VoxelTerrain } from './voxels';
import { WeatherView } from './weather';

export { heldUntil, type FireCue, type ResultCue, type SceneCue };

/** What the scene offers on top of the contract's Renderer. */
export interface SceneRenderer extends Renderer {
  /** True while a slow-motion scene plays or a runner comes apart; the rules have to wait for it. */
  inScene(): boolean;
  /** True while a vehicle that has fired is still being loaded; the rules have to wait for the 'released' cue. */
  windingUp(): boolean;
  /** True while a large building comes down; the rules have to wait for it. */
  collapsing(): boolean;
  /** Takes falling pieces and trees, and what is left of a runner, out of the picture at once. */
  clearFalling(): void;
  /** Ends a playing scene, a wind-up or a large collapse at once and blanks the picture until the next frame(). */
  endScene(): void;
  /** The cue the playing scene has yet to reach to show its result; null when there is none. */
  sceneAwaits(): ResultCue | null;
  /** `listener` hears each cue of a scene and the release of a loaded shot, from within frame(). */
  onSceneCue(listener: (cue: SceneCue | FireCue) => void): void;
  /** `listener` hears a runner's sequence begin, before its 'split' cue, from within frame(). */
  onSplitBegin(listener: () => void): void;
}

/** A point farther than this from a struck vehicle was not where it was struck. */
const HIT_REACH = 4;

const other = (side: Side): Side => (side === 'player' ? 'computer' : 'player');

/** How long, and how far in blocks, a struck vehicle's model shakes. */
const HIT_SECONDS = 0.3;
const HIT_SHAKE = 0.12;

/** Dust off a building that cracks: at most about so many puffs, and their colour. */
const CRACK_CLOUDS = 12;
const CRACK_DUST = 0x9c9388;

/** Debris colours of each vehicle: its hull and turret boxes. */
const VEHICLE_DEBRIS = new Map((Object.keys(VEHICLES) as VehicleId[]).map((id) => [
  id, VEHICLES[id].parts.filter((p) => p.role === 'body' || p.role === 'turret').map((p) => p.color),
]));

export const createRenderer = (...[canvas]: Parameters<CreateRenderer>): SceneRenderer => {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const res = new Res();
  const scene = new THREE.Scene();
  const fog = new THREE.Fog(THEMES.city.mood[0], 500, 900);
  scene.fog = fog;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x666666, 1.6);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(-0.5, 1, 0.35);

  const sky = new Sky(res);
  const terrain: TerrainView = pickQuality() === 'high' ? new VoxelTerrain(res) : new BoxTerrain(res);
  const surround = new Surround(res);
  const ground = new GroundMarks(res, terrain, surround);
  const fx = new Effects(res, ground);
  const shots = new Projectiles(res, fx, surround);
  const cuts = new Cutscenes(res, fx);
  const firing = new Firing(res, fx);
  const aim = new AimLine(res);
  const marks = new Markers(res);
  const after = new Aftermath(fx);
  const falling = new Falling(res, fx, pickQuality());
  const timber = new Timber(fx, terrain, res.box, pickQuality());
  const broken = new Breakdown(res, fx, pickQuality());
  const shock = new Shock(res, fx, pickQuality());
  const split = new Split(res, fx, pickQuality());
  const swords = new Swords(res, fx, pickQuality());
  const plating = new Plating(res, pickQuality());
  const weather = new WeatherView(res, pickQuality());
  const lights = new Lights(res, pickQuality());
  const rig = new CameraRig(terrain, surround, shots.shown);
  const ringGeo = res.own(new THREE.RingGeometry(0.85, 1, 24));
  const vehicles: Record<Side, VehicleView> = {
    player: new VehicleView(res, 'player', ringGeo),
    computer: new VehicleView(res, 'computer', ringGeo),
  };
  scene.add(
    hemi, sun, sky.mesh, terrain.group, surround.group, vehicles.player.root, vehicles.computer.root, shots.root, fx.root, aim.root,
    cuts.root, firing.root, marks.root, ground.mesh, weather.mesh, falling.root, timber.root, broken.root, shock.root,
    split.root, swords.root,
    plating.root, lights.root,
  );

  let loaded = false;
  let time = 0;
  let aiming = false;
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
  /** What the playing scene shows at its cue: the damage of a thrown-back beam, or all of an instant kill. */
  const held: SimEvent[] = [];
  /** What waits for the bike to come out of the runner. */
  const parted: SimEvent[] = [];
  /** The scene that held these events was cut off: they are shown without another sequence. */
  let cutShort = false;
  /** The end of the match has been shown. */
  let ended = false;
  /** The instant kill that is or was filmed for this shot, and its victim as it was before. */
  let kill: { effect: SimEvent; victim: VehicleState } | null = null;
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
  };
  // Optional: the tests stand a bare object in for the canvas.
  canvas.addEventListener?.('webglcontextlost', onContextLost);
  canvas.addEventListener?.('webglcontextrestored', onContextRestored);

  /** Middle of a vehicle, at turret height. */
  function centre(v: VehicleState, lift = 0): { x: number; y: number; z: number } {
    return { x: v.x, y: v.y + VEHICLES[v.id].pivot[1] + lift, z: v.z };
  }

  /** The vehicle nearest to a point. */
  function sideAt(state: MatchState, x: number, z: number): Side {
    const { player, computer } = state;
    return Math.hypot(player.x - x, player.z - z) <= Math.hypot(computer.x - x, computer.z - z) ? 'player' : 'computer';
  }

  /** Films the scene that has just begun. */
  function film(state: MatchState): void {
    filmed = true;
    if (cuts.views) rig.stage(cuts.views, state);
  }

  /** Shows the thrown-back beam as a slow-motion scene; false if it has to be the plain effect. */
  function filmReflection(e: Extract<SimEvent, { type: 'beam' }>, state: MatchState): boolean {
    const side = other(e.side);
    const floor = (x: number, z: number) => terrain.shownTop(state.terrain, x, z);
    // A match that ends here shows the final explosion instead.
    if (e.result !== 'reflected' || state.phase === 'over') return false;
    if (!cuts.reflect(e, state[side], state[e.side], floor)) return false;
    film(state);
    return true;
  }

  /** Shows a shot being shot down as a slow-motion scene; false if it has to be the plain effect. */
  function filmInterception(side: Side, state: MatchState): boolean {
    if (filmed || killAhead) return false;
    const v = state[side];
    const floor = (x: number, z: number) => terrain.shownTop(state.terrain, x, z);
    const shot = shots.stopped(state.projectiles, other(side), v.x, v.z);
    if (!shot || state.phase === 'over' || !cuts.intercept(shot, v, state[other(side)], floor)) return false;
    film(state);
    return true;
  }

  /** Shows a dodge as a slow-motion scene, unless this shot has or gets another. */
  function filmDodge(side: Side, state: MatchState): void {
    if (filmed || killAhead || state.phase === 'over') return;
    const v = state[side];
    const floor = (x: number, z: number) => terrain.shownTop(state.terrain, x, z);
    const shot = shots.stopped(state.projectiles, other(side), v.x, v.z, true);
    if (!shot) return;
    vehicles[side].update(v, 0, time); // the after-images stand where the rules have it now
    cuts.dodge(shot, v, state[other(side)], floor, (material) => vehicles[side].shadow(material));
    film(state);
  }

  /** Shows the first instant kill of a shot as a slow-motion scene; false if it has to be the plain effect. */
  function filmKill(events: SimEvent[], state: MatchState): boolean {
    const effect = events.find((e) => e.type === 'procEffect');
    const hurt = events.find((e) => e.type === 'damage' && e.cause === 'kill');
    if (kill || effect?.type !== 'procEffect' || hurt?.type !== 'damage') return false;
    const v = state[hurt.side];
    const shot = shots.struckAt(effect.pos, effect.shell);
    // The state already has the bike of a runner that was struck; the runner is still what is drawn.
    const id = vehicles[v.side].id ?? v.id;
    const victim = { ...v, id, hp: hurt.hpAfter + hurt.amount, maxHp: VEHICLES[id].maxHp };
    const floor = (x: number, z: number) => terrain.shownTop(state.terrain, x, z);
    if (!shot || !cuts.kill(shot, victim, state[other(v.side)], floor)) return false;
    kill = { effect, victim };
    film(state);
    return true;
  }

  /** The vehicle as the picture may show it: a kill that has yet to be seen leaves no trace on it. */
  function asSeen(v: VehicleState): VehicleState {
    return kill && held.includes(kill.effect) && kill.victim.side === v.side ? kill.victim : v;
  }

  /** Keeps `e` until the bike comes out; the change itself starts the sequence. */
  function part(e: SimEvent, state: MatchState, killed: boolean): void {
    parted.push(e);
    if (e.type !== 'transform') return;
    split.start(state[e.side], (x, z) => terrain.shownTop(state.terrain, x, z), killed ? KILL_BEAT : HIT_BEAT);
  }

  /** The hit has been seen: what was filmed gives way to the runner, unless the picture is on it already. */
  function filmSplit(side: Side, state: MatchState): void {
    cuts.cancel();
    const shot = split.shot(side);
    if (shot && !rig.dwell(side, SPLIT_SECONDS)) rig.stageGun(shot, state);
  }

  function handleOne(e: SimEvent, state: MatchState): void {
    // What comes of a shot is told only once it has left.
    if (firing.windingUp && e.type !== 'phase') firing.cancel();
    switch (e.type) {
      case 'fired':
        beamLoaded = e.shell === 'beam';
        firing.start(state[e.side], vehicles[e.side], (x, z) => terrain.shownTop(state.terrain, x, z));
        if (e.side === 'player') marks.newShot();
        rig.newShot();
        if (firing.shot) rig.stageGun(firing.shot, state);
        filmed = false;
        kill = null;
        break;
      case 'impact': {
        // A bomb off the map lies on the ground there, which the rules do not have.
        const pos = e.shell === 'bomb1910' ? shots.shownAt(e.pos) : e.pos;
        strike.set(pos.x, pos.y, pos.z);
        haveStrike = true;
        ray.cell = -1;
        // Molotov fireballs (the only molotov impacts with a radius) scatter after the landing.
        if (state.turn === 'player' && !(e.shell === 'molotov' && e.radius > 0)) marks.landed(pos);
        if (e.on === 'vehicle') {
          const side = sideAt(state, e.pos.x, e.pos.z);
          struck[side] = true;
          // A blade has no blast; the sparks and the damage's own debris show that it struck.
          if (e.shell !== 'sword') fx.explode(e.pos, e.radius, VEHICLE_DEBRIS.get(state[side].id));
        } else if (e.shell === 'sword') {
          fx.spray(pos, 8, 2.5, 0.14, [...terrain.debrisAt(state.terrain, pos.x, pos.y, pos.z)], 0.4, 9);
        } else {
          fx.explode(pos, e.radius, terrain.debrisAt(state.terrain, pos.x, pos.y, pos.z));
        }
        if (e.shell === 'molotov') fx.spray(e.pos, 30, 5, 0.3, [0xff8a1e, 0xffc23c], 0.9, 9);
        if (e.on === 'vehicle') fx.spray(e.pos, 20, 8, 0.14, [0xffffff, 0xffe08a], 0.4, 10);
        break;
      }
      case 'damage': {
        const v = state[e.side];
        const pos = centre(v, 0.4);
        fx.spray(pos, e.crit ? 60 : 34, e.crit ? 8 : 6, 0.3, [0xffc23c, 0xff5a1e, 0x4a4440, 0xd8d0c4], 0.8, 9);
        fx.jolt(e.crit ? 0.105 : 0.07);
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
        if (e.result === 'terrain') fx.explode(e.to, 1, terrain.debrisAt(state.terrain, e.to.x, e.to.y, e.to.z));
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
        if (cuts.killing && e === kill?.effect) break; // drawn by the scene
        if (e.shell === 'lance') fx.lightPillar(e.pos);
        else if (e.shell === 'boulder') fx.meteor(e.pos);
        else if (e.shell === 'rooster') fx.flock(e.pos);
        else fx.explode(e.pos, 3);
        break;
      case 'transform':
        vehicles[e.side].build(e.to);
        after.clearSide(e.side);
        if (!split.playing) fx.explode(centre(state[e.side]), 2); // the sequence has its own
        break;
      case 'terrainChanged':
        terrain.update(state.terrain, e.cells);
        timber.felled(
          e, haveStrike ? strike : null, (cell) => (cell === ray.cell ? ray : shots.course(state.projectiles, cell)),
        );
        // As this event left it: the rules may be some craters ahead by now.
        after.crater(timber.shown, e.cells.filter((i) => timber.shown.crater[i] === 1));
        falling.dug(timber.shown, e.cells);
        break;
      case 'collapse':
        falling.collapse(timber.shown, e.cells);
        break;
      case 'buildingHit': {
        terrain.crack(state.terrain, e.cells);
        const stride = Math.ceil(e.cells.length / CRACK_CLOUDS);
        for (let k = 0; k < e.cells.length; k += stride) {
          const i = e.cells[k];
          fx.haze((i % MAP_W) + 0.5, state.terrain.height[i] + 0.2, Math.floor(i / MAP_W) + 0.5, 0.7, CRACK_DUST, 1, 0.6, 0.7);
        }
        fx.jolt(0.06);
        break;
      }
      case 'buildingBitten':
        terrain.crack(state.terrain, e.left);
        falling.bite(timber.shown, e.cells);
        fx.jolt(0.06);
        break;
      case 'over': {
        // An instant kill ends the match in the middle of its own scene.
        if (!cuts.killing) cuts.cancel();
        split.cancel();
        broken.clear();
        ended = true;
        const wait = cuts.killing ? DESTROY_AFTER : 0;
        const v = state[other(e.winner)];
        const c = centre(v);
        const debris = VEHICLE_DEBRIS.get(v.id);
        if (wait > 0) fx.later(wait, c.x, c.y, c.z, 5, debris);
        else fx.explode(c, 5, debris);
        fx.later(wait + 0.5, c.x, c.y + 0.5, c.z, 6, debris);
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
        broken.strike(state[e.side]);
        break;
      case 'shock':
        shock.strike(e.pos, e.radius, (x, z) => terrain.shownTop(state.terrain, x, z));
        fx.jolt(0.06);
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
      case 'swordLanded': // the standing swords are drawn from the state in frame()
      case 'paralysed': // the arcs round the vehicle are drawn from the state in frame()
      case 'turnSkipped':
        break;
    }
  }

  return {
    loadMatch(state) {
      const theme = THEMES[state.map];
      const [skyColor, sunColor, strength, bounce] = theme.mood;
      sky.set(skyColor, skyOf(theme));
      weather.set(theme.weather);
      fog.color.setHex(skyColor);
      sun.color.setHex(sunColor);
      sun.intensity = strength;
      hemi.groundColor.setHex(bounce);
      terrain.load(state.terrain, theme.look, state.cracked);
      lights.load(state.terrain, terrain, theme.look?.lights);
      surround.load(state.map, state.terrain);
      ground.load(state.terrain);
      shaking.player = shaking.computer = 0;
      vehicles.player.build(state.player.id);
      vehicles.computer.build(state.computer.id);
      shots.clear();
      fx.clear();
      cuts.cancel();
      firing.cancel();
      split.cancel();
      broken.clear();
      shock.clear();
      swords.clear();
      plating.clear();
      held.length = parted.length = 0;
      cutShort = ended = false;
      filmed = false;
      kill = null;
      after.clear();
      falling.load(state.terrain);
      timber.load(state.terrain, theme.look);
      aiming = false;
      aim.set(null);
      marks.clear();
      rig.blend = rig.mode === 'barrel' ? 1 : 0;
      rig.reset();
      loaded = true;
      resize();
    },

    frame(state, dt) {
      if (!loaded || lost) return;
      const slow = cuts.advance(dt);
      // After a kill that ended the match the camera stays for the last explosions.
      if (rig.staged ? !cuts.playing && state.phase !== 'over' : !firing.onShow && !split.onShow) rig.unstage();
      time += slow;
      // Before the vehicles, so that a model switched on the beam's return is placed at once.
      cuts.update(slow);
      if (held.length > 0 && cuts.awaits === null) {
        struck.player = struck.computer = haveStrike = false;
        const shown = held.splice(0);
        const parting = cutShort ? [] : heldUntil('split', shown);
        const killed = killAt(shown) >= 0;
        for (const e of shown) {
          if (parting.includes(e)) part(e, state, killed);
          else handleOne(e, state);
        }
      }
      cutShort = false;
      if (cuts.awaits === null) {
        const side = split.update(dt);
        if (side) filmSplit(side, state);
      }
      if (parted.length > 0 && !split.awaits) {
        struck.player = struck.computer = haveStrike = false;
        for (const e of parted.splice(0)) handleOne(e, state);
      }
      // The rules stand still meanwhile, so nothing is lost by leaving the vehicles as they are drawn.
      const secret = beamLoaded && firing.windingUp;
      for (let i = 0; i < 2; i++) {
        const v = i === 0 ? state.player : state.computer;
        // A vehicle that the held events will change keeps its old model until then.
        const changes = [held, parted].some((list) => list.some((e) => e.type === 'transform' && e.side === v.side));
        if (!secret && !changes) vehicles[v.side].update(v, slow, time);
        // Shaken from outside: the root is otherwise at the origin.
        shaking[v.side] = Math.max(0, shaking[v.side] - slow);
        const amp = (HIT_SHAKE * shaking[v.side]) / HIT_SECONDS;
        vehicles[v.side].root.position.set(Math.sin(time * 90) * amp, 0, Math.cos(time * 73) * amp);
        cuts.shift(v.side, vehicles[v.side].root.position);
        split.shift(v.side, vehicles[v.side].root.position);
        broken.lurch(v.side, vehicles[v.side].root.position);
        ground.drive(i, v, slow, fx);
      }
      plating.update(vehicles, slow);
      firing.update(slow);
      falling.update(slow);
      timber.update(slow);
      shots.loaded = firing.windingUp;
      shots.over = state.phase === 'over';
      rig.loading = firing.windingUp || firing.recoiling;
      // The top view holds still while an aim line is up.
      const camera = rig.update(state, slow, aiming && rig.mode === 'top' ? 0 : fx.shake);
      rig.fog(fog);
      const barrel = rig.sight(state, eye, look);
      // Not the rules' own: that is ahead of the events a scene or a wind-up still holds back.
      terrain.clearView(timber.shown, barrel ? eye : null, look, state.player, state.computer);
      terrain.animate(timber.shown, dt); // real time: it also paces the chunk rebuilds
      sky.update(slow);
      surround.update(dt);
      ground.update(slow);
      weather.update(camera, time);
      lights.update(state.terrain, terrain, time);
      fx.glow.begin(camera);
      // The rest of a volley hangs still while the rules wait, so a scene leaves it out.
      const still = rig.staged || split.playing;
      const zoom = 1.8 - rig.blend * 0.8;
      shots.root.visible = !still;
      // Shots are drawn larger from high above.
      shots.update(
        state.projectiles, state.terrain, terrain, still ? 0 : slow, time, zoom, camera, viewHeight,
      );
      aim.update(time);
      marks.root.visible = !rig.filming; // the flag would stand in the middle of the picture
      marks.update(state, camera, viewHeight, time, rig.mode === 'barrel' && !rig.hitting);
      if (!secret) after.update(asSeen(state.player), asSeen(state.computer), slow, time);
      // Neither a beam still being loaded nor a kill still being filmed takes a sword away early.
      if (!secret && held.length === 0) swords.stand(state);
      broken.update(state.player, state.computer, ended, slow, zoom);
      shock.update(slow, zoom);
      swords.update(slow);
      fx.update(slow, camera);
      fx.glow.end();
      gl.render(scene, camera);
    },

    handle(events, state) {
      swords.hear(events); // all of them: a scene may hold some back, and stand() waits for it
      if (lost) return;
      struck.player = struck.computer = false;
      haveStrike = false;
      const at = killAt(events);
      killAhead = at >= 0 && kill === null;
      const parting = heldUntil('split', events);
      for (let i = 0; i < events.length; i++) {
        if (i === at && filmKill(events, state)) {
          held.push(...heldUntil('killed', events));
          break;
        }
        if (cuts.bouncing && heldUntil('returned', [events[i]]).length > 0) held.push(events[i]);
        else if (parting.includes(events[i])) part(events[i], state, at >= 0);
        else handleOne(events[i], state);
      }
      // After the events, so that a shot fired in this batch does not end its own close look.
      const victim = hitVictim(events, state);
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
    contextLost: () => lost,
    inScene: () => cuts.playing || split.playing,
    windingUp: () => firing.windingUp,
    collapsing: () => falling.collapsing,
    clearFalling() {
      falling.cancel();
      timber.cancel();
      split.cancel();
    },
    sceneAwaits: () => cuts.awaits ?? (split.awaits ? 'split' : null),
    onSceneCue(listener) {
      cuts.onCue = firing.onCue = split.onCue = listener;
    },
    onSplitBegin(listener) {
      split.onBegin = listener;
    },

    endScene() {
      if (!cuts.playing && !firing.windingUp && !falling.collapsing && !split.playing) return;
      if (split.playing) split.cancel(); // else only its pieces lie there
      cutShort = held.length > 0;
      falling.cancel();
      timber.cancel();
      cuts.cancel();
      for (const { root } of Object.values(vehicles)) root.position.set(0, 0, 0); // back from a dodge
      if (firing.windingUp) firing.cancel();
      if (!lost) gl.clear(); // behind the title no further frame replaces the scene's last one
    },

    resize,

    dispose() {
      loaded = false;
      canvas.removeEventListener?.('webglcontextlost', onContextLost);
      canvas.removeEventListener?.('webglcontextrestored', onContextRestored);
      cuts.cancel();
      firing.cancel();
      split.cancel();
      timber.cancel();
      scene.clear();
      res.dispose();
      gl.dispose();
    },
  };
};
