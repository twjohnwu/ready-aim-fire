// What one match adds to the counts, read from the rules' events in the order they were emitted.
// Only the player's own actions and results count.
import type { Side, SimEvent, VehicleId } from '../contract';
import { VEHICLES } from '../sim/data';
import type { RecordId } from '../ui/record';

export interface Delta {
  add: Record<string, number>;
  /** Records where the smaller value wins. */
  min: Record<string, number>;
}

/** Adds what is summed up in `delta` to `total`; for the matches whose counts wait for the result. */
export function addTo(total: Delta, delta: Delta): void {
  for (const [key, n] of Object.entries(delta.add)) total.add[key] = (total.add[key] ?? 0) + n;
}

/** What of the state, after the step that returned the events, a finished match is judged by. */
export interface MatchFacts {
  turnNumber: number;
  hp: number;
  maxHp: number;
  /** The animals that the player has harmed in all of the match: MatchState.harmed, which two devices compare. */
  harmed: number;
}

export interface TallyConfig {
  vehicle: VehicleId;
  computerVehicle: VehicleId;
  /** 'pvp' is a match between two humans: its result has counters of its own. */
  mode: RecordId;
  /** The map had animals as the match began: a win without harming one counts. */
  animals?: boolean;
  /** Vehicle, shell and map were all left to chance; between two humans, the match was "All random". */
  luck?: boolean;
}

export interface Tally {
  /** Every event of the match goes in exactly once. */
  count(events: readonly SimEvent[], facts: MatchFacts): Delta;
  /** What it has noted of the match so far, and the way back to it. */
  save(): Notes;
  load(notes: Notes): void;
}

/** What the meaning of the next events depends on. */
export interface Notes {
  shooter: Side | null;
  enemyShell: string | null;
  enemyHp: number;
  myFire: boolean;
  driven: readonly VehicleId[];
}

/** The counts of a match that wait for its result, and can be taken back when a repair replaces some ticks. */
export interface Ledger {
  readonly total: Delta;
  count(tick: number, events: readonly SimEvent[], facts: MatchFacts): void;
  /** Forgets this tick and all after it. */
  rewind(tick: number): void;
}

/** `reach`: how many ticks a rewind may go back. */
export function createLedger(tally: Tally, reach: number): Ledger {
  const total: Delta = { add: {}, min: {} };
  /** How things stood before each tick with events. */
  const marks: { tick: number; notes: Notes; add: Delta['add'] }[] = [];
  return {
    total,
    count(tick, events, facts) {
      if (events.length === 0) return;
      while (marks.length > 0 && marks[0].tick < tick - reach) marks.shift();
      marks.push({ tick, notes: tally.save(), add: { ...total.add } });
      addTo(total, tally.count(events, facts));
    },
    rewind(tick) {
      const at = marks.findIndex((mark) => mark.tick >= tick);
      if (at < 0) return;
      const { notes, add } = marks[at];
      tally.load(notes);
      total.add = add;
      marks.length = at;
    },
  };
}

export function createTally({ vehicle, computerVehicle, mode, animals = false, luck = false }: TallyConfig): Tally {
  /** Whose shot the events now come from; none between the start of a turn and its shot. */
  let shooter: Side | null = null;
  let enemyShell: string | null = null;
  let enemyHp = VEHICLES[computerVehicle].maxHp;
  /** The fire on the computer's vehicle was fed by the player's shot or by ground that the player had lit, not only by others. */
  let myFire = false;
  /** Every vehicle the player drove: the chosen one, and what split off it. */
  const driven = new Set<VehicleId>([vehicle]);

  return {
    count(events, facts) {
      const delta: Delta = { add: {}, min: {} };
      // A Runner that was crushed with its bike in one go: that has never been driven.
      const isBikeCrushed = (from: number) => events.slice(from).some((e) => (
        e.type === 'damage' && e.side === 'player' && e.cause === 'crushed' && e.hpAfter === 0
      ));
      const add = (key: string, amount = 1) => void (delta.add[key] = (delta.add[key] ?? 0) + amount);
      for (const [i, e] of events.entries()) {
        switch (e.type) {
          case 'phase':
            if (e.phase === 'move') shooter = null;
            break;
          case 'fired':
            shooter = e.side;
            if (e.side === 'player') add(`shell.${e.shell}`);
            else enemyShell = e.shell;
            break;
          case 'beam':
            if (e.side === 'player' && e.result === 'vehicle') add('beamHit');
            if (e.side === 'computer' && e.result === 'reflected') add('reflect');
            break;
          case 'blocked':
            if (e.side === 'player' && enemyShell === 'rooster') add('roosterDown');
            break;
          case 'dodged':
            if (e.side === 'player') add('dodge');
            break;
          case 'procEffect':
            if (shooter === 'player') add(`kill.${e.shell}`);
            break;
          case 'paralysed':
            if (e.side === 'computer' && shooter === 'player') add('paralyse');
            break;
          case 'swordLanded':
            if (shooter === 'player') add('swordStood');
            break;
          case 'collapse':
            if (shooter === 'player') add('collapse');
            break;
          case 'burn':
            if (e.side !== 'computer') break;
            if (e.stacks === 0) myFire = false;
            // Burning ground says who lit it, whenever the vehicle stops there; a fireball of a shot is the shooter's.
            else if ((e.by === undefined ? shooter : e.by) === 'player') myFire = true;
            break;
          case 'transform':
            if (e.side === 'player') {
              if (!isBikeCrushed(i)) driven.add(e.to);
            } else {
              enemyHp = VEHICLES[e.to].maxHp;
              myFire = false; // the new vehicle is not on fire, and no burn event says so
            }
            break;
          case 'damage': {
            if (e.side !== 'computer') break;
            const lost = Math.max(0, enemyHp - e.hpAfter); // the HP taken, not the overkill
            enemyHp = e.hpAfter;
            // A thrown-back beam was thrown back by the player's shields.
            const mine = e.cause === 'reflect' || (e.cause === 'burn' ? myFire : shooter === 'player');
            if (mine && lost > 0) add('damage', lost);
            if (shooter !== 'player' || (e.cause !== 'direct' && e.cause !== 'kill')) break;
            add('direct');
            if (e.part === 'wheel') add('wheel');
            if (e.part === 'barrel' && e.cause === 'direct') add('barrel'); // only then is it 1.5x
            break;
          }
          case 'over':
            for (const id of driven) add(`vehicle.${id}`);
            if (animals && facts.harmed === 0 && e.winner === 'player') add('kindToAnimals');
            if (luck && e.winner === 'player') add('luck');
            if (mode === 'pvp') {
              add('matches');
              add(e.winner === 'player' ? 'wins' : 'losses');
              break;
            }
            add(`matches.${mode}`);
            if (e.winner !== 'player') break;
            add(`wins.${mode}`);
            add(`won.${mode}.${vehicle}`);
            delta.min[`fastest.${mode}`] = Math.ceil(facts.turnNumber / 2); // the player's own turns
            // Nothing heals; a vehicle that split had lost all of its HP.
            if (driven.size === 1 && facts.hp * 2 >= facts.maxHp) add(`healthy.${mode}`);
            break;
        }
      }
      return delta;
    },
    save: () => ({ shooter, enemyShell, enemyHp, myFire, driven: [...driven] }),
    load(notes) {
      ({ shooter, enemyShell, enemyHp, myFire } = notes);
      driven.clear();
      for (const id of notes.driven) driven.add(id);
    },
  };
}
