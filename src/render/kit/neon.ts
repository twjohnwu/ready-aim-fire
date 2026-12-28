// The big neon signs that hang across a street: a dark board in a frame of bright tubes, with a plain shape in the middle of
// each face. No words and no marks of anyone. The board runs along x; the two arms that hold it reach to its top at both ends.
import { type Model, Parts } from './model';

export interface NeonSignParams {
  /** The tubes around the board. */
  frame: number;
  /** The shape in its middle, and what that is. */
  mark: number;
  shape: 'ring' | 'bars' | 'arrow';
}

const BOARD = 0x23202c;
const ARM = 0x565a66;
/** The boxes of each shape, about the middle of a face: x0, x1, y0, y1. */
const SHAPES: Record<NeonSignParams['shape'], readonly (readonly [number, number, number, number])[]> = {
  ring: [[-0.75, 0.75, 1.25, 1.375], [-0.75, 0.75, 0.375, 0.5], [-0.75, -0.625, 0.5, 1.25], [0.625, 0.75, 0.5, 1.25]],
  bars: [[-1.75, -1.25, 0.375, 1.375], [-0.25, 0.25, 0.375, 1.375], [1.25, 1.75, 0.375, 1.375]],
  arrow: [[-1.75, 0.75, 0.75, 1], [0.75, 1.125, 0.5, 1.25], [1.125, 1.5, 0.625, 1.125], [1.5, 1.75, 0.75, 1]],
};

export function neonSign({ frame, mark, shape }: NeonSignParams, fine = true): Model {
  const parts = new Parts();
  parts.box(-2.75, 2.75, 0.125, 1.625, -0.125, 0.125, BOARD);
  for (const y of [0, 1.625]) parts.box(-2.875, 2.875, y, y + 0.125, -0.1875, 0.1875, frame);
  if (fine) for (const x of [-2.875, 2.75]) parts.box(x, x + 0.125, 0.125, 1.625, -0.1875, 0.1875, frame);
  for (const [x0, x1, y0, y1] of SHAPES[shape]) parts.pair(x0, x1, y0, y1, 0.125, 0.25, mark);
  for (const x of [-3, 2.5]) parts.box(x, x + 0.5, 1.75, 2, -0.0625, 0.0625, ARM);
  return { parts: parts.list };
}

export const NEON = {
  neonSignRed: { frame: 0xff3a5c, mark: 0xffc83a, shape: 'ring' },
  neonSignTeal: { frame: 0x2fd0c8, mark: 0xff7ad8, shape: 'arrow' },
  neonSignGold: { frame: 0xffc83a, mark: 0x4aff7a, shape: 'bars' },
} satisfies Record<string, NeonSignParams>;
