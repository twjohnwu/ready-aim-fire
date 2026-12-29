// The pictures of the map picker: each map seen from above, one pixel to a cell. It is the map as its generator lays
// it out with a seed of its own, without the cover, fuel tanks and scenery that a match scatters on it.
import { Block, MAP_D, MAP_W, type MapId } from '../contract';
import { COLORS } from '../render/terrain';
import { THEMES } from '../render/themes';
import { mulberry32 } from '../sim/rng';
import { generatorOf } from '../sim/terrain';

/** What is built is darker than ground of the same kind, and so is a roof. */
const BUILT_SHADE = 0.65;
/** How far snow takes the colour of all but water to white. */
const SNOW = 0.5;

/** `colour` with each of its three parts taken by `part`. */
const each = (colour: number, part: (v: number) => number) =>
  (Math.round(part((colour >> 16) & 255)) << 16) | (Math.round(part((colour >> 8) & 255)) << 8) | Math.round(part(colour & 255));

/** The colour of every cell, as 0xrrggbb, row by row along x. */
export function mapCells(map: MapId): Uint32Array {
  const { world: { terrain, ground }, footprint, slabs, ferryPlan } = generatorOf(map)(mulberry32(1));
  const cells = new Uint32Array(MAP_W * MAP_D);
  for (let i = 0; i < cells.length; i++) {
    const built = footprint[i] > 0 && terrain.height[i] > ground[i];
    const colour = COLORS[terrain.kind[i] as Block];
    cells[i] = built ? each(colour, (v) => v * BUILT_SHADE) : colour;
  }
  // A raised road or bridge is seen as what it is made of; any other roof as a building.
  for (const slab of slabs) {
    const colour = slab.deck ? COLORS[slab.kind] : each(COLORS[slab.kind], (v) => v * BUILT_SHADE);
    for (const cell of slab.cells) cells[cell] = colour;
  }
  if (ferryPlan) {
    const [x0, x1, z0, z1] = ferryPlan.area;
    for (let z = z0; z <= z1; z++) cells.fill(COLORS[ferryPlan.kind], z * MAP_W + x0, z * MAP_W + x1 + 1);
  }
  if (THEMES[map].look?.weathering === 'snow') {
    for (let i = 0; i < cells.length; i++) {
      if (terrain.kind[i] !== Block.Water) cells[i] = each(cells[i], (v) => v + (255 - v) * SNOW);
    }
  }
  return cells;
}

/**
 * Returns what puts the picture of a map into its place. A map is drawn the first time that it is asked for, and the
 * same canvas goes into every picker drawn after that. Without canvas support the place stays empty.
 */
export function createMapPictures() {
  const drawn = new Map<MapId, HTMLCanvasElement>();

  return (slot: HTMLElement, map: MapId): void => {
    let canvas = drawn.get(map);
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = MAP_W;
      canvas.height = MAP_D;
      // A stand-in element may have no way to ask for one at all.
      const context = canvas.getContext?.('2d');
      if (!context) return;
      const image = context.createImageData(MAP_W, MAP_D);
      mapCells(map).forEach((colour, i) => image.data.set([colour >> 16, (colour >> 8) & 255, colour & 255, 255], i * 4));
      const paint = () => context.putImageData(image, 0, 0);
      paint();
      canvas.addEventListener('contextrestored', paint); // a context that was lost comes back blank
      canvas.setAttribute('aria-hidden', 'true');
      drawn.set(map, canvas);
    }
    slot.appendChild(canvas);
  };
}
