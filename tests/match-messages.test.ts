import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MatchState } from '../src/contract';
import { createAnnouncer } from '../src/game/toasts';
import { setLang } from '../src/i18n';
import { install } from './fakedom';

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
