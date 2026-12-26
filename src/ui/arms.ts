// The pictures of the three main buttons of a match: Aim, Fire and the swap of the shell.
import type { ShellId } from '../contract';
import type { MessageKey } from '../i18n';
import { at, BLACK, box, disc, pixels, place, svg, WHITE } from './art';
import { button, el, onChange, translated } from './dom';

// ---------- the shells ----------

/** The edge of a shell's picture, in pixels. */
const SIZE = 18;

/** The shapes of each shell, after its model in src/render. A new shell needs an entry here. */
export const SHELL_ART: Record<ShellId, string> = {
  // A straight sword, point up and to the left: jade guard across it, dark grip, red tassel.
  sword: pixels(
    'kk................',
    'khhk..............',
    'khwck.............',
    '.khwck............',
    '..khwck...........',
    '...khwck..........',
    '....khwck.........',
    '.....khwck....kk..',
    '......khwck..kffk.',
    '.......khwckkfek..',
    '........khwkfek...',
    '.........kkfek....',
    '........kfekvtk...',
    '.......kfek.kvtk..',
    '.......kek...kvtk.',
    '..............kfek',
    '.............krkrk',
    '.............kmkmk'),
  lance: pixels(
    '............kkkkk.',
    '...........kwwwwwk',
    '...........kwwwwck',
    '..........kwwwwcck',
    '..........kwwwccck',
    '.........krrwcccck',
    '.........krrrcckk.',
    '........kxxrrkk...',
    '.......kxxxkk.....',
    '......kxxxk.......',
    '.....kxxxk........',
    '....kxxxk.........',
    '...kxxxk..........',
    '..kxxxk...........',
    '.kxxxk............',
    'kxxxk.............',
    'kxxk..............',
    '.kk...............'),
  boulder: pixels(
    '.........kk.......',
    '.......kknjkk.....',
    '....kkkcnnnnjk....',
    '..kkccccccnnnk....',
    '.kncccccjcnnnjkk..',
    '.knccccccjjnnnjjk.',
    'knnccccccjcnnnjjjk',
    '.knccccjjccnnnjjjk',
    '.kncccjccjcnnnjjjk',
    '.kjjcjccccnjjnjjjk',
    '.knnjcccnnnnjjjjk.',
    '..knnnnnnnnjjjjk..',
    '..knnnnnnnnjjjjk..',
    '..kjjnnnnnjjjjk...',
    '...kjjjjjjjjjjk...',
    '....kkjjjjjjjk....',
    '......kkkjjjk.....',
    '.........kkk......'),
  rooster: pixels(
    '...........k.k....',
    '..........krkrk...',
    '..........krrrrk..',
    '..........kwwwwkk.',
    '..kk......kwwkwggk',
    '.kiik.....kwwwwgk.',
    'kiiiik....kwwwrk..',
    'kidiiik...kwwwrk..',
    'kikdiiikkkooowwk..',
    'kikkdwwwwwwwwwwk..',
    '.k..kwwoooowwwwk..',
    '....kwwwooooowwwk.',
    '....kwwwwooowwwk..',
    '.....kwwwwwwwwk...',
    '......kwwwwwwk....',
    '.......kgkkgk.....',
    '.......kgkkgk.....',
    '......kggkggk.....'),
  shell: pixels(
    '..................',
    '............kkkk..',
    '..........kkuwwwk.',
    '.........kuuutwwk.',
    '........kuuutttwk.',
    '.......kuuuttttvk.',
    '......kuuuttttvk..',
    '.....kuuuttttvvk..',
    '...kkuuuttttvvk...',
    '..kaauuttttvvk....',
    '..kaaattttvvk.....',
    '.kuuaggttvvk......',
    'kuuutgggvvk.......',
    '.kutttgbbk........',
    '..ktttvbbk........',
    '...ktvvkk.........',
    '....kvk...........',
    '.....k............'),
  mjolnir: pixels(
    '..................',
    '..kkkkkkkkkkkkkk..',
    '.kuuuuuuuuuuuuttk.',
    '.kuutttttttttttvk.',
    '.kutttttttttttvvk.',
    '.kutttttttttttvvk.',
    '.kutttttttttttvvk.',
    '.kttttttttttttvvk.',
    '.ktvvvvvvvvvvvvvk.',
    '..kkkkkknnkkkkkk..',
    '.......knnk.......',
    '.......kjnk.......',
    '.......knnk.......',
    '.......kjnk.......',
    '.......knnk.......',
    '.......kjnk.......',
    '......kjjjjk......',
    '.......kkkk.......'),
  beam: pixels(
    '............kqk...',
    '............kqk...',
    '...........kpzpk..',
    '.........kkpzzzpkk',
    '........kqqzzzzzqq',
    '........kpqpzzzpkk',
    '.......kpqzzpzpk..',
    '......kpqzzzqqk...',
    '.....kpqzzzqpqk...',
    '....kpqzzzqpkk....',
    '...kpqzzzqpk......',
    '..kpqzzzqpk.......',
    '.kpqzzzqpk........',
    'kpqzzzqpk.........',
    'pqzzzqpk..........',
    'qzzzqpk...........',
    'zzzqpk............',
    'zzqpk.............'),
  bomb1910: pixels(
    '.............kk...',
    '............kook..',
    '...........kooook.',
    '..........kooyyook',
    '..........kooyyook',
    '.....kkkkkkuooook.',
    '...kktttttuuuook..',
    '..kttttttttvuuk...',
    '..ktwwuttttvuk....',
    '.kttwwutttttvk....',
    '.kttuuttttttvk....',
    '.kttttttttttvk....',
    '.ktttttttttvvk....',
    '.ktttttttttvvk....',
    '..ktttttttvvk.....',
    '..kvvtttvvvvk.....',
    '...kkvvvvvkk......',
    '.....kkkkk........'),
  molotov: pixels(
    '.............kook.',
    '............kooook',
    '............koyyoo',
    '...........kwyyyoo',
    '..........kfwwyook',
    '.......k.kffewwkk.',
    '......kfkffeeek...',
    '.....kffffeeek....',
    '....kwffeeeek.....',
    '...kwwweeeek......',
    '..kwwwwweeiik.....',
    '.kfwwwwwciik......',
    'kfffwwwccck.......',
    'kffeewccck........',
    '.keeeecck.........',
    '..keeiik..........',
    '...kiik...........',
    '....kk............'),
};

/** A shell that has no shapes at run time is drawn as the plain one. */
const shapesOf = (id: ShellId): string => SHELL_ART[id] ?? SHELL_ART.shell;
/** The picture of a shell on its own. */
export const shellArt = (id: ShellId): string => svg(SIZE, SIZE, shapesOf(id));

// ---------- the buttons ----------

/** A disc about 18 18, where `disc` draws about 22 22. */
const round = (radius: number, colour: string, lit = false) => at(-4, -4, disc(radius, colour, lit));
/** The round button itself: a black edge, a rim lit from the top left, and the face. */
const face = (colour: string, light: string, dark: string) =>
  round(18, BLACK) + round(17, dark) + round(17, light, true) + round(15, colour);

const BLUE = '#2f6f9f';
/** The four marks of the crosshair, each `grow` wider on every side. */
const marks = (grow: number, colour: string) =>
  [4, 25].map((from) => box(17 - grow, from - grow, 2 + 2 * grow, 7 + 2 * grow, colour)
    + box(from - grow, 17 - grow, 7 + 2 * grow, 2 + 2 * grow, colour)).join('');

export const AIM_ART = svg(36, 36,
  face(BLUE, '#5ea7d8', '#1d4666'),
  marks(1, BLACK), round(11, BLACK), round(10, WHITE), round(8, BLACK), round(7, BLUE), marks(0, WHITE),
  box(16, 16, 4, 4, BLACK), box(17, 17, 2, 2, '#ff5a48'));

/** The red button with a shell on it, whose pixels are 4/3 of the button's blocks. */
export const fireArt = (id: ShellId): string => svg(36, 36,
  face('#b8332a', '#e8685c', '#74201a'), `<g transform="translate(6 4) scale(${24 / SIZE})">${shapesOf(id)}</g>`);

/** Slimmer than the plain shell, so that two of them make a cross. */
const SLIM = pixels(
  '....................',
  '................kk..',
  '..............kkwwk.',
  '.............kwwwwk.',
  '............kuwwwk..',
  '...........kuutwwk..',
  '..........kuuttvk...',
  '.........kuuttvk....',
  '........kuuttvk.....',
  '.......kuuttvk......',
  '......kuuttvk.......',
  '.....kuuttvk........',
  '...kkuuttvk.........',
  '..kauuttvk..........',
  '.kaagttvk...........',
  '.kagggvk............',
  'kuuggbbk............',
  'kuttbbk.............',
  '.ktvkk..............',
  '..kk................');
export const ARMS_ART = svg(20, 20, `<g transform="translate(20 0) scale(-1 1)">${SLIM}</g>`, SLIM);

/** A round button: one picture, which `setArt` replaces, and its word over it, which a change of language leaves it with. */
export function pictureButton(className: string, art: string, key: MessageKey, parent: Element) {
  const node = button(`raf-bare raf-round ${className}`, '', parent);
  const setArt = onChange<string>(place('round', art, node));
  translated(el('span', 'raf-art-text', '', node), key);
  return { node, setArt };
}
