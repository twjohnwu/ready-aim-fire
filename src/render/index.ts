// Three.js scene of one match. The game calls frame() every tick; rendering happens there.
import * as THREE from 'three';
import type {
  CreateRenderer, MapId, MatchState, Renderer, Side, SimEvent, VehicleId, VehicleState,
} from '../contract';
import { VEHICLES } from '../sim/data';
import { Aftermath } from './aftermath';
import { AimLine } from './aimline';
import { seenPreview } from './beyond';
import { BoxTerrain } from './boxes';
import { CameraRig, hitVictim } from './camera';
import { Falling } from './collapse';
import { Cutscenes } from './cutscenes';
import { Effects } from './effects';
import { Firing, type FireCue } from './firing';
import { GroundMarks } from './ground';
import { DESTROY_AFTER } from './killscenes';
import { Markers } from './markers';
import { Projectiles } from './projectiles';
import { pickQuality } from './quality';
import { Res } from './res';
import { heldUntil, killAt, type ResultCue, type SceneCue } from './scene';
import { Sky, type SkyKind } from './sky';
import { Surround } from './surround';
import type { TerrainView } from './terrain';
import { VehicleView } from './vehicle';
import { VoxelTerrain } from './voxels';
import { weatherFor, WeatherView, type Weather } from './weather';

/** Sky (also fog), sun colour, sun strength, ground bounce. */
const MOODS: Record<MapId, [number, number, number, number]> = {
  city: [0x9cc4ec, 0xfff2da, 2.0, 0x6a6a70],
  downtown: [0xb3bac4, 0xe4e9f4, 1.7, 0x70707c],
  battlefield: [0xdcbc8e, 0xffd29a, 1.8, 0x6a5540],
  railway: [0x98a2ae, 0xdfe6f0, 1.6, 0x5c564e],
  highway: [0xa6cdf0, 0xffdcae, 2.1, 0x70604c],
  forest: [0x9fd0c8, 0xf4ffd8, 1.9, 0x3f5a34],
  warehouse: [0xa4c0e2, 0xe8ecff, 1.8, 0x4c4a48],
  river: [0x92cdf2, 0xfff6e0, 2.1, 0x4f6a60],
  beach: [0x8bd8f5, 0xfff0c0, 2.3, 0x9a8660],
};

const SKY_OF: Record<Weather, SkyKind> = {
  clear: 'clear', leaves: 'clear', snow: 'overcast', rain: 'overcast', dust: 'haze',
};

export { heldUntil, type FireCue, type ResultCue, type SceneCue };

/** What the scene offers on top of the contract's Renderer. */
export interface SceneRenderer extends Renderer {
  /** True while a slow-motion scene plays; the rules have to wait for it. */
  inScene(): boolean;
  /** True while a vehicle that has fired is still being loaded; the rules have to wait for the 'released' cue. */
  windingUp(): boolean;
  /** True while a large building comes down; the rules have to wait for it. */
  collapsing(): boolean;
  /** Takes falling pieces out of the picture at once. */
  clearFalling(): void;
  /** Ends a playing scene, a wind-up or a large collapse at once and blanks the picture until the next frame(). */
  endScene(): void;
  /** The cue the playing scene has yet to reach to show its result; null when there is none. */
  sceneAwaits(): ResultCue | null;
  /** `listener` hears each cue of a scene and the release of a loaded shot, from within frame(). */
  onSceneCue(listener: (cue: SceneCue | FireCue) => void): void;
}

/** A point farther than this from a struck vehicle was not where it was struck. */
const HIT_REACH = 4;

const other = (side: Side): Side => (side === 'player' ? 'computer' : 'player');

/** How long, and how far in blocks, a struck vehicle's model shakes. */
const HIT_SECONDS = 0.3;
const HIT_SHAKE = 0.12;

/** Debris colours of each vehicle: its hull and turret boxes. */
const VEHICLE_DEBRIS = new Map((Object.keys(VEHICLES) as VehicleId[]).map((id) => [
  id, VEHICLES[id].parts.filter((p) => p.role === 'body' || p.role === 'turret').map((p) => p.color),
]));

export const createRenderer = (...[canvas]: Parameters<CreateRenderer>): SceneRenderer => {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const res = new Res();
  const scene = new THREE.Scene();
  const fog = new THREE.Fog(MOODS.city[0], 500, 900);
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
  const weather = new WeatherView(res);
  const rig = new CameraRig(terrain, surround, shots.shown);
  const ringGeo = res.own(new THREE.RingGeometry(0.85, 1, 24));
  const vehicles: Record<Side, VehicleView> = {
    player: new VehicleView(res, 'player', ringGeo),
    computer: new VehicleView(res, 'computer', ringGeo),
  };
  scene.add(
    hemi, sun, sky.mesh, terrain.group, surround.group, vehicles.player.root, vehicles.computer.root, shots.root, fx.root, aim.root,
    cuts.root, firing.root, marks.root, ground.mesh, weather.mesh, falling.root,
  );

  let loaded = false;
  let time = 0;
  let smokeIn = 0;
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
  const point = new THREE.Vector3();
  const burnAt = new THREE.Vector3();
  /** What the playing scene shows at its cue: the damage of a thrown-back beam, or all of an instant kill. */
  const held: SimEvent[] = [];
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

  /** Shows a rooster being shot down as a slow-motion scene; false if it has to be the plain effect. */
  function filmInterception(side: Side, state: MatchState): boolean {
    if (filmed || killAhead) return false;
    const v = state[side];
    const floor = (x: number, z: number) => terrain.shownTop(state.terrain, x, z);
    const shot = shots.stoppedRooster(state.projectiles, other(side), v.x, v.z);
    if (!shot || state.phase === 'over' || !cuts.intercept(shot, v, state[other(side)], floor)) return false;
    film(state);
    return true;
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
        // Molotov fireballs (the only molotov impacts with a radius) scatter after the landing.
        if (state.turn === 'player' && !(e.shell === 'molotov' && e.radius > 0)) marks.landed(pos);
        if (e.on === 'vehicle') {
          const side = sideAt(state, e.pos.x, e.pos.z);
          struck[side] = true;
          fx.explode(e.pos, e.radius, VEHICLE_DEBRIS.get(state[side].id));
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
        fx.number(centre(v, 1.2), e.amount, e.crit);
        break;
      }
      case 'beam':
        strike.set(e.to.x, e.to.y, e.to.z);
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
        fx.explode(centre(state[e.side]), 2);
        break;
      case 'terrainChanged':
        terrain.update(state.terrain, e.cells);
        after.crater(state.terrain, e.cells.filter((i) => state.terrain.crater[i] === 1));
        falling.dug(state.terrain, e.cells);
        break;
      case 'collapse':
        falling.collapse(state.terrain, e.cells);
        break;
      case 'over': {
        // An instant kill ends the match in the middle of its own scene.
        if (!cuts.killing) cuts.cancel();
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
      case 'phase':
      case 'dodged':
      case 'wheelHit':
      case 'burn':
      case 'breakdown':
        // No one-off effect: the UI announces these, and wheels, flames, shots and
        // the breakdown smoke are drawn from the state in frame().
        break;
    }
  }

  return {
    loadMatch(state) {
      const [skyColor, sunColor, strength, bounce] = MOODS[state.map];
      const kind = weatherFor(state.map);
      sky.set(skyColor, SKY_OF[kind]);
      weather.set(kind);
      fog.color.setHex(skyColor);
      sun.color.setHex(sunColor);
      sun.intensity = strength;
      hemi.groundColor.setHex(bounce);
      terrain.load(state.terrain);
      surround.load(state.map, state.terrain);
      ground.load(state.terrain);
      shaking.player = shaking.computer = 0;
      vehicles.player.build(state.player.id);
      vehicles.computer.build(state.computer.id);
      shots.clear();
      fx.clear();
      cuts.cancel();
      firing.cancel();
      held.length = 0;
      filmed = false;
      kill = null;
      after.clear();
      falling.load(state.terrain);
      aiming = false;
      aim.set(null);
      marks.clear();
      rig.blend = rig.mode === 'barrel' ? 1 : 0;
      rig.reset();
      loaded = true;
      resize();
    },

    frame(state, dt) {
      if (!loaded) return;
      const slow = cuts.advance(dt);
      // After a kill that ended the match the camera stays for the last explosions.
      if (rig.staged ? !cuts.playing && state.phase !== 'over' : !firing.onShow) rig.unstage();
      time += slow;
      // Before the vehicles, so that a model switched on the beam's return is placed at once.
      cuts.update(slow);
      if (held.length > 0 && cuts.awaits === null) {
        struck.player = struck.computer = haveStrike = false;
        for (const e of held.splice(0)) handleOne(e, state);
      }
      // The rules stand still meanwhile, so nothing is lost by leaving the vehicles as they are drawn.
      const secret = beamLoaded && firing.windingUp;
      smokeIn -= slow;
      const smoke = smokeIn <= 0;
      if (smoke) smokeIn = 0.12;
      for (let i = 0; i < 2; i++) {
        const v = i === 0 ? state.player : state.computer;
        // A vehicle that the held events will change keeps its old model until then.
        const changes = held.some((e) => e.type === 'transform' && e.side === v.side);
        if (!secret && !changes) vehicles[v.side].update(v, slow, time);
        // Shaken from outside: the root is otherwise at the origin.
        shaking[v.side] = Math.max(0, shaking[v.side] - slow);
        const amp = (HIT_SHAKE * shaking[v.side]) / HIT_SECONDS;
        vehicles[v.side].root.position.set(Math.sin(time * 90) * amp, 0, Math.cos(time * 73) * amp);
        ground.drive(i, v, slow, fx);
        if (smoke && v.brokenDown) fx.smoke(v.x, v.y + VEHICLES[v.id].pivot[1], v.z);
      }
      firing.update(slow);
      falling.update(slow);
      shots.loaded = firing.windingUp;
      shots.over = state.phase === 'over';
      rig.loading = firing.windingUp || firing.recoiling;
      // The top view holds still while an aim line is up.
      const camera = rig.update(state, slow, aiming && rig.mode === 'top' ? 0 : fx.shake);
      rig.fog(fog);
      const barrel = rig.sight(state, eye, look);
      terrain.clearView(state.terrain, barrel ? eye : null, look, state.player, state.computer);
      terrain.animate(state.terrain, dt); // real time: it also paces the chunk rebuilds
      sky.update(slow);
      surround.update(dt);
      ground.update(slow);
      weather.update(camera, time);
      fx.glow.begin(camera);
      // The rest of a volley hangs still while the rules wait, so a scene leaves it out.
      shots.root.visible = !rig.staged;
      // Shots are drawn larger from high above.
      shots.update(
        state.projectiles, state.terrain, terrain, rig.staged ? 0 : slow, time, 1.8 - rig.blend * 0.8, camera, viewHeight,
      );
      aim.update(time);
      marks.root.visible = !rig.filming; // the flag would stand in the middle of the picture
      marks.update(state, camera, viewHeight, time, rig.mode === 'barrel' && !rig.hitting);
      if (!secret) after.update(asSeen(state.player), asSeen(state.computer), slow, time);
      fx.update(slow, camera);
      fx.glow.end();
      gl.render(scene, camera);
    },

    handle(events, state) {
      struck.player = struck.computer = false;
      haveStrike = false;
      const at = killAt(events);
      killAhead = at >= 0 && kill === null;
      for (let i = 0; i < events.length; i++) {
        if (i === at && filmKill(events, state)) {
          held.push(...heldUntil('killed', events));
          break;
        }
        if (cuts.bouncing && heldUntil('returned', [events[i]]).length > 0) held.push(events[i]);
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
    inScene: () => cuts.playing,
    windingUp: () => firing.windingUp,
    collapsing: () => falling.collapsing,
    clearFalling: () => falling.cancel(),
    sceneAwaits: () => cuts.awaits,
    onSceneCue(listener) {
      cuts.onCue = firing.onCue = listener;
    },

    endScene() {
      if (!cuts.playing && !firing.windingUp && !falling.collapsing) return;
      falling.cancel();
      cuts.cancel();
      if (firing.windingUp) firing.cancel();
      gl.clear(); // behind the title no further frame replaces the scene's last one
    },

    resize,

    dispose() {
      loaded = false;
      cuts.cancel();
      firing.cancel();
      scene.clear();
      res.dispose();
      gl.dispose();
    },
  };
};
