// Parked road vehicles, at the scale of the cars on the highway map: two cells wide, the front at +x.
import { Block } from '../../contract';
import { GLASS, TYRE } from '../outskirts';
import { type Model, type Part, Parts } from './model';

export interface RoadVehicleParams {
  length: number;
  width: number;
  height: number;
  body: number;
  roof?: 'none' | 'taxi' | 'bus' | 'truck';
  /** Of a truck: the colour of what it carries, and whether that is a garbage hopper. */
  load?: number;
  garbage?: boolean;
  spoiler?: boolean;
  /** Of a bus: the colour of the panel on its roof, dark when left out. */
  hatch?: number;
  /** Dark, without glass, and fallen to one side. */
  burnt?: boolean;
}

const HEADLIGHT = 0xfff2c4;
const TAIL_LIGHT = 0xe0342a;
const SIGN = 0xfff6d0;
const TRIM = 0x2a2c30;
const STRIPE = 0xf4f4ee;
const CHAR = 0x2f2a27;
const ASH = 0x45403c;
const PIXEL = 1 / 16;

export function roadVehicle(params: RoadVehicleParams, fine = true): Model {
  const { length, width, height, roof = 'none', burnt = false } = params;
  const parts = new Parts();
  const paint = burnt ? CHAR : params.body;
  const load = burnt ? ASH : params.load ?? 0xdcdcd4;
  const front = length / 2 - PIXEL;
  const rear = -front;
  const half = width / 2 - PIXEL;
  const wheel = Math.min(0.625, height * 0.3);
  const floor = wheel / 2;
  const big = roof === 'bus' || roof === 'truck';
  const belt = big ? floor + height * 0.25 : floor + (height - floor) * 0.45;

  const axles = [front - 0.625, rear + 0.625];
  if (length >= 5) axles.push(rear + 1.375);
  for (const x of axles) {
    if (fine) parts.pair(x - wheel / 2, x + wheel / 2, 0, wheel, half - 0.3125, half + PIXEL, TYRE);
    else parts.box(x - wheel / 2, x + wheel / 2, 0, wheel, -half - PIXEL, half + PIXEL, TYRE);
  }
  parts.box(rear, front, floor, belt, -half, half, paint);

  /** Windows from the belt to `top` with the roof over them; burnt out, only the posts are left. */
  const cabin = (x0: number, x1: number, top: number, roofColor: number) => {
    const under = top - (big ? 0.25 : 0.1875);
    if (!burnt) parts.box(x0, x1, belt, under, -half + PIXEL, half - PIXEL, GLASS, paint, 'glass');
    else for (const x of [x0, x1 - 0.125]) parts.pair(x, x + 0.125, belt, under, half - 0.1875, half - PIXEL, paint);
    parts.box(x0 + PIXEL, x1 - PIXEL, under, top, -half, half, roofColor);
  };

  if (roof === 'truck') {
    const cab = front - 1.375;
    cabin(cab, front - PIXEL, height - 0.375, paint);
    if (params.garbage) {
      parts.box(rear + 0.5, cab - 0.125, belt, height, -half, half, load);
      parts.box(rear, rear + 0.5, belt, height - 0.375, -half + PIXEL, half - PIXEL, load);
      if (fine) {
        parts.box(rear + 0.625, cab - 0.25, belt + 0.25, belt + 0.5, -half - PIXEL, half + PIXEL, burnt ? ASH : STRIPE);
        parts.box(rear - PIXEL, rear + PIXEL, belt + 0.125, height - 0.625, -half + 0.25, half - 0.25, TRIM);
      }
    } else {
      parts.box(rear, cab - 0.125, belt, height, -half, half, load);
      if (fine) for (let x = rear + 0.5; x < cab - 0.5; x += 1) parts.box(x, x + 0.125, belt + 0.125, height - 0.125, -half - PIXEL, half + PIXEL, burnt ? CHAR : 0xb0b0a8);
    }
  } else if (roof === 'bus') {
    const hatch = burnt ? TRIM : params.hatch ?? TRIM;
    cabin(rear, front, height - 0.125, paint);
    if (fine) {
      for (let x = rear + 0.75; x < front - 0.5; x += 0.875) parts.pair(x, x + 0.125, belt, height - 0.375, half - 0.125, half, paint);
      parts.box(rear + 1, front - 1.5, height - 0.125, height, -half + 0.25, half - 0.25, hatch);
      const band = Math.max(belt - 0.25, wheel); // over the wheels, also on a low bus
      parts.box(rear + PIXEL, front - PIXEL, band, band + 0.125, -half - PIXEL, half + PIXEL, burnt ? ASH : STRIPE);
    } else parts.box(rear + 1, front - 1.5, height - 0.125, height, -half + 0.25, half - 0.25, hatch);
  } else {
    const top = roof === 'taxi' ? height - 0.25 : height;
    cabin(rear + length * 0.2, front - length * 0.3, top, paint);
    if (roof === 'taxi') parts.box(-0.25, 0.125, top, height, -0.3125, 0.3125, burnt ? ASH : SIGN, undefined, 'sign');
    if (params.spoiler) {
      parts.box(rear, rear + 0.25, height - 0.25, height - 0.125, -half + PIXEL, half - PIXEL, TRIM);
      if (fine) parts.pair(rear + PIXEL, rear + 0.1875, belt, height - 0.25, half - 0.3125, half - 0.1875, TRIM);
    }
  }

  if (fine && !burnt) {
    parts.pair(front - PIXEL, front + PIXEL, belt - 0.25, belt - 0.0625, half - 0.375, half - 0.125, HEADLIGHT);
    parts.pair(rear - PIXEL, rear + PIXEL, belt - 0.25, belt - 0.0625, half - 0.375, half - 0.125, TAIL_LIGHT);
    parts.box(front - 2 * PIXEL, front + PIXEL / 2, floor + PIXEL, floor + 0.1875, -half + 0.125, half - 0.125, TRIM);
  }
  return { parts: burnt ? lean(parts.list, width, fine ? 4 : 2) : parts.list, stops: big ? Block.Metal : undefined };
}

/** Cuts the parts into strips along the length, each a pixel higher than the last; what is on the ground stays there. */
function lean(list: Part[], width: number, strips: number): Part[] {
  const wide = width / strips;
  return list.flatMap((p) => Array.from({ length: strips }, (_, n) => {
    const [from, to] = [-width / 2 + n * wide, -width / 2 + (n + 1) * wide];
    const rise = (n * (4 / strips)) * PIXEL;
    return { ...p, z0: Math.max(p.z0, from), z1: Math.min(p.z1, to), y0: p.y0 === 0 ? 0 : p.y0 + rise, y1: p.y1 + rise };
  }).filter((q) => q.z1 > q.z0));
}

export const VEHICLE_PRESETS = {
  cab: { length: 3, width: 2, height: 2, body: 0xf2c21c, roof: 'taxi' },
  supercar: { length: 3, width: 2, height: 1.25, body: 0xff3a1e, spoiler: true },
  bus: { length: 6, width: 2, height: 3, body: 0xc93a2c, roof: 'bus' },
  truck: { length: 6, width: 2, height: 3, body: 0x2c5a94, roof: 'truck', load: 0xdcdcd4 },
  garbageTruck: { length: 5, width: 2, height: 2.75, body: 0xf2c21c, roof: 'truck', load: 0xe8b414, garbage: true },
  wreck: { length: 3, width: 2, height: 1.75, body: 0x3a3d42, burnt: true },
} satisfies Record<string, RoadVehicleParams>;
