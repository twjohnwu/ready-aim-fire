// For the tests of what a map brings by itself: one match on two devices, and one of two scripted humans of which every honest copy is taken.
import type { MapId, SimEvent } from '../src/contract';
import { Lockstep } from '../src/net/lockstep';
import { createLoopback } from '../src/net/loopback';
import { boundAim, duelOf, isCopyOf, mapOf, PROTOCOL, readMessage, type MatchSetup, type SyncMessage } from '../src/net/protocol';
import { createDuel, type Duel, type Snapshot } from '../src/sim';
import { exactAim } from '../src/sim/computer';
import { mulberry32 } from '../src/sim/rng';
import type { GeneratedMap } from '../src/sim/terrain';
import { Clock, createDuelist, randomSetup, recordTicks } from './duelists';
import { copyOf } from './tamper';

/** One match on both, each at frames of its own, until it is settled; `during`: true for enough of it. */
export function playTwo(setup: MatchSetup, during: (matches: Lockstep[]) => boolean | void = () => {}) {
  const clock = new Clock();
  const { host, guest } = createLoopback({ delay: () => 40, schedule: clock.after });
  const seats = [host, guest].map((end, i) => {
    const match = new Lockstep(i === 0 ? 'host' : 'guest', 1, setup, (m) => end.send({ v: PROTOCOL, ...m }));
    end.onMessage((data) => {
      const message = readMessage(data);
      if (!message || message === 'version') throw new Error(`refused ${JSON.stringify(data).slice(0, 200)}`);
      match.receive(message as SyncMessage);
    });
    return { match, ms: [1000 / 120, 1000 / 35][i], next: 0, ticks: recordTicks(match), script: createDuelist(setup.seed * 2 + i), events: [] as SimEvent[] };
  });
  const matches = seats.map(({ match }) => match);
  while (!matches.every((m) => m.settled)) {
    if (clock.now > 3_600_000) throw new Error('no end');
    const seat = seats[0].next <= seats[1].next ? seats[0] : seats[1];
    clock.to(seat.next);
    if (during(matches)) break;
    seat.events.push(...seat.match.step(seat.ms / 1000, seat.script(seat.match, seat.ms / 1000)));
    seat.next += seat.ms;
  }
  return { matches, seats };
}

export interface Honest { duel: Duel; copy: Snapshot; setup: MatchSetup; world: GeneratedMap; known: readonly Snapshot[]; dice: () => number }

const isRead = (copy: Snapshot): boolean => readMessage({ v: PROTOCOL, t: 'snap', m: 1, n: 1, e: 1, s: structuredClone(copy) }) !== null;

/** Whether a device takes this copy: as a message, and as one of this match, given what it knew before. */
export const isTaken = (copy: Snapshot, { setup, world }: Pick<Honest, 'setup' | 'world'>, then?: Snapshot): boolean => (
  isRead(copy) && isCopyOf(copy, setup, setup.map!, world, then)
);

/** Plays matches of `turns` turns: every honest copy is taken, whatever is known, and `each` is told of it. Returns how many there were. */
export function honest(map: MapId, seeds: number, turns: number, each: (of: Honest) => void = () => {}): number {
  let copies = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const setup: MatchSetup = { ...randomSetup(seed), map, host: 'player' };
    const world = mapOf(setup);
    const duel = createDuel(duelOf(setup));
    const { state } = duel;
    const dice = mulberry32(seed + 700);
    const way = () => ({ x: dice() * 2 - 1, z: dice() * 2 - 1 });
    const known: Snapshot[] = [copyOf(duel)];
    let [turn, left, ways] = [0, 0, { player: way(), computer: way() }];
    for (let step = 0; state.phase !== 'over' && state.turnNumber <= turns; step++) {
      if (step > 200_000) throw new Error('no end');
      const isNew = state.turnNumber !== turn;
      if (isNew) [turn, left, ways] = [state.turnNumber, 40 * dice(), { player: way(), computer: way() }];
      if (isNew || step % 20 === 0) {
        const copy = copyOf(duel);
        const isWhole = isRead(copy); // whatever is known
        for (const then of [undefined, known[Math.floor(dice() * known.length)], known.at(-1)]) {
          if (!isWhole || !isCopyOf(copy, setup, map, world, then)) throw new Error(`refused, seed ${seed}, turn ${turn} ${state.phase}, by one of turn ${then?.state.turnNumber}`);
          copies++;
        }
        each({ duel, copy, setup, world, known, dice });
        if (dice() < 0.4) known.push(copy);
      }
      const { phase, turn: side } = state;
      if (phase === 'move' && left-- <= 0) duel.endMove(side);
      else if (phase === 'aim') {
        const shell = side === 'player' ? state.playerShell : state.computerShell;
        const aim = exactAim(state[side], state[side === 'player' ? 'computer' : 'player'], shell, state.terrain);
        duel.setAim(side, ...boundAim(aim.yaw + (dice() - 0.5) * 0.3, aim.pitch + (dice() - 0.5) * 0.2)); // as Lockstep has it
        duel.fire(side);
        if (state.phase === 'aim') duel.passTurn(side);
      }
      duel.step(1 / 60, ways);
    }
  }
  return copies;
}
