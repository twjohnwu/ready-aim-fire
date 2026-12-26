// Strings of coloured bulbs along the fronts of houses and across the streets between them. Drawing
// only: they hang where the terrain has walls, and go when a wall they hang on does. The bulbs of one
// colour are one instanced mesh, unlit, and twinkle together; nothing is uploaded while none come or go.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type Terrain } from '../contract';
import { OPEN_GROUND } from '../sim/terrain';
import { DX, DZ, hash, Style } from './buildings';
import type { Quality } from './quality';
import type { Res } from './res';
import type { TerrainView } from './terrain';

/** Bulbs on a map at most, and blocks between two of them. */
export const MAX_BULBS: Record<Quality, number> = { high: 480, low: 160 };
const SPACING: Record<Quality, number> = { high: 0.5, low: 1 };
const BULB = 0.15;
/** Height over the street of a string along a wall, and at most of one across a street. */
const WALL_LIFT = 2.6;
const STREET_LIFT = 5;
/** Distance of a string from its wall, how far it sags, and the width between two of its hooks. */
const OUT = 0.62;
const SAG = 0.22;
const HOOKS = 2;
/** Streets of this many cells are spanned, every so many cells. */
const NARROW = 3;
const WIDE = 10;
const EVERY = 6;

interface Strand {
  /** Cells of the walls it hangs on. */
  walls: number[];
  /** x, y, z of each bulb. */
  bulbs: number[];
  shown: boolean;
}

export class Lights {
  readonly root = new THREE.Group();
  private strands: Strand[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private colors: readonly number[] = [];
  private m = new THREE.Matrix4();

  constructor(private res: Res, private quality: Quality) {}

  /** Bulbs in the picture. */
  get live(): number {
    return this.meshes.reduce((n, mesh) => n + mesh.count, 0);
  }

  /** Hangs the strings of a new map; without colours it has none. */
  load(t: Terrain, view: TerrainView, colors: readonly number[] = []): void {
    this.strands = [];
    this.colors = colors;
    while (this.meshes.length < colors.length) this.addMesh();
    if (colors.length > 0) {
      let room = MAX_BULBS[this.quality];
      // Those across the streets first, the others from all over the map.
      const along = this.fronts(t, view).sort((a, b) => hash(a.walls[0]) - hash(b.walls[0]));
      for (const strand of [...this.crossings(t, view), ...along]) {
        const bulbs = strand.bulbs.length / 3;
        if (bulbs > room) continue;
        room -= bulbs;
        this.strands.push(strand);
      }
    }
    this.pack();
  }

  update(t: Terrain, view: TerrainView, time: number): void {
    if (this.strands.length === 0) return;
    let changed = false;
    for (const strand of this.strands) {
      const shown = strand.walls.every((i) => (
        view.buildings.intact(t, i) && !view.isCut(i % MAP_W, Math.floor(i / MAP_W))
      ));
      if (shown !== strand.shown) changed = true;
      strand.shown = shown;
    }
    if (changed) this.pack();
    this.colors.forEach((color, n) => {
      const bright = 0.7 + 0.3 * Math.sin(time * 2.4 + (n * Math.PI * 2) / this.colors.length);
      (this.meshes[n].material as THREE.MeshBasicMaterial).color.setHex(color).multiplyScalar(bright);
    });
  }

  private addMesh(): void {
    const { res, quality } = this;
    const material = res.own(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const mesh = res.own(new THREE.InstancedMesh(res.box, material, MAX_BULBS[quality]));
    mesh.frustumCulled = false; // instances change after the bounds are cached
    mesh.count = 0;
    this.meshes.push(mesh);
    this.root.add(mesh);
  }

  /** Writes the bulbs of the strings that are shown, the colours taking turns. */
  private pack(): void {
    for (const mesh of this.meshes) mesh.count = 0;
    for (const { bulbs, shown } of this.strands) {
      if (!shown) continue;
      for (let k = 0; k < bulbs.length; k += 3) {
        const mesh = this.meshes[(k / 3) % this.colors.length];
        mesh.setMatrixAt(mesh.count++, this.m.makeScale(BULB, BULB, BULB).setPosition(bulbs[k], bulbs[k + 1], bulbs[k + 2]));
      }
    }
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true;
  }

  private strand(walls: number[], long: number, at: (s: number) => [number, number, number]): Strand {
    const step = SPACING[this.quality];
    const bulbs: number[] = [];
    for (let s = step / 2; s < long; s += step) bulbs.push(...at(s));
    return { walls, bulbs, shown: true };
  }

  /** One string per side of a house that looks on a street or pavement. */
  private fronts(t: Terrain, view: TerrainView): Strand[] {
    const { buildings } = view;
    const strands: Strand[] = [];
    const faces = (i: number, side: number) => {
      const j = buildings.next(i, side);
      return j >= 0 && t.height[j] <= OPEN_GROUND && (t.kind[j] === Block.Road || t.kind[j] === Block.Concrete);
    };
    for (let side = 0; side < 4; side++) {
      const alongX = side > 1;
      const step = alongX ? 1 : MAP_W;
      const seen = new Uint8Array(t.height.length);
      for (let i = 0; i < seen.length; i++) {
        if (seen[i] || buildings.style[i] === Style.None || !faces(i, side)) continue;
        const walls: number[] = [];
        for (let j = i; j < seen.length && buildings.seed[j] === buildings.seed[i] && faces(j, side); j += step) {
          if (buildings.style[j] === Style.None || (alongX && walls.length > 0 && j % MAP_W === 0)) break;
          seen[j] = 1;
          walls.push(j);
        }
        const x = i % MAP_W;
        const z = Math.floor(i / MAP_W);
        strands.push(this.strand(walls, walls.length, (s) => {
          const y = OPEN_GROUND + WALL_LIFT - SAG * Math.sin((Math.PI * (s % HOOKS)) / HOOKS);
          return alongX ? [x + s, y, z + 0.5 + DZ[side] * OUT] : [x + 0.5 + DX[side] * OUT, y, z + s];
        }));
      }
    }
    return strands;
  }

  /** Strings from house to house over the streets, at even distances. */
  private crossings(t: Terrain, view: TerrainView): Strand[] {
    const { style } = view.buildings;
    const strands: Strand[] = [];
    for (const alongX of [true, false]) {
      const [lines, length] = alongX ? [MAP_D, MAP_W] : [MAP_W, MAP_D];
      for (let line = EVERY / 2; line < lines; line += EVERY) {
        const cell = (a: number) => (alongX ? line * MAP_W + a : a * MAP_W + line);
        let last = -1;
        for (let a = 0; a < length; a++) {
          const i = cell(a);
          if (style[i] === Style.None) {
            if (t.height[i] > OPEN_GROUND) last = -1; // a tree or cover in between
            continue;
          }
          const from = last;
          last = a;
          const gap = a - from - 1;
          if (from < 0 || gap < NARROW || gap > WIDE) continue;
          const top = Math.min(OPEN_GROUND + STREET_LIFT, t.height[cell(from)] - 0.5, t.height[i] - 0.5);
          strands.push(this.strand([cell(from), i], gap, (s) => {
            const y = top - gap * 0.4 * (s / gap) * (1 - s / gap);
            return alongX ? [from + 1 + s, y, line + 0.5] : [line + 0.5, y, from + 1 + s];
          }));
        }
      }
    }
    return strands;
  }
}
