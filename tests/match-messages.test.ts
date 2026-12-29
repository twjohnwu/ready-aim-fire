import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MatchState } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { setLang } from '../src/i18n';
import { install } from './fakedom';
import { sheet } from './sheet';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('the messages of a match that is taken over', () => {
  it('are not held back as repeats of what was told before', () => {
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    const told: string[] = [];
    const announcer = createAnnouncer((text) => told.push(text));
    const caught = () => announcer.announce([{ type: 'burn', side: 'player', stacks: 1 }]);
    caught();
    const calm = { burnStacks: 0 } as MatchState['player'];
    announcer.sync({ player: calm, computer: calm });
    caught();
    expect(told.length).toBe(2);
  });

  it('are taken off the screen with the banner, and what is about the page stays', async () => {
    const timers: (() => void)[] = [];
    const page = install({ setTimeout: (run) => timers.push(run), clearTimeout: () => {} });
    const { createUi } = await import('../src/ui');
    const nothing = () => {};
    const ui = createUi(page.root as unknown as HTMLElement, {
      onStart: nothing, onEndMove: nothing, onAimDelta: nothing, onFire: nothing, onPass: nothing,
      onChangeShell: nothing, onRestart: nothing, onQuit: nothing, onMute: nothing,
      audio: {
        sound: { volume: () => 50, setVolume: nothing, sample: nothing },
        music: { on: () => true, setOn: nothing, volume: () => 50, setVolume: nothing },
      },
    });
    const shown = () => page.root.all('raf-toast').map((n) => n.textContent);
    const hit = () => ui.hitBanner({ who: 'banner.who.player', label: 'banner.hit', suffix: '', symbol: 'badge.hit', tone: 'hull' });
    ui.toast('of an event');
    ui.toast('of the page', 'page');
    ui.toast('of the match', 'match');
    ui.showMap('battlefield');
    ui.toast('of an event too', 'event');
    const [, , , map] = shown();
    hit();
    expect(page.root.all('raf-hit').length).toBe(1);
    const set = timers.length;
    // A repair: the match is still the same one.
    ui.clearMessages('event');
    expect(shown()).toEqual(['of the page', 'of the match', map]);
    expect(page.root.all('raf-hit')).toEqual([]);
    expect(timers.length).toBe(set); // what stays keeps the time it had
    ui.toast('of an event again');
    hit();
    // Another match, or the other seat.
    ui.clearMessages('match', 'event');
    expect(shown()).toEqual(['of the page']);
    expect(page.root.all('raf-hit')).toEqual([]);
  });
});

describe('the messages on a screen that is too low for all of them', () => {
  /** What the stylesheet says of exactly this selector. */
  const rule = (selector: string) => {
    const rules = [...sheet().replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)];
    return Object.fromEntries(rules.filter(([, name]) => name.trim() === selector)
      .flatMap(([, , body]) => body.split(';').map((line) => line.split(/:(.*)/s).map((s) => s.trim())).filter(([name]) => name)));
  };

  it('stay between the hit banner and the lower edge, the newest in sight and the oldest cut off', () => {
    const stack = rule('.raf-toasts');
    expect([stack.top, stack.bottom]).toEqual(['min(var(--safe-t) + 216px, 100% - var(--safe-b) - 78px)', 'calc(var(--safe-b) + 8px)']);
    // The newest is the last one, at the lower end once there is no room left; before that the space goes below it.
    expect([stack['flex-direction'], stack['justify-content']]).toEqual(['column', 'flex-end']);
    expect(rule('.raf-toast:last-child')['margin-bottom']).toBe('auto');
    expect(rule('.raf-toast').flex).toBe('none');
    expect(stack['clip-path']).toBe('inset(-14px 0 0)');
    // Upright only the top is another one.
    expect(Object.keys(rule('.raf-upright .raf-toasts'))).toEqual(['top']);
  });

  it.each([[220, 0, 0], [260, 0, 21], [320, 0, 21], [390, 47, 21]])('have room for one of two lines on a screen %i px high, with %i px above and %i below that are not for use', (height, above, below) => {
    const px = (length: string) => length.split(',').map((part) => part.trim().split(/ (?=[+-] )/).reduce((sum, term) => {
      const [sign, value] = term.startsWith('- ') ? [-1, term.slice(2)] : [1, term.replace('+ ', '')];
      const known: Record<string, number> = { 'var(--safe-t)': above, 'var(--safe-b)': below, '100%': height };
      return sum + sign * (known[value] ?? Number.parseFloat(value));
    }, 0));
    const { top, bottom } = rule('.raf-toasts');
    const inner = (length: string) => length.replace(/^(min|calc)\((.*)\)$/, '$2');
    const room = height - Math.min(...px(inner(top))) - Math.min(...px(inner(bottom)));
    const toast = rule('.raf-toast');
    const lines = 2 * Number.parseFloat(toast['font-size']) * Number.parseFloat(rule('.raf,\n#ui > .raf')['line-height']);
    expect(lines).toBeGreaterThan(50);
    expect(room).toBeGreaterThanOrEqual(lines + 2 * Number.parseFloat(toast.padding) + 2 * Number.parseFloat(toast.border));
    if (height > 300) expect(Math.min(...px(inner(top)))).toBe(above + 216); // nowhere else is it higher up than below the hit banner
  });
});

describe('the message of a wheel run into a sword', () => {
  it.each([
    ['en-US', /^Your .*wheel.* damaged: /],
    ['zh-TW', /^我方.*輪.*受損：/],
  ] as const)('is that of a wheel hit, in %s', (lang, expected) => {
    setLang(lang);
    const told: string[] = [];
    createAnnouncer((text) => told.push(text), () => 'howitzer').announce([
      { type: 'swordBroken', cell: 3, cause: 'vehicle' }, { type: 'wheelHit', side: 'player', wheel: 0 },
    ]);
    setLang('en-US');
    expect(told).toEqual([expect.stringMatching(expected)]);
  });
});

describe('the message of a wheel lost to an animal', () => {
  it.each([
    ['en-US', 'Your vehicle ran into an animal with horns', /^Your .*wheel.* damaged: /],
    ['zh-TW', '我方撞上有角的動物', /^我方.*輪.*受損：/],
  ] as const)('says so, and then what a wheel hit says, in %s', (lang, animal, wheel) => {
    setLang(lang);
    const told: string[] = [];
    createAnnouncer((text) => told.push(text), () => 'howitzer').announce([
      { type: 'sceneryBroken', side: 'player', cell: 2, kind: 'sheep', cause: 'vehicle' },
      { type: 'sceneryBroken', side: 'player', cell: 4, kind: 'merino', cause: 'blast' },
      { type: 'sceneryBroken', side: 'player', cell: 3, kind: 'deer', cause: 'vehicle' }, { type: 'wheelHit', side: 'player', wheel: 0 },
    ]);
    setLang('en-US');
    expect(told).toEqual([animal, expect.stringMatching(wheel)]);
  });
});

describe('the messages of a paralysis', () => {
  it.each([
    ['en-US', ['Enemy vehicle is paralysed', 'Enemy vehicle loses the turn', 'Your vehicle is paralysed']],
    ['zh-TW', ['敵方被麻痺了', '敵方失去這回合', '我方被麻痺了']],
  ] as const)('are told in %s', (lang, expected) => {
    setLang(lang);
    const told: string[] = [];
    createAnnouncer((text) => told.push(text)).announce([
      { type: 'shock', pos: { x: 0, y: 0, z: 0 }, radius: 5 },
      { type: 'paralysed', side: 'computer' }, { type: 'turnSkipped', side: 'computer' },
      { type: 'paralysed', side: 'player' },
    ]);
    setLang('en-US');
    expect(told).toEqual(expected);
  });
});
