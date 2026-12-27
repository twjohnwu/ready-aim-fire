// Pictures are drawn only for what is on screen: a picker that is closed waits for none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HudView } from '../src/contract';
import { setLang } from '../src/i18n';
import { createPortraits } from '../src/render/portraits';
import { SHELLS } from '../src/sim/data';
import { createUi, type OverlayHandlers } from '../src/ui';
import { SHELL_ORDER } from '../src/ui/shell-order';
import { install, type FakeElement } from './fakedom';

const side = {
  id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null,
  x: 0, z: 0,
};
const view = {
  player: side, computer: side, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0,
  canAim: false, canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell',
  shellChangesLeft: 1,
} as unknown as HudView;

/** A match with the real maker of pictures on a stand-in renderer; a frame is run by hand. */
function setup() {
  const page = install();
  setLang('en-US');
  const queued: (() => void)[] = [];
  const seen = { drawn: 0, asked: 0 };
  const real = createPortraits({
    renderer: () => ({
      domElement: { toDataURL: () => 'data:' }, setSize: () => {}, render: () => void seen.drawn++,
      dispose: () => {}, forceContextLoss: () => {},
    }),
    nextFrame: (run) => void queued.push(run),
  });
  const ui = createUi(page.root as unknown as HTMLElement, {
    picture: (...asked: Parameters<typeof real>) => {
      seen.asked++;
      return real(...asked).then((url) => url && `${asked[0]}:${asked[1]}`);
    },
    onStart: vi.fn(), onRestart: vi.fn(), onQuit: vi.fn(), onMute: vi.fn(), onChangeShell: vi.fn(),
    audio: {
      sound: { volume: () => 50, setVolume: () => {}, sample: () => {} },
      music: { on: () => true, setOn: () => {}, volume: () => 50, setVolume: () => {} },
    },
  } as unknown as OverlayHandlers);
  ui.showHud();
  ui.updateHud(view);
  const one = (name: string) => page.root.all(name)[0];
  const picker = () => one('raf-picker');
  const open = () => void page.click(one('raf-shell'));
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const frame = async () => {
    queued.shift()?.();
    await settle();
  };
  const drain = async () => {
    await settle();
    for (let i = 0; queued.length > 0; i++) {
      if (i > 500) throw new Error('the pictures never run out');
      await frame();
    }
  };
  const sources = () => picker().all('raf-card').map((card: FakeElement) => (
    card.all('raf-picture')[0]?.children.map((image) => (image as unknown as { src: string }).src).join()
  ));
  return { page, ui, one, picker, open, frame, drain, queued, seen, sources };
}

const all = () => SHELL_ORDER.map((id) => `shell:${SHELLS[id].id}`);

afterEach(() => {
  setLang('zh-TW');
  vi.unstubAllGlobals();
});

describe('the pictures of the shell picker in a match', () => {
  it.each([
    ['its button', (s: ReturnType<typeof setup>) => void s.page.click(s.picker().all('raf-back')[0])],
    ['Escape', (s: ReturnType<typeof setup>) => void s.page.key('Escape')],
    ['the end of the chance to change', (s: ReturnType<typeof setup>) => s.ui.updateHud({ ...view, shellChangesLeft: 0 })],
    ['a new result', (s: ReturnType<typeof setup>) => s.ui.showResult('player')],
  ])('are not drawn once %s has closed it', async (_, close) => {
    const s = setup();
    s.open();
    close(s);
    expect(s.picker().hidden).toBe(true);
    await s.frame(); // the one already scheduled
    expect([s.seen.drawn, s.queued.length]).toEqual([0, 0]);
  });

  it('are all there when it is opened again, each once', async () => {
    const s = setup();
    const back = () => void s.page.click(s.picker().all('raf-back')[0]);
    s.open();
    await s.frame(); // one is drawn
    back();
    await s.frame();
    expect([s.seen.drawn, s.queued.length]).toEqual([1, 0]);
    s.open();
    back();
    s.open(); // closed and open again while they wait: asked for no second time
    await s.drain();
    expect(s.sources()).toEqual(all());
    expect(s.seen.drawn).toBe(SHELL_ORDER.length);
    const { asked } = s.seen;
    back();
    s.open();
    await s.drain();
    expect(s.sources()).toEqual(all());
    expect(s.seen.asked).toBe(asked);
  });
});
