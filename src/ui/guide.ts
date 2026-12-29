// The guidebook: every vehicle and shell in full, the special cases of the rules, and the difficulties.
// menus.ts draws its screen and draws it anew after a language change.
import type { ShellId, VehicleId } from '../contract';
import { t, type MessageKey } from '../i18n';
import {
  BASE_DAMAGE, BLAST_RADIUS, BLAST_SHARE, blockChance, BURN_TURNS, CRIT, DODGE_CHANCE, DODGE_COST, HALVED_SHARE, HALVES_DIRECT, killChance,
  MAX_BURN_STACKS, REFLECT_DAMAGE, SHIELD_COOLDOWN, SHOCK_CHANCE, shockRadius,
} from '../sim/damage';
import { BOMB_POINTS, BUILDING_POINTS, SHELL_POINTS, SPLIT_BOMB_POINTS } from '../sim/collapse';
import { SHELLS, VEHICLES } from '../sim/data';
import { FALL_DAMAGE } from '../sim/deck';
import { BEAM_RANGE } from '../sim/ballistics';
import { GUARDED_ROUNDS, ROUND_TURNS, SALVO_TURNS } from '../sim/barrage';
import { OPEN_TURNS } from '../sim/bridgeplan';
import { BURNING_TURNS } from '../sim/burning';
import { BOATS_MAX, SLIDE_DAMAGE } from '../sim/drawbridge';
import { FOUNTAIN_HEIGHT } from '../sim/fountain';
import { FUEL_ENERGY } from '../sim/fuel';
import { JET_HIGH, JET_TURNS } from '../sim/hydrants';
import { ARRIVAL_TURNS, BOMB_REACH, HELICOPTERS_MAX, MOVE_TURNS, WRECK_POINTS } from '../sim/helicopters';
import { MAPS } from '../sim/maps';
import { SPAN_POINTS } from '../sim/maps/builder';
import { earliestRun, PUSH_LEAST, RUNS, SHOVE_MOST } from '../sim/train';
import { BEAM_COOLDOWN, BREAKDOWN_CHANCE } from '../sim/match';
import { FIREBALLS, PELLETS_MAX, PELLETS_MIN, swordsFrom } from '../sim/projectile';
import { mulberry32 } from '../sim/rng';
import { SPELL_TURNS } from '../sim/spells';
import {
  LARGE_CRATER_DEPTH, LARGE_CRATER_RADIUS, MEDIUM_CRATER_RADIUS, SHALLOW_CRATER_DEPTH, SMALL_CRATER_RADIUS,
} from '../sim/terrain';
import {
  CRATER_SLOWDOWN, DRIFT_PER_ZONE, FRONT_TURN_FACTOR, HAS_SHIELD, MAX_DRIFT, MIN_SPEED, REAR_COST_FACTOR, START_ENERGY,
  WHEEL_SLOWDOWN,
} from '../sim/vehicle';
import { button, el } from './dom';
import { killChances, percent, shellDamage, woodenLine } from './facts';
import { levelColumns } from './levels';
import type { AddPicture } from './pictures';
import { SHELL_ORDER } from './shell-order';

export const GUIDE_TABS = ['vehicles', 'shells', 'cases', 'difficulty'] as const;
export type GuideTab = (typeof GUIDE_TABS)[number];

/** Picture and names at the head of an entry; `kind` and `id` also mark it for what reads the page. */
function entry(
  list: HTMLElement, kind: 'vehicle' | 'shell', id: VehicleId | ShellId, english: string, addPicture: AddPicture,
): HTMLElement {
  const node = el('section', `raf-guide-entry raf-guide-${kind}`, '', list);
  node.setAttribute('data-id', id);
  const name = t(kind === 'vehicle' ? `vehicle.${id as VehicleId}.name` : `shell.${id as ShellId}.name`);
  addPicture(node, kind, id, name);
  el('h3', '', name, node);
  if (name !== english) el('small', '', english, node);
  return node;
}

/** A list of figures, a name and a value on each line. */
function table(node: HTMLElement, rows: [MessageKey, string | number][]): void {
  const list = el('dl', '', '', node);
  for (const [key, value] of rows) {
    el('dt', '', t(key), list);
    el('dd', '', String(value), list).setAttribute('data-figure', key.slice('guide.'.length));
  }
}

function abilities(id: VehicleId): string[] {
  const lines: string[] = [];
  const dodge = DODGE_CHANCE[id];
  if (dodge) lines.push(t('guide.ability.dodge', { chance: percent(dodge), cost: DODGE_COST }));
  const block = blockChance(id, 'shell');
  if (block > 0) lines.push(t('guide.ability.block', { chance: percent(block) }));
  const rooster = blockChance(id, 'rooster');
  if (rooster > block) lines.push(t('guide.ability.blockRooster', { chance: percent(rooster) }));
  if (HALVES_DIRECT.has(id)) lines.push(t('guide.ability.halved', { factor: HALVED_SHARE }));
  const wooden = woodenLine(id);
  if (wooden) lines.push(wooden);
  if (HAS_SHIELD.has(id)) lines.push(t('guide.ability.shield'));
  for (const shell of SHELL_ORDER) {
    if (killChances(shell).better.some((v) => v.id === id)) {
      const key = id === 'mangonel' ? 'guide.ability.killPellet' : 'guide.ability.kill';
      lines.push(t(key, { shell: t(`shell.${shell}.name`), chance: percent(killChance(id, shell)) }));
    }
  }
  // These three are of one vehicle each, which the rules name where they apply them.
  if (id === 'tiger2') lines.push(t('guide.ability.breakdown', { chance: percent(BREAKDOWN_CHANCE) }));
  if (id === 'mortar') lines.push(t('guide.ability.crit', { factor: CRIT }));
  if (id === 'mangonel') lines.push(t('guide.ability.pellets', { min: PELLETS_MIN, max: PELLETS_MAX }));
  if (id === 'runner') {
    const bike = VEHICLES.runnerBike;
    lines.push(t('guide.ability.transform', { name: t(`vehicle.${bike.id}.name`), hp: bike.maxHp }));
  }
  return lines;
}

function renderVehicles(body: HTMLElement, addPicture: AddPicture): void {
  for (const v of Object.values(VEHICLES)) {
    const node = entry(body, 'vehicle', v.id, v.nameEn, addPicture);
    el('p', 'raf-guide-desc', t(`vehicle.${v.id}.desc`), node);
    table(node, [['guide.hp', v.maxHp], ['guide.speed', v.speed], ['guide.wheels', v.wheels], ['guide.energy', START_ENERGY]]);
    const own = abilities(v.id);
    if (own.length === 0) continue;
    el('h4', '', t('guide.abilities'), node);
    const list = el('ul', '', '', node);
    for (const line of own) el('li', '', line, list);
  }
}

/** The radius of the crater a shell digs, 0 for none: which shells dig, and how far, is in sim/projectile.ts. */
function craterOf(id: ShellId, thrower: VehicleId): number {
  if (id === 'bomb1910') return thrower === 'mangonel' ? MEDIUM_CRATER_RADIUS : LARGE_CRATER_RADIUS;
  return id === 'shell' || id === 'boulder' ? SMALL_CRATER_RADIUS : 0;
}

/** A figure of the rules for any vehicle and, where it is another one, for the Mangonel. */
function withMangonel(usual: number, mangonel: number): string | number {
  if (mangonel === usual) return usual;
  return t('guide.value.mangonel', { usual, vehicle: t('vehicle.mangonel.name'), other: mangonel });
}

function shellRows(id: ShellId): [MessageKey, string | number][] {
  const none = t('guide.none');
  const blast = BLAST_RADIUS[id];
  const { usual, better } = killChances(id);
  const vehicle = t('vehicle.mangonel.name');
  let kill = better.length > 0
    ? better.map((v) => t('guide.value.bonus', {
      chance: percent(usual), vehicle: t(`vehicle.${v.id}.name`), best: percent(v.chance),
    })).join(' ')
    : usual > 0 ? t('guide.value.chance', { chance: percent(usual) }) : none;
  // The Mangonel rolls for each of its pellets, not once for the throw.
  if (killChance('mangonel', id) > 0) kill = t('guide.value.killPellet', { value: kill, vehicle });
  const rows: [MessageKey, string | number][] = [
    ['guide.damage', shellDamage(id)],
    ['guide.blast', blast > 0 ? t('guide.value.blast', { radius: blast, damage: shellDamage(id) * (id === 'bomb1910' ? 1 : BLAST_SHARE) }) : none],
    ['guide.crater', withMangonel(craterOf(id, 'ballista'), craterOf(id, 'mangonel')) || none], // any but the Mangonel
    ['guide.cooldown', id === 'beam' ? t('guide.value.turns', { turns: BEAM_COOLDOWN }) : none],
    ['guide.kill', kill],
  ];
  if (id === 'mjolnir') {
    const radius = withMangonel(shockRadius('ballista'), shockRadius('mangonel'));
    rows.push(['guide.shock', t('guide.value.shock', { radius, chance: percent(SHOCK_CHANCE) })]);
  }
  if (id === 'sword') {
    const blades = swordsFrom('ballista'); // any but the Mangonel
    const value = t('guide.value.blades', { blades, each: shellDamage(id) / blades });
    rows.push(['guide.blades', t('guide.value.bladesPellet', { value, vehicle, count: swordsFrom('mangonel') })]);
  }
  if (id === 'molotov') {
    const value = t('guide.value.fireballs', { balls: FIREBALLS, turns: BURN_TURNS, stacks: MAX_BURN_STACKS });
    rows.push(['guide.fireballs', t('guide.value.fireballsPellet', { value, vehicle, count: FIREBALLS })]);
  }
  if (id === 'beam') rows.push(['guide.range', BEAM_RANGE]);
  return rows;
}

function renderShells(body: HTMLElement, addPicture: AddPicture): void {
  for (const s of SHELL_ORDER.map((id) => SHELLS[id])) {
    const node = entry(body, 'shell', s.id, s.nameEn, addPicture);
    el('em', '', t('menu.quote', { quote: t(`shell.${s.id}.quote`) }), node);
    el('p', 'raf-guide-desc', t(`shell.${s.id}.desc`), node);
    table(node, shellRows(s.id));
  }
}

/** How many throws bring a building down. */
function buildingRows(): [MessageKey, string][] {
  const hits = (points: number) => ({ hits: Math.ceil(BUILDING_POINTS / points) });
  return [
    ['guide.buildings.shell', t('guide.value.fallsShell', hits(SHELL_POINTS))],
    ['guide.buildings.split', t('guide.value.fallsSplit', hits(SPLIT_BOMB_POINTS))],
    ['guide.buildings.bomb', t('guide.value.fallsBomb', hits(BOMB_POINTS))],
  ];
}

let trainsFrom: number | null = null;

/** The first turn with which a train can come on any map, by the tracks that those lay; no tram and no scooters. */
function firstTrain(): number {
  trainsFrom ??= Math.min(...Object.values(MAPS).flatMap(({ make }) => make?.(mulberry32(1)).tracks ?? [])
    .filter(({ kind }) => kind === undefined).map(earliestRun));
  return trainsFrom;
}

function renderCases(body: HTMLElement): void {
  const degrees = (radians: number) => Math.round((radians * 180) / Math.PI);
  const cases: [MessageKey, MessageKey, Record<string, number>][] = [
    ['guide.case.wheels', 'guide.case.wheels.body', {
      slow: WHEEL_SLOWDOWN, least: MIN_SPEED, pull: degrees(DRIFT_PER_ZONE), most: degrees(MAX_DRIFT),
      turn: percent(FRONT_TURN_FACTOR), cost: REAR_COST_FACTOR,
    }],
    ['guide.case.mangonel', 'guide.case.mangonel.body', {
      min: PELLETS_MIN, max: PELLETS_MAX, shock: shockRadius('mangonel'), swords: swordsFrom('mangonel'),
      crater: MEDIUM_CRATER_RADIUS,
    }],
    ['guide.case.buildings', 'guide.case.buildings.body', { points: BUILDING_POINTS }],
    ['guide.case.paralysis', 'guide.case.paralysis.body', {}],
    ['guide.case.sword', 'guide.case.sword.body', {}],
    ['guide.case.animals', 'guide.case.animals.body', {}],
    ['guide.case.cooldown', 'guide.case.cooldown.body', {
      cool: BEAM_COOLDOWN, reflect: REFLECT_DAMAGE, shield: SHIELD_COOLDOWN,
    }],
    ['guide.case.fuel', 'guide.case.fuel.body', { energy: FUEL_ENERGY, balls: FIREBALLS }],
    // The turn in which it is lit counts as one of its own.
    ['guide.case.burning', 'guide.case.burning.body', { turns: BURNING_TURNS - 1 }],
    ['guide.case.salvo', 'guide.case.salvo.body', {
      turns: SALVO_TURNS, radius: BLAST_RADIUS.shell, damage: BASE_DAMAGE.shell * BLAST_SHARE, points: SHELL_POINTS,
      rounds: GUARDED_ROUNDS,
    }],
    ['guide.case.train', 'guide.case.train.body', {
      turns: SALVO_TURNS, damage: BASE_DAMAGE.shell, push: PUSH_LEAST, first: firstTrain(),
    }],
    ['guide.case.water', 'guide.case.water.body', { points: SPAN_POINTS }],
    ['guide.case.roof', 'guide.case.roof.body', { points: SPAN_POINTS }],
    ['guide.case.deck', 'guide.case.deck.body', { points: SPAN_POINTS, damage: FALL_DAMAGE }],
    ['guide.case.drawbridge', 'guide.case.drawbridge.body', {
      turns: SALVO_TURNS, open: OPEN_TURNS, damage: SLIDE_DAMAGE, points: SPAN_POINTS, most: BOATS_MAX,
    }],
    ['guide.case.crater', 'guide.case.crater.body', {
      radius: LARGE_CRATER_RADIUS, depth: LARGE_CRATER_DEPTH, rim: SHALLOW_CRATER_DEPTH, slow: CRATER_SLOWDOWN,
      least: MIN_SPEED,
    }],
    ['guide.case.storm', 'guide.case.storm.body', { turns: SALVO_TURNS, lasts: SPELL_TURNS }],
    ['guide.case.fountain', 'guide.case.fountain.body', { turns: SALVO_TURNS, lasts: SPELL_TURNS, high: FOUNTAIN_HEIGHT }],
  ];
  for (const [title, text, params] of cases) {
    const node = el('section', 'raf-guide-entry raf-guide-case', '', body);
    el('h3', '', t(title), node);
    el('p', '', t(text, params), node);
    if (title === 'guide.case.crater') {
      el('p', '', t('guide.case.crater.mangonel', { radius: MEDIUM_CRATER_RADIUS, depth: SHALLOW_CRATER_DEPTH }), node);
    }
    if (title === 'guide.case.train') {
      el('p', '', t('guide.case.train.tram', { turns: SALVO_TURNS, damage: RUNS.tram.damage, push: SHOVE_MOST }), node);
      el('p', '', t('guide.case.train.scooters', { turns: SALVO_TURNS, damage: RUNS.scooters.damage }), node);
    }
    if (title === 'guide.case.salvo') el('p', '', t('guide.case.salvo.fireworks', { turns: SALVO_TURNS, burns: BURNING_TURNS - 1 }), node);
    if (title === 'guide.case.salvo') {
      el('p', '', t('guide.case.salvo.helicopters', {
        most: HELICOPTERS_MAX, reach: BOMB_REACH, rounds: ARRIVAL_TURNS / ROUND_TURNS, points: WRECK_POINTS, damage: BASE_DAMAGE.shell,
        move: MOVE_TURNS / ROUND_TURNS,
      }), node);
    }
    if (title === 'guide.case.burning') el('p', '', t('guide.case.burning.hydrant', { turns: JET_TURNS - 1, high: JET_HIGH }), node);
    if (title === 'guide.case.water') el('p', '', t('guide.case.water.ferry'), node);
    if (title === 'guide.case.water') el('p', '', t('guide.case.water.barges', { turns: SALVO_TURNS }), node);
    if (title === 'guide.case.buildings') table(node, buildingRows());
  }
}

/** The tabs and what the chosen one shows. */
export function renderGuide(
  root: HTMLElement, tab: GuideTab, onTab: (next: GuideTab) => void, addPicture: AddPicture,
): void {
  const row = el('div', 'raf-guide-tabs', '', root);
  row.setAttribute('role', 'tablist');
  for (const id of GUIDE_TABS) {
    const node = button('raf-guide-tab', t(`guide.tab.${id}`), row);
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', String(id === tab));
    node.addEventListener('click', () => {
      if (id !== tab) onTab(id);
    });
  }
  const body = el('div', `raf-guide-body raf-guide-${tab}-tab`, '', root);
  body.setAttribute('role', 'tabpanel');
  if (tab === 'vehicles') renderVehicles(body, addPicture);
  else if (tab === 'shells') renderShells(body, addPicture);
  else if (tab === 'cases') renderCases(body);
  else levelColumns(body, (node, key) => (node.textContent = t(key)));
}
