// What is left of a building that fell and lies as columns in the rules: the picture has flat rubble there and the pieces of the theme's model
// on it, each cell of them as high as its column still is. A column that is no longer of the piece's own block (the rubble of one destroyed) is
// left to the terrain.
import * as THREE from 'three';
import { Block, MAP_W } from '../contract';
import type { MatchState, SimEvent, Terrain } from '../contract';
import { OPEN_GROUND as GROUND } from '../sim/terrain';
import { object } from './kit';
import type { Part } from './kit/model';
import type { Res } from './res';
import { skin } from './skins';
import { THEMES } from './themes';

type Change = Extract<SimEvent, { type: 'terrainChanged' }>;

/** A cell that a piece comes to lie on, what of the model is over it, and how high the column of the rules stands there; 0 while none of the piece does. */
interface Cell { x: number; z: number; kind: Block; core: number; parts: Part[]; high: number }

/**
 * The model does not reach the rules' height everywhere, and a shot stops at that in all of the cell: so each cell has a section that does,
 * so far inside its sides and under its top that no face of it lies in one of the model's.
 */
const INSET = 0.15625;
const UNDER = 0.03125;

export class ToppledView {
  readonly root = new THREE.Group();
  private cells = new Map<number, Cell>();

  /** For the parts that are lit from within (tag 'lit'). */
  private glow: THREE.Material;

  constructor(private res: Res, private fine: boolean) {
    this.root.name = 'toppled';
    this.glow = res.own(new THREE.MeshBasicMaterial({ vertexColors: true }));
  }

  /** Frees the model; there is none until the next match. */
  clear(): void {
    this.drop();
    this.cells.clear();
  }

  /** A new match, or one taken over; returns the terrain as the picture has it. */
  load({ map }: Pick<MatchState, 'map'>, terrain: Terrain): Terrain {
    this.clear();
    for (const { area: [x0, x1, z0, z1], kind, core, parts } of THEMES[map].toppled ?? []) {
      const all = parts(this.fine);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const over = all.flatMap((p) => {
          const piece: Part = { ...p, x0: Math.max(p.x0, x), x1: Math.min(p.x1, x + 1), z0: Math.max(p.z0, z), z1: Math.min(p.z1, z + 1) };
          return piece.x1 > piece.x0 && piece.z1 > piece.z0 ? [piece] : [];
        });
        this.cells.set(z * MAP_W + x, { x, z, kind, core, parts: over, high: 0 });
      }
    }
    if (this.cells.size === 0) return terrain;
    const [height, kind] = [terrain.height.slice(), terrain.kind.slice()];
    for (const [cell, one] of this.cells) {
      one.high = standing(one, height[cell], kind[cell]);
      if (one.high > 0) [height[cell], kind[cell]] = [GROUND, Block.Rubble];
    }
    this.build();
    return { ...terrain, height, kind };
  }

  /** This change as it is seen: with flat rubble where a piece lies. */
  seen(change: Change): Change {
    if (!change.cells.some((cell) => this.cells.has(cell))) return change;
    const seen = { ...change, height: [...change.height], kind: [...change.kind] };
    change.cells.forEach((cell, i) => {
      const one = this.cells.get(cell);
      if (!one) return;
      one.high = standing(one, change.height[i], change.kind[i]);
      if (one.high > 0) [seen.height[i], seen.kind[i]] = [GROUND, Block.Rubble];
    });
    this.build();
    return seen;
  }

  private drop(): void {
    this.root.traverse((node) => {
      if (node instanceof THREE.Mesh) this.res.release(node.geometry as THREE.BufferGeometry);
    });
    this.root.clear();
  }

  private build(): void {
    this.drop();
    const parts = [...this.cells.values()].flatMap(({ x, z, core, parts, high }) => {
      if (high === 0) return [];
      const section: Part = { x0: x + INSET, x1: x + 1 - INSET, y0: 0, y1: high - UNDER, z0: z + INSET, z1: z + 1 - INSET, side: skin(core, 1), roof: skin(core, 1) };
      return [section, ...parts].flatMap((p) => (p.y0 < high ? [{ ...p, y0: GROUND + p.y0, y1: GROUND + Math.min(p.y1, high) }] : []));
    });
    for (const lit of [false, true]) {
      const some = parts.filter(({ tag }) => (tag === 'lit') === lit);
      if (some.length === 0) continue;
      const one = object(this.res, { parts: some });
      if (lit) (one.children[0] as THREE.Mesh).material = this.glow;
      this.root.add(one);
    }
  }
}

/** How high over open ground what lies here still stands, as the rules have the column. */
function standing({ kind }: Cell, height: number, is: number): number {
  return is === kind ? Math.max(0, height - GROUND) : 0;
}
