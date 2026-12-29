// The sandstorm of a map: the sky and the air turn to sand, a little while it is on its way and nobody is spared once it is there.
// Drawn from the state: a hidden one is not seen before it begins.
import * as THREE from 'three';
import { MAP_D, MAP_W, type MatchState } from '../contract';
import { isStormy } from '../sim/sandstorm';
import type { Quality } from './quality';
import type { Res } from './res';
import type { Sky, SkyKind } from './sky';
import { WeatherView } from './weather';

const SAND = 0xc08a4c;
/** How much of it there is while it is only announced, and how much of the sky it takes when all of it is there. */
const COMING = 0.35;
const SKY_SHARE = 0.85;
/** Of the light of the sun it takes so much. */
const DIMMED = 0.45;
/** Seconds in which all of it comes or goes. */
const EASE = 2.5;
/** From high above: a veil of sand over all of the field, thin enough to see through, at a height over everything that stands. */
const VEIL = 0.22;
const VEIL_HIGH = 24;
/** It reaches so far past the field. */
const VEIL_PAST = 16;

/** What it turns to sand, and as it is without that. */
export interface Air { sky: Sky; fog: THREE.Fog; sun: THREE.DirectionalLight }

export class StormView {
  readonly mesh: THREE.Object3D;
  private readonly dust: WeatherView;
  private level = 0;
  private clear = { colour: new THREE.Color(), light: 1, kind: 'haze' as SkyKind };
  private colour = new THREE.Color();
  private sand = new THREE.Color(SAND);
  private veil: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  /** `still`: motion is to be reduced, so the sand hangs in the air. */
  constructor(res: Res, private air: Air, quality: Quality, private still: () => boolean = () => false) {
    this.dust = new WeatherView(res, quality);
    this.mesh = this.dust.mesh;
    this.mesh.name = 'sandstorm';
    this.veil = new THREE.Mesh(res.box, res.own(new THREE.MeshBasicMaterial({ color: SAND, transparent: true, depthWrite: false })));
    this.veil.name = 'veil';
    this.veil.scale.set(MAP_W + 2 * VEIL_PAST, 0.01, MAP_D + 2 * VEIL_PAST);
    this.veil.position.set(MAP_W / 2, VEIL_HIGH, MAP_D / 2);
    this.veil.visible = false;
    this.mesh.add(this.veil);
  }

  /** The most of it that this state has. */
  private wanted(state: Pick<MatchState, 'storm' | 'turnNumber'>): number {
    if (!state.storm) return 0;
    return isStormy(state) ? 1 : state.storm.hidden ? 0 : COMING;
  }

  /** A new match, or one taken over, of a map with this air when it is clear. */
  load(state: MatchState, sky: number, light: number, kind: SkyKind): void {
    this.clear.colour.setHex(sky);
    Object.assign(this.clear, { light, kind });
    this.dust.set(state.storm === undefined ? 'clear' : 'sandstorm');
    this.level = this.wanted(state);
    this.draw();
  }

  /** Once a frame. */
  update(state: MatchState, dt: number, camera: THREE.Camera, time: number): void {
    const to = this.wanted(state);
    if (to !== this.level) {
      this.level = to > this.level ? Math.min(to, this.level + dt / EASE) : Math.max(to, this.level - dt / EASE);
      this.draw();
    }
    // From the barrel the air itself has turned to sand.
    this.veil.visible = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    if (this.level > 0) this.dust.update(camera, this.still() ? 0 : time);
  }

  private draw(): void {
    const { level, clear, air: { sky, fog, sun } } = this;
    this.colour.copy(clear.colour).lerp(this.sand, level * SKY_SHARE);
    sky.set(this.colour.getHex(), clear.kind);
    fog.color.copy(this.colour);
    sun.intensity = clear.light * (1 - level * DIMMED);
    this.mesh.visible = level > 0;
    this.dust.strength(level);
    this.veil.material.opacity = VEIL * level;
  }
}
