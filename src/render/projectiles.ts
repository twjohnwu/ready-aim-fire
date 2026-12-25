// Meshes for the shots in the air, pooled by kind.
import * as THREE from 'three';
import {
  MAP_D, MAP_W, type ProjectileState, type ShellId, type Side, type Terrain, type Vec3,
} from '../contract';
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
};

/** Width of each model in blocks, as seen from behind. */
const WIDTH: Record<ShotKind, number> = {
  lance: 0.3, boulder: 0.7, rooster: 0.5, shell: 0.38,
  beam: 0.3, bomb1910: 0.74, molotov: 0.3, fragment: 0.34,
};
const MIN_SHOT_PX = 11;
const MIN_MARKER_PX = 8;
const MARKER = 0.4;
/** Size of one pellet of a split shot next to a whole one. */
const PELLET = 0.65;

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
}

export function terrainTop(t: Terrain, x: number, z: number): number {
  const cx = Math.max(0, Math.min(MAP_W - 1, Math.floor(x)));
  const cz = Math.max(0, Math.min(MAP_D - 1, Math.floor(z)));
  return t.height[cz * MAP_W + cx];
}

export class Projectiles {
  readonly root = new THREE.Group();
  private live = new Map<number, Shot>();
  private free = new Map<ShotKind, Shot[]>();
  /** True while a fired shot is still in the machine: it is kept track of but not drawn. */
  loaded = false;
  private tick = 0;
  private voxels = pickQuality() === 'high';
  /** Animation frames per kind, shared by all shots of that kind. */
  private frames = new Map<AmmoKind, THREE.BufferGeometry[]>();

  constructor(private res: Res, private fx: Effects) {}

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
        pellet: false, spin: 0, trail: 0, seen: 0,
      };
      this.root.add(group);
    }
    shot.state = p;
    shot.group.visible = true;
    shot.shadow.visible = true;
    shot.spin = 0;
    shot.trail = 0;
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
  }

  update(
    list: ProjectileState[], terrain: Terrain, view: TerrainView, dt: number, time: number, scale: number,
    camera: THREE.Camera, viewHeight: number,
  ): void {
    this.tick++;
    for (const p of list) {
      let shot = this.live.get(p.id);
      if (!shot) {
        this.live.set(p.id, (shot = this.take(p.fragment ? 'fragment' : p.shell, p)));
        // Only a split shot puts several of one kind in the air for one side at once.
        shot.pellet = this.voxels && !p.fragment
          && list.some((o) => o !== p && !o.fragment && o.owner === p.owner && o.shell === p.shell);
      }
      shot.seen = this.tick;
      shot.group.visible = shot.shadow.visible = !this.loaded;
      const { x, y, z } = p.pos;
      const flat = Math.hypot(p.vel.x, p.vel.z);
      shot.group.position.set(x, y, z);
      const px = perPixel(camera, shot.group.position, viewHeight);
      const size = Math.max(shot.pellet ? scale * PELLET : scale, (MIN_SHOT_PX * px) / WIDTH[shot.kind]);
      shot.group.scale.setScalar(size);
      // A rolling bomb's position is on the ground: draw it resting there, not half sunk.
      if (p.rolling) shot.group.position.y += (WIDTH[shot.kind] / 2) * size;
      const yaw = Math.atan2(p.vel.x, p.vel.z);
      let pitch = -Math.atan2(p.vel.y, flat);
      if (p.rolling || shot.kind === 'boulder' || shot.kind === 'molotov' || shot.kind === 'fragment') {
        shot.spin += dt * (p.rolling ? flat / 0.35 : 7);
        pitch = shot.spin;
      }
      shot.group.rotation.set(pitch, yaw, 0);
      shot.shadow.position.set(x, view.shownTop(terrain, x, z) + 0.05, z);
      const marker = Math.max(MARKER, MIN_MARKER_PX * perPixel(camera, shot.shadow.position, viewHeight));
      shot.shadow.scale.set(marker, 0.04, marker);
      shot.glow.visible = p.proc;

      // The fuse spark blinks faster as the fuse runs out.
      const rate = p.fuse > 3 ? 4 : p.fuse > 1.5 ? 8 : 16;
      if (shot.spark) shot.spark.visible = Math.floor(time * rate) % 2 === 0;
      if (shot.body) {
        const frames = this.geometries(shot.kind as AmmoKind);
        const speed = shot.kind === 'bomb1910' ? rate : 10;
        shot.body.geometry = frames[Math.floor(time * speed) % frames.length];
      }

      if (!this.loaded) this.trail(shot, p, dt, px);
    }
    this.live.forEach((shot, id) => {
      if (shot.seen === this.tick) return;
      this.live.delete(id);
      this.release(shot);
    });
  }

  /** Head of light and what the shot leaves behind it: smoke, flames or feathers. */
  private trail(shot: Shot, p: ProjectileState, dt: number, px: number): void {
    const { x, y, z } = p.pos;
    const { glow } = this.fx;
    const fiery = shot.kind === 'molotov' || shot.kind === 'fragment';
    if (fiery) glow.sprite(x, y, z, Math.max(1.3, 20 * px), 0xff7a1e, 0.8);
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
   * The rooster of `owner` that has gone out of play since the last update(), as the rules left
   * it; the one closest to (x, z) if there are several. `list` is what is still in play.
   */
  stoppedRooster(list: ProjectileState[], owner: Side, x: number, z: number): ProjectileState | null {
    let best = Infinity;
    let found: ProjectileState | null = null;
    this.live.forEach(({ kind, state }) => {
      if (kind !== 'rooster' || state.owner !== owner || list.includes(state)) return;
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
