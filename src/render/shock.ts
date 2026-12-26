// Mjölnir's shock: arcs that run out along the ground to the radius of the shock and up into a low
// dome over it, with a flash and sparks. Short, at the speed of the match, and it holds nothing up.
import * as THREE from 'three';
import type { Vec3 } from '../contract';
import { Arcs } from './arcs';
import type { Effects } from './effects';
import type { Glow } from './glow';
import type { Quality } from './quality';
import type { Res } from './res';

/** The effects a shock borrows. */
export type ShockFx = { glow: Pick<Glow, 'ember' | 'sprite'> };

/** Shocks in the picture at once (a split shot makes several), pieces of the ring, and ribs of the dome. */
const SHAPE: Record<Quality, { bursts: number; ring: number; ribs: number; pieces: number }> = {
  high: { bursts: 6, ring: 32, ribs: 8, pieces: 6 },
  low: { bursts: 3, ring: 18, ribs: 4, pieces: 4 },
};
const cap = ({ bursts, ring, ribs, pieces }: (typeof SHAPE)[Quality]) => bursts * (ring + ribs * pieces);
export const SHOCK_CAP: Record<Quality, number> = { high: cap(SHAPE.high), low: cap(SHAPE.low) };
const SPARKS: Record<Quality, number> = { high: 30, low: 10 };
export const SHOCK_SECONDS = 0.7;
/** Seconds in which it reaches its radius. */
const OUT = 0.25;
/** How high the dome is, as a share of the radius. */
const DOME = 0.45;
const SPARK = [0xffffff, 0x9fd8ff, 0x5aa8ff];
const GLOW = 0x8fd0ff;

/** The height of the ground as it is drawn. */
type Floor = (x: number, z: number) => number;

interface Burst { age: number; x: number; y: number; z: number; radius: number; floor: Floor }

const jitter = (width: number) => (Math.random() - 0.5) * width;

export class Shock {
  readonly root = new THREE.Group();
  private arcs: Arcs;
  private bursts: Burst[];
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();

  constructor(res: Res, private fx: ShockFx, private quality: Quality) {
    this.arcs = new Arcs(res, this.root, SHOCK_CAP[quality]);
    this.bursts = Array.from({ length: SHAPE[quality].bursts }, () => ({
      age: Infinity, x: 0, y: 0, z: 0, radius: 0, floor: () => 0,
    }));
  }

  /** Pieces of arc in the picture. */
  get live(): number {
    return this.arcs.live;
  }

  clear(): void {
    for (const burst of this.bursts) burst.age = Infinity;
    this.arcs.clear();
  }

  /** A shock at `pos`. When all rings are in use the oldest gives way, but none that is still running out. */
  strike(pos: Vec3, radius: number, floor: Floor): void {
    const oldest = this.bursts.reduce((a, b) => (b.age > a.age ? b : a)); // a free one is older than any
    if (oldest.age >= OUT) Object.assign(oldest, { age: 0, x: pos.x, y: pos.y, z: pos.z, radius, floor });
    for (let i = 0; i < SPARKS[this.quality]; i++) {
      const a = Math.random() * Math.PI * 2;
      const speed = 4 + Math.random() * 9;
      this.fx.glow.ember(
        pos.x, pos.y + 0.3, pos.z, Math.cos(a) * speed, 1 + Math.random() * 4, Math.sin(a) * speed,
        0.25 + Math.random() * 0.35, 0.16, SPARK[i % SPARK.length], 9, this.quality === 'high',
      );
    }
  }

  /** Once a frame, between the glow's begin() and end(); `zoom` widens the arcs for the view from high above. */
  update(dt: number, zoom: number): void {
    this.arcs.clear();
    for (const burst of this.bursts) {
      burst.age += dt;
      if (burst.age < SHOCK_SECONDS) this.draw(burst, zoom);
    }
    this.arcs.commit();
  }

  private draw(burst: Burst, zoom: number): void {
    const { age, x, y, z, radius } = burst;
    const { ring, ribs, pieces } = SHAPE[this.quality];
    const reach = radius * Math.min(1, age / OUT);
    const left = 1 - age / SHOCK_SECONDS;
    this.fx.glow.sprite(x, y + 0.5, z, 3 + 2 * reach, GLOW, 0.8 * left);
    // Thinner as it dies.
    const width = zoom * Math.min(1, left * 2);
    for (let i = 0; i <= ring; i++) {
      // The ring closes on the point it began at.
      this.rim(burst, ((i % ring) / ring) * Math.PI * 2, reach);
      if (i > 0) this.arcs.piece(this.from, this.to, width);
      this.from.copy(this.to);
    }
    const turn = Math.random() * 0.2;
    for (let i = 0; i < ribs; i++) {
      const a = (i / ribs) * Math.PI * 2 + turn;
      this.from.set(x, y + radius * DOME * (reach / radius), z);
      for (let j = 1; j <= pieces; j++) {
        const k = j / pieces;
        if (j === pieces) this.rim(burst, a, reach);
        else {
          const out = reach * Math.sin((k * Math.PI) / 2);
          this.to.set(
            x + Math.sin(a) * out + jitter(0.5), y + reach * DOME * Math.cos((k * Math.PI) / 2) + jitter(0.4),
            z + Math.cos(a) * out + jitter(0.5),
          );
        }
        this.arcs.piece(this.from, this.to, width);
        this.from.copy(this.to);
      }
    }
  }

  /** Puts `to` on the edge of a shock, just above the ground there. */
  private rim({ x, z, floor }: Burst, a: number, reach: number): void {
    const px = x + Math.sin(a) * (reach + jitter(0.3));
    const pz = z + Math.cos(a) * (reach + jitter(0.3));
    this.to.set(px, floor(px, pz) + 0.15 + Math.random() * 0.35, pz);
  }
}
