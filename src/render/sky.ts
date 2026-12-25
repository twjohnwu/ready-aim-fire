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
    float cloud = step(0.72, patchy) * step(inside.x + inside.y * 1.6, 0.35 + hash(block) * 0.4);
    vec3 white = mix(horizon, vec3(1.0), 0.75);
    color = mix(color, white, cloud * 0.85 * smoothstep(0.02, 0.14, ray.y));
  }
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;

export class Sky {
  readonly mesh: THREE.Mesh;
  private uniforms = {
    horizon: { value: new THREE.Color() },
    zenith: { value: new THREE.Color() },
    time: { value: 0 },
  };
  private deepen = new THREE.Color(0.4, 0.58, 0.92);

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

  set(horizon: number): void {
    this.uniforms.horizon.value.setHex(horizon);
    this.uniforms.zenith.value.setHex(horizon).multiply(this.deepen);
  }

  update(dt: number): void {
    this.uniforms.time.value += dt;
  }
}
