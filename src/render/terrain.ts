// Terrain: one instanced column per cell, plus instanced trunks, leaf cubes and water.
import * as THREE from 'three';
import { Block, MAP_D, MAP_W, type Terrain } from '../contract';
import type { Res } from './res';

const CELLS = MAP_W * MAP_D;

const COLORS: Record<Block, number> = {
  [Block.Grass]: 0x6fae4a,
  [Block.Dirt]: 0x8c6440,
  [Block.Sand]: 0xdcc58c,
  [Block.Stone]: 0x8b8f94,
  [Block.Road]: 0x4a4d55,
  [Block.Rail]: 0x756d62,
  [Block.Wood]: 0x9c6b3c,
  [Block.Leaf]: 0x3c7c34,
  [Block.Brick]: 0xa85342,
  [Block.Concrete]: 0xb5b3aa,
  [Block.Metal]: 0x7f91a6,
  [Block.Water]: 0x2f6fb5,
  [Block.Scorched]: 0x332a25,
};

/** Fixed per-cell noise in [0, 1), so a rebuilt cell keeps its shade. */
function noise(i: number): number {
  return ((Math.imul(i + 1, 2654435761) >>> 8) % 1000) / 1000;
}

export class TerrainView {
  readonly group = new THREE.Group();
  private ground: THREE.InstancedMesh;
  private trunks: THREE.InstancedMesh;
  private leaves: THREE.InstancedMesh;
  private water: THREE.InstancedMesh;
  private m = new THREE.Matrix4();
  private color = new THREE.Color();

  constructor(res: Res) {
    const make = (mat: THREE.Material) => {
      const mesh = res.own(new THREE.InstancedMesh(res.box, mat, CELLS));
      mesh.frustumCulled = false; // instances change after the bounds are cached
      this.group.add(mesh);
      return mesh;
    };
    const lit = res.own(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.ground = make(lit);
    this.trunks = make(lit);
    this.leaves = make(lit);
    this.water = make(res.own(new THREE.MeshLambertMaterial({
      color: 0x4a9be0, transparent: true, opacity: 0.6, depthWrite: false,
    })));
    // A dark plinth so the map edge does not float in the sky.
    res.cube(this.group, res.solid(0x3b3028), MAP_W + 0.6, 1, MAP_D + 0.6, MAP_W / 2, -0.55, MAP_D / 2);
  }

  load(t: Terrain): void {
    for (let i = 0; i < CELLS; i++) this.setCell(t, i);
    this.flush();
  }

  update(t: Terrain, cells: number[]): void {
    for (const i of cells) if (i >= 0 && i < CELLS) this.setCell(t, i);
    this.flush();
  }

  private place(
    mesh: THREE.InstancedMesh, i: number,
    w: number, h: number, x: number, y: number, z: number, color: number, shade: number,
  ): void {
    this.m.makeScale(w, h, w).setPosition(x, y, z);
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, this.color.setHex(color).multiplyScalar(shade));
  }

  private hide(mesh: THREE.InstancedMesh, i: number): void {
    this.m.makeScale(0, 0, 0);
    mesh.setMatrixAt(i, this.m);
  }

  private setCell(t: Terrain, i: number): void {
    const x = (i % MAP_W) + 0.5;
    const z = Math.floor(i / MAP_W) + 0.5;
    const h = t.height[i];
    const kind = t.kind[i] as Block;
    const crater = t.crater[i] === 1;
    const n = noise(i);
    // Higher columns are lighter so height reads in the straight-down view.
    const shade = (0.9 + n * 0.16) * (1 + Math.max(-3, Math.min(h - 3, 8)) * 0.07);

    this.hide(this.trunks, i);
    this.hide(this.leaves, i);
    this.hide(this.water, i);

    let top = h;
    let color = COLORS[kind] ?? COLORS[Block.Stone];
    if (crater) color = n > 0.5 ? COLORS[Block.Scorched] : 0x4a3a2c;

    if (kind === Block.Leaf && !crater) {
      top = Math.min(3, Math.max(h - 1, 0));
      color = COLORS[Block.Grass];
      const trunkH = Math.max(h - top - 0.6, 0.2);
      this.place(this.trunks, i, 0.34, trunkH, x, top + trunkH / 2, z, COLORS[Block.Wood], 0.8);
      this.place(this.leaves, i, 0.96, 1.2, x, h - 0.6, z, COLORS[Block.Leaf], 0.85 + n * 0.3);
    } else if (kind === Block.Water && !crater) {
      top = Math.max(h - 0.6, 0.1);
      color = COLORS[Block.Sand];
      this.m.makeScale(1, 0.1, 1).setPosition(x, Math.max(h - 0.15, 0.25), z);
      this.water.setMatrixAt(i, this.m);
      this.water.setColorAt(i, this.color.setScalar(0.9 + n * 0.2));
    }

    if (top <= 0) this.hide(this.ground, i);
    else {
      const bed = kind === Block.Water && !crater ? 0.6 : shade;
      this.place(this.ground, i, 1, top, x, top / 2, z, color, bed);
    }
  }

  private flush(): void {
    for (const mesh of [this.ground, this.trunks, this.leaves, this.water]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
