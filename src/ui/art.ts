// The drawn buttons: their pictures, in blocks on a coarse grid, and the show a press of some puts on. css/art.css moves the groups.
import type { Difficulty } from '../contract';
import { el } from './dom';
import { motionReduced, onMotionChange } from './motion';

/** How long the show of a press runs before the button acts, and how long the tools of the gear swing. */
export const SHOW_MS = 320;

interface Show {
  /** Starts the show, over one that is running, and calls `then` at its end. False without motion: nothing happens. */
  play(then?: () => void): boolean;
  running(): boolean;
  /** Ends a show that is running; its `then` is not called. */
  drop(): void;
}

function createShow(node: HTMLElement): Show {
  let timer: number | null = null;
  let unwatch: (() => void) | undefined;
  function drop(): void {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
    unwatch?.();
    node.classList.toggle('raf-showing', false);
  }
  return {
    play(then) {
      if (motionReduced()) return false;
      drop();
      node.style.setProperty('--show', `${SHOW_MS}ms`); // for the animations in css/art.css
      node.classList.toggle('raf-showing', true);
      const end = () => {
        drop();
        then?.();
      };
      timer = window.setTimeout(end, SHOW_MS);
      // Motion reduced under a running show: it ends, and its button acts at once.
      unwatch = onMotionChange(() => motionReduced() && end());
      return true;
    },
    running: () => timer !== null,
    drop,
  };
}

export interface Press {
  press(): void;
  /** Its show is on, and the action still to come. */
  running(): boolean;
  /** Ends a show that is running; its button then does not act. */
  drop(): void;
}

/** What a press of a button that leaves the screen does: the show, then the action, once. Without motion only the action. */
export function createPress(node: HTMLElement, action: () => void): Press {
  const { play, running, drop } = createShow(node);
  return {
    press() {
      if (!running() && !play(action)) action();
    },
    running,
    drop,
  };
}

export const BLACK = '#000';
export const WHITE = '#fff';
const YELLOW = '#ffd84a';
const ORANGE = '#ff9d2e';
const LIGHT = '#c6cbe0';
const GREY = '#7d828c';
const WOOD = '#8a6a1f';
const WOOD_DARK = '#574213';
const BRASS = '#d9a93a';

export const box = (x: number, y: number, w: number, h: number, colour: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${colour}"/>`;
/** Shapes that move together, by the class that moves them. */
const group = (name: string, ...shapes: string[]) => `<g class="${name}">${shapes.join('')}</g>`;
/** Shapes drawn from 0 0, put elsewhere; a group that moves goes inside, as its movement replaces its place. */
export const at = (x: number, y: number, ...shapes: string[]) => `<g transform="translate(${x} ${y})">${shapes.join('')}</g>`;
export const svg = (width: number, height: number, ...shapes: string[]) =>
  `<svg viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges" aria-hidden="true">${shapes.join('')}</svg>`;

const PIXELS: Record<string, string> = {
  k: BLACK, y: YELLOW, a: '#ffe9a0', o: ORANGE, b: WOOD, g: BRASS,
  s: '#6f9ccc', h: '#c3dcf5', d: '#456a94', // blue steel, lit and in the shade
  r: '#e0452f', l: '#ff8a5c', m: '#9c2417', // the same of a red handle
  t: '#4b525c', u: '#8793a0', v: '#2c3036', // iron
  w: '#f4efe2', c: '#c9c3b4', // white paint, steel and cloth
  e: '#3f8f5a', f: '#74c492', i: '#1f5f43', // green glass and feathers
  n: '#8d8577', j: '#5f574c', // rock
  x: '#8a5a2e', // a shaft
  p: '#7a2fc4', q: '#c07bff', z: '#f6e6ff', // the beam
};

/** A string per row and a letter per pixel, which runs of one colour share a block of. */
export const pixels = (...rows: string[]) =>
  rows.flatMap((row, y) => [...row.matchAll(/([a-z])\1*/g)].map((run) => box(run.index, y, run[0].length, 1, PIXELS[run[1]]))).join('');

// ---------- Start: a round button, and a mortar that stands at its left ----------

/** A filled circle about 22 22, a row of blocks at a time; a lit one ends at the diagonal from the bottom left to the top right. */
export const disc = (radius: number, colour: string, lit = false) =>
  Array.from({ length: 2 * radius }, (_, row) => {
    const up = radius - row - 0.5;
    const half = Math.round(Math.sqrt(radius ** 2 - up ** 2));
    const right = lit ? Math.min(half, Math.round(up)) : half;
    return right > -half ? box(22 - half, 22 - radius + row, half + right, 1, colour) : '';
  }).join('');

/** From under the tube to the ground, in steps. */
const leg = (x: number, grow: number, colour: string) =>
  Array.from({ length: 13 }, (_, i) => box(x + Math.floor(i / 2) - grow, i - 14, 2 + 2 * grow, 2, colour)).join('');

/** On the ground at y 0; its muzzle is at 15 -23. */
const MORTAR = group('raf-mortar',
  leg(10, 1, BLACK), leg(10, 0, '#8b939e'), box(13, -3, 9, 4, BLACK), box(14, -2, 7, 2, LIGHT),
  group('raf-recoil', '<g transform="translate(1 -3) rotate(35)">',
    box(-5, -25, 10, 25, BLACK), box(-4, -24, 8, 24, '#7f8d9a'), box(-4, -24, 2, 24, '#c0ccd6'), box(2, -24, 2, 24, '#56626d'),
    box(-5, -9, 10, 2, BLACK), box(-5, -17, 10, 2, BLACK),
    box(-6, -28, 12, 7, BLACK), box(-5, -26, 10, 4, BRASS), box(-5, -26, 3, 4, '#ffe08a'), box(-3, -28, 6, 2, '#3a3f46'), '</g>'),
  box(-7, -5, 17, 6, BLACK), box(-6, -4, 15, 4, '#6b737e'), box(-6, -4, 15, 1, LIGHT), box(-3, -2, 2, 1, BLACK), box(4, -2, 2, 1, BLACK),
  group('raf-flash',
    box(14, -31, 8, 8, ORANGE), box(19, -37, 5, 8, ORANGE), box(12, -35, 3, 3, ORANGE), box(24, -29, 3, 3, ORANGE),
    box(15, -30, 5, 6, YELLOW), box(18, -34, 4, 5, YELLOW), box(15, -28, 3, 4, WHITE)),
  group('raf-smoke',
    box(11, -31, 8, 6, LIGHT), box(18, -35, 7, 7, LIGHT), box(16, -28, 6, 4, GREY), box(12, -36, 5, 5, GREY)));

/** The mortar and the shell lie outside the picture, over the space beside and above the button. */
const START = svg(44, 44,
  group('raf-disc', disc(22, BLACK), disc(20, '#2d5a1e'), disc(20, '#7fbf5f', true), disc(17, '#4c8a34')),
  at(-24, 42, MORTAR),
  group('raf-landing', box(9, 4, 8, 8, ORANGE), box(11, 2, 4, 12, ORANGE), box(7, 6, 12, 4, ORANGE), box(11, 6, 4, 4, WHITE)),
  group('raf-bomb', box(-10, 13, 6, 6, BLACK), box(-9, 14, 4, 4, '#7d8f45'), box(-9, 14, 2, 2, '#b9c97a')));

// ---------- Two players: a Tiger II and an Abrams on a track ----------

/** What comes out of a gun that ends at x y. */
const shot = (x: number, y: number) =>
  at(x, y, group('raf-flash',
    box(0, -4, 5, 9, ORANGE), box(0, -2, 10, 5, ORANGE), box(0, -2, 6, 5, YELLOW), box(0, -1, 8, 3, YELLOW), box(0, -1, 4, 3, WHITE)))
  + at(x, y, group('raf-smoke',
    box(0, -5, 6, 5, LIGHT), box(5, -3, 5, 6, LIGHT), box(1, 1, 5, 4, GREY), box(8, -6, 3, 3, GREY)));

const TAN = '#c4a768';
const TAN_LIGHT = '#e6cd92';
const TAN_DARK = '#7d5a34';

/** High and boxy, with a long gun and large wheels. Faces right, on the ground at y 22. */
const TIGER = group('raf-tiger',
  group('raf-recoil',
    box(19, 4, 14, 3, BLACK), box(19, 5, 13, 1, TAN_LIGHT), box(32, 3, 4, 5, BLACK), box(33, 4, 2, 3, TAN_DARK), // gun and brake
    box(7, -1, 6, 3, BLACK), box(8, 0, 4, 2, TAN_DARK), // cupola
    box(1, 3, 4, 6, BLACK), box(2, 4, 3, 4, '#a3874b'), // the back of the turret
    box(4, 1, 15, 10, BLACK), box(5, 2, 13, 8, TAN), box(5, 2, 13, 1, TAN_LIGHT), box(7, 5, 3, 3, TAN_DARK), box(13, 4, 2, 4, TAN_DARK),
    box(18, 2, 4, 7, BLACK), box(18, 3, 3, 5, '#a3874b'), // mantlet
    box(1, 9, 25, 6, BLACK), box(0, 11, 28, 4, BLACK), box(2, 10, 23, 2, TAN), box(1, 12, 26, 2, TAN), box(2, 10, 23, 1, TAN_LIGHT),
    box(5, 11, 4, 3, TAN_DARK), box(16, 12, 5, 2, TAN_DARK),
    box(0, 15, 28, 5, BLACK), box(2, 14, 24, 8, BLACK),
    ...[2, 7, 12, 17, 22].map((x) => box(x, 16, 4, 4, '#a3874b') + box(x + 1, 17, 2, 2, BLACK))),
  shot(36, 5));

const STEEL = '#98a0a4';
const STEEL_LIGHT = '#cdd5d8';
const STEEL_DARK = '#606a70';

/** Low and wide: a flat wedge of a turret, and skirts over small wheels. Faces right, on the ground at y 22. */
const ABRAMS = group('raf-abrams',
  group('raf-recoil',
    box(24, 9, 12, 3, BLACK), box(24, 10, 11, 1, STEEL_LIGHT), box(26, 8, 4, 5, BLACK), box(27, 9, 2, 3, STEEL_DARK), // gun
    box(3, 2, 1, 6, STEEL_DARK), // antenna
    box(12, 4, 5, 3, BLACK), box(13, 5, 2, 2, STEEL), box(16, 5, 4, 1, STEEL_DARK), // the gun on the roof
    box(0, 8, 4, 5, BLACK), box(1, 9, 1, 3, STEEL_DARK), box(3, 9, 1, 3, STEEL_DARK), // rack
    box(3, 7, 18, 6, BLACK), box(20, 8, 4, 5, BLACK), box(23, 9, 3, 3, BLACK),
    box(4, 8, 16, 4, STEEL), box(20, 9, 3, 3, STEEL), box(23, 10, 2, 1, STEEL), box(4, 8, 16, 1, STEEL_LIGHT),
    box(7, 10, 4, 2, STEEL_DARK), box(15, 9, 3, 2, STEEL_DARK),
    box(2, 17, 25, 5, BLACK), box(1, 17, 27, 3, BLACK),
    ...[3, 7, 11, 15, 19, 23].map((x) => box(x, 18, 3, 3, GREY)),
    box(0, 12, 28, 7, BLACK), box(1, 13, 26, 1, STEEL_LIGHT), box(1, 14, 26, 4, STEEL),
    ...[7, 14, 21].map((x) => box(x, 14, 1, 4, BLACK)), box(3, 15, 3, 3, STEEL_DARK), box(16, 14, 4, 2, STEEL_DARK)),
  shot(36, 10));

const DUEL = svg(144, 40,
  box(0, 34, 144, 6, WOOD_DARK), box(0, 34, 144, 1, WOOD),
  ...Array.from({ length: 24 }, (_, i) => box(i * 6 + 1, 36, 4, 2, BLACK)),
  at(1, 12, TIGER),
  `<g transform="translate(143 12) scale(-1 1)">${ABRAMS}</g>`);

// ---------- the difficulties ----------

const LEVELS: Record<Difficulty, string> = {
  easy: svg(14, 14,
    group('raf-rays',
      box(6, 0, 2, 3, ORANGE), box(6, 11, 2, 3, ORANGE), box(0, 6, 3, 2, ORANGE), box(11, 6, 3, 2, ORANGE),
      box(2, 2, 2, 2, ORANGE), box(10, 2, 2, 2, ORANGE), box(2, 10, 2, 2, ORANGE), box(10, 10, 2, 2, ORANGE)),
    box(4, 5, 6, 4, YELLOW), box(5, 4, 4, 6, YELLOW), box(5, 5, 2, 2, '#ffe9a0')),
  hard: svg(14, 14, group('raf-drift',
    box(4, 3, 4, 2, WHITE), box(3, 5, 6, 2, WHITE), box(9, 4, 3, 3, LIGHT), box(1, 7, 12, 3, LIGHT), box(2, 7, 6, 1, WHITE),
    box(2, 10, 10, 1, GREY))),
  hell: svg(14, 14, group('raf-flames', pixels(
    '......o.......',
    '......oo......',
    '...o..ooo.....',
    '...oo.oooo.o..',
    '..ooo.ooooooo.',
    '..oooooyooooo.',
    '.ooooooyyoooo.',
    '.oooyooyyoyoo.',
    '.ooyyoyyyyyoo.',
    '.ooyyyyaayyoo.',
    '.ooyyyaaayyoo.',
    '..oyyyaaayyo..',
    '..ooyyyayyoo..',
    '....ooooooo...'))),
};

// ---------- the small buttons ----------

const CUP = [
  '...kkkkkkkkkk...',
  '...kyyyyyyyak...',
  'kkkkyyyyyyyakkkk',
  'kyykyyyyyyyakyyk',
  'kykkyyyyyyyakkyk',
  'kyykyyyyyyyakyyk',
  '.kykkyyyyyakkyk.',
  '.kkk.kyyyak.kkk.',
  '.....kkyakk.....',
  '......kyak......',
  '......kyak......',
  '.....kkyakk.....',
  '....kyyyyyak....',
  '....kkkkkkkk....',
  '...kbbbbbbbbk...',
  '...kkkkkkkkkk...'];

/** The gold of the bowl in slanted stripes, two blocks wide: lit one after another, they are a band of light across it. */
const GLEAM = Array.from({ length: 6 }, (_, stripe) => CUP.flatMap((row, y) => [...row].map((letter, x) => (
  (letter === 'y' || letter === 'a') && x >= 4 && x <= 11 && y <= 7 && Math.floor((x + y - 5) / 2) === stripe ? box(x, y, 1, 1, WHITE) : ''
))).join(''));

/** One of several like parts, whose number css/art.css times it by. */
const part = (name: string, i: number, ...shapes: string[]) => `<g class="${name}" style="--i:${i}">${shapes.join('')}</g>`;
const sparkle = (x: number, y: number, colour: string) => box(x, y - 1, 1, 3, colour) + box(x - 1, y, 3, 1, colour);

const TROPHY = svg(16, 16, pixels(...CUP),
  ...GLEAM.map((stripe, i) => part('raf-gleam', i, stripe)),
  part('raf-spark', 0, sparkle(1, 1, WHITE)), part('raf-spark', 1, sparkle(13, 10, '#ffe9a0')),
  group('raf-cup-dot', box(11, 0, 5, 5, BLACK), box(12, 1, 3, 3, '#e0452f')));

/** A page on its way over, hinged at the middle of the open book. */
const LEAF = box(8, 3, 7, 10, BLACK) + box(8, 4, 6, 8, WHITE) + box(9, 6, 4, 1, '#c9c3b4') + box(9, 8, 4, 1, '#c9c3b4');

/** The guidebook: closed, with its pages below; and open, which css/art.css shows in its place. */
const BOOK = svg(16, 16,
  group('raf-shut', pixels(
    '...kkkkkkkkkkkk.',
    '..kmrrrrrrrrrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrryyyyyyrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrryyyyyyrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmrrrrrrrrrrk.',
    '..kmkkkkkkkkkkk.',
    '..kmwwwwwwwwwwk.',
    '..kmcccccccccck.',
    '..kmwwwwwwwwwwk.',
    '...kkkkkkkkkkkk.')),
  group('raf-spread', pixels(
    '................',
    '................',
    '..kkkk....kkkk..',
    'kkwwwwkkkkwwwwkk',
    'krwwwwwkkwwwwwrk',
    'krwcccwkkwcccwrk',
    'krwwwwwkkwwwwwrk',
    'krwcccwkkwcccwrk',
    'krwwwwwkkwwwwwrk',
    'krwcccwkkwcccwrk',
    'krwwwwwkkwwwwwrk',
    'krwwwwwkkwwwwwrk',
    'krkkkkwkkwkkkkrk',
    'kmrrrrkkkkrrrrmk',
    '.kkkkk....kkkkk.',
    '................')),
  part('raf-leaf', 0, LEAF), part('raf-leaf', 1, LEAF));

/** Both upright, with their middle at 6 16, and much longer than the gear is wide. */
const WRENCH = pixels(
  '.kkk....kkk.',
  'kshk....khsk',
  'kshk....khsk',
  'kshk....khsk',
  'kshkk..kkhsk',
  'kshhkkkkhhdk',
  'ksshhhhhhsdk',
  '.ksssssssdk.',
  '..kksssdkk..',
  ...Array<string>(14).fill('...khssdk...'),
  '..kkhssdkk..',
  '.khhssssddk.',
  'khhskkkksddk',
  'khskk..kksdk',
  'khsk....ksdk',
  'khskk..kksdk',
  'khhskkkksddk',
  '.kssssssddk.',
  '..kkkkkkkk..');

const SCREWDRIVER = pixels(
  '...kkkkkk...',
  '...khhssk...',
  '...khhssk...',
  '...khhssk...',
  '....khsk....',
  ...Array<string>(11).fill('....khsk....'),
  '...kkkkkk...',
  '...kaggbk...',
  '..kkkkkkkk..',
  '.klllrrrmmk.',
  'kllrrrrrrmmk',
  ...Array<string>(8).fill('klrmlrrmlrmk'),
  'kllrrrrrrmmk',
  '.krrrrrmmmk.',
  '..kkkkkkkk..');

const teeth = (grow: number, colour: string) =>
  box(8 - grow, 1 - grow, 4 + 2 * grow, 18 + 2 * grow, colour) + box(1 - grow, 8 - grow, 18 + 2 * grow, 4 + 2 * grow, colour)
  + [3, 13].flatMap((x) => [3, 13].map((y) => box(x - grow, y - grow, 4 + 2 * grow, 4 + 2 * grow, colour))).join('');

const GEAR = svg(20, 20,
  at(4, -6, group('raf-wrench', WRENCH)), at(4, -6, group('raf-screwdriver', SCREWDRIVER)),
  group('raf-gear',
    teeth(1, BLACK), teeth(0, '#a7afba'), box(5, 5, 10, 10, '#a7afba'), box(8, 1, 4, 1, '#e3e8ee'), box(5, 4, 10, 1, '#e3e8ee'),
    box(5, 15, 10, 1, '#6d7683'), box(8, 18, 4, 1, '#6d7683'),
    box(6, 6, 8, 8, BLACK), box(7, 7, 6, 6, BRASS), box(7, 7, 6, 1, '#ffe08a'), box(9, 9, 2, 2, BLACK)));

const INFO = svg(12, 12,
  box(3, 0, 6, 12, LIGHT), box(0, 3, 12, 6, LIGHT), box(1, 1, 10, 10, LIGHT),
  box(5, 2, 2, 2, '#10203f'), box(5, 5, 2, 5, '#10203f'));

/** What says "off": a red ring with a bar across, edged in black, over the whole of a picture of 20 by 20. css/settings.css shows it. */
const BAN = group('raf-ban', ...Array.from({ length: 400 }, (_, i) => {
  const x = i % 20;
  const y = Math.floor(i / 20);
  const far = Math.hypot(x - 9.5, y - 9.5);
  const aside = Math.abs(x - y);
  if (far > 9.6) return '';
  if (far >= 7.6 || aside <= 1) return box(x, y, 1, 1, '#e0452f');
  return aside === 2 ? box(x, y, 1, 1, BLACK) : '';
}));

const SPEAKER = svg(20, 20, at(3, 5, pixels(
  '......kkk.......',
  '.....kkwk..kk...',
  'kkkkkkwwk.kkwk..',
  'kwwwwwwwk.kwkwk.',
  'kwwwwwwwk.kwkwk.',
  'kwwwwwwwk.kwkwk.',
  'kwwwwwwwk.kwkwk.',
  'kkkkkkwwk.kkwk..',
  '.....kkwk..kk...',
  '......kkk.......')), BAN);

const NOTE = svg(20, 20, at(4, 4, pixels(
  '....kkkkkkkk',
  '....kwwwwwwk',
  '....kwwwwwwk',
  '....kwkkkkwk',
  '....kwk..kwk',
  '....kwk..kwk',
  '.kkkkwk.kkwk',
  'kwwwwwkkwwwk',
  'kwwwwwkwwwwk',
  'kwwwwkkwwwk.',
  '.kkkk..kkk..')), BAN);

/** Puts a picture of fixed shapes in; the returned function puts another in its place. */
export function place(name: string, picture: string, parent: Element): (picture: string) => void {
  const node = el('span', `raf-art raf-art-${name}`, '', parent);
  node.innerHTML = picture;
  return (next) => (node.innerHTML = next);
}

const ART = { start: START, duel: DUEL, trophy: TROPHY, book: BOOK, gear: GEAR, info: INFO, speaker: SPEAKER, note: NOTE, ...LEVELS };

/** Adds the picture to a button or a heading, which has its name as text or as a label; returns the picture's node. */
export function draw(art: keyof typeof ART, parent: Element): HTMLElement {
  const node = el('span', `raf-art raf-art-${art}`, '', parent);
  node.innerHTML = ART[art];
  return node;
}
