// From where the player sees the own move phase: a choice kept in local storage.
import type { ViewMode } from '../contract';
import { BLACK, box, disc, svg } from './art';

const KEY = 'raf-view-move';
const DEFAULT: ViewMode = 'top';
const VIEWS: readonly ViewMode[] = ['top', 'barrel'];

let current: ViewMode | undefined;

function stored(): ViewMode {
  try {
    const value = localStorage.getItem(KEY);
    return VIEWS.find((id) => id === value) ?? DEFAULT;
  } catch {
    return DEFAULT; // storage blocked
  }
}

export function getView(): ViewMode {
  return (current ??= stored());
}

/** The view that a press of the button brings. */
export const otherView = (): ViewMode => (getView() === 'top' ? 'barrel' : 'top');

export function flipView(): void {
  const view = otherView();
  current = view;
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // Storage full or blocked: the choice lasts for this visit only.
  }
}

const GRASS = '#4c8a34';
const TRACK = '#2c3036';
const HULL = '#c9c3b4';
const TURRET = '#f4efe2';

/** The lower part of disc(20), from the horizon down. */
const GROUND = Array.from({ length: 17 }, (_, row) => {
  const half = Math.round(Math.sqrt(20 ** 2 - (row + 3.5) ** 2));
  return box(22 - half, 25 + row, 2 * half, 1, GRASS);
});

/** A tank in a round picture, as each view shows it: from above with its gun up the screen, or from behind on the horizon. */
export const VIEW_ART: Record<ViewMode, string> = {
  top: svg(44, 44, disc(22, BLACK), disc(20, GRASS),
    box(11, 15, 22, 20, BLACK), box(12, 16, 5, 18, TRACK), box(27, 16, 5, 18, TRACK), box(17, 16, 10, 18, HULL),
    box(19, 6, 6, 16, BLACK), box(20, 7, 4, 15, TURRET), box(17, 20, 10, 10, BLACK), box(18, 21, 8, 8, TURRET)),
  barrel: svg(44, 44, disc(22, BLACK), disc(20, '#6f9ccc'),
    ...GROUND,
    box(9, 21, 26, 14, BLACK), box(10, 24, 6, 10, TRACK), box(28, 24, 6, 10, TRACK), box(16, 22, 12, 9, HULL),
    box(20, 7, 4, 6, BLACK), box(21, 8, 2, 5, TURRET), box(15, 12, 14, 10, BLACK), box(16, 13, 12, 8, TURRET)),
};
