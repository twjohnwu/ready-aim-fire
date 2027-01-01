// The match as one of its two humans sees it: whichever side of the rules is played on this device
// is 'player', so that scene, overlay, banners and awards need not know which one it is.
import type { MatchState, ProjectileState, Side, SimEvent, VehicleState } from '../contract';
import { otherSide } from '../sim/damage';

const copyOf = (v: VehicleState, side: Side): VehicleState => ({ ...v, side });

/** Brings the copy up to date: what the vehicle no longer has, as the deck that it was on, is gone from it too. */
function follow(seen: VehicleState, v: VehicleState, side: Side): VehicleState {
  for (const key of Object.keys(seen) as (keyof VehicleState)[]) if (!(key in v)) delete seen[key];
  return Object.assign(seen, v, { side });
}

/** Whose doing it is, from the other side; the map has none. */
const turnedBy = ({ by }: { by?: Side | 'field' }): { by?: Side | 'field' } => (by && by !== 'field' ? { by: otherSide(by) } : {});

/** Reads through to the rules' own shot, also after it is out of play: the scene looks at where it ended. */
function seenShot(p: ProjectileState): ProjectileState {
  return {
    get id() { return p.id; },
    get owner() { return otherSide(p.owner); },
    get shell() { return p.shell; },
    get pos() { return p.pos; },
    get vel() { return p.vel; },
    get proc() { return p.proc; },
    get fuse() { return p.fuse; },
    get rolling() { return p.rolling; },
    get fragment() { return p.fragment; },
    get fuel() { return p.fuel; },
  };
}

export class Perspective {
  /** Stays the same object; brought up to date by refresh(). */
  readonly state: MatchState;
  private readonly shots = new WeakMap<ProjectileState, ProjectileState>();

  constructor(private readonly rules: MatchState, readonly local: Side) {
    this.state = {
      ...rules,
      player: copyOf(rules[local], 'player'),
      computer: copyOf(rules[otherSide(local)], 'computer'),
    };
    this.refresh();
  }

  side(side: Side): Side {
    return this.local === 'player' ? side : otherSide(side);
  }

  refresh(): void {
    const { rules, state, local } = this;
    const mine = local === 'player';
    const { player, computer } = state;
    Object.assign(state, rules, {
      player: follow(player, rules[local], 'player'),
      computer: follow(computer, rules[otherSide(local)], 'computer'),
    });
    if (mine) return;
    state.turn = otherSide(rules.turn);
    state.winner = rules.winner && otherSide(rules.winner);
    state.playerShell = rules.computerShell;
    state.computerShell = rules.playerShell;
    state.shellChangesLeft = rules.computerChangesLeft ?? 0;
    state.computerChangesLeft = rules.shellChangesLeft;
    state.harmed = { player: rules.harmed.computer, computer: rules.harmed.player };
    state.beamCooldown = { player: rules.beamCooldown.computer, computer: rules.beamCooldown.player };
    state.burning = rules.burning.map((lit) => (lit.by ? { ...lit, by: otherSide(lit.by) } : lit));
    if (rules.aboard) state.aboard = { ...rules.aboard, side: otherSide(rules.aboard.side) };
    state.projectiles = rules.projectiles.map((p) => {
      let shot = this.shots.get(p);
      if (!shot) this.shots.set(p, (shot = seenShot(p)));
      return shot;
    });
  }

  event(e: SimEvent): SimEvent {
    if (this.local === 'player') return e;
    if (e.type === 'phase') return { ...e, turn: otherSide(e.turn) };
    if (e.type === 'over') return { ...e, winner: otherSide(e.winner) };
    if (e.type === 'burn' && e.by) return { ...e, side: otherSide(e.side), by: otherSide(e.by) };
    if (e.type === 'impact') return { ...e, ...(e.struck && { struck: otherSide(e.struck) }), ...turnedBy(e) };
    if (e.type === 'damage') return { ...e, side: otherSide(e.side), ...turnedBy(e) };
    if (e.type === 'ferryMoved') return e.aboard ? { ...e, aboard: otherSide(e.aboard) } : e;
    return 'side' in e ? { ...e, side: otherSide(e.side) } : e;
  }
}
