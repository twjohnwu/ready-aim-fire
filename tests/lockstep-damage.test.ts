import { describe, expect, it } from 'vitest';
import { Block, MAP_W, type ShellId, type Side, type SimEvent, type VehicleId } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage, type TickInput } from '../src/net/protocol';
import { createDuel, type Snapshot } from '../src/sim';
import { pointsTaken } from '../src/sim/collapse';
import { otherSide } from '../src/sim/damage';
import { mulberry32 } from '../src/sim/rng';
import { generateMap } from '../src/sim/terrain';
import { land, throwAt, throwOnto } from './helpers';
import { restoreMocksAfterEach } from './lockstep-kit';
import { TAMPERS } from './tamper';

restoreMocksAfterEach();

describe('a building that has been damaged', () => {
  const SEED = 12;
  const config = {
    seed: SEED, map: 'downtown', playerVehicle: 'mangonel', playerShell: 'bomb1910', computerVehicle: 'mangonel',
    pvp: { computerShell: 'shell' },
  } as const;
  const { buildings, terrain } = generateMap('downtown', mulberry32(SEED));
  const at = buildings.findIndex(({ cells }) => cells.length > 20);
  const [cell] = buildings[at].cells;
  const roof = { x: (cell % MAP_W) + 0.5, y: terrain.height[cell], z: Math.floor(cell / MAP_W) + 0.5 };
  const types = (events: SimEvent[]) => new Set(events.map((e) => e.type));

  /** Of the same building, out of reach of the bite around the other. */
  const last = buildings[at].cells.at(-1)!;
  const farther = { x: (last % MAP_W) + 0.5, y: terrain.height[last] + 1, z: Math.floor(last / MAP_W) + 0.5 };

  /** The match after the first hit as the other device gets it, with or without the rest of the throw in the air. */
  function hitOnce(midThrow = false) {
    // All bombs of a throw go off at once, so in the middle of one it is a throw of shells.
    const duel = createDuel(midThrow ? { ...config, playerShell: 'shell' } : config);
    throwAt(duel, 'player', [{ ...roof, y: roof.y + 1 }].map((spot) => (midThrow ? spot : roof)));
    if (midThrow) for (let i = 0; i < 60 && !duel.save().lost.some(Boolean); i++) duel.step(1 / 60, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
    else expect(types(land(duel))).toContain('buildingBitten');
    return { duel, copy: JSON.parse(JSON.stringify(duel.save())) as Snapshot };
  }
  const setup: MatchSetup = {
    seed: SEED, map: 'downtown', host: 'player', delay: 6, player: { vehicle: 'mangonel', shell: 'bomb1910' }, computer: { vehicle: 'mangonel', shell: 'shell' },
  };
  const isTaken = (s: Snapshot) => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 90, e: 1, s }) !== null;
  /** The same with a look at the map, which alone tells how many points a building starts with. */
  const isTakenHere = (s: Snapshot) => isTaken(s) && isCopyOf(s, setup, 'downtown');
  /** The same with all damage from turns before this one. */
  const old = (s: Snapshot) => {
    s.state.turnNumber = s.state.turn === 'player' ? 5 : 6;
    s.lostBefore = [...s.lost];
    s.shots.struck = s.shots.throws.map(() => []);
    return s;
  };

  it('falls at the next throw on a device that has the match from a copy as well', () => {
    const { duel, copy } = hitOnce();
    expect(isTaken(copy)).toBe(true);
    const other = createDuel(config);
    other.load(structuredClone(copy));
    expect(other.hash()).toBe(duel.hash());
    const [here, there] = [duel, other].map((d) => throwOnto(d, 'computer', [farther]));
    expect(types(here)).toContain('collapse');
    expect(there).toEqual(here);
    expect(other.hash()).toBe(duel.hash());
    expect(isTaken(JSON.parse(JSON.stringify(duel.save())) as Snapshot)).toBe(true);
  });

  it('makes a match that differs from one in which it was not', () => {
    const { duel, copy } = hitOnce();
    const other = createDuel(config);
    other.load({ ...structuredClone(copy), lost: copy.lost.map(() => 0) });
    expect(other.hash()).not.toBe(duel.hash());
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['more points lost than there are', (s) => (s.lost[at] = 4)],
    ['less than none', (s) => (s.lost[at] = -1)],
    ['half a point', (s) => (s.lost[at] = 0.5)],
    ['no points left, but up', (s) => (s.lost[at] = 3)],
    ['points left, but down', (s) => s.collapsed.push(at)],
  ])('is refused with %s', (_name, change) => {
    const { copy } = hitOnce();
    expect(copy.lost[at]).toBe(2);
    expect([isTakenHere(copy), isTakenHere(old(copy))]).toEqual([true, true]);
    change(copy);
    expect(isTakenHere(old(copy))).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['no points at all', (s) => delete (s as Partial<Snapshot>).lost],
    ['none for the beginning of the turn', (s) => delete (s as Partial<Snapshot>).lostBefore],
    ['those of one building too few', (s) => s.lostBefore.pop()],
    ['more than there are', (s) => (s.lostBefore[at] = 4)],
    ['more than are left', (s) => (s.lostBefore[(at + 1) % s.lost.length] = 1)],
    ['a loss that is not what the throw takes', (s) => (s.lostBefore[at] = 1)],
    ['a loss before anything is thrown', (s) => (s.state.phase = 'aim')],
    ['a loss to a shell that takes nothing', (s) => (s.state.playerShell = 'lance')],
  ])('is refused at the end of a throw with %s', (_name, change) => {
    const { copy } = hitOnce();
    expect([copy.state.phase, copy.lostBefore[at], copy.lost[at]]).toEqual(['flight', 0, 2]);
    expect(isTakenHere(copy)).toBe(true);
    change(copy);
    expect(isTakenHere(copy)).toBe(false);
  });

  it.each<[string, (s: Snapshot) => void]>([
    ['a building the throw reached that lost less than that', (s) => (s.lost[at] = 0)],
    ['a building that the throw did not reach, but that lost something', (s) => (s.lostBefore[at] = 0, s.shots.struck[0].splice(s.shots.struck[0].indexOf(at), 1))],
    ['one that it reached and that lost nothing', (s) => (s.lostBefore[at] = s.lost[at])],
    ['one that is not there', ({ shots }) => shots.struck[0].push(9999)],
    ['one twice', ({ shots }) => shots.struck[0].push(shots.struck[0][0])],
    ['the buildings of no throw', ({ shots }) => shots.struck.push([])],
    ['none for the throw', ({ shots }) => shots.struck.pop()],
  ])('is refused in the middle of a throw with %s', (_name, change) => {
    const { copy } = hitOnce(true);
    expect(copy.shots.struck[0]).toContain(at);
    expect(isTaken(copy)).toBe(true);
    change(copy);
    expect(isTaken(copy)).toBe(false);
  });

  describe('and the map it was generated on', () => {
    const setup: MatchSetup = {
      seed: SEED, map: 'downtown', host: 'player', delay: 6,
      player: { vehicle: 'mangonel', shell: 'bomb1910' }, computer: { vehicle: 'mangonel', shell: 'shell' },
    };
    const fits = (s: Snapshot) => isTaken(s) && isCopyOf(s, setup, 'downtown');
    const { cells } = buildings[at];
    const next = buildings.findIndex((b, i) => i !== at && b.cells.length > 20);
    /** Changes one layer of the terrain on these cells to what the ground, or another cell, would have. */
    const put = (s: Snapshot, layer: 'height' | 'kind' | 'crater', places: number[], value: number) => {
      const text = [...s.terrain[layer]];
      for (const c of places) text[c] = String.fromCharCode(48 + value);
      s.terrain[layer] = text.join('');
    };
    const flatten = (s: Snapshot, places: number[]) => {
      put(s, 'height', places, 3);
      put(s, 'kind', places, Block.Rubble);
    };
    const goneOf = (s: Snapshot) => cells.filter((c) => s.terrain.height.charCodeAt(c) - 48 === 3);
    const fallen = () => {
      const { duel } = hitOnce();
      throwOnto(duel, 'computer', [farther]);
      return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
    };

    it('is taken as it was left by a bite and by the fall', () => {
      const { copy } = hitOnce();
      expect([buildings.length, copy.lost.length]).toEqual([30, 30]);
      expect(goneOf(copy).length).toBeGreaterThan(1);
      expect(fits(copy)).toBe(true);
      const down = fallen();
      expect(down.lost[at]).toBe(3);
      expect(fits(down)).toBe(true);
    });

    it.each<[string, () => Snapshot, (s: Snapshot) => void]>([
      ['the points of no building', () => hitOnce().copy, (s) => (s.lost = [])],
      ['those of one too few', () => createDuel(config).save(), (s) => s.lost.pop()],
      ['those of one too many', () => hitOnce().copy, (s) => s.lost.push(0)],
      ['two points off a tower that is whole', () => hitOnce().copy, (s) => (s.lost[next] = 2)],
      ['a tower without its bite', () => hitOnce().copy, (s) => {
        const gone = goneOf(s);
        gone.forEach((c) => put(s, 'height', [c], terrain.height[c]));
        gone.forEach((c) => put(s, 'kind', [c], terrain.kind[c]));
      }],
      ['a bite out of a tower that only cracked', () => hitOnce().copy, (s) => (s.lost[at] = 1)],
      ['a bite out of a tower that nothing hit', () => hitOnce().copy, (s) => (s.lost[at] = 0)],
      ['more than half of it bitten off', () => hitOnce().copy, (s) => flatten(s, cells.slice(0, Math.floor(cells.length / 2) + 1))],
      ['cells that no single explosion reaches', () => createDuel(config).save(), (s) => {
        // Around (28.5, 0.5) and (28.5, 6.5), just 6 apart, there is only the place between them, and (31.5, 1.5) is out of its reach.
        const far = [28, 1 * MAP_W + 31, 6 * MAP_W + 28];
        const tower = buildings.findIndex((b) => far.every((c) => b.cells.includes(c)));
        s.lost[tower] = 2;
        flatten(s, far);
      }],
      ['a hole in its bite', () => hitOnce().copy, (s) => {
        const [first] = goneOf(s);
        for (const layer of ['height', 'kind'] as const) put(s, layer, [first], terrain[layer][first]);
      }],
      ['a bite with one cell more, a little farther off', () => hitOnce().copy, (s) => {
        const far = (c: number) => Math.hypot((c % MAP_W) + 0.5 - roof.x, Math.floor(c / MAP_W) + 0.5 - roof.z);
        const gone = goneOf(s);
        const reach = Math.max(...gone.map(far));
        flatten(s, cells.filter((c) => far(c) > reach + 1).slice(0, 1));
      }],
      ['a bite here and one at the far end', () => hitOnce().copy, (s) => flatten(s, [last])],
      ['a bite not down to the ground', () => hitOnce().copy, (s) => put(s, 'height', goneOf(s).slice(0, 1), 4)],
      ['a floor less of what stands', () => hitOnce().copy, (s) => put(s, 'height', [last], terrain.height[last] - 1)],
      ['a crater under what stands', () => hitOnce().copy, (s) => put(s, 'crater', [last], 1)],
      ['a wall left of a fallen tower', fallen, (s) => put(s, 'height', [last], terrain.height[last])],
      ['its rubble too high', fallen, (s) => put(s, 'height', [last], 6)],
      ['bricks where its rubble lies', fallen, (s) => put(s, 'kind', [last], terrain.kind[last])],
      ['a fallen tower that is whole', () => hitOnce().copy, (s) => {
        s.lost[next] = 3;
        s.collapsed.push(next);
        s.collapsed.sort((a, b) => a - b);
      }],
    ])('is refused with %s', (_name, make, change) => {
      const s = structuredClone(make());
      expect([fits(s), fits(old(s))]).toEqual([true, true]);
      change(s);
      expect(fits(old(s))).toBe(false);
    });

    it('is refused when the throw is said to have reached it with every bomb, or all but one, still in the air', () => {
      const duel = createDuel(config);
      duel.endMove('player');
      duel.fire('player');
      duel.step(1, { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } });
      const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
      expect(s.state.projectiles.length).toBeGreaterThanOrEqual(4);
      expect(fits(s)).toBe(true);
      const { copy } = hitOnce();
      Object.assign(s, { terrain: copy.terrain, lost: copy.lost });
      expect(fits(s)).toBe(false); // there was no throw before this one
      expect(fits(old(s))).toBe(true);
      s.lostBefore[at] = 0;
      s.shots.struck[0].push(at);
      expect(fits(s)).toBe(false);
      s.state.projectiles.pop();
      s.shots.payloads.pop();
      expect(fits(s)).toBe(false);
    });

    describe('with shells of a throw in the air', () => {
      const shells: MatchSetup = { ...setup, player: { vehicle: 'mangonel', shell: 'shell' } };
      const taken = (s: Snapshot) => isTaken(s) && isCopyOf(s, shells, 'downtown');
      const none = { player: { x: 0, z: 0 }, computer: { x: 0, z: 0 } };
      /** The first moment at which some of a throw has reached a tower and the rest flies on. */
      function between(): Snapshot {
        for (let yaw = 1; yaw < 2.2; yaw += 0.02) {
          for (const pitch of [0.2, 0.3, 0.4]) {
            const duel = createDuel({ ...config, playerShell: 'shell' });
            duel.endMove('player');
            duel.setAim('player', yaw, pitch);
            duel.fire('player');
            for (duel.step(1 / 60, none); duel.state.projectiles.length > 1; duel.step(1 / 60, none)) {
              if (duel.save().lost.some(Boolean)) return JSON.parse(JSON.stringify(duel.save())) as Snapshot;
            }
          }
        }
        throw new Error('no such throw');
      }
      const middle = (i: number) => {
        const of = buildings[i].cells;
        return { x: of.reduce((sum, c) => sum + (c % MAP_W) + 0.5, 0) / of.length, z: of.reduce((sum, c) => sum + Math.floor(c / MAP_W) + 0.5, 0) / of.length };
      };
      /** The same, with another building in place of the one that was reached. */
      const instead = (s: Snapshot, other: number) => {
        const [i] = s.shots.struck[0];
        [s.lost[i], s.lost[other]] = [0, 1];
        s.shots.struck[0] = [other];
        return s;
      };

      it('is taken as it is, and refused with a tower off their way or beyond where they can be', () => {
        const s = between();
        expect(taken(s)).toBe(true);
        const [hit] = s.shots.struck[0];
        const { player } = s.state;
        const turned = (i: number) => {
          const { x, z } = middle(i);
          return Math.abs(Math.atan2(x - player.x, z - player.z) - player.yaw);
        };
        const gap = (i: number) => Math.hypot(middle(i).x - player.x, middle(i).z - player.z);
        const all = [...buildings.keys()].filter((i) => i !== hit);
        const aside = all.filter((i) => turned(i) > 0.7);
        expect(aside.length).toBeGreaterThan(0);
        for (const i of aside) expect(taken(instead(structuredClone(s), i)), `${i}`).toBe(false);
        // A moment after the shot none of them is among the towers yet.
        const early = structuredClone(s);
        for (const p of early.state.projectiles) Object.assign(p.pos, { x: player.x + 2, z: player.z });
        expect(gap(hit)).toBeGreaterThan(10);
        expect(taken(early)).toBe(false);
      });

      describe('of which the first has cracked a tower', () => {
        const opening: MatchSetup = {
          seed: 9, map: 'downtown', host: 'player', delay: 6,
          player: { vehicle: 'mangonel', shell: 'shell' }, computer: { vehicle: 'howitzer', shell: 'shell' },
        };
        const TOWER = 17;
        const fly = () => {
          const duel = createDuel({
            seed: 9, map: 'downtown', playerVehicle: 'mangonel', playerShell: 'shell', computerVehicle: 'howitzer', pvp: { computerShell: 'shell' },
          });
          duel.endMove('player');
          duel.setAim('player', 1.3, 0.2);
          duel.fire('player');
          for (let i = 0; i < 58; i++) duel.step(1 / 60, none);
          return duel;
        };
        const copyOf = (duel: ReturnType<typeof fly>) => JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        const accepted = (s: Snapshot) => isTaken(s) && isCopyOf(s, opening, 'downtown');

        it('is refused without that tower among those that the throw has reached', () => {
          const s = copyOf(fly());
          expect([s.lost[TOWER], s.shots.struck]).toEqual([1, [[TOWER]]]);
          expect(accepted(s)).toBe(true);
          s.shots.struck = [[]];
          expect(accepted(s)).toBe(false);
          s.lostBefore[TOWER] = 1; // there was no turn before in which it could have been
          expect(accepted(s)).toBe(false);
          // Nor could the other side's shot, had it been a lance, for who knows that it was whole as the turn of that began.
          s.state.turnNumber = 3;
          const start = createDuel(duelOf(opening)).save();
          const whole: Snapshot = { ...start, state: { ...start.state, turnNumber: 2, turn: 'computer' } };
          expect(isCopyOf(s, opening, 'downtown', undefined, whole)).toBe(true);
          s.state.computerShell = 'lance';
          expect(isCopyOf(s, { ...opening, computer: { vehicle: 'howitzer', shell: 'lance' } }, 'downtown', undefined, whole)).toBe(false);
        });

        it('is refused with a loss in an earlier turn that the two had agreed not to have been', () => {
          const s = copyOf(fly());
          const honest = structuredClone(s);
          s.shots.struck = [[]];
          s.lostBefore[TOWER] = 1;
          for (const t of [s, honest]) t.state.turnNumber = 7;
          const none = s.lost.map(() => 0);
          const start = createDuel(duelOf(opening)).save();
          const damages = (turnNumber: number, lost = none, spent = false): Snapshot => (
            { ...start, state: { ...start.state, turnNumber, phase: spent ? 'over' : 'move' }, lost, lostBefore: none });
          const one = none.map((_, i) => (i === TOWER ? 1 : 0));
          const since = (t: Snapshot, then: Snapshot) => isCopyOf(t, opening, 'downtown', undefined, then);
          expect([since(s, damages(5)), since(s, damages(6)), since(s, damages(6, one)), since(s, damages(6, one, true))]).toEqual([true, true, true, true]);
          expect([since(s, damages(7)), since(s, damages(7, one)), since(s, damages(6, none, true)), since(s, damages(8))]).toEqual([false, false, false, false]);
          expect([since(honest, damages(7)), since(honest, damages(7, one)), since(honest, damages(6, none, true)), since(honest, damages(5))]).toEqual([true, true, true, true]);
          expect([since(honest, damages(7, one.map((n, i) => (i === 0 ? 1 : n)))), since(honest, damages(6, one)), since(honest, damages(7, none, true))]).toEqual([false, false, false]);
        });

        it('is refused by a guest that has agreed on the start of the turn, and taken as it is', () => {
          const matches: Lockstep[] = [];
          for (const role of ['host', 'guest'] as const) {
            const other = matches.length === 0 ? 1 : 0;
            matches.push(new Lockstep(role, 1, opening, (m) => void waiting.push([other, m])));
          }
          const waiting: [number, SyncMessage][] = [];
          const [host, guest] = matches;
          const both = () => {
            for (const match of matches) match.step(1 / 60, { x: 0, z: 0 });
            for (const [to, m] of waiting.splice(0)) matches[to].receive(structuredClone(m));
          };
          const shot = (match: Lockstep, yaw: number, pitch: number) => {
            for (let i = 0; match.state.turn !== 'player' || match.state.phase !== 'move'; i++) {
              if (i > 3000) throw new Error('no turn');
              both();
            }
            match.endMove();
            match.setAim(yaw, pitch);
            match.fire();
          };
          const { state } = host.rules;
          const away = Math.PI; // off the map, at no building
          shot(host, away, 0.3);
          shot(guest, away, 0.3);
          shot(host, 1.3, 0.2);
          for (let i = 0; host.rules.save().lost[TOWER] === 0; i++) {
            if (i > 300) throw new Error('no hit');
            both();
          }
          expect([state.turnNumber, state.phase, host.mismatches]).toEqual([3, 'flight', 0]);
          const honest = JSON.parse(JSON.stringify(host.rules.save())) as Snapshot;
          expect(honest.shots.struck).toEqual([[TOWER]]);
          const forged = structuredClone(honest);
          forged.shots.struck = [[]];
          forged.lostBefore[TOWER] = 1;
          expect(isTaken(forged) && isCopyOf(forged, opening, 'downtown')).toBe(true); // nothing in it is wrong by itself
          guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: 0 });
          const snap = (s: Snapshot) => guest.receive({ t: 'snap', m: 1, n: host.ticks, e: 1, s });
          expect([snap(forged), guest.repairs]).toEqual([false, 0]);
          expect([snap(honest), guest.repairs]).toEqual([true, 1]);
          // Nor does an honest host go back behind what both have agreed on.
          guest.receive({ t: 'hash', m: 1, n: guest.ticks, h: 1, e: 1 });
          expect(guest.receive({ t: 'snap', m: 1, n: host.ticks - 1, e: 2, s: honest })).toBe(false);
          expect(guest.receive({ t: 'snap', m: 1, n: host.ticks, e: 2, s: honest })).toBe(true);
        });
      });

      it('is refused when all of them still fly', () => {
        const duel = createDuel({ ...config, playerShell: 'shell' });
        duel.endMove('player');
        duel.setAim('player', between().state.player.yaw, 0.3);
        duel.fire('player');
        const s = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
        s.lost = between().lost;
        expect(taken(s)).toBe(false);
        expect(taken(old(s))).toBe(true);
        s.lostBefore = between().lostBefore;
        s.shots.struck = between().shots.struck;
        expect(taken(s)).toBe(false);
      });
    });

    it('is taken after every step of matches full of shells, boulders and 1910s', () => {
      const vehicles = ['mangonel', 'trebuchet', 'mangonel', 'abrams', 'runner'] as const;
      const shells = ['shell', 'boulder', 'bomb1910'] as const;
      const maps = ['downtown', 'railway', 'warehouse', 'highway', 'tokyo', 'battlefield', 'farm'] as const;
      const stages = [0, 0, 0, 0];
      let dugAfterBite = 0;
      let flying = 0;
      let repaired = 0;
      const tampered: Record<string, { all: number; possible: number; undone: number }> = {};
      for (let seed = 1; seed <= 28; seed++) {
        const dice = mulberry32(seed + 500);
        const any = <T>(of: readonly T[]) => of[Math.floor(dice() * of.length)];
        const match: MatchSetup = {
          seed, map: maps[seed % maps.length], host: 'player', delay: 6,
          player: { vehicle: any(vehicles), shell: any(shells) }, computer: { vehicle: any(vehicles), shell: any(shells) },
        };
        const duel = createDuel({
          seed, map: match.map, playerVehicle: match.player.vehicle, playerShell: match.player.shell,
          computerVehicle: match.computer.vehicle, pvp: { computerShell: match.computer.shell },
        });
        const { state } = duel;
        const world = mapOf(match);
        const ways = () => ({ x: dice() * 2 - 1, z: dice() * 2 - 1 });
        /** The match at the last few moments at which the two would have compared it, and all that was done. */
        const known = [{ tick: 0, match: structuredClone(duel.save()) }];
        const inputs: Record<Side, Map<number, TickInput>> = { player: new Map(), computer: new Map() };
        const luck = mulberry32(seed + 900); // not the dice, so that the matches stay as they are
        let steps = 0;
        let drives = { player: ways(), computer: ways() };
        let acts = 0;
        for (let turn = 0; state.phase !== 'over' && state.turnNumber <= 16;) {
          if (state.turnNumber !== turn) {
            turn = state.turnNumber;
            drives = { player: ways(), computer: ways() };
            acts = 40 * dice();
          }
          duel.step(1 / 60, drives);
          for (const side of ['player', 'computer'] as const) inputs[side].set(steps, { drive: [drives[side].x, drives[side].z] });
          if (state.phase === 'move' && --acts < 0) {
            const { turn: me } = state;
            const foe = state[otherSide(me)];
            const shell = any(shells);
            duel.changeShell(me, shell);
            duel.endMove(me);
            const yaw = Math.atan2(foe.x - state[me].x, foe.z - state[me].z);
            const aim = boundAim(yaw + (dice() - 0.5) * 0.8, 0.02 + dice() * 0.4);
            duel.setAim(me, ...aim);
            duel.fire(me);
            inputs[me].get(steps)!.acts = [{ shell }, 'endMove', { aim }, 'fire'];
          }
          const s = duel.save();
          if (++steps % 60 === 0) known.unshift({ tick: steps, match: structuredClone(s) });
          const then = known[steps % Math.min(4, known.length)];
          if (!isTaken(s) || !isCopyOf(s, match, match.map!, world, steps % 10 ? then.match : undefined)) {
            throw new Error(`refused, seed ${seed}, turn ${turn}: ${JSON.stringify({ ...s, terrain: null })}`);
          }
          const midThrow = s.shots.struck.flat().length > 0;
          if (midThrow) flying++;
          if (luck() > (midThrow ? 0.007 : 0.0007)) continue;
          // A guest with what it would have here: the last match that both had alike, and the inputs.
          const guest = new Lockstep('guest', 1, { ...match, delay: 0 }, () => {});
          Object.assign(guest, { tick: steps, agreed: then, inputs, repairDue: true });
          const takes = (t: Snapshot) => isTaken(t) && guest.receive({ t: 'snap', m: 1, n: steps, e: 1, s: structuredClone(t) });
          const honest = JSON.stringify(s);
          for (const [kind, tamper] of Object.entries(TAMPERS)) {
            const t = JSON.parse(honest) as Snapshot;
            tamper(t, world, luck);
            // The rules and the inputs lead to one match alone, so any other one is out of reach.
            if (JSON.stringify(t) === honest) continue;
            const count = (tampered[kind] ??= { all: 0, possible: 0, undone: 0 });
            count.all++;
            if (isTaken(t) && isCopyOf(t, match, match.map!, world, then.match)) count.possible++;
            if (isTaken(t) && isCopyOf(t, match, match.map!, world, s)) count.undone++;
            if (takes(t)) throw new Error(`taken with ${kind}, seed ${seed}, tick ${steps}`);
          }
          if (!takes(JSON.parse(honest) as Snapshot)) throw new Error(`an honest repair refused, seed ${seed}, tick ${steps}`);
          repaired++;
        }
        const { lost } = duel.save();
        for (const points of lost) stages[points]++;
        world.buildings.forEach((b, i) => {
          if (lost[i] === 2 && b.cells.some((c) => state.terrain.crater[c])) dugAfterBite++;
        });
      }
      // The matches have come to everything that there is to check.
      for (const n of [...stages, dugAfterBite, flying]) expect(n).toBeGreaterThan(3);
      expect(repaired).toBeGreaterThan(50);
      for (const kind of Object.keys(TAMPERS)) expect(tampered[kind]?.all, kind).toBeGreaterThan(5);
      // Nothing of what is known to be gone comes back, even for one who knows nothing of the inputs.
      for (const kind of ['move a bite', 'a bite of radius 3', 'restore a column', 'raise a crater', 'fill a crater', 'other points as the turn began', 'a fuel tank again', 'a fuel tank somewhere']) {
        expect(tampered[kind].undone, kind).toBe(0);
      }
    }, 900_000);
  });

  it.each<[VehicleId, ShellId, boolean]>([
    ['mangonel', 'shell', true], ['trebuchet', 'boulder', false], ['mangonel', 'lance', false], ['trebuchet', 'bomb1910', false],
    ['mangonel', 'bomb1910', false],
  ])('by what a %s has in the air of a %s, once one of them has come down: %s', (playerVehicle, playerShell, can) => {
    const { copy } = hitOnce();
    const duel = createDuel({ ...config, playerVehicle, playerShell });
    duel.endMove('player');
    duel.fire('player');
    const flying = JSON.parse(JSON.stringify(duel.save())) as Snapshot;
    flying.lost = copy.lost;
    expect(isTaken(old(flying))).toBe(true);
    flying.lostBefore[at] = 1;
    flying.lost[at] = Math.min(3, 1 + pointsTaken(playerVehicle, playerShell));
    if (flying.lost[at] === 3) flying.collapsed = [at];
    flying.shots.struck[0].push(at);
    expect(isTaken(flying)).toBe(false); // nothing has come down
    if (flying.shots.payloads.length > 1) {
      flying.state.projectiles.pop();
      flying.shots.payloads.pop();
    }
    expect(isTaken(flying)).toBe(can);
  });
});
