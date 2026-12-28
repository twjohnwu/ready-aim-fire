import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudView, ShellId, UiHandlers } from '../src/contract';
import { setLang, t } from '../src/i18n';
import { renderAwards } from '../src/ui/awards';
import { createHud } from '../src/ui/hud';
import { createMenus } from '../src/ui/menus';
import { install, type FakeElement } from './fakedom';

vi.mock('../src/ui/pairing', () => ({ createPairing: () => ({ render: () => {}, stop: () => {} }) }));

const ORDER: ShellId[] = ['lance', 'rooster', 'boulder', 'shell', 'mjolnir', 'sword', 'beam', 'bomb1910', 'molotov'];

let page: ReturnType<typeof install>;
let root: FakeElement;
const parent = () => root as unknown as HTMLElement;
const names = () => root.all('raf-shell-name').map((n) => n.textContent);

beforeEach(() => {
  page = install();
  root = page.root;
  setLang('en-US');
});
afterEach(() => {
  setLang('zh-TW');
  page.reset();
  vi.unstubAllGlobals();
});

describe('the order of the shells on the screens', () => {
  it('is that of the vehicles in the choice of a shell', () => {
    const menus = createMenus(parent(), () => {}, () => {}, { mode: () => 'none', install: () => {} } as never, {
      onPairing: () => {}, onLink: () => {},
    });
    menus.showTitle();
    page.press(root.all('raf-start')[0]);
    page.press(root.all('raf-card')[1]); // a vehicle, after the random one
    expect(names()).toEqual(ORDER.map((id) => t(`shell.${id}.name`)));
  });

  it('is the same in the picker of a swap', () => {
    const hud = createHud(parent(), {} as UiHandlers);
    hud.show();
    const side = { id: 'howitzer', hp: 5000, maxHp: 5000, burnStacks: 0, brokenDown: false, energy: 50, speed: 3, shieldTurns: null, x: 0, z: 0 };
    hud.update({
      player: side, computer: side, turn: 'player', phase: 'move', difficulty: 'hard', pvp: false, quietTurns: 0, canAim: false,
      canDrive: true, canPass: false, yawDeg: 0, pitchDeg: 30, beamCooldown: 0, playerShell: 'shell', shellChangesLeft: 1,
    } as unknown as HudView);
    expect(names()).toEqual(ORDER.map((id) => t(`shell.${id}.name`)));
  });

  it('is the same among the awards, also between two players and for the kills', () => {
    renderAwards(parent());
    const ids = root.all('raf-award').map((n) => n.attributes['data-award']);
    for (const before of ['', 'pvp.']) {
      expect(ids.filter((id) => id.startsWith(`${before}use.shell.`))).toEqual(ORDER.map((id) => `${before}use.shell.${id}`));
      expect(ids.filter((id) => id.startsWith(`${before}effect.kill.`)))
        .toEqual(['lance', 'rooster', 'boulder'].map((id) => `${before}effect.kill.${id}`));
    }
  });
});
