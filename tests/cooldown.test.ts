import { describe, expect, it, vi } from 'vitest';
import type { ShellId, Side, Sim, SimEvent, VehicleId } from '../src/contract';
import { createSim, SHELLS, VEHICLES } from '../src/sim';
import { drawShellButBeam } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import { aimAt, IDLE, ofType, rig, runUntil, type Rig } from './helpers';

/** While on, the computer draws the beam every turn. */
const always = vi.hoisted(() => ({ beam: false }));
vi.mock('../src/sim/computer', async (original) => {
  const real = await original<typeof import('../src/sim/computer')>();
  return {
    ...real,
    drawShell: (rng: () => number) => {
      const shell = real.drawShell(rng);
      return always.beam ? 'beam' : shell;
    },
  };
});

/** Computer draws: the beam, or Shell; then exact aim. */
const BEAM = [0.75, 0];
const SHELL = [0, 0];

/** Runs to the start of the side's next turn. */
function toTurn(sim: Sim, side: Side): SimEvent[] {
  const { turnNumber } = sim.state;
  return runUntil(sim, () => sim.state.turnNumber > turnNumber && sim.state.turn === side);
}

/** The player's turn from the move phase: fires, and returns the events up to the player's next turn. */
function fireAt(sim: Sim, how: 'target' | 'sky' = 'target'): SimEvent[] {
  sim.endMove();
  if (how === 'target') aimAt(sim);
  else sim.setAim(Math.PI / 2 + 0.5, 1);
  sim.state.computer.yaw = 0; // barrel out of the way
  expect(sim.fire()).toBe(true);
  return toTurn(sim, 'player');
}

function passOn(sim: Sim): SimEvent[] {
  sim.endMove();
  expect(sim.passTurn()).toBe(true);
  return toTurn(sim, 'player');
}

const mine = (events: SimEvent[]) => ofType(events, 'beam').filter((e) => e.side === 'player').map((e) => e.result);

describe('beam cooldown', () => {
  it.each([
    ['hit', 'tiger2', 'target', 'vehicle'], ['miss', 'tiger2', 'sky', 'none'], ['reflection', 'ballista', 'target', 'reflected'],
  ] as const)('after a %s the beam skips one own turn', (_name, foe, how, result) => {
    const { sim } = rig('abrams', foe, 'beam');
    expect(sim.state.beamCooldown).toEqual({ player: 0, computer: 0 });
    expect(mine(fireAt(sim, how))).toEqual([result]);

    expect(sim.state.beamCooldown).toEqual({ player: 1, computer: 0 });
    expect(sim.fire()).toBe(false);
    sim.endMove();
    expect(sim.fire()).toBe(false);
    expect(sim.state).toMatchObject({ turn: 'player', phase: 'aim' });
    expect(sim.passTurn()).toBe(true);
    toTurn(sim, 'player');

    expect(sim.state.beamCooldown.player).toBe(0);
    expect(mine(fireAt(sim, how))).toHaveLength(1);
  });

  it('lets the side drive on a cooling turn', () => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    fireAt(sim, 'sky');
    const { z } = sim.state.player;
    sim.step(0.5, { x: 0, z: 1 });
    expect(sim.state.player.z).toBeGreaterThan(z);
  });

  it('allows a swap and a shot instead, and counts on without the beam', () => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    fireAt(sim, 'sky');
    sim.endMove();
    expect(sim.changeShell('lance')).toBe(true);
    expect(sim.state.shellChangesLeft).toBe(4);
    expect(sim.passTurn()).toBe(false); // the lance is ready
    const events = fireAt(sim, 'sky');
    expect(ofType(events, 'fired')[0]).toMatchObject({ side: 'player', shell: 'lance' });
    expect(sim.state.beamCooldown.player).toBe(0);
    expect(sim.changeShell('beam')).toBe(true);
    expect(mine(fireAt(sim, 'sky'))).toEqual(['none']);
  });

  it.each([5, 0])('a pass with %d swaps left ends the turn without a shot', (swaps) => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    fireAt(sim, 'sky');
    sim.state.shellChangesLeft = swaps;
    if (swaps === 0) expect(sim.changeShell('lance')).toBe(false);
    const { turnNumber, quietTurns } = sim.state;
    expect(sim.passTurn()).toBe(false); // still driving
    sim.endMove();
    expect(sim.passTurn()).toBe(true);
    expect(sim.state).toMatchObject({
      turn: 'computer', turnNumber: turnNumber + 1, quietTurns: quietTurns + 1, shellChangesLeft: swaps,
    });
    const events = sim.step(0, IDLE);
    expect(ofType(events, 'passed')).toEqual([{ type: 'passed', side: 'player' }]);
    expect(ofType(events, 'fired')).toEqual([]);
    expect(sim.passTurn()).toBe(false); // the computer's turn
  });

  it.each(['shell', 'beam'] as const)('refuses a pass while the %s is ready', (shell) => {
    const { sim } = rig('abrams', 'tiger2', shell);
    expect(sim.passTurn()).toBe(false);
    sim.endMove();
    expect(sim.passTurn()).toBe(false);
    expect(sim.state).toMatchObject({ turn: 'player', phase: 'aim' });
  });

  it('counts a pass towards sudden death', () => {
    const { sim } = rig('abrams', 'tiger2', 'beam');
    fireAt(sim, 'sky');
    sim.state.quietTurns = 29;
    sim.endMove();
    sim.passTurn();
    expect(sim.state).toMatchObject({ phase: 'over', winner: 'player' });
    expect(sim.step(0, IDLE).map((e) => e.type)).toEqual(['phase', 'passed', 'phase', 'over']);
  });
});

describe('shield cooldown', () => {
  it.each<VehicleId>(['ballista', 'mangonel', 'trebuchet'])('%s: reflected, cooling, hit, cooling, reflected', (id) => {
    const { sim } = rig('abrams', id, 'beam');
    const { player, computer } = sim.state;
    const beam = () => {
      const hp = [player.hp, computer.hp];
      sim.endMove();
      aimAt(sim);
      computer.yaw = 0;
      sim.fire();
      const events = sim.step(0, IDLE);
      return { events, lost: [hp[0] - player.hp, hp[1] - computer.hp], result: mine(events) };
    };
    // 1: reflected
    expect(computer.shieldTurns).toBe(0);
    const first = beam();
    expect([first.result, first.lost]).toEqual([['reflected'], [2000, 0]]);
    expect(ofType(first.events, 'shieldDown')).toEqual([{ type: 'shieldDown', side: 'computer', turns: 2 }]);
    toTurn(sim, 'player');
    // 2: cooling
    expect([computer.shieldTurns, sim.state.beamCooldown.player]).toEqual([2, 1]);
    passOn(sim);
    // 3: a normal hit
    expect([computer.shieldTurns, sim.state.beamCooldown.player]).toEqual([1, 0]);
    const third = beam();
    expect([third.result, third.lost]).toEqual([['vehicle'], [0, 3000]]);
    expect(ofType(third.events, 'damage')).toMatchObject([{ side: 'computer', cause: 'direct', amount: 3000 }]);
    expect(ofType(third.events, 'shieldDown')).toEqual([]);
    expect(ofType(toTurn(sim, 'player'), 'shieldReady')).toEqual([{ type: 'shieldReady', side: 'computer' }]);
    // 4: cooling
    expect([computer.shieldTurns, sim.state.beamCooldown.player]).toEqual([0, 1]);
    passOn(sim);
    // 5: reflected again
    const fifth = beam();
    expect([fifth.result, fifth.lost]).toEqual([['reflected'], [2000, 0]]);
    expect(computer.shieldTurns).toBe(2);
  });

  it('counts the turns of the opponent only, whatever is fired or passed in them', () => {
    for (const plan of [['pass', 'lance'], ['lance', 'boulder']] as const) {
      const { sim } = rig('abrams', 'ballista', 'beam');
      const { computer } = sim.state;
      sim.endMove();
      aimAt(sim);
      sim.fire();
      toTurn(sim, 'computer');
      expect(computer.shieldTurns).toBe(2);
      toTurn(sim, 'player');
      expect(computer.shieldTurns).toBe(2); // its own turn does not count
      for (const [i, act] of plan.entries()) {
        if (act === 'pass') passOn(sim);
        else {
          sim.changeShell(act);
          fireAt(sim, 'sky');
        }
        expect(computer.shieldTurns).toBe(1 - i);
      }
    }
  });

  it('is kept for each vehicle', () => {
    const { sim, force } = rig('ballista', 'trebuchet', 'beam');
    const { player, computer } = sim.state;
    sim.endMove();
    aimAt(sim);
    sim.fire();
    expect([player.shieldTurns, computer.shieldTurns]).toEqual([0, 2]);
    runUntil(sim, () => sim.state.projectiles.length === 0);
    force(...BEAM);
    const events = toTurn(sim, 'player');
    expect(ofType(events, 'beam')).toMatchObject([{ side: 'player' }, { side: 'computer', result: 'reflected' }]);
    expect([player.shieldTurns, computer.shieldTurns]).toEqual([2, 2]);
    passOn(sim);
    expect([player.shieldTurns, computer.shieldTurns]).toEqual([1, 1]);
  });

  it('is null for a vehicle without shields', () => {
    const { player, computer } = rig('abrams', 'tiger2').sim.state;
    expect([player.shieldTurns, computer.shieldTurns]).toEqual([null, null]);
  });
});

describe('beam preview', () => {
  it.each<VehicleId>(['abrams', 'trebuchet'])('%s is told of a reflection by the state of the shields', (id) => {
    const { sim } = rig(id, 'ballista', 'beam');
    sim.endMove();
    aimAt(sim);
    for (const [turns, reflected] of [[0, true], [2, false], [1, false], [0, true]] as const) {
      sim.state.computer.shieldTurns = turns;
      expect(sim.preview().reflected).toBe(reflected);
    }
    sim.setAim(Math.PI / 2 + 0.5, 1);
    expect(sim.preview().reflected).toBe(false);
    const other = rig(id, 'tiger2', 'beam').sim;
    other.endMove();
    aimAt(other);
    expect(other.preview().reflected).toBe(false);
  });
});

describe('the computer and the cooldowns', () => {
  /** The player shoots at the sky and the computer answers with the given rolls. */
  function round({ sim, force }: Rig, rolls: number[]): SimEvent[] {
    sim.endMove();
    sim.setAim(Math.PI / 2 + 0.5, 1);
    sim.fire();
    runUntil(sim, () => sim.state.projectiles.length === 0);
    force(...rolls);
    return toTurn(sim, 'player').filter((e) => 'side' in e && e.side === 'computer');
  }

  it('swaps a cooling beam for another shell, at the cost of a swap', () => {
    const r = rig('abrams', 'howitzer', 'lance');
    expect(ofType(round(r, BEAM), 'fired')).toMatchObject([{ shell: 'beam' }]);
    expect(r.sim.state.computerShellChangesLeft).toBe(5); // the draw itself is free
    expect(ofType(round(r, [BEAM[0], ...SHELL]), 'fired')).toMatchObject([{ shell: 'shell' }]);
    expect(r.sim.state.computerShellChangesLeft).toBe(4);
    expect(ofType(round(r, BEAM), 'fired')).toMatchObject([{ shell: 'beam' }]);
  });

  it('passes when it has no swaps left', () => {
    const r = rig('abrams', 'howitzer', 'lance');
    round(r, BEAM);
    r.sim.state.computerShellChangesLeft = 0;
    const { yaw, pitch } = r.sim.state.computer;
    const events = round(r, BEAM);
    expect(ofType(events, 'passed')).toHaveLength(1);
    expect(ofType(events, 'fired')).toEqual([]);
    expect(r.sim.state.computer).toMatchObject({ yaw, pitch });
    expect(r.sim.state.beamCooldown.computer).toBe(0);
    expect(ofType(round(r, SHELL), 'fired')).toMatchObject([{ shell: 'shell' }]);
  });

  it('still fires the beam at shields that are ready', () => {
    const r = rig('ballista', 'howitzer', 'lance');
    expect(ofType(round(r, BEAM), 'beam')).toMatchObject([{ result: 'reflected' }]);
    expect(r.sim.state.computer.hp).toBe(8000);
  });

  it('draws the replacement from every shell but the beam', () => {
    const drawn = new Set(Array.from({ length: 2000 }, (_, seed) => drawShellButBeam(mulberry32(seed))));
    expect([...drawn].sort()).toEqual(Object.keys(SHELLS).filter((id) => id !== 'beam').sort());
  });

  const vehicles = Object.values(VEHICLES).filter((v) => v.selectable).map((v) => v.id);
  const shells = Object.keys(SHELLS) as ShellId[];

  /** A full match in which the player fires whenever it can, and passes otherwise. */
  function play(seed: number) {
    const sim = createSim({
      playerVehicle: vehicles[seed % vehicles.length], playerShell: seed % 2 ? 'beam' : shells[seed % shells.length], seed,
    });
    const acts: Record<Side, string[]> = { player: [], computer: [] };
    for (let time = 0; sim.state.phase !== 'over' && time < 7200; time += 1 / 30) {
      if (sim.state.turn === 'player' && sim.state.phase === 'move') {
        sim.endMove();
        aimAt(sim);
        expect(sim.fire() || sim.passTurn()).toBe(true);
      }
      for (const e of sim.step(1 / 30, IDLE)) {
        if (e.type === 'fired') acts[e.side].push(e.shell);
        else if (e.type === 'passed') acts[e.side].push('pass');
      }
    }
    return { sim, acts };
  }

  it('always finishes a match with the beam in hand, over 200 seeds', () => {
    always.beam = true;
    let passes = 0;
    try {
      for (let seed = 1; seed <= 200; seed++) {
        const { sim, acts } = play(seed);
        expect(sim.state.phase, `seed ${seed}`).toBe('over');
        expect(sim.state.winner).not.toBeNull();
        for (const side of ['player', 'computer'] as const) {
          acts[side].forEach((act, i) => {
            if (act === 'beam') expect(acts[side][i + 1], `seed ${seed} ${side}`).not.toBe('beam');
          });
        }
        // Every second turn is a cooling one: first the 5 swaps, then passes.
        acts.computer.forEach((act, i) => {
          if (i % 2 === 0) expect(act).toBe('beam');
          else if (i < 10) expect(['beam', 'pass']).not.toContain(act);
          else expect(act).toBe('pass');
        });
        passes += acts.computer.filter((act) => act === 'pass').length;
      }
    } finally {
      always.beam = false;
    }
    expect(passes).toBeGreaterThan(0);
  }, 120_000);
});
