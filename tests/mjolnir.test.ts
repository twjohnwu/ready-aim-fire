import { describe, expect, it } from 'vitest';
import { Block } from '../src/contract';
import type { MatchConfig, Side, Sim, SimEvent, VehicleId } from '../src/contract';
import { isCopyOf, PROTOCOL, readMessage } from '../src/net/protocol';
import { createDuel } from '../src/sim';
import { drawShell, drawShellButBeam, exactAim } from '../src/sim/computer';
import { shock, SHOCK_RADIUS } from '../src/sim/damage';
import { VEHICLES } from '../src/sim/data';
import type { Arena } from '../src/sim/damage';
import { distanceToHull } from '../src/sim/hit';
import { mulberry32 } from '../src/sim/rng';
import { aimAt, IDLE, ofType, rig, runUntil, shoot, type Rig } from './helpers';

/** Below the shock's chance. */
const SHOCKED = 0;

/** The player fires at this yaw and pitch, and the match runs until the shot has resolved. */
function lob(sim: Sim, yaw: number, pitch: number): SimEvent[] {
  sim.endMove();
  sim.setAim(yaw, pitch);
  sim.fire();
  return runUntil(sim, () => sim.state.phase !== 'flight' || sim.state.projectiles.length === 0);
}

/** Runs on to the next move phase. */
const settle = (sim: Sim) => runUntil(sim, () => sim.state.phase === 'move');

/** A direct hit on a computer that the shock paralyses, run until the player is back on turn. */
function paralyse(r: Rig): SimEvent[] {
  r.force(SHOCKED);
  const events = shoot(r.sim);
  return [...events, ...settle(r.sim)];
}

/** The computer 4 blocks ahead of the player, both inside one shock. */
function close(computer: VehicleId = 'tiger2', extra: Partial<MatchConfig> = {}): Rig {
  const r = rig('ballista', computer, 'mjolnir', extra);
  r.sim.state.computer.x = r.sim.state.player.x + 4;
  return r;
}

describe('the hammer itself', () => {
  it('does 1000 on a direct hit, with no blast, crater or instant kill', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    const height = [...r.sim.state.terrain.height];
    r.force(0.999);
    const events = shoot(r.sim);
    expect(ofType(events, 'damage')).toMatchObject([{ side: 'computer', cause: 'direct', crit: false }]);
    expect(ofType(events, 'damage')[0].amount).toBe(1000);
    expect(ofType(events, 'impact')).toMatchObject([{ on: 'vehicle', radius: 0 }]);
    expect(ofType(events, 'procEffect')).toEqual([]);
    expect([...r.sim.state.terrain.height]).toEqual(height);
    expect([...r.sim.state.terrain.crater].some(Boolean)).toBe(false);
  });

  it('is halved by the armour of a Tiger II, paralysed or not', () => {
    const r = rig('ballista', 'tiger2', 'mjolnir');
    r.sim.state.computer.paralysis = 'paralysed';
    const events = shoot(r.sim);
    expect(ofType(events, 'damage')).toMatchObject([{ amount: 500, halved: true }]);
  });

  it('shocks with radius 5 where it lands, without damage or crater', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    const height = [...r.sim.state.terrain.height];
    const events = lob(r.sim, Math.PI / 2, 0.3);
    const [impact] = ofType(events, 'impact');
    expect(impact.on).toBe('ground');
    expect(ofType(events, 'shock')).toEqual([{ type: 'shock', pos: impact.pos, radius: SHOCK_RADIUS }]);
    expect(SHOCK_RADIUS).toBe(5);
    expect(ofType(events, 'damage')).toEqual([]);
    expect([...r.sim.state.terrain.height]).toEqual(height);
    expect([...r.sim.state.terrain.crater].some(Boolean)).toBe(false);
  });

  it('makes no shock when it leaves the field', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    r.force(SHOCKED);
    const events = lob(r.sim, -Math.PI / 2, 0.7);
    expect(ofType(events, 'shock')).toEqual([]);
    expect(ofType(events, 'impact')).toEqual([]);
    expect(r.rollsLeft()).toBe(1);
  });
});

describe('the shock', () => {
  /** A shock at the player's feet, the computer 4 blocks off. */
  function strike(rolls: number[]) {
    const { sim } = close();
    const events: SimEvent[] = [];
    let drawn = 0;
    const arena = { state: sim.state, rng: () => rolls[drawn++], emit: (e: SimEvent) => events.push(e) } as unknown as Arena;
    const { x, y, z } = sim.state.player;
    const rolled = new Set<Side>();
    shock(arena, 'player', { x, y, z }, rolled);
    return { sim, events, rolled, drawn: () => drawn, again: () => shock(arena, 'player', { x, y, z }, rolled) };
  }

  it('rolls for the opponent first and then the shooter, each at 30%', () => {
    expect(ofType(strike([0.2999, 0.3]).events, 'paralysed')).toEqual([{ type: 'paralysed', side: 'computer' }]);
    const { sim, events } = strike([0.3, 0.2999]);
    expect(ofType(events, 'paralysed')).toEqual([{ type: 'paralysed', side: 'player' }]);
    expect([sim.state.player.paralysis, sim.state.computer.paralysis]).toEqual(['paralysed', null]);
  });

  it('paralyses about 30% of those it reaches, over many seeds', () => {
    let hit = 0;
    // 400 matches, not more: each one is built whole, and a slow machine has 30 s for the test.
    for (let seed = 1; seed <= 400; seed++) {
      const roll = mulberry32(seed);
      hit += ofType(strike([roll(), roll()]).events, 'paralysed').length;
    }
    expect(hit / 800).toBeGreaterThan(0.27);
    expect(hit / 800).toBeLessThan(0.33);
  });

  it('gives a vehicle one roll for a throw, however many pellets come down', () => {
    const s = strike([0.9, 0.9]);
    s.again();
    expect(s.drawn()).toBe(2);
    expect(ofType(s.events, 'shock')).toHaveLength(2);
  });

  it('spares a vehicle out of reach', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    r.force(SHOCKED, SHOCKED);
    const events = lob(r.sim, Math.PI / 2, 0.3);
    const [{ pos }] = ofType(events, 'shock');
    for (const v of [r.sim.state.player, r.sim.state.computer]) expect(distanceToHull(v, pos)).toBeGreaterThan(SHOCK_RADIUS);
    expect(ofType(events, 'paralysed')).toEqual([]);
    expect(r.rollsLeft()).toBe(2);
  });

  it('can paralyse the shooter, who then loses the next turn of its own', () => {
    const r = close();
    r.force(0.9, SHOCKED);
    const events = shoot(r.sim);
    expect(ofType(events, 'paralysed')).toEqual([{ type: 'paralysed', side: 'player' }]);
    expect(ofType(events, 'damage')).toHaveLength(1);
    // The computer's turn, the lost one and the computer again, up to the player's next move.
    const later = settle(r.sim);
    expect(ofType(later, 'turnSkipped')).toEqual([{ type: 'turnSkipped', side: 'player' }]);
    expect(ofType(later, 'fired').map((e) => e.side)).toEqual(['computer', 'computer']);
    expect([r.sim.state.turnNumber, r.sim.state.player.paralysis]).toEqual([5, 'immune']);
  });
});

describe('paralysis', () => {
  it('costs one turn of its own, then keeps another shock off until the next own turn ends', () => {
    const r = rig('ballista', 'ballista', 'mjolnir'); // neither dodge nor gun: the first roll is the shock's
    const { state } = r.sim;
    const events = paralyse(r);
    expect(ofType(events, 'paralysed')).toEqual([{ type: 'paralysed', side: 'computer' }]);
    expect(ofType(events, 'turnSkipped')).toEqual([{ type: 'turnSkipped', side: 'computer' }]);
    expect(ofType(events, 'fired').map((e) => e.side)).toEqual(['player']);
    expect([state.turn, state.turnNumber, state.computer.paralysis]).toEqual(['player', 3, 'immune']);

    // Immune: no roll for it.
    r.force(SHOCKED);
    expect(ofType(shoot(r.sim), 'paralysed')).toEqual([]);
    expect(r.rollsLeft()).toBe(1);
    r.force();
    runUntil(r.sim, () => state.turn === 'computer');
    expect([state.turn, state.computer.paralysis]).toEqual(['computer', 'immune']);
    // Its own turn: it fires, and is open to a shock again once that turn has ended.
    const own = runUntil(r.sim, () => state.turn === 'player' && state.phase === 'move');
    expect(ofType(own, 'fired').map((e) => e.side)).toEqual(['computer']);
    expect(state.computer.paralysis).toBeNull();
  });

  it('allows no move, shot or swap on the lost turn of a second human', () => {
    const duel = createDuel({
      playerVehicle: 'ballista', computerVehicle: 'tiger2', playerShell: 'mjolnir', seed: 3, map: 'forest',
      pvp: { computerShell: 'shell' },
    });
    duel.state.computer.paralysis = 'paralysed';
    duel.endMove('player');
    duel.fire('player');
    const none = { player: IDLE, computer: IDLE };
    for (let i = 0; i < 2400 && duel.state.turnNumber < 3; i++) duel.step(1 / 60, none);
    expect([duel.state.turn, duel.state.turnNumber]).toEqual(['player', 3]);
    expect([duel.endMove('computer'), duel.fire('computer'), duel.changeShell('computer', 'lance')]).toEqual([false, false, false]);
  });

  it('keeps a paralysed vehicle from driving while the other side shoots', () => {
    const duel = createDuel({
      playerVehicle: 'ballista', computerVehicle: 'tiger2', playerShell: 'shell', seed: 3, map: 'forest',
      pvp: { computerShell: 'shell' },
    });
    duel.state.computer.paralysis = 'paralysed';
    const { x, z } = duel.state.computer;
    duel.endMove('player');
    duel.fire('player');
    for (let i = 0; i < 30; i++) duel.step(1 / 60, { player: IDLE, computer: { x: 0, z: 1 } });
    expect([duel.state.computer.x, duel.state.computer.z]).toEqual([x, z]);
  });

  it.each([['howitzer', 'dodged'], ['abrams', 'blocked']] as const)('turns off the %s: nothing is %s', (vehicle, type) => {
    const r = rig('ballista', vehicle, 'mjolnir');
    r.sim.state.computer.paralysis = 'paralysed';
    r.force(0, 0);
    const events = shoot(r.sim);
    expect(ofType(events, type)).toEqual([]);
    expect(ofType(events, 'damage')).toHaveLength(1);
    expect(r.rollsLeft()).toBe(2);
  });

  it('leaves the shields reflecting the beam', () => {
    const r = rig('ballista', 'trebuchet', 'beam');
    r.sim.state.computer.paralysis = 'paralysed';
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    expect(ofType(settle(r.sim), 'beam')).toMatchObject([{ result: 'reflected' }]);
  });
});

describe('a dodged or blocked hammer', () => {
  it('flies on when dodged and shocks where it lands', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    // The dodge, then the shock: the computer is still within reach behind it.
    r.force(0, SHOCKED);
    const events = shoot(r.sim);
    expect(ofType(events, 'dodged')).toEqual([{ type: 'dodged', side: 'computer' }]);
    expect(ofType(events, 'damage')).toEqual([]);
    expect(ofType(events, 'impact')).toMatchObject([{ on: 'ground' }]);
    const [{ pos }] = ofType(events, 'shock');
    expect(distanceToHull(r.sim.state.computer, pos)).toBeLessThanOrEqual(SHOCK_RADIUS);
    expect(ofType(events, 'paralysed')).toEqual([{ type: 'paralysed', side: 'computer' }]);
  });

  it('is gone when the machine gun shoots it down', () => {
    const r = rig('ballista', 'abrams', 'mjolnir');
    r.force(0);
    const events = shoot(r.sim);
    expect(ofType(events, 'blocked')).toHaveLength(1);
    expect(ofType(events, 'shock')).toEqual([]);
  });
});

describe('the hammer between two devices', () => {
  it('has its paralysis and its dodged shot in a copy of the match that is accepted', () => {
    const config = {
      playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'mjolnir', seed: 3, map: 'forest',
      pvp: { computerShell: 'shell' },
    } as const;
    const duel = createDuel(config);
    duel.state.computer.paralysis = 'immune';
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    player.y = computer.y = 3;
    duel.endMove('player');
    duel.fire('player');
    const copy = duel.save();
    // As the rules leave a shot that was dodged.
    copy.shots.payloads[0].missed = true;
    const message = readMessage(JSON.parse(JSON.stringify({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy })));
    expect(message).toMatchObject({ t: 'snap' });
    expect(isCopyOf(copy, {
      seed: 3, host: 'player', delay: 6,
      player: { vehicle: 'ballista', shell: 'mjolnir' }, computer: { vehicle: 'howitzer', shell: 'shell' },
    }, 'forest')).toBe(true);
    const other = createDuel(config);
    other.load(structuredClone(copy));
    expect(other.save().shots.payloads[0].missed).toBe(true);
    expect(other.state.computer.paralysis).toBe('immune');
  });
});

describe('a repair after a real dodge', () => {
  const config = (seed: number) => ({
    playerVehicle: 'ballista', computerVehicle: 'howitzer', playerShell: 'mjolnir', seed, map: 'forest',
    pvp: { computerShell: 'shell' },
  } as const);
  const none = { player: IDLE, computer: IDLE };

  /** A duel of this seed up to the tick in which the hammer is dodged, or null when it is not. */
  function dodged(seed: number) {
    const duel = createDuel(config(seed));
    const { player, computer, terrain } = duel.state;
    terrain.height.fill(3);
    terrain.kind.fill(Block.Grass);
    player.y = computer.y = 3;
    duel.endMove('player');
    const aim = exactAim(player, computer, 'mjolnir', terrain);
    duel.setAim('player', aim.yaw, aim.pitch);
    duel.fire('player');
    while (duel.state.phase === 'flight') {
      if (duel.step(1 / 60, none).some((e) => e.type === 'dodged')) return duel;
    }
    return null;
  }

  it('goes on the same in a second simulation: the same events and hashes', () => {
    let duel = null;
    for (let seed = 1; !duel && seed < 200; seed++) duel = dodged(seed);
    expect(duel!.state.projectiles).toHaveLength(1);
    const copy = structuredClone(duel!.save());
    expect(copy.shots.payloads[0].missed).toBe(true);
    const message = readMessage(JSON.parse(JSON.stringify({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy })));
    expect(message).toMatchObject({ t: 'snap' });
    const other = createDuel(config(0));
    other.load(copy);
    expect(other.hash()).toBe(duel!.hash());
    const seen: SimEvent[] = [];
    for (let i = 0; i < 600; i++) {
      const events = duel!.step(1 / 60, none);
      expect(other.step(1 / 60, none)).toEqual(events);
      expect(other.hash()).toBe(duel!.hash());
      seen.push(...events);
    }
    expect(seen.map((e) => e.type)).toContain('shock');
  });

  it.each(['shell', 'lance', 'molotov', 'sword'] as const)('cannot have happened to a %s: the copy is refused', (shell) => {
    const duel = createDuel({ ...config(3), playerShell: shell });
    duel.endMove('player');
    duel.fire('player');
    const copy = structuredClone(duel.save());
    const read = () => readMessage(JSON.parse(JSON.stringify({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 0, s: copy })));
    expect(read()).toMatchObject({ t: 'snap' });
    copy.shots.payloads[0].missed = true;
    expect(read()).toBeNull();
  });
});

describe('the computer', () => {
  it('draws the hammer, and in place of a cooling beam too', () => {
    for (const draw of [drawShell, drawShellButBeam]) {
      expect(Array.from({ length: 200 }, (_, seed) => draw(mulberry32(seed)))).toContain('mjolnir');
    }
  });

  it('takes no turn while paralysed, on hard and hell too', () => {
    for (const difficulty of ['hard', 'hell'] as const) {
      const r = rig('ballista', 'howitzer', 'mjolnir', { difficulty });
      r.sim.state.computer.paralysis = 'paralysed';
      const { sim } = r;
      sim.endMove();
      aimAt(sim);
      sim.fire();
      const events = runUntil(sim, () => sim.state.phase === 'move');
      expect(ofType(events, 'fired').map((e) => e.side), difficulty).toEqual(['player']);
      expect(sim.state.turn).toBe('player');
    }
  });
});

describe('the edges of the shock', () => {
  it('rolls nothing for a vehicle just outside radius 5', () => {
    const { sim } = close();
    const { computer } = sim.state;
    let drawn = 0;
    const arena = { state: sim.state, rng: () => (drawn++, SHOCKED), emit: () => {} } as unknown as Arena;
    // Level with the hull, this far from its edge.
    const at = (gap: number) => ({ x: computer.x + VEHICLES[computer.id].radius + gap, y: computer.y, z: computer.z });
    shock(arena, 'player', at(SHOCK_RADIUS + 0.001), new Set<Side>());
    expect([drawn, computer.paralysis]).toEqual([0, null]);
    shock(arena, 'player', at(SHOCK_RADIUS - 0.001), new Set<Side>());
    expect([drawn, computer.paralysis]).toEqual([1, 'paralysed']);
  });

  it('rolls each vehicle once at most for the pellets of a Mangonel', () => {
    const r = rig('mangonel', 'ballista', 'mjolnir'); // neither dodge nor gun on either side
    r.sim.state.computer.x = r.sim.state.player.x + 4;
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    const pellets = r.sim.state.projectiles.length;
    expect(pellets).toBeGreaterThan(1);
    r.force(...Array<number>(20).fill(0.9));
    const events = runUntil(r.sim, () => r.sim.state.projectiles.length === 0);
    expect(ofType(events, 'shock')).toHaveLength(pellets);
    expect(20 - r.rollsLeft()).toBe(2);
  });

  it('draws one number for the dodge of a hammer', () => {
    const r = rig('ballista', 'howitzer', 'mjolnir');
    // Not dodged; the two after it are the shock's, for the computer and then the player if in reach.
    r.force(0.999, 0.999, 0.999, 0.999);
    const events = shoot(r.sim);
    expect(ofType(events, 'damage')).toHaveLength(1);
    expect(r.rollsLeft()).toBe(2); // one for the dodge, one for the computer's shock
  });

  it('makes no paralysis rolls once the shot has decided the match', () => {
    const r = close('ballista');
    r.sim.state.computer.hp = 1;
    r.sim.endMove();
    aimAt(r.sim);
    r.sim.fire();
    r.force(SHOCKED, SHOCKED); // after the shot's own rolls, which a hurt computer's evasion is one of
    const events = runUntil(r.sim, () => r.sim.state.phase === 'over');
    expect(r.sim.state.winner).toBe('player');
    expect(ofType(events, 'paralysed')).toEqual([]);
    expect(r.rollsLeft()).toBe(2);
  });
});
