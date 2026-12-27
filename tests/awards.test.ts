import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sim, SimEvent } from '../src/contract';
import { addCounts, loadCounts, resetAwards } from '../src/awards/store';
import { AWARDS, awardName, awardNeed, levelOf } from '../src/awards/table';
import { createLedger, createTally, type Delta, type MatchFacts } from '../src/awards/tally';
import { setLang, TABLES, type Lang } from '../src/i18n';
import type { SceneRenderer } from '../src/render';
import { exactAim } from '../src/sim/computer';
import { SHELLS, VEHICLES } from '../src/sim/data';
import { SHELL_ORDER } from '../src/ui/shell-order';
import { ofType, rig, shoot } from './helpers';

/** The game with its whole overlay, on stand-ins for the GPU and the page. */
vi.mock('../src/game/sound', () => ({
  createSound: () => ({ play: () => {}, effect: () => {}, muted: () => false, setMuted: () => {}, volume: () => 100 }),
}));

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio(): void {}
    setSize(): void {}
    dispose(): void {}
    clear(): void {}
    render(): void {}
  },
}));

/** What the game makes its pictures with; none unless a test sets one. */
const portraits = vi.hoisted(() => ({ picture: undefined as import('../src/ui/pictures').Picture | undefined }));
vi.mock('../src/render/portraits', () => ({ createPortraits: () => portraits.picture }));

/** As much of an element as the overlay touches. */
class Node extends EventTarget {
  children: Node[] = [];
  className = '';
  scrollTop = 0;
  private text = '';
  hidden = false;
  disabled = false;
  innerHTML = '';
  alt = '';
  src = '';
  style = { setProperty: () => {} };
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(' ').filter((n) => n !== name);
      this.className = [...names, ...(on ? [name] : [])].join(' ');
    },
  };
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  appendChild(child: Node): void {
    this.children.push(child);
  }
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  remove(): void {}
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  /** A class selector only, as the menus ask for their lists. */
  querySelector(selector: string): Node | null {
    return this.all(selector.slice(1))[0] ?? null;
  }
  all(name: string): Node[] {
    const own = this.className.split(' ').includes(name) ? [this] : [];
    return [...own, ...this.children.flatMap((c) => c.all(name))];
  }
}

let nextFrame: (time: number) => void;
let now: number;
let root: Node;
let store: Map<string, string>;
let page: EventTarget & { __raf?: { sim: Sim; renderer: SceneRenderer } };

const stored = () => JSON.parse(store.get('raf-awards') ?? 'null') as { v: number; counts: Record<string, number> };

beforeEach(() => {
  now = 0;
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
  });
  portraits.picture = undefined;
  resetAwards(); // forgets counts an earlier test could not write
  store.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLang('zh-TW');
});

// ---------- counting ----------

const AT = { x: 0, y: 0, z: 0 };
const FACTS: MatchFacts = { turnNumber: 9, hp: 5000, maxHp: 10000 };

const hit = (
  side: 'player' | 'computer', cause: 'direct' | 'blast' | 'burn' | 'reflect' | 'kill', hpAfter: number,
  part: 'body' | 'wheel' | 'barrel' | null = null,
): SimEvent => ({ type: 'damage', side, amount: 1, cause, part, crit: part === 'barrel', halved: false, hpAfter });
const turn = (side: 'player' | 'computer'): SimEvent => ({ type: 'phase', turn: side, phase: 'move' });

const RECORDED: SimEvent[] = [
  turn('player'),
  { type: 'fired', side: 'player', shell: 'molotov', proc: false },
  hit('computer', 'direct', 9500, 'barrel'),
  { type: 'burn', side: 'computer', stacks: 1 },
  { type: 'collapse', cells: [1] },
  turn('computer'),
  hit('computer', 'burn', 9300), // the player's fire
  { type: 'fired', side: 'computer', shell: 'rooster', proc: false },
  { type: 'blocked', side: 'player' },
  { type: 'dodged', side: 'player' },
  { type: 'dodged', side: 'computer' },
  hit('player', 'direct', 9000, 'body'),
  hit('computer', 'blast', 9200), // its own blast
  { type: 'collapse', cells: [2] },
  { type: 'burn', side: 'computer', stacks: 0 },
  turn('player'),
  { type: 'fired', side: 'player', shell: 'beam', proc: false },
  { type: 'beam', side: 'player', from: AT, to: AT, result: 'vehicle' },
  hit('computer', 'direct', 6200, 'wheel'),
  turn('computer'),
  { type: 'fired', side: 'computer', shell: 'beam', proc: false },
  { type: 'beam', side: 'computer', from: AT, to: AT, result: 'reflected' },
  hit('computer', 'reflect', 4200),
  { type: 'blocked', side: 'player' }, // not a rooster this time
  turn('player'),
  { type: 'fired', side: 'player', shell: 'lance', proc: true },
  { type: 'procEffect', shell: 'lance', pos: AT },
  hit('computer', 'kill', 0, 'body'),
  { type: 'over', winner: 'player' },
];

const EXPECTED: Delta = {
  add: {
    'shell.molotov': 1, 'shell.beam': 1, 'shell.lance': 1, direct: 3, barrel: 1, wheel: 1, collapse: 1,
    damage: 500 + 200 + 3000 + 2000 + 4200, roosterDown: 1, dodge: 1, beamHit: 1, reflect: 1, 'kill.lance': 1,
    'matches.hard': 1, 'vehicle.ballista': 1, 'wins.hard': 1, 'won.hard.ballista': 1, 'healthy.hard': 1,
  },
  min: { 'fastest.hard': 5 },
};

const tally = () => createTally({ vehicle: 'ballista', computerVehicle: 'abrams', mode: 'hard' });

describe('counting', () => {
  it('counts each thing once, and only what the player did', () => {
    expect(tally().count(RECORDED, FACTS)).toEqual(EXPECTED);
  });

  it('gives the same however the events are cut into steps', () => {
    const counter = tally();
    const sum: Delta = { add: {}, min: {} };
    for (const e of RECORDED) {
      const { add, min } = counter.count([e], FACTS);
      for (const [key, n] of Object.entries(add)) sum.add[key] = (sum.add[key] ?? 0) + n;
      Object.assign(sum.min, min);
    }
    expect(sum).toEqual(EXPECTED);
  });

  it('counts the enemy vehicles that the player\'s shot paralysed, and no others', () => {
    const paralysed = (side: 'player' | 'computer'): SimEvent => ({ type: 'paralysed', side });
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'mjolnir', proc: false }, paralysed('computer'), paralysed('player'),
      turn('computer'), { type: 'fired', side: 'computer', shell: 'mjolnir', proc: false }, paralysed('computer'), paralysed('player'),
    ], FACTS);
    expect(add).toEqual({ 'shell.mjolnir': 1, paralyse: 1 });
  });

  it('counts the swords that the player\'s throw left standing, and no others', () => {
    const landed: SimEvent = { type: 'swordLanded', cell: 3 };
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'sword', proc: false }, landed, landed,
      turn('computer'), { type: 'fired', side: 'computer', shell: 'sword', proc: false }, landed,
    ], FACTS);
    expect(add).toEqual({ 'shell.sword': 1, swordStood: 2 });
  });

  it('gives no wheel hit for a vehicle that runs its own wheel into a sword during the player\'s shot', () => {
    const { add } = tally().count([
      turn('player'), { type: 'fired', side: 'player', shell: 'shell', proc: false },
      { type: 'swordBroken', cell: 3, cause: 'vehicle' }, { type: 'wheelHit', side: 'computer', wheel: 0 },
    ], FACTS);
    expect(add).toEqual({ 'shell.shell': 1 });
  });

  it('counts the runner bike as driven, and no healthy win after it split off', () => {
    const counter = createTally({ vehicle: 'runner', computerVehicle: 'abrams', mode: 'easy' });
    const { add } = counter.count(
      [{ type: 'transform', side: 'player', to: 'runnerBike' }, { type: 'over', winner: 'player' }],
      { turnNumber: 4, hp: 3000, maxHp: 3000 },
    );
    expect(add).toMatchObject({ 'vehicle.runner': 1, 'vehicle.runnerBike': 1, 'won.easy.runner': 1 });
    expect(add).not.toHaveProperty(['healthy.easy']);
    expect(add).not.toHaveProperty(['won.easy.runnerBike']);
  });

  it('takes back what a repair replaces, and counts what it brings', () => {
    const [ledger, plain] = [createLedger(tally(), 60), createLedger(tally(), 60)];
    const past = RECORDED.slice(0, 4);
    const wrong: SimEvent[] = [
      { type: 'transform', side: 'player', to: 'runnerBike' }, { type: 'fired', side: 'player', shell: 'beam', proc: false },
      { type: 'dodged', side: 'player' },
    ];
    for (const l of [ledger, plain]) past.forEach((e, i) => l.count(i, [e], FACTS));
    wrong.forEach((e, i) => ledger.count(10 + i, [e], FACTS));
    expect(ledger.total).not.toEqual(plain.total);
    ledger.rewind(10);
    expect(ledger.total).toEqual(plain.total);
    for (const l of [ledger, plain]) RECORDED.slice(4).forEach((e, i) => l.count(10 + i, [e], FACTS));
    expect(ledger.total).toEqual(plain.total);
    expect(ledger.total.add).toEqual(EXPECTED.add);
    ledger.rewind(1000); // nothing has been counted since
    expect(ledger.total.add).toEqual(EXPECTED.add);
  });

  it('reads a real shot of the rules', () => {
    const { sim } = rig('howitzer', 'tiger2');
    const events = shoot(sim);
    const counter = createTally({ vehicle: 'howitzer', computerVehicle: 'tiger2', mode: 'easy' });
    const lost = sim.state.computer.maxHp - sim.state.computer.hp;
    expect(ofType(events, 'fired')).toHaveLength(1);
    expect(counter.count(events, FACTS).add).toMatchObject({ 'shell.shell': 1, direct: 1, damage: lost });
  });
});

// ---------- storage ----------

describe('storage', () => {
  it.each([
    ['missing', undefined], ['not JSON', '{'], ['null', 'null'], ['a number', '7'], ['an old version', '{"v":0,"counts":{"direct":9}}'],
    ['no version', '{"direct":9}'], ['no counts', '{"v":1}'], ['counts of the wrong type', '{"v":1,"counts":"x"}'],
  ])('starts empty when it is %s', (_name, text) => {
    if (text !== undefined) store.set('raf-awards', text);
    expect(loadCounts().direct).toBeUndefined();
    expect(stored().v).toBe(1);
  });

  it('takes only plain numbers', () => {
    store.set('raf-awards', '{"v":1,"counts":{"direct":2,"dodge":-1,"wheel":"3","barrel":null,"beamHit":1e999}}');
    expect(loadCounts()).toEqual({ direct: 2 });
  });

  it('survives storage that is blocked, and keeps the counts for the visit', () => {
    const refuse = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(addCounts({ add: { direct: 1 }, min: {} })).toContainEqual({ id: 'effect.direct', level: 1 });
    expect(addCounts({ add: { direct: 1 }, min: {} })).toEqual([]);
    expect(loadCounts().direct).toBe(2);
    vi.stubGlobal('localStorage', undefined);
    expect(() => addCounts({ add: { direct: 1 }, min: {} })).not.toThrow();
  });

  it('takes over the win records once', async () => {
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    store.set('raf-record-hell', JSON.stringify({ wins: 1, losses: 0 }));
    const seeded = { 'wins.easy': 4, 'matches.easy': 6, 'wins.hard': 0, 'matches.hard': 0, 'wins.hell': 1, 'matches.hell': 1 };
    expect(loadCounts()).toEqual(seeded);
    store.set('raf-record', JSON.stringify({ wins: 9, losses: 2 }));
    vi.resetModules();
    expect((await import('../src/awards/store')).loadCounts()).toEqual(seeded);
    expect(levelOf(AWARDS.find((a) => a.id === 'mode.hell.first')!, loadCounts())).toBe(1);
  });

  it('is emptied by a reset, and the records do not fill it again', () => {
    store.set('raf-record', JSON.stringify({ wins: 4, losses: 2 }));
    loadCounts();
    resetAwards();
    expect(loadCounts()).toEqual({});
    expect(store.get('raf-record')).toContain('4');
  });

  it('tells a crossed threshold once, also after a reload', async () => {
    const shot = { add: { 'shell.beam': 1 }, min: {} };
    expect(addCounts(shot)).toEqual([{ id: 'use.shell.beam', level: 1 }]);
    for (let i = 2; i < 25; i++) expect(addCounts(shot)).toEqual([]);
    expect(addCounts(shot)).toEqual([{ id: 'use.shell.beam', level: 2 }]);
    vi.resetModules();
    const again = await import('../src/awards/store');
    expect(again.addCounts(shot)).toEqual([]);
    expect(again.loadCounts()['shell.beam']).toBe(26);
  });

  it('keeps the fastest win, and a damage made of fractions reaches its whole number', () => {
    const win = (turns: number) => addCounts({ add: {}, min: { 'fastest.easy': turns } });
    expect(win(12)).toEqual([{ id: 'mode.easy.fastest', level: 2 }]);
    expect(win(15)).toEqual([]);
    expect(loadCounts()['fastest.easy']).toBe(12);
    for (let i = 0; i < 5; i++) addCounts({ add: { damage: 1000 / 6 }, min: {} });
    expect(addCounts({ add: { damage: 1000 / 6 }, min: {} })).toEqual([{ id: 'effect.damage', level: 1 }]);
  });
});

// ---------- definitions ----------

describe('the award table', () => {
  it('has a name and a requirement in every language for every award', () => {
    for (const lang of Object.keys(TABLES) as Lang[]) {
      setLang(lang);
      for (const award of AWARDS) {
        for (const text of [awardName(award), awardNeed(award, award.levels[0])]) {
          expect(text, `${lang} ${award.id}`).toMatch(/^[^{}]+$/);
        }
      }
    }
  });

  it('has one row for each id, with one level or four that get harder', () => {
    expect(new Set(AWARDS.map((a) => a.id)).size).toBe(AWARDS.length);
    for (const { id, levels, lower, of } of AWARDS) {
      expect(levels.length, id).toBe(typeof of === 'string' && id !== 'mode.hell.first' ? 4 : 1);
      expect([...levels].sort((a, b) => (lower ? b - a : a - b)), id).toEqual(levels);
    }
  });

  it('has a usage award for every vehicle and shell of the data lists', () => {
    for (const id of Object.keys(VEHICLES)) expect(AWARDS.map((a) => a.of)).toContain(`vehicle.${id}`);
    for (const id of Object.keys(SHELLS)) expect(AWARDS.map((a) => a.of)).toContain(`shell.${id}`);
  });

  it('asks for a win with the vehicles that can be chosen', () => {
    const all = AWARDS.find((a) => a.id === 'mode.easy.all')!;
    const choosable = Object.values(VEHICLES).filter((v) => v.selectable);
    expect(all.levels).toEqual([choosable.length]);
    expect(levelOf(all, Object.fromEntries(choosable.map((v) => [`won.easy.${v.id}`, 1])))).toBe(1);
  });
});

// ---------- in the game ----------

const FRAME = 1000 / 60;

function frames(n: number): void {
  for (let i = 0; i < n; i++) nextFrame((now += FRAME));
}

const click = (node: Node) => void node.dispatchEvent(new Event('click'));
function touch(node: Node): void {
  for (const type of ['pointerdown', 'pointerup']) {
    node.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: 5, clientY: 5 }));
  }
}

const one = (name: string) => root.all(name)[0];
const notice = () => one('raf-award-slot').textContent;

/** A fresh page load. */
async function load(query = '') {
  vi.resetModules();
  page = Object.assign(new EventTarget(), {
    setTimeout: () => 0, clearTimeout: () => {}, matchMedia: (query: string) => Object.assign(new EventTarget(), { matches: query.includes('reduced-motion') }),
    location: { search: `?${query}&map=battlefield&seed=1&q=low` },
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', (page as unknown as Window).location);
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: 'test', maxTouchPoints: 0 });
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hidden: false, createElement: () => new Node(), documentElement: new Node(),
  }));
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => void (nextFrame = run));
  root = new Node();
  const { startGame } = await import('../src/game/game');
  startGame({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement, root as unknown as HTMLElement);
  frames(2);
}

const busy = (renderer: SceneRenderer) => renderer.inScene() || renderer.windingUp() || renderer.collapsing();

/** Frames until the check holds; no notice may be up in any frame of a scene or wind-up. */
function watch(done: () => boolean, seen: Set<string>): void {
  const { renderer } = page.__raf!;
  for (let i = 0; i < 4000 && !done(); i++) {
    frames(1);
    if (busy(renderer)) expect(notice()).toBe('');
    if (notice()) seen.add(notice());
  }
  expect(done()).toBe(true);
}

function fire(sim: Sim): void {
  const { player, computer, playerShell, terrain } = sim.state;
  sim.endMove();
  const aim = exactAim(player, computer, playerShell, terrain);
  sim.setAim(aim.yaw, aim.pitch);
  expect(sim.fire()).toBe(true);
}

describe('in a match', () => {
  it('counts a whole match of the played mode, once, and keeps it over a reload', async () => {
    store.set('raf-difficulty', 'hard');
    store.set('raf-record-hard', JSON.stringify({ wins: 2, losses: 0 }));
    await load();
    click(one('raf-primary'));
    click(root.all('raf-card').filter((c) => c.textContent.startsWith(VEHICLES.howitzer.nameEn)).at(-1)!); // the HUD's come first
    click(root.all('raf-card').filter((c) => c.textContent.startsWith(SHELLS.shell.nameEn)).at(-1)!);
    frames(2);
    const { sim } = page.__raf!;
    const seen = new Set<string>();
    let shots = 0;
    while (!sim.state.winner) {
      watch(() => !!sim.state.winner || (sim.state.turn === 'player' && sim.state.phase === 'move'), seen);
      if (sim.state.winner) break;
      fire(sim);
      shots += 1;
      watch(() => !!sim.state.winner || sim.state.turn === 'computer', seen);
      expect(shots).toBeLessThan(60);
    }
    watch(() => one('raf-result-awards') !== undefined, seen);

    expect(sim.state.winner).toBe('player');
    const { counts } = stored();
    expect(counts).toMatchObject({
      'matches.hard': 3, 'wins.hard': 3, 'vehicle.howitzer': 1, 'shell.shell': shots,
    });
    expect(counts['fastest.hard']).toBe(Math.ceil(sim.state.turnNumber / 2));
    expect(counts.direct).toBeGreaterThan(0);
    expect(counts.damage).toBeGreaterThan(0);
    expect(JSON.parse(store.get('raf-record-hard')!).wins).toBe(counts['wins.hard']);
    expect([...seen].join()).toContain('Award earned');
    const listed = one('raf-result-awards').textContent;
    expect(listed).toContain(`${VEHICLES.howitzer.nameEn} Crew`);
    expect(listed).toContain('Dead On');
    expect(notice()).toBe('');

    await load();
    expect(stored().counts).toEqual(counts);
  });

  it('counts a shot once although its events are shown after the wind-up', async () => {
    await load('vehicle=howitzer&shell=beam&enemy=tiger2');
    const { sim, renderer } = page.__raf!;
    frames(3);
    sim.endMove();
    sim.setAim(1.571, -0.012);
    sim.fire();
    frames(1);
    expect(renderer.windingUp()).toBe(true);
    const counted = stored().counts;
    expect(counted).toMatchObject({ 'shell.beam': 1, beamHit: 1, direct: 1 });
    watch(() => sim.state.turn === 'computer', new Set());
    frames(30);
    expect(stored().counts).toMatchObject({
      'shell.beam': 1, beamHit: 1, direct: 1, damage: sim.state.computer.maxHp - sim.state.computer.hp,
    });
  });

  it('holds its notices back while a scene, a wind-up or a collapse plays', async () => {
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    const { sim, renderer } = page.__raf!;
    const playing = vi.spyOn(renderer, 'inScene').mockReturnValue(false);
    fire(sim);
    watch(() => sim.state.projectiles.length === 0, new Set());
    watch(() => notice() !== '', new Set());
    const first = notice();

    for (const flag of ['inScene', 'windingUp', 'collapsing'] as const) {
      const spy = flag === 'inScene' ? playing : vi.spyOn(renderer, flag);
      spy.mockReturnValue(true);
      frames(1);
      expect(notice(), flag).toBe('');
      spy.mockReturnValue(false);
      frames(1);
      expect(notice(), flag).toBe(first); // it comes back
    }
    watch(() => notice() !== '' && notice() !== first, new Set()); // then the next one, on its own
    expect(one('raf-award-slot').all('raf-earned')).toHaveLength(1);
  });
});

describe('the shell picker', () => {
  it('keeps its close button in its own head, not in the corner of the screen', async () => {
    await load();
    const [close] = one('raf-picker').all('raf-back');
    expect(close.className.split(' ')).not.toContain('raf-corner');
  });

  const entries = () => one('raf-picker').all('raf-card');
  const open = () => touch(one('raf-shell'));
  const shut = () => click(one('raf-picker').all('raf-back')[0]);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const alts = () => entries().map((e) => e.all('raf-picture').map((slot) => slot.children.map((image) => image.alt)));
  const names = () => entries().map((e) => [[e.all('raf-shell-name')[0].textContent]]);

  it('shows every shell with its picture, named in the language of the moment, asked for once', async () => {
    const picture = vi.fn(async (kind: string, id: string) => `data:${kind}/${id}`);
    portraits.picture = picture;
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    expect(picture).not.toHaveBeenCalled();
    open();
    expect(one('raf-picker').hidden).toBe(false);
    await settle();
    expect(alts()).toEqual(names());
    expect(entries()).toHaveLength(Object.keys(SHELLS).length);
    shut();
    open();
    await settle();
    expect(alts()).toEqual(names());
    expect(picture.mock.calls).toEqual(SHELL_ORDER.map((id) => ['shell', id, expect.any(Function)]));

    const before = names();
    touch(one('raf-lang')); // in the settings
    expect(names()).not.toEqual(before);
    expect(alts()).toEqual(names());
  });

  it('is text only without a maker of pictures', async () => {
    await load('vehicle=howitzer&shell=shell&enemy=tiger2');
    open();
    expect(one('raf-picker').hidden).toBe(false);
    await settle();
    expect(one('raf-picker').all('raf-picture')).toEqual([]);
  });
});

describe('the awards screen', () => {
  const row = (id: string) => root.all('raf-award').find((n) => n.attributes['data-award'] === id)!;
  const dimmed = (id: string) => row(id).className.includes('raf-dimmed');

  it('shows every award by section, earned or dimmed, and resets after a yes', async () => {
    store.set('raf-record-hell', JSON.stringify({ wins: 1, losses: 0 }));
    await load();
    click(one('raf-to-awards'));
    for (const section of ['modes', 'vehicles', 'shells', 'effects']) expect(one(`raf-awards-${section}`)).toBeDefined();
    expect(root.all('raf-award')).toHaveLength(AWARDS.length);
    expect([dimmed('mode.hell.wins'), dimmed('mode.hell.first'), dimmed('mode.easy.wins')]).toEqual([false, false, true]);
    expect(row('mode.hell.wins').textContent).toContain('Bronze\u30001 / 5');
    expect(row('mode.easy.wins').textContent).toContain('Wins on Easy: 1');
    expect(row('mode.easy.fastest').textContent).toContain('No win yet');

    const dialog = root.all('raf-confirm').find((n) => n.textContent.includes('Erase'))!;
    click(one('raf-reset'));
    expect(dialog.hidden).toBe(false);
    touch(dialog.all('raf-no')[0]);
    expect([dialog.hidden, stored().counts['wins.hell']]).toEqual([true, 1]);

    click(one('raf-reset'));
    touch(dialog.all('raf-yes')[0]);
    expect([dialog.hidden, stored().counts]).toEqual([true, {}]);
    expect(dimmed('mode.hell.wins')).toBe(true);

    click(one('raf-screen').all('raf-back')[0]);
    expect(one('raf-to-awards')).toBeDefined();
    expect(root.all('raf-award')).toHaveLength(0);
  });
});
