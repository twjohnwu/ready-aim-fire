import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_W } from '../src/contract';
import type { HudView, UiHandlers, VehicleId, VehicleState } from '../src/contract';
import { setLang, t, TABLES, type Lang, type MessageKey } from '../src/i18n';
import { VEHICLES } from '../src/sim/data';
import { mulberry32 } from '../src/sim/rng';
import { movementOf, refreshVehicle, wheelZone } from '../src/sim/vehicle';
import { createHud, type Hud } from '../src/ui/hud';
import { install, type FakeElement } from './fakedom';
import { rig } from './helpers';
import { sheet } from './sheet';

const IDS = Object.keys(VEHICLES) as VehicleId[];
const LANGS = Object.keys(TABLES) as Lang[];
const EAST = { x: 1, z: 0 };
const SIDES = ['player', 'computer'] as const;
type Side = (typeof SIDES)[number];

/** A vehicle on flat ground, with these wheels lost, and what the game adds to it for the HUD. */
function vehicle(id: VehicleId, lost: number[] = [], cratered = false) {
  const { sim } = rig(id, 'abrams');
  const { player, terrain } = sim.state;
  if (cratered) terrain.crater.fill(1);
  for (const wheel of lost) player.wheelsHit[wheel] = true;
  refreshVehicle(player, terrain);
  return { ...player, movement: movementOf(player, terrain) };
}

let page: ReturnType<typeof install>;
let root: FakeElement;
let hud: Hud;

beforeEach(() => {
  page = install({ rect: { width: 10, height: 10 } });
  setLang('en-US');
  root = page.root;
  hud = createHud(root as unknown as HTMLElement, {} as UiHandlers);
  hud.show();
});
afterEach(() => {
  setLang('en-US');
  page.reset();
  vi.unstubAllGlobals();
});

function show(player: VehicleState, computer: VehicleState = vehicle('abrams'), change: Partial<HudView> = {}): void {
  hud.update({
    player, computer, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0, canAim: false,
    canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 1,
    ...change,
  } as HudView);
}

const readout = (side: Side) => root.all(`raf-${side}`)[0].all('raf-movement')[0];
const speed = (side: Side = 'player') => readout(side).all('raf-speed')[0].textContent;
const tags = (side: Side = 'player') => readout(side).all('raf-tag').filter((n) => !n.hidden).map((n) => n.textContent);
const diagram = (side: Side = 'player') => readout(side).all('raf-wheels')[0];
/** The wheels as the markup of the diagram draws them. */
const marks = (side: Side = 'player') => [...diagram(side).innerHTML.matchAll(/<g ([^>]*)><rect ([^>]*)\/>(<path [^>]*>)?<\/g>/g)]
  .map(([, group, rect, cross]) => {
    const of = (text: string, name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`).exec(text)![1];
    return {
      lost: of(group, 'class').includes('raf-lost'), crossed: !!cross, wheel: Number(of(group, 'data-wheel')),
      side: of(group, 'data-side'), end: of(group, 'data-end'), x: Number(of(rect, 'x')), y: Number(of(rect, 'y')),
    };
  });
const lostMarks = (side: Side = 'player') => marks(side).filter((m) => m.lost).map((m) => m.wheel);
const flashing = (side: Side = 'player') => readout(side).classList.contains('raf-wheel-flash');

describe('the wheel diagram', () => {
  it.each(IDS)('marks exactly the wheel of %s that is hit, where the rules have it', (id) => {
    const count = VEHICLES[id].wheels;
    show(vehicle(id));
    expect(marks()).toHaveLength(count);
    expect(diagram().hidden).toBe(count === 0);
    for (let wheel = 0; wheel < count; wheel++) {
      show(vehicle(id, [wheel]));
      expect(lostMarks()).toEqual([wheel]);
      expect(diagram().getAttribute('aria-label')).toBe(t('hud.wheelsLost', { lost: 1, total: count }));
      const places = marks().map((mark, i) => {
        const zone = wheelZone(id, i);
        expect([mark.wheel, mark.side, mark.end]).toEqual([i, zone.side ?? 'none', zone.end ?? 'none']);
        // The driver's left is on the left, the front at the top.
        expect(Math.sign(mark.x + 3 - 10)).toBe(zone.side === 'left' ? -1 : zone.side === 'right' ? 1 : 0);
        expect(Math.sign(mark.y + 4 - 12)).toBe(zone.end === 'front' ? -1 : zone.end === 'rear' ? 1 : 0);
        expect(mark.crossed).toBe(i === wheel);
        return `${mark.x},${mark.y}`;
      });
      expect(new Set(places).size).toBe(count);
    }
  });
});

describe('the speed and the tags', () => {
  /** What the rules say is to be read, in the current language. */
  function expected(v: ReturnType<typeof vehicle>) {
    const { speed: now, baseSpeed, pull, turnFactor, energyFactor, craterSlowdown } = v.movement;
    return {
      speed: t('hud.speed', { speed: now === baseSpeed ? now : `${now}/${baseSpeed}` }),
      tags: [
        pull > 0 && t('hud.pullsLeft'),
        pull < 0 && t('hud.pullsRight'),
        turnFactor < 1 && t('hud.slowTurn'),
        energyFactor > 1 && t('hud.energyCost', { factor: String(Math.round(energyFactor * 100) / 100) }),
        craterSlowdown > 0 && t('hud.inCrater', { slow: craterSlowdown }),
      ].filter(Boolean),
    };
  }

  /** Shows each vehicle with each of these losses, on level ground and in a crater. A loss has a bit for each wheel. */
  function followTheRules(losses: (wheels: number) => number[]) {
    for (const id of IDS) {
      const count = VEHICLES[id].wheels;
      for (const set of losses(count)) {
        for (const cratered of [false, true]) {
          const v = vehicle(id, [...Array(count).keys()].filter((i) => set & (1 << i)), cratered);
          show(v);
          expect([speed(), tags()]).toEqual([expected(v).speed, expected(v).tags]);
        }
      }
    }
  }

  it.each(LANGS.slice(0, 1))('follow the rules for every vehicle and loss, in %s', (lang) => {
    setLang(lang);
    followTheRules((wheels) => [...Array(1 << wheels).keys()]);
  });

  it.each(LANGS.slice(1))('follow the rules for every vehicle with no wheel lost, any one and all of them, in %s', (lang) => {
    setLang(lang);
    followTheRules((wheels) => [0, ...Array.from({ length: wheels }, (_, i) => 1 << i), (1 << wheels) - 1]);
  });

  it('are the plain speed and nothing else with no loss', () => {
    show(vehicle('quarryback'));
    expect([speed(), tags(), lostMarks(), flashing()]).toEqual([t('hud.speed', { speed: VEHICLES.quarryback.speed }), [], [], false]);
  });

  it('change with the language', () => {
    show(vehicle('quarryback', [0]));
    for (const lang of LANGS) {
      setLang(lang);
      expect(tags().length).toBeGreaterThan(0);
      expect(tags()).toEqual(expected(vehicle('quarryback', [0])).tags);
      expect(diagram().getAttribute('aria-label')).toBe(t('hud.wheelsLost', { lost: 1, total: 4 }));
    }
  });

  it('have their words in every language', () => {
    const keys: MessageKey[] = [
      'hud.wheelsLost', 'hud.pullsLeft', 'hud.pullsRight', 'hud.slowTurn', 'hud.energyCost', 'hud.inCrater',
    ];
    for (const lang of LANGS) for (const key of keys) expect(TABLES[lang][key], `${lang} ${key}`).toMatch(/\S/);
  });
});

describe('whose readout shows', () => {
  it.each([
    ['easy', { difficulty: 'easy' }],
    ['hard', { difficulty: 'hard' }],
    ['two players, whatever the difficulty says', { difficulty: 'hell', pvp: true }],
  ] as const)("both, on %s", (_, change) => {
    const other = vehicle('quarryback', [0, 2], true);
    show(vehicle('howitzer'), other, change);
    expect([readout('player').hidden, readout('computer').hidden]).toEqual([false, false]);
    expect(speed('computer')).toBe(t('hud.speed', { speed: `${other.movement.speed}/${other.movement.baseSpeed}` }));
    expect(lostMarks('computer')).toEqual([0, 2]);
    expect(tags('computer').length).toBeGreaterThan(0);
    expect(tags('player')).toEqual([]);
  });

  it("not the computer's on hell, where the player's stays", () => {
    show(vehicle('howitzer', [0]), vehicle('quarryback', [0]), { difficulty: 'hell' });
    expect([readout('player').hidden, readout('computer').hidden]).toEqual([false, true]);
    show(vehicle('howitzer', [0]), vehicle('quarryback', [0, 1]), { difficulty: 'hell' });
    expect(flashing('computer')).toBe(false);
  });
});

describe("upright, where the computer's block takes the place of the player's", () => {
  /** The player steers out of the way of the computer's throw. */
  const DODGE = { turn: 'computer', phase: 'flight', canDrive: true } as const;
  /** The player's own readout where it can be seen: under no hidden node. */
  const seen = () => root.all('raf-movement').filter((node) => {
    for (let at: FakeElement | null = node; at; at = at.parent) if (at.hidden) return false;
    return true;
  });
  const mirror = () => root.all('raf-own-energy')[0].all('raf-movement')[0];

  beforeEach(() => hud.setUpright(true));

  it.each(['easy', 'hard', 'hell'] as const)("mirrors the player's speed, wheels and tags while they dodge, on %s", (difficulty) => {
    const mine = vehicle('quarryback', [0], true);
    show(mine, vehicle('abrams'), { ...DODGE, difficulty });
    expect(seen()).toContain(mirror());
    expect(mirror().textContent).toContain(t('hud.speed', { speed: `${mine.movement.speed}/${mine.movement.baseSpeed}` }));
    expect(mirror().all('raf-wheels')[0].innerHTML).toContain('raf-lost');
    expect(mirror().all('raf-tag').filter((n) => !n.hidden).length).toBeGreaterThan(0);
    // The computer's own is still not told on hell.
    expect(readout('computer').hidden).toBe(difficulty === 'hell');
    expect(seen()).toHaveLength(difficulty === 'hell' ? 1 : 2);
  });

  it('takes it away when the dodge ends, and shows it once when the block is the player\'s', () => {
    const mine = vehicle('quarryback', [0]);
    show(mine, vehicle('abrams'), DODGE);
    show(mine, vehicle('abrams'), { turn: 'computer', phase: 'move', canDrive: false });
    expect(seen()).toEqual([readout('computer')]);
    show(mine, vehicle('abrams'), { turn: 'player', phase: 'move', canDrive: true });
    expect(seen()).toEqual([readout('player')]);
  });

  it("mirrors it too while something that happened to the enemy shows their block on the player's move", () => {
    const mine = vehicle('howitzer');
    const them = vehicle('abrams');
    show(mine, them);
    show(mine, { ...them, hp: them.hp - 100 });
    expect(seen()).toContain(mirror());
    hud.show(); // ends the glance and its timer
  });

  it('is not needed sideways, where both blocks show', () => {
    hud.setUpright(false);
    show(vehicle('howitzer'), vehicle('abrams'), DODGE);
    expect(seen()).toEqual([readout('player'), readout('computer')]);
  });
});

describe('the flash', () => {
  it.each(SIDES)('comes with a new hit on the %s side, not with an unchanged update', (side) => {
    const put = (lost: number[]) => {
      const v = vehicle('quarryback', lost);
      show(side === 'player' ? v : vehicle('quarryback'), side === 'computer' ? v : vehicle('quarryback'));
    };
    const over = () => page.send(readout(side), 'animationend');
    put([]);
    expect(flashing(side)).toBe(false);
    put([1]);
    expect(flashing(side)).toBe(true);
    over();
    put([1]);
    setLang('zh-TW');
    expect(flashing(side)).toBe(false);
    put([1, 3]);
    expect(flashing(side)).toBe(true);
    over();
    put([]); // a repaired match
    expect(flashing(side)).toBe(false);
  });

  it('does not come with what was lost before the match was shown, or with another vehicle', () => {
    show(vehicle('quarryback'));
    hud.show();
    show(vehicle('quarryback', [0]));
    expect(flashing()).toBe(false);
    show(vehicle('mangonel', [0, 1]));
    expect(flashing()).toBe(false);
  });

  it('lasts 0.8 s and not where motion is unwelcome', () => {
    expect(sheet()).toMatch(/\.raf-movement\.raf-wheel-flash \{\s*animation: raf-wheel-flash 0\.8s/);
    expect(sheet()).toMatch(/:where\(\[data-motion='reduced'\]\) \.raf-movement\.raf-wheel-flash \{\s*animation: none/);
  });
});

describe('what the rules say of a movement', () => {
  it('is what driving does, for random losses', () => {
    const random = mulberry32(11);
    let pulled = 0;
    for (let n = 0; n < 200; n++) {
      const id = IDS[Math.floor(random() * IDS.length)];
      const { sim } = rig(id, 'abrams');
      const { player, terrain } = sim.state;
      player.wheelsHit = player.wheelsHit.map(() => random() < 0.5);
      if (random() < 0.3) terrain.crater.fill(1);
      refreshVehicle(player, terrain);
      const told = movementOf(player, terrain);
      expect(told.speed).toBe(player.speed);
      expect(told.lost.map((z) => z.wheel)).toEqual(player.wheelsHit.flatMap((hit, i) => (hit ? [i] : [])));
      const { x, z, energy } = player;
      expect(terrain.height[Math.floor(z) * MAP_W + Math.floor(x)]).toBe(player.y);
      const dt = 0.05;
      sim.step(dt, EAST);
      if (player.brokenDown || player.paralysis === 'paralysed') continue;
      const covered = Math.hypot(player.x - x, player.z - z);
      expect(covered).toBeCloseTo(told.speed * dt, 5);
      expect((energy - player.energy) / covered).toBeCloseTo(told.energyFactor, 5);
      // Heading east, the driver's left is towards -z.
      expect(Math.sign(Math.round((z - player.z) * 1e6))).toBe(told.pull);
      pulled += told.pull === 0 ? 0 : 1;
    }
    expect(pulled).toBeGreaterThan(20);
  });
});
