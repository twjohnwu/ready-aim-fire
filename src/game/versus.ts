// A session between two humans on the screens of the game: connect, pick, play, result, and again.
import type { MapId, ShellId, VehicleId } from '../contract';
import type { Earned } from '../awards/store';
import type { MessageKey } from '../i18n';
import type { Link, Role } from '../net/link';
import type { Lockstep } from '../net/lockstep';
import { createLoopback } from '../net/loopback';
import type { Pick } from '../net/protocol';
import { Session, type EndReason } from '../net/session';
import { SHELLS, VEHICLES } from '../sim';
import type { OverlayUi } from '../ui';
import type { MatchRecord } from '../ui/record';

/** What the session needs of the game. */
export interface Stage {
  /** Shows this match from now on. */
  play(match: Lockstep): void;
  /** The match on screen was replaced by the host's. */
  repaired(): void;
  /** The match on screen has a winner. */
  decided(): boolean;
  /** The link is gone, though its last screen may stay. */
  ended(): void;
  /** The session is over: drops the match and goes back to the title. */
  title(notice?: readonly MessageKey[]): void;
  /** The link was lost: the same, but to the two-player screen, where the two can connect again. */
  reconnect(notice: readonly MessageKey[]): void;
}

export interface Versus {
  /** Results and awards are kept; not for a session with oneself. */
  readonly recorded: boolean;
  /** Greets the other device; the session may report to the stage from here on. */
  begin(): void;
  /** Every frame of a shown page. `busy` while the match stands still for a scene or a dialog. */
  frame(real: number, busy: boolean): void;
  /** The result of the match on screen may be shown: the other device has the same. */
  confirmed(): boolean;
  /** The session is over: the other device left or the link was lost. */
  ended(): boolean;
  showResult(won: boolean, record: MatchRecord, earned: readonly Earned[]): void;
  /** The player cannot play for now, the page being hidden, paused or without a picture; or is back. */
  away(on: boolean): void;
  /** Disconnects and goes back to the title. */
  leave(): void;
}

interface Seat { link: Link; role: Role }

export interface VersusOptions {
  pickMatch: () => { seed: number; map?: MapId };
}

const NOTICE: Record<'waiting' | 'away', MessageKey> = { waiting: 'pvp.waiting', away: 'pvp.away' };
const MAX_DT = 0.05; // s, of a frame of the side that is not on screen

/** Runs the session on this end of an open link until one of the two disconnects or the link is lost. */
export function runSession(ui: OverlayUi, stage: Stage, link: Link, role: Role, options: VersusOptions): Versus {
  return run(ui, stage, [{ link, role }], options);
}

/** Both sides in this page. The one that is not on screen stands still, picks at random and is always ready. */
export function runLoopback(ui: OverlayUi, stage: Stage, options: VersusOptions): Versus {
  const { host, guest } = createLoopback();
  return run(ui, stage, [{ link: host, role: 'host' }, { link: guest, role: 'guest' }], options);
}

function randomPick(): Pick {
  const any = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];
  return {
    vehicle: any(Object.values(VEHICLES).filter((v) => v.selectable)).id,
    shell: any(Object.keys(SHELLS) as ShellId[]),
  };
}

function run(ui: OverlayUi, stage: Stage, seats: Seat[], options: VersusOptions): Versus {
  /** The seat this screen controls. */
  let shown = 0;
  /** Where the player is, as far as the end of the link makes a difference. */
  let at: 'lobby' | 'match' | 'result' = 'lobby';
  let ended: EndReason | null = null;

  const sessions = seats.map(({ link, role }, seat) => new Session(link, role, {
    onOpen: () => (seat === shown ? pick() : sessions[seat].ready(randomPick())),
    onMatch: (match) => {
      if (seat === shown) play(match);
    },
    onPeer: (peer) => {
      if (seat === shown) ui.versus.setPeer(peer);
    },
    onRepair: () => {
      if (seat === shown) stage.repaired();
    },
    onEnd: (reason) => {
      if (seat === shown) end(reason);
    },
  }, options));
  const mine = () => sessions[shown];
  /** Only an end that both devices have come to is a result: the other one could have recorded another. */
  const agreed = () => mine().match?.settled === true;

  function play(match: Lockstep): void {
    at = 'match';
    stage.play(match);
  }

  function pick(): void {
    at = 'lobby';
    ui.versus.showPicks({ onPick: (vehicle: VehicleId, shell: ShellId) => ready({ vehicle, shell }), onBack: leave });
  }

  function ready(choice: Pick): void {
    at = 'lobby';
    ui.versus.showWait(leave);
    mine().ready(choice); // may start the match at once
  }

  function leave(): void {
    for (const session of sessions) session.leave();
    stage.title();
  }

  function end(reason: EndReason): void {
    ended = reason;
    stage.ended();
    if (at === 'result') ui.versus.setPeer(mine().peer, reason); // the player reads on
    else if (at === 'match' && agreed()) return; // the result is about to be shown
    else {
      const notice: MessageKey[] = at === 'match' ? [`pvp.end.${reason}`, 'pvp.noResult'] : [`pvp.end.${reason}`];
      if (reason === 'lost') stage.reconnect(notice);
      else stage.title(notice);
    }
  }

  /** The side that is not on screen goes along without doing anything. */
  function idle(session: Session, real: number): void {
    const { match } = session;
    match?.step(Math.min(real, MAX_DT), { x: 0, z: 0 });
    session.frame(real, true); // it never gives up on this one
    if (match?.settled && !session.isReady) session.ready(randomPick());
  }

  function switchSeat(): void {
    const other = 1 - shown;
    const { match } = sessions[other];
    if (at !== 'match' || stage.decided() || !match) return;
    shown = other;
    play(match);
  }

  ui.versus.setPeer(mine().peer);
  ui.versus.showConnecting(leave);
  if (sessions.length > 1) ui.offerSwitch(switchSeat);
  return {
    recorded: sessions.length === 1,
    begin: () => sessions.forEach((session) => session.begin()),
    frame(real, busy) {
      mine().frame(real, busy);
      sessions.forEach((session, seat) => {
        if (seat !== shown && !session.ended) idle(session, real);
      });
      const notice = busy ? null : mine().notice;
      ui.peerNotice(notice && NOTICE[notice]);
    },
    confirmed: agreed,
    ended: () => ended !== null,
    showResult(won, record, earned) {
      at = 'result';
      ui.versus.setPeer(mine().peer, ended);
      ui.versus.showVersusResult({ won, record, earned }, {
        onRematch: () => ready(mine().match!.pick),
        onChange: pick,
        onLeave: leave,
      });
    },
    away: (on) => sessions.forEach((session) => session.away(on)),
    leave,
  };
}
