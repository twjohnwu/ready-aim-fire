// Block textures, painted in code into one array texture, and the materials that pick a layer
// per face. A texture repeats once per block; alpha below 255 marks glowing (lit window) pixels.
import * as THREE from 'three';
import type { Res } from './res';

export const TILE_SIZE = 16;

export const enum Tile {
  GrassTop, GrassSide, Dirt, Sand, Stone, Road, RoadDashX, RoadDashZ, RoadSide, RailTop, Gravel,
  Planks, Leaf, Bark, Brick, Concrete, Metal, Water, Scorched,
  // A lit variant follows each window tile.
  Brownstone, BrownstoneLit, Deco, DecoLit, Glass, GlassLit,
  Louvre, Roof, Plain, Char, Count,
}

type Paint = (x: number, y: number) => number;

/** Fixed noise in [0, 1) per pixel and tile. */
function speck(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Random speckle of a few close shades. */
function grain(seed: number, shades: number[]): Paint {
  return (x, y) => shades[Math.floor(speck(x, y, seed) * shades.length)];
}

/** Courses of blocks `w` by `h` pixels, every other row shifted, with mortar between. */
function courses(seed: number, w: number, h: number, mortar: number, shades: number[]): Paint {
  return (x, y) => {
    const row = Math.floor(y / h);
    const sx = x + (row % 2) * (w >> 1);
    if (y % h === 0 || sx % w === 0) return mortar;
    return shades[Math.floor(speck(Math.floor((sx % TILE_SIZE) / w), row, seed) * shades.length)];
  };
}

const GRASS = [0x6fae4a, 0x66a343, 0x79b852, 0x5f9a3e];
const DIRT = [0x8c6440, 0x825c3a, 0x966e48, 0x765232];
const ASPHALT = [0x4a4d55, 0x45484f, 0x50535b];
const PLANKS = [0x9c6b3c, 0x94643a, 0xa57443];
const STONE = [0x8b8f94, 0x83878c, 0x94989d];

const road = grain(5, ASPHALT);
/** y = 0 is the bottom row of a side face. */
const grassSide: Paint = (x, y) => (y >= TILE_SIZE - 2 - Math.floor(speck(x, 0, 31) * 4) ? grain(1, GRASS)(x, y) : grain(2, DIRT)(x, y));

const brownstoneWall = courses(20, 6, 3, 0x9a7564, [0x8e4434, 0x843d2f, 0x994c3a, 0x7a3a2e]);
function brownstone(lit: boolean): Paint {
  return (x, y) => {
    const wx = x % 8;
    if (wx >= 2 && wx <= 5) {
      if (y >= 12 && y <= 13) return 0xc9b79c; // stone lintel
      if (y === 3) return 0xbba88c; // sill
      if (y > 3 && y < 12) {
        if (wx === 2 || wx === 5 || y === 8) return 0xd8d2c4;
        return lit && x < 8 ? (y > 8 ? 0xffd774 : 0xf5bd55) : y > 8 ? 0x39475a : 0x2b3543;
      }
    }
    return brownstoneWall(x, y);
  };
}

const limestone = grain(22, [0xcfc3a6, 0xc9bda0, 0xd6cab0]);
function deco(lit: boolean): Paint {
  return (x, y) => {
    const wx = x % 8;
    if (wx === 0 || wx === 7) return 0xddd2b9; // projecting pier
    if (wx >= 2 && wx <= 5) {
      if (y < 4) return y === 1 ? 0x8d8370 : 0xa79c85; // spandrel
      if (wx === 4) return 0x8d8370;
      return lit && x >= 8 ? (y > 9 ? 0xffe08a : 0xf2c263) : y > 11 ? 0x4a5668 : 0x333c4c;
    }
    return limestone(x, y);
  };
}

function glass(lit: boolean): Paint {
  return (x, y) => {
    if (y === 0 || x % 8 === 0) return 0x9fb4bd; // mullion
    if (y === 1) return 0x2c5560;
    if (lit && x > 8 && y > 6) return y > 11 ? 0xffe9a8 : 0xf4cf7a;
    // A diagonal reflection across the pane.
    const d = (x + y) % 16;
    return d < 3 ? 0x86c3cc : y > 9 ? 0x55a0ae : d < 9 ? 0x468c9c : 0x3b7b8d;
  };
}

/** Paints and glow of each layer, in Tile order. */
const PAINTS: Paint[] = [
  grain(1, GRASS),
  grassSide,
  grain(2, DIRT),
  grain(3, [0xdcc58c, 0xd4bc82, 0xe5cf98, 0xcbb279]),
  // Stone with two cracks.
  (x, y) => ((x + Math.floor(speck(0, y, 4) * 2) === 5 && y > 6) || (y === 5 + (x >> 2) && x > 7) ? 0x5f6368 : grain(4, STONE)(x, y)),
  road,
  (x, y) => (y >= 7 && y <= 8 && x >= 3 && x <= 10 ? 0xb9b48a : road(x, y)),
  (x, y) => (x >= 7 && x <= 8 && y >= 3 && y <= 10 ? 0xb9b48a : road(x, y)),
  (x, y) => (y >= 13 ? road(x, y) : grain(6, [0x6c6a66, 0x5f5d59, 0x777570])(x, y)),
  (x, y) => {
    if (x === 7 || x === 8) return x === 7 ? 0xc6c9cf : 0x80848c; // rail
    if (y % 5 < 2) return y % 5 === 1 ? 0x6e4f33 : 0x5a3f29; // sleeper
    return grain(7, [0x756d62, 0x68615a, 0x847c70, 0x5d574f])(x, y);
  },
  grain(8, [0x756d62, 0x68615a, 0x847c70, 0x5d574f]),
  (x, y) => (y % 4 === 0 || (x === ((y >> 2) * 7 + 3) % 16) ? 0x6b4726 : grain(9, PLANKS)(x >> 2, y)),
  grain(10, [0x3c7c34, 0x32692c, 0x4a8f3e, 0x2b5c27]),
  (x, y) => grain(11, [0x7a5330, 0x6a4628, 0x855c37, 0x543720])(x, y >> 2),
  courses(12, 8, 4, 0xc4aa9a, [0xa85342, 0x9c4b3c, 0xb45e4a, 0x93463a]),
  (x, y) => (x === 0 || y === 0 ? 0x8f8d85 : grain(13, [0xb5b3aa, 0xadaba2, 0xbdbbb2])(x, y)),
  (x, y) => {
    if (x % 8 === 0 || y % 8 === 0) return 0x5f7086;
    const rx = x % 8;
    const ry = y % 8;
    if ((rx === 2 || rx === 6) && (ry === 2 || ry === 6)) return 0xc3d0de; // rivet
    return grain(14, [0x7f91a6, 0x788a9f, 0x879aaf])(x, y);
  },
  (x, y) => ((y + Math.floor(speck(x >> 2, 0, 15) * 3)) % 6 === 0 ? 0x86c4f2 : grain(15, [0x4a9be0, 0x4292d8, 0x55a5e8])(x, y)),
  grain(16, [0x332a25, 0x261f1b, 0x40352d, 0x4a3a2c]),
  brownstone(false),
  brownstone(true),
  deco(false),
  deco(true),
  glass(false),
  glass(true),
  (x, y) => (y % 4 < 2 ? 0x3d4a52 : x % 8 === 0 ? 0x9aa9b0 : 0x6d7d86),
  grain(17, [0x68645f, 0x5c5955, 0x736f69]),
  grain(18, [0xffffff, 0xf4f4f4, 0xe9e9e9]),
  // Charred: black and ash, with a few dull red coals.
  (x, y) => (speck(x, y, 40) > 0.95 ? 0x7a2e14 : grain(19, [0x1c1613, 0x120e0c, 0x29201b, 0x3b332d])(x, y)),
];

/** Pixels painted this colour in a lit window glow. */
const GLOW = new Set([0xffd774, 0xf5bd55, 0xffe08a, 0xf2c263, 0xffe9a8, 0xf4cf7a]);

export function paintTiles(): THREE.DataArrayTexture {
  const data = new Uint8Array(TILE_SIZE * TILE_SIZE * 4 * Tile.Count);
  let o = 0;
  for (let layer = 0; layer < Tile.Count; layer++) {
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const c = PAINTS[layer](x, y);
        data[o++] = c >> 16;
        data[o++] = (c >> 8) & 255;
        data[o++] = c & 255;
        data[o++] = GLOW.has(c) ? 90 : 255;
      }
    }
  }
  const tex = new THREE.DataArrayTexture(data, TILE_SIZE, TILE_SIZE, Tile.Count);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Faces are told apart by the box normal. The texture position comes from the instance's scale
// and place only, so the lean of a swaying crown does not make its texture swim.
const VERTEX_HEAD = `attribute vec4 aTile;
varying vec4 vTile;
varying vec3 vAt;
varying vec3 vFace;
varying float vRoof;
`;
const VERTEX_BODY = `#include <begin_vertex>
vTile = aTile;
vFace = normal;
vAt = instanceMatrix[3].xyz + position * vec3(length(instanceMatrix[0].xyz), instanceMatrix[1].y, length(instanceMatrix[2].xyz));
vRoof = instanceMatrix[3].y + 0.5 * instanceMatrix[1].y;
`;
const FRAGMENT_HEAD = `uniform highp sampler2DArray tiles;
varying vec4 vTile;
varying vec3 vAt;
varying vec3 vFace;
varying float vRoof;
`;
// aTile: layer of the top face, of the side in the topmost block, of the side below it, and
// the share of blocks whose windows are lit.
const FRAGMENT_BODY = `
vec2 tileUv;
float layer;
if (vFace.y > 0.5) {
  tileUv = vAt.xz;
  layer = vTile.x;
} else {
  tileUv = vec2(abs(vFace.x) > 0.5 ? vAt.z : vAt.x, vAt.y);
  layer = vAt.y > vRoof - 1.0 ? vTile.y : vTile.z;
  if (vTile.w > 0.0) {
    vec3 block = floor(vAt - vFace * 0.5);
    if (fract(sin(dot(block, vec3(12.9898, 78.233, 37.719))) * 43758.5453) < vTile.w) layer += 1.0;
  }
}
vec4 texel = texture(tiles, vec3(tileUv, floor(layer + 0.5)));
diffuseColor.rgb *= texel.rgb;
`;

/** A lit material whose instances carry an `aTile` attribute. */
export function tiledMaterial(
  res: Res, tiles: THREE.DataArrayTexture, params: THREE.MeshLambertMaterialParameters = {},
): THREE.MeshLambertMaterial {
  const material = res.own(new THREE.MeshLambertMaterial({ color: 0xffffff, ...params }));
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tiles = { value: tiles };
    shader.vertexShader = VERTEX_HEAD + shader.vertexShader.replace('#include <begin_vertex>', VERTEX_BODY);
    shader.fragmentShader = FRAGMENT_HEAD + shader.fragmentShader
      .replace('#include <map_fragment>', FRAGMENT_BODY)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += texel.rgb * (1.0 - texel.a) * 1.5;');
  };
  return material;
}

// ---------- fine voxels ----------

/** Vertex positions of voxel meshes are whole numbers of this fraction of a block. */
export const VERTEX_UNIT = 1 / 16;
/** Bits of a face's look: it shines by itself; it twinkles like water. */
export const FACE_GLOW = 4;
export const FACE_GLINT = 8;

// aColor: sRGB tint and opacity. aFace: texture layer, face direction (0..5: +x -x +y -y +z -z),
// shade spread in the low 2 bits with FACE_GLOW and FACE_GLINT, share of the wind's lean.
const VOXEL_VERTEX_HEAD = `attribute vec4 aColor;
attribute vec4 aFace;
uniform float uTime;
uniform vec3 uWind;
varying vec4 vTint;
varying vec3 vAt;
varying vec3 vFace;
varying vec2 vLook;
`;
const VOXEL_VERTEX_NORMAL = `
float side = 1.0 - 2.0 * mod(aFace.y, 2.0);
vec3 objectNormal = aFace.y < 1.5 ? vec3(side, 0.0, 0.0) : aFace.y < 3.5 ? vec3(0.0, side, 0.0) : vec3(0.0, 0.0, side);
`;
// The lean varies smoothly with the place, so faces that meet stay together; it is within
// -0.5 .. 1, so the reach of a crown is bounded.
const VOXEL_VERTEX_BODY = `#include <begin_vertex>
vTint = aColor;
vLook = aFace.xz;
vFace = objectNormal;
vAt = position * ${VERTEX_UNIT};
if (aFace.w > 0.0) {
  float gust = pow(max(0.0, sin(dot(vAt.xz, uWind.xy) * 0.11 - uTime * 1.1)), 8.0);
  float lean = sin(uTime * 1.7 + vAt.x * 0.35 + vAt.z * 0.5) * 0.5 + gust * 0.5;
  transformed.xz += uWind.xy * (lean * uWind.z * aFace.w / 255.0 / ${VERTEX_UNIT});
}
`;
const VOXEL_FRAGMENT_HEAD = `uniform highp sampler2DArray tiles;
uniform float uTime;
varying vec4 vTint;
varying vec3 vAt;
varying vec3 vFace;
varying vec2 vLook;
`;
// Each voxel takes one of four close shades by its position, so merged faces still read as
// voxels. The shades fade out where a voxel is about a pixel wide, or they would shimmer.
const VOXEL_FRAGMENT_BODY = `
vec3 voxel = floor(vAt * 4.0 - vFace * 0.5);
vec3 mixed = fract(voxel * 0.1031);
mixed += dot(mixed, mixed.zyx + 31.32);
float pick = fract((mixed.x + mixed.y) * mixed.z);
vec3 step3 = fwidth(vAt * 4.0);
float near = 1.0 - smoothstep(0.35, 1.1, max(step3.x, max(step3.y, step3.z)));
int look = int(vLook.y + 0.5);
float shade = (floor(pick * 4.0) - 1.5) * float(look & 3) * 0.035;
if ((look & ${FACE_GLINT}) != 0) shade += 0.22 * max(0.0, sin(uTime * 1.5 + pick * 6.2832)) - 0.06;
vec2 tileUv = abs(vFace.y) > 0.5 ? vAt.xz : vec2(abs(vFace.x) > 0.5 ? vAt.z : vAt.x, vAt.y);
vec4 texel = texture(tiles, vec3(tileUv, floor(vLook.x + 0.5)));
diffuseColor.rgb *= texel.rgb * pow(vTint.rgb, vec3(2.2)) * (1.0 + shade * near);
diffuseColor.a *= vTint.a;
`;

/** Uniforms that the voxel materials of one terrain share. */
export interface VoxelUniforms { uTime: { value: number }; uWind: { value: THREE.Vector3 } }

/** A lit material for merged voxel meshes: `position`, `aColor` and `aFace`, no normals. */
export function voxelMaterial(
  res: Res, tiles: THREE.DataArrayTexture, uniforms: VoxelUniforms, params: THREE.MeshLambertMaterialParameters = {},
): THREE.MeshLambertMaterial {
  const material = res.own(new THREE.MeshLambertMaterial({ color: 0xffffff, ...params }));
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tiles = { value: tiles };
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWind = uniforms.uWind;
    shader.vertexShader = VOXEL_VERTEX_HEAD + shader.vertexShader
      .replace('#include <beginnormal_vertex>', VOXEL_VERTEX_NORMAL)
      .replace('#include <begin_vertex>', VOXEL_VERTEX_BODY);
    shader.fragmentShader = VOXEL_FRAGMENT_HEAD + shader.fragmentShader
      .replace('#include <map_fragment>', VOXEL_FRAGMENT_BODY)
      .replace('#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\nif ((int(vLook.y + 0.5) & ${FACE_GLOW}) != 0) totalEmissiveRadiance += diffuseColor.rgb * 0.8;`);
  };
  return material;
}
