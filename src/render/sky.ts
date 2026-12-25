// The sky: one screen-filling triangle behind everything, with a vertical gradient and drifting
// blocky clouds. The horizon colour is the fog colour, so the distance fades into it.
import * as THREE from 'three';
import type { Res } from './res';

const VERTEX = `varying vec3 vRay;
void main() {
  mat4 back = inverse(projectionMatrix);
  vec4 near = back * vec4(position.xy, -1.0, 1.0);
  vec4 far = back * vec4(position.xy, 1.0, 1.0);
  // The same for the perspective and the orthographic camera.
  vRay = transpose(mat3(viewMatrix)) * (far.xyz / far.w - near.xyz / near.w);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const FRAGMENT = `uniform vec3 horizon;
uniform vec3 zenith;
uniform vec3 cloudColor;
/** Share of the sky's patches that hold a cloud. */
uniform float cover;
uniform float time;
varying vec3 vRay;
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
void main() {
  vec3 ray = normalize(vRay);
  vec3 color = mix(horizon, zenith, pow(clamp(ray.y * 1.8, 0.0, 1.0), 0.7));
  // Below the horizon the haze darkens a little towards straight down.
  color *= 1.0 - 0.2 * smoothstep(0.05, 0.8, -ray.y);
  if (ray.y > 0.02) {
    vec2 p = ray.xz / (ray.y + 0.12) * 3.0 + vec2(time * 0.04, time * 0.03);
    vec2 block = floor(p * 2.0);
    // A few large patches, broken up into blocks at their edges.
    float patchy = hash(floor(block / 5.0));
    vec2 inside = abs(fract(block / 5.0) - 0.4);
    float cloud = step(1.0 - cover, patchy) * step(inside.x + inside.y * 1.6, 0.35 + hash(block) * 0.4);
    color = mix(color, cloudColor, cloud * 0.85 * smoothstep(0.02, 0.14, ray.y));
  }
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;

export type SkyKind = 'clear' | 'overcast' | 'haze';

/** Tint of the zenith over the horizon, cloud cover, and how far clouds are whiter than the horizon. */
const SKIES: Record<SkyKind, { deepen: [number, number, number]; cover: number; white: number }> = {
  clear: { deepen: [0.4, 0.58, 0.92], cover: 0.28, white: 0.75 },
  overcast: { deepen: [0.68, 0.7, 0.74], cover: 0.8, white: 0.22 },
  haze: { deepen: [0.82, 0.7, 0.6], cover: 0.12, white: 0.35 },
};

export class Sky {
  readonly mesh: THREE.Mesh;
  private uniforms = {
    horizon: { value: new THREE.Color() },
    zenith: { value: new THREE.Color() },
    cloudColor: { value: new THREE.Color() },
    cover: { value: 0 },
    time: { value: 0 },
  };
  private tint = new THREE.Color();
  private white = new THREE.Color(0xffffff);

  constructor(res: Res) {
    const shape = res.own(new THREE.BufferGeometry());
    shape.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const material = res.own(new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthWrite: false,
    }));
    this.mesh = new THREE.Mesh(shape, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1; // after the other solid things, so only open sky is shaded
  }

  set(horizon: number, kind: SkyKind): void {
    const { deepen, cover, white } = SKIES[kind];
    this.uniforms.horizon.value.setHex(horizon);
    this.uniforms.zenith.value.setHex(horizon).multiply(this.tint.setRGB(...deepen));
    this.uniforms.cloudColor.value.setHex(horizon).lerp(this.white, white);
    this.uniforms.cover.value = cover;
  }

  update(dt: number): void {
    this.uniforms.time.value += dt;
  }
}
