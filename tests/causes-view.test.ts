// What the picture makes of who has caused an impact or a damage, which need not be the side whose turn it is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchState, Side, SimEvent } from '../src/contract';
import { createRenderer } from '../src/render';
import { hitVictim } from '../src/render/camera';
import { GroundMarkers } from '../src/render/markers';
import { createDuel } from '../src/sim';
import { middleOf } from '../src/sim/terrain';
import { IDLE, ofType, rig } from './helpers';
import { cellOf, guns, playUntil, RANGE, range } from './range';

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

beforeEach(() => void vi.stubGlobal('location', { search: '?q=low' }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SIDES = ['player', 'computer'] as const;
const otherOf = (side: Side): Side => (side === 'player' ? 'computer' : 'player');
const impact = ({ x, y, z }: { x: number; y: number; z: number }, by: Side | 'field'): SimEvent => (
  { type: 'impact', pos: { x, y, z }, shell: 'shell', on: 'ground', radius: 2, by }
);
const damage = (side: Side, by: Side | 'field'): SimEvent => (
  { type: 'damage', side, amount: 100, cause: 'blast', part: null, crit: false, halved: false, hpAfter: 5000, by }
);

describe('the close look', () => {
  it.each(SIDES)('is at the opponent of the %s who fired, in the turn of either', (by) => {
    const { state } = rig('abrams', 'tiger2').sim;
    const foe = otherOf(by);
    for (const turn of SIDES) {
      const now: MatchState = { ...state, turn };
      expect([hitVictim([damage(foe, by)], now), hitVictim([impact(state[foe], by)], now)]).toEqual([foe, foe]);
      expect([hitVictim([damage(by, by)], now), hitVictim([impact(state[by], by)], now)]).toEqual([null, null]);
    }
  });

  it('is at nobody for what the map does, also where a fuel tank of a salvo throws fire beside the opponent of the side on turn', () => {
    const spot = cellOf(20, 30);
    range([guns([spot], { rounds: [2, 2] })], undefined, [spot]);
    const duel = createDuel({
      seed: 1, map: RANGE, playerVehicle: 'abrams', computerVehicle: 'tiger2', playerShell: 'shell', pvp: { computerShell: 'shell' },
    });
    const { state } = duel;
    playUntil(duel, () => state.salvos.length > 0);
    const { lands } = state.salvos[0];
    playUntil(duel, () => state.turnNumber === lands - 1 && state.phase === 'flight' && state.projectiles.length === 0);
    const foe = state[state.turn]; // the next turn is that of the other one
    Object.assign(foe, middleOf(spot));
    foe.x += 3.5;
    const fire: SimEvent[] = [];
    for (let i = 0; i < 600 && fire.length < 4; i++) {
      const events = duel.step(1 / 60, { player: IDLE, computer: IDLE });
      fire.push(...ofType(events, 'impact').filter(({ shell }) => shell === 'molotov'));
      if (state.turnNumber === lands) expect([state.turn === foe.side, hitVictim(events, state)]).toEqual([false, null]);
    }
    expect(fire.map((e) => e.type === 'impact' && e.by)).toEqual(Array(4).fill('field'));
  });
});

describe('the flag', () => {
  it('is where the player has shot, in the turn of either, and not where anybody else has', () => {
    const { state } = rig('abrams', 'tiger2').sim;
    const landed = vi.spyOn(GroundMarkers.prototype, 'landed');
    const renderer = createRenderer({ clientWidth: 800, clientHeight: 400 } as HTMLCanvasElement);
    renderer.loadMatch(state);
    const pos = { x: 20, y: 3, z: 15 };
    for (const turn of SIDES) {
      const told = (['player', 'computer', 'field'] as const).map((by) => {
        landed.mockClear();
        renderer.handle([impact(pos, by)], { ...state, turn });
        return landed.mock.calls.length;
      });
      expect(told).toEqual([1, 0, 0]);
    }
    renderer.dispose();
  });
});
