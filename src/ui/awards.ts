// The awards screen, the earned-award line and its pixel icons.
import { loadAwards, type Earned, type Stored } from '../awards/store';
import {
  AWARDS, awardName, awardNeed, heldLevel, levelOf, metalOf, pvpCounts, valueOf,
  type AwardDef, type IconId, type Section,
} from '../awards/table';
import { t } from '../i18n';
import { DIFFICULTIES } from './difficulty';
import { el } from './dom';

// 8 by 8 pixels, a row per string.
const ICONS: Record<IconId, string> = {
  medal: '.##..##...#..#.....##.....####...##..##..#.##.#..##..##...####..',
  cross: '##....##.##..##...####.....##.....####...##..##.##....##........',
  crown: '........#..##..###.##.##################.######.########........',
  flag: '.#####...######..#####...##......#.......#.......#......###.....',
  clock: '..####...#..#.#.#..#..##...#..##...####.#......#.#....#...####..',
  heart: '.##..##.################.######...####.....##...................',
  star: '...##......##...########.######...####...######..##..##.#......#',
  vehicle: '..........###.....##########....######..########.#.##.#..#....#.',
  shell: '...##.....####....####....####....####...######..######.........',
  lance: '......##.....###....###....##.....#.....##.....##......#........',
  boulder: '..###....#####..##.####.########.##########.####.######...####..',
  rooster: '.....#......###....###.##..###.########..######...####....#..#..',
  shield: '########.######.##.##.##.######.#.####.#..####.....##...........',
  beam: '......##.....###....###....###....###....###....###.....##......',
  gun: '................#######.########....##......##.....####.........',
  tower: '.#.##.#..######..#.##.#..######..#.##.#..######..#.##.#.########',
  target: '..####...#....#.#..##..##.####.##.####.##..##..#.#....#...####..',
  barrel: '.............######..##########.#######.##.###..###.....###.....',
  track: '.........######.#.#..#.##.#..#.#.######.........#.#.#.#.........',
  dodge: '....##......##....###....#.##......##.....#.#...#...#...#.......',
  burst: '#..#..#..#.#.#....###...###.#####..###...#.#.#..#..#..#.........',
  bolt: '....###....###....###....######.....##.....##.....#.............',
  sword: '......##.....###....###.#..###...####.....##.....#.##..##.......',
};

function svg(icon: IconId): string {
  const rects = [...ICONS[icon]]
    .map((pixel, i) => (pixel === '#' ? `<rect x="${i % 8}" y="${Math.floor(i / 8)}" width="1" height="1"/>` : ''))
    .join('');
  return `<svg viewBox="0 0 8 8" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

/** Coloured by level; the mode's medals also carry its ribbon. */
function iconOf(award: AwardDef, level: number, parent: Element): void {
  const mode = award.mode ? ` raf-medal-${award.mode}` : '';
  const node = el('span', `raf-award-icon raf-metal-${metalOf(award, level)}${mode}`, '', parent);
  node.innerHTML = svg(award.icon); // fixed shapes only
}

/** Icon, name and level of something just earned. */
export function earnedLine({ id, level }: Earned, parent: Element): void {
  const award = AWARDS.find((a) => a.id === id);
  if (!award) return;
  const line = el('div', 'raf-earned', '', parent);
  iconOf(award, level, line);
  const text = el('span', '', '', line);
  el('strong', '', awardName(award), text);
  el('small', '', t(`award.level.${metalOf(award, level) as 1 | 2 | 3 | 4}`), text);
}

function awardRow(award: AwardDef, { counts, floors }: Stored, parent: Element): void {
  const value = valueOf(award, counts);
  const level = heldLevel(award, counts, floors);
  const top = level === award.levels.length;
  const goal = award.levels[Math.min(level, award.levels.length - 1)];
  const row = el('div', `raf-award${level === 0 ? ' raf-dimmed' : ''}`, '', parent);
  row.setAttribute('data-award', award.id);
  iconOf(award, level, row);
  const text = el('div', 'raf-award-text', '', row);
  el('strong', '', awardName(award), text);
  // The highest level by what it took before the levels were raised: there is nothing left to reach, and `goal` was not.
  if (!top || levelOf(award, counts) === level) el('span', 'raf-award-need', awardNeed(award, goal), text);
  const reached = level === 0 ? t('award.level.0') : t(`award.level.${metalOf(award, level) as 1 | 2 | 3 | 4}`);
  const count = award.lower
    ? (value > 0 ? t('awards.best', { count: value }) : t('awards.noBest'))
    : String(value);
  el('span', 'raf-award-state', top ? `${reached}　${count}` : `${reached}　${count} / ${goal}`, text);
  const share = top ? 1 : award.lower ? (value > 0 ? goal / value : 0) : value / goal;
  const bar = el('i', 'raf-award-bar', '', text);
  el('b', '', '', bar).setAttribute('style', `width: ${Math.round(Math.min(1, share) * 100)}%`);
}

const SECTIONS: readonly Section[] = ['modes', 'vehicles', 'shells', 'effects', 'pvp'];

/** Every award under its section; the mode awards one series after another. */
export function renderAwards(root: HTMLElement): void {
  const stored = loadAwards();
  for (const section of SECTIONS) {
    const box = el('section', `raf-awards-${section}`, '', root);
    el('h3', '', t(`awards.${section}`), box);
    if (section === 'pvp') {
      const { started = 0 } = pvpCounts(stored.counts);
      el('p', '', t('awards.pvpStarted', { count: started }), box); // also those that had no result
    }
    const rows = AWARDS.filter((a) => a.section === section);
    const groups = section === 'modes' ? DIFFICULTIES.map((mode) => rows.filter((a) => a.mode === mode)) : [rows];
    groups.forEach((group, i) => {
      if (section === 'modes') el('h4', `raf-${DIFFICULTIES[i]}`, t(`difficulty.${DIFFICULTIES[i]}`), box);
      const grid = el('div', 'raf-award-grid', '', box);
      for (const award of group) awardRow(award, stored, grid);
    });
  }
}
