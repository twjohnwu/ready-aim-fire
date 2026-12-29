// Meshes for the shots in the air, pooled by kind.
import * as THREE from 'three';
import {
  GRAVITY, MAP_D, MAP_W, type ProjectileState, type ShellId, type Side, type Terrain, type Vec3,
} from '../contract';
import { deckTop, isOverDeck } from '../sim/deck';
import { isFuseLit } from '../sim/projectile';
import { cellAt, inMap } from '../sim/terrain';
import { type Beyond, meet, offMap } from './beyond';
import type { Effects } from './effects';
import { buildShot, type ShotKind } from './models';
import { pickQuality } from './quality';
import type { Res } from './res';
import type { TerrainView } from './terrain';
import { ammoFrames, type AmmoKind, isAmmo } from './voxmodels/ammo';
import type { VoxelMesh } from './voxmodels/kit';

const GLOW: Record<ShellId, number> = {
  lance: 0xfff1a8, boulder: 0xff7a1e, rooster: 0xffd23c, shell: 0xffffff,
  beam: 0xb45cff, bomb1910: 0xff5533, molotov: 0xff8a1e,
  mjolnir: 0x8fd0ff, sword: 0x7fe8d8,
};

/** Width of each model in blocks, as seen from behind. */
const WIDTH: Record<ShotKind, number> = {
  lance: 0.3, boulder: 0.7, rooster: 0.5, shell: 0.38,
  beam: 0.3, bomb1910: 0.74, molotov: 0.3, fragment: 0.34,
  mjolnir: 0.56, sword: 0.3,
};
const MIN_SHOT_PX = 11;
const MIN_MARKER_PX = 8;
const MARKER = 0.4;
/** Size of one pellet of a split shot next to a whole one. */
const PELLET = 0.65;
/** A bomb rolling off the map gets over steps this high, and drops off a wall or roof at this speed. */
const STEP = 0.6;
const DROP = 12;

/** World length that covers one screen pixel at `at`. */
export function perPixel(camera: THREE.Camera, at: THREE.Vector3, viewHeight: number): number {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera === true) {
    const o = camera as THREE.OrthographicCamera;
    return (o.top - o.bottom) / viewHeight;
  }
  const fov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov);
  return (2 * camera.position.distanceTo(at) * Math.tan(fov / 2)) / viewHeight;
}

/** Geometry of a meshed voxel model; its colours are sRGB, above 1 for what glows. */
export function voxelGeometry(data: VoxelMesh): THREE.BufferGeometry {
  const colors = new Float32Array(data.colors.length);
  const c = new THREE.Color();
  for (let i = 0; i < colors.length; i += 3) {
    c.setRGB(data.colors[i], data.colors[i + 1], data.colors[i + 2], THREE.SRGBColorSpace).toArray(colors, i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setIndex(new THREE.BufferAttribute(data.index, 1));
  return g;
}

interface Shot {
  kind: ShotKind;
  /** The rules' own record; once the shot is out of play it keeps the point where it ended. */
  state: ProjectileState;
  group: THREE.Group;
  glow: THREE.Mesh;
  shadow: THREE.Mesh;
  spark: THREE.Object3D | undefined;
  /** The voxel model, when this shot has one; its geometry is swapped to animate it. */
  body: THREE.Mesh | undefined;
  pellet: boolean;
  spin: number;
  trail: number;
  seen: number;
  /** Where it was last drawn in the air, and where it came down off the map; the rules know nothing of that. */
  last: Vec3;
  down: Vec3 | null;
  /** The bomb came down and rolled against a wall or into water: it stays there. */
  stuck: boolean;
}

export function terrainTop(t: Terrain, x: number, z: number): number {
  const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
  const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
  return t.height[cz * MAP_W + cx];
}

/** The top of the deck that this place is on or over, or else of the column there. */
export function standingTop(t: Terrain, { x, y, z }: Vec3): number {
  const cell = inMap(x, z) ? cellAt(x, z) : -1;
  return cell >= 0 && isOverDeck(t, cell, y) ? deckTop(t, cell) : terrainTop(t, x, z);
}

export class Projectiles {
  readonly root = new THREE.Group();
  private live = new Map<number, Shot>();
  private free = new Map<ShotKind, Shot[]>();
  /** True while a fired shot is still in the machine: it is kept track of but not drawn. */
  loaded = false;
  /** True once the match is decided, which takes the shots still in the air out of play. */
  over = false;
  /** Shots on their way down off the map that the end of the match took out of play. */
  private strays: ProjectileState[] = [];
  private tick = 0;
  private voxels = pickQuality() === 'high';
  /** Animation frames per kind, shared by all shots of that kind. */
  private frames = new Map<AmmoKind, THREE.BufferGeometry[]>();

  constructor(private res: Res, private fx: Effects, private beyond: Beyond | null = null) {}

  private geometries(kind: AmmoKind): THREE.BufferGeometry[] {
    let list = this.frames.get(kind);
    if (!list) this.frames.set(kind, (list = ammoFrames(kind).map((m) => this.res.own(voxelGeometry(m)))));
    return list;
  }

  private take(kind: ShotKind, p: ProjectileState): Shot {
    let shot = this.free.get(kind)?.pop();
    if (!shot) {
      let body: THREE.Mesh | undefined;
      let group: THREE.Group;
      if (this.voxels && isAmmo(kind)) {
        group = new THREE.Group();
        body = new THREE.Mesh(this.geometries(kind)[0], this.res.voxel());
        group.add(body);
      } else group = buildShot(this.res, kind);
      group.rotation.order = 'YXZ';
      const glow = this.res.cube(group, this.res.add(GLOW[p.shell]), 1.3, 1.3, 1.5);
      // Ground marker, so height and position read in the straight-down view.
      const shadow = this.res.cube(this.root, this.res.flat(0x14110f), MARKER, 0.04, MARKER);
      shot = {
        kind, state: p, group, glow, shadow, spark: group.getObjectByName('spark'), body,
        pellet: false, spin: 0, trail: 0, seen: 0, last: p.pos, down: null, stuck: false,
      };
      this.root.add(group);
    }
    shot.state = p;
    shot.group.visible = true;
    shot.shadow.visible = true;
    shot.spin = 0;
    shot.trail = 0;
    shot.last = p.pos;
    shot.down = null;
    shot.stuck = false;
    return shot;
  }

  private release(shot: Shot): void {
    shot.group.visible = false;
    shot.shadow.visible = false;
    let list = this.free.get(shot.kind);
    if (!list) this.free.set(shot.kind, (list = []));
    list.push(shot);
  }

  clear(): void {
    this.live.forEach((shot) => this.release(shot));
    this.live.clear();
    this.strays.length = 0;
    this.over = false;
  }

  /**
   * Off the map: notes where the shot comes down, which is seen before the rules end it below the
   * ground, and rolls a bomb on from there.
   */
  private settle(shot: Shot, p: ProjectileState, dt: number): void {
    const { beyond } = this;
    if (!beyond) return;
    const { x, z } = p.pos;
    if (!shot.down) {
      if (!offMap(x, z) || p.pos.y >= beyond.top(x, z)) {
        shot.last = p.pos;
        return;
      }
      const { last } = shot;
      // A bomb that rolls over the border just rolls on; anything else falls until it meets something.
      shot.down = p.rolling && !offMap(last.x, last.z) ? { x, y: Math.min(last.y, beyond.top(x, z)), z }
        : meet(beyond, last, p.pos);
      const { down } = shot;
      const outside = offMap(down.x, down.z) ? down : p.pos;
      this.fx.land(down, p.shell, beyond.wet(outside.x, outside.z), beyond.debris(outside.x, outside.z));
    }
    if (p.shell !== 'bomb1910') return;
    const { down } = shot;
    if (!shot.stuck) {
      if (beyond.top(x, z) > down.y + STEP) shot.stuck = true;
      else {
        down.x = x;
        down.z = z;
      }
    }
    if (offMap(down.x, down.z)) down.y = Math.max(beyond.top(down.x, down.z), down.y - DROP * dt);
    if (beyond.wet(down.x, down.z)) shot.stuck = true;
  }

  /** Where a shot is seen: where it lies, once it has come down off the map. */
  shown = (p: ProjectileState): Vec3 => this.live.get(p.id)?.down ?? p.pos;

  /** Where the bomb that went off at `pos` since the last update() is seen. */
  shownAt(pos: Vec3): Vec3 {
    for (const { state, down } of this.live.values()) {
      if (down && state.shell === 'bomb1910' && state.pos.x === pos.x && state.pos.z === pos.z) return down;
    }
    return pos;
  }

  /** Flies the strays on; returns them with the shots in play. */
  private withStrays(list: ProjectileState[], dt: number): ProjectileState[] {
    if (this.strays.length === 0) return list;
    this.strays = this.strays.filter((p) => !this.live.get(p.id)?.down);
    for (const p of this.strays) {
      const y = p.pos.y + p.vel.y * dt - (GRAVITY * dt * dt) / 2;
      p.pos = { x: p.pos.x + p.vel.x * dt, y, z: p.pos.z + p.vel.z * dt };
      p.vel = { ...p.vel, y: p.vel.y - GRAVITY * dt };
    }
    return [...list, ...this.strays];
  }

  update(
    inPlay: ProjectileState[], terrain: Terrain, view: TerrainView, dt: number, time: number, scale: number,
    camera: THREE.Camera, viewHeight: number,
  ): void {
    this.tick++;
    const list = this.withStrays(inPlay, dt);
    for (const p of list) {
      let shot = this.live.get(p.id);
      if (!shot) {
        this.live.set(p.id, (shot = this.take(p.fragment ? 'fragment' : p.shell, p)));
        // Only a split shot puts several of one kind in the air for one side at once.
        shot.pellet = this.voxels && !p.fragment
          && list.some((o) => o !== p && !o.fragment && o.owner === p.owner && o.shell === p.shell);
      }
      shot.seen = this.tick;
      if (!this.loaded) this.settle(shot, p, dt);
      const { down } = shot;
      const rolling = p.rolling || down !== null;
      // Only the bomb stays in sight once it is down, and not under water.
      const gone = down !== null && (p.shell !== 'bomb1910' || this.beyond!.wet(down.x, down.z));
      shot.group.visible = shot.shadow.visible = !this.loaded && !gone;
      const { x, y, z } = down ?? p.pos;
      const flat = Math.hypot(p.vel.x, p.vel.z);
      shot.group.position.set(x, y, z);
      const px = perPixel(camera, shot.group.position, viewHeight);
      const size = Math.max(shot.pellet ? scale * PELLET : scale, (MIN_SHOT_PX * px) / WIDTH[shot.kind]);
      shot.group.scale.setScalar(size);
      // A rolling bomb's position is on the ground: draw it resting there, not half sunk.
      if (rolling) shot.group.position.y += (WIDTH[shot.kind] / 2) * size;
      const yaw = Math.atan2(p.vel.x, p.vel.z);
      let pitch = -Math.atan2(p.vel.y, flat);
      if (rolling || shot.kind === 'boulder' || shot.kind === 'molotov' || shot.kind === 'fragment'
        || shot.kind === 'mjolnir') {
        shot.spin += dt * (shot.stuck ? 0 : rolling ? flat / 0.35 : 7);
        pitch = shot.spin;
      }
      shot.group.rotation.set(pitch, yaw, 0);
      const isOver = inMap(x, z) && isOverDeck(terrain, cellAt(x, z), y);
      const floor = this.beyond && offMap(x, z) ? this.beyond.top(x, z) : isOver ? deckTop(terrain, cellAt(x, z)) : view.shownTop(terrain, x, z);
      shot.shadow.position.set(x, floor + 0.05, z);
      const marker = Math.max(MARKER, MIN_MARKER_PX * perPixel(camera, shot.shadow.position, viewHeight));
      shot.shadow.scale.set(marker, 0.04, marker);
      shot.glow.visible = p.proc;

      // The fuse spark blinks from the first touch on, faster as the fuse runs out.
      const rate = p.fuse > 2 ? 4 : p.fuse > 1 ? 8 : 16;
      if (shot.spark) shot.spark.visible = isFuseLit(p) && Math.floor(time * rate) % 2 === 0;
      if (shot.body) {
        const frames = this.geometries(shot.kind as AmmoKind);
        shot.body.geometry = shot.kind !== 'bomb1910' ? frames[Math.floor(time * 10) % frames.length]
          : frames[isFuseLit(p) ? Math.floor(time * rate) % 2 : 2];
      }

      if (!this.loaded && !gone) this.trail(shot, shot.group.position, p, dt, px);
    }
    this.live.forEach((shot, id) => {
      if (shot.seen === this.tick) return;
      const { state } = shot;
      const { x, y, z } = state.pos;
      if (y < 0) this.settle(shot, state, 0); // the rules ended it before it was drawn that low
      else if (this.beyond && this.over && !shot.down && state.shell !== 'bomb1910' && offMap(x, z)) {
        shot.state = { ...state, pos: { x, y, z } };
        this.strays.push(shot.state);
        return;
      }
      this.live.delete(id);
      this.release(shot);
    });
  }

  /** Head of light and what the shot leaves behind it: smoke, flames or feathers. */
  private trail(shot: Shot, { x, y, z }: Vec3, p: ProjectileState, dt: number, px: number): void {
    const { glow } = this.fx;
    const fiery = shot.kind === 'molotov' || shot.kind === 'fragment';
    if (fiery) glow.sprite(x, y, z, Math.max(1.3, 20 * px), 0xff7a1e, 0.8);
    else if (shot.kind === 'sword') glow.sprite(x, y, z, Math.max(1, 16 * px), GLOW.sword, 0.8);
    else if (shot.kind !== 'rooster' && shot.kind !== 'beam') {
      glow.sprite(x, y, z, Math.max(0.8, 14 * px), 0xffe6a0, 0.75);
    }
    shot.trail -= dt;
    if (shot.trail > 0) return;
    shot.trail = 0.022;
    if (p.proc) this.fx.trail(x, y, z, GLOW[p.shell], Math.max(0.22, 5 * px), 0.45);
    if (fiery) {
      for (let i = 0; i < 2; i++) {
        glow.ember(
          x + (Math.random() - 0.5) * 0.24, y + (Math.random() - 0.5) * 0.24, z + (Math.random() - 0.5) * 0.24,
          (Math.random() - 0.5) * 0.8, 0.2 + Math.random() * 0.8, (Math.random() - 0.5) * 0.8,
          0.38, Math.max(0.24, 5 * px), i === 0 ? 0xff7a1e : 0xffc23c, -1, false,
        );
      }
    } else if (shot.kind === 'rooster') {
      if (Math.random() < 0.45) this.fx.feather(x, y, z, Math.max(0.16, 4 * px));
    } else {
      this.fx.haze(x, y, z, Math.max(0.15, 3 * px), 0xbdb8b0, 0.55, 0.55, 0.3);
    }
  }

  /**
   * The shot of `owner` that has gone out of play since the last update(), as the rules left
   * it; the one closest to (x, z) if there are several. `list` is what is still in play. With
   * `dodged`, a hammer still in play counts too: dodged, it is not stopped but flies on.
   */
  stopped(list: ProjectileState[], owner: Side, x: number, z: number, dodged = false): ProjectileState | null {
    let best = Infinity;
    let found: ProjectileState | null = null;
    this.live.forEach(({ kind, state }) => {
      if (kind === 'fragment' || state.owner !== owner) return;
      if (list.includes(state) && !(dodged && kind === 'mjolnir')) return;
      const d = Math.hypot(state.pos.x - x, state.pos.z - z);
      if (d >= best) return;
      best = d;
      found = state;
    });
    return found;
  }

  /** The instant-kill shot of that kind which struck at `pos` since the last update(), as the rules left it. */
  struckAt(pos: Vec3, shell: ShellId): ProjectileState | null {
    for (const { state } of this.live.values()) {
      const { x, y, z } = state.pos;
      if (state.proc && state.shell === shell && Math.hypot(x - pos.x, y - pos.y, z - pos.z) < 1e-6) return state;
    }
    return null;
  }

  /** The way a shot was flying that has ended in this cell since the last update(). */
  course(list: ProjectileState[], cell: number): Vec3 | null {
    for (const { state } of this.live.values()) {
      if (!list.includes(state) && inMap(state.pos.x, state.pos.z) && cellAt(state.pos.x, state.pos.z) === cell) return state.vel;
    }
    return null;
  }

  /** Position of the live shot closest to `from`, within `range`. */
  nearest(from: THREE.Vector3, range: number, out: THREE.Vector3): boolean {
    let best = range * range;
    let found = false;
    this.live.forEach((shot) => {
      const d = shot.group.position.distanceToSquared(from);
      if (d >= best) return;
      best = d;
      found = true;
      out.copy(shot.group.position);
    });
    return found;
  }
}
