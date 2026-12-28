// A session between two humans on the screens of the game: connect, pick, play, result, and again.
import type { MapId } from '../contract';
import type { Earned } from '../awards/store';
import type { MessageKey } from '../i18n';
import type { Link, Role } from '../net/link';
import type { Lockstep } from '../net/lockstep';
import { RANDOM, type Wish } from '../net/draw';
import { createLoopback } from '../net/loopback';
import { Session, type EndReason, type NextMatch, type Peer } from '../net/session';
import type { OverlayUi } from '../ui';
import type { MatchRecord } from '../ui/record';

/** What the session needs of the game. */
export interface Stage {
  /** Shows this match from now on. `luck`: everything of it was drawn ("All random"), from a seed that nobody chose. */
  play(match: Lockstep, luck?: boolean): void;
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
  pickMatch: () => NextMatch;
  /** The map that the URL of the host names, which pickMatch() gives too: the guest is told of it as of a choice. */
  map?: MapId;
}

const NOTICE: Record<'waiting' | 'away', MessageKey> = { waiting: 'pvp.waiting', away: 'pvp.away' };
const MAX_DT = 0.05; // s, of a frame of the side that is not on screen
/** Seconds between two redraws for what the other player does: a button made anew under the finger loses its press. */
export const PEER_PAUSE = 0.5;
/** Seconds after a proposal has come or gone on the screen in which Rematch, Accept and All random do nothing: they have just changed their meaning. */
export const PROPOSAL_PAUSE = 0.5;

const SHOWN = ['ready', 'away', 'map', 'lobby', 'proposes', 'declined'] as const;
/** No difference for the screens. */
const isSame = (a: Peer, b: Peer): boolean => SHOWN.every((key) => (a[key] || null) === (b[key] || null));
const isProposed = (peer: Peer): boolean => peer.proposes === true;

/** Runs the session on this end of an open link until one of the two disconnects or the link is lost. */
export function runSession(ui: OverlayUi, stage: Stage, link: Link, role: Role, options: VersusOptions): Versus {
  return run(ui, stage, [{ link, role }], options);
}

/** Both sides in this page. The one that is not on screen stands still, leaves its pick to chance and is ready as soon as the other one is, also for "All random". */
export function runLoopback(ui: OverlayUi, stage: Stage, options: VersusOptions): Versus {
  const { host, guest } = createLoopback();
  return run(ui, stage, [{ link: host, role: 'host' }, { link: guest, role: 'guest' }], options);
}

function run(ui: OverlayUi, stage: Stage, seats: Seat[], options: VersusOptions): Versus {
  /** The seat this screen controls. */
  let shown = 0;
  /** Where the player is, as far as the end of the link makes a difference. */
  let at: 'lobby' | 'match' | 'result' = 'lobby';
  let ended: EndReason | null = null;

  const sessions = seats.map(({ link, role }, seat) => new Session(link, role, {
    onOpen: () => {
      if (options.map) sessions[seat].chooseMap(options.map); // of the host alone
      if (seat === shown) return pick();
      sessions[seat].lobby();
      sessions[seat].ready(RANDOM);
    },
    onMatch: (match) => {
      if (seat === shown) play(match);
    },
    onPeer: () => {
      if (seat === shown) hear();
      else follow(sessions[seat]);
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

  /** What the screens have of the other player, the seconds since they were drawn anew for it, and since a proposal came or went. */
  let told: Peer = { ready: false, away: false };
  let sinceDrawn = Infinity;
  let sinceProposal = Infinity;

  /** Gives the screens what is known of the other player by now. */
  function tell(): void {
    const { peer } = mine();
    if (isProposed(peer) !== isProposed(told)) sinceProposal = 0;
    told = { ...peer };
    ui.versus.setPeer(peer, ended);
  }

  /** Tells the screens of what is new, but not again right after the last time: frame() does it then. */
  function hear(): void {
    if (sinceDrawn < PEER_PAUSE || isSame(mine().peer, told)) return;
    sinceDrawn = 0;
    tell();
  }

  /** The player has had the time to read whether the other one proposes an "All random" match. */
  const hasRead = () => sinceProposal >= PROPOSAL_PAUSE && isProposed(mine().peer) === isProposed(told);

  function play(match: Lockstep): void {
    at = 'match';
    told = { ...mine().peer };
    stage.play(match, mine().all && !mine().seeded);
  }

  function pick(): void {
    at = 'lobby';
    const session = mine();
    tell();
    ui.versus.showPicks({
      onPick: (vehicle, shell) => ready({ vehicle, shell }),
      onBack: leave,
      table: () => (session.role === 'host'
        ? { role: 'host', map: session.map, choose: (map) => session.chooseMap(map), allRandom }
        : { role: 'guest', allRandom }),
    });
    session.lobby();
  }

  /** The first match starts by it at once; after a match the other player has to want it too. */
  function allRandom(): void {
    if (mine().match && !hasRead()) return;
    (mine().match ? wait(true) : mine()).allRandom();
  }

  /** As after the match before; or it accepts the "All random" match that the other player proposes. */
  function rematch(): void {
    if (!hasRead()) return;
    const session = mine();
    wait(session.all || session.peer.proposes).again();
  }

  /** The player waits for the other one. `all`: with a wish for an "All random" match, which the host may take back. */
  function wait(all = false): Session {
    at = 'lobby';
    const session = mine();
    tell();
    if (session.role === 'guest') ui.versus.showWait(leave, { role: 'guest', allRandom });
    else ui.versus.showWait(leave, undefined, all ? takeBack : undefined);
    return session;
  }

  function takeBack(): void {
    mine().takeBack();
    pick();
  }

  function ready(wish: Wish): void {
    wait().ready(wish); // may start the match at once
  }

  function leave(): void {
    for (const session of sessions) session.leave();
    stage.title();
  }

  function end(reason: EndReason): void {
    ended = reason;
    stage.ended();
    if (at === 'result') tell(); // the player reads on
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
    follow(session);
  }

  /** After a match the side that is not on screen wants what the other one does: only that tells which kind of match it is to be. */
  function follow(session: Session): void {
    if (!session.match?.settled || session.isReady) return;
    session.lobby();
    if (session.peer.proposes) session.allRandom();
    else if (session.peer.ready) session.ready(RANDOM);
  }

  function switchSeat(): void {
    const other = 1 - shown;
    const { match } = sessions[other];
    if (at !== 'match' || stage.decided() || !match) return;
    shown = other;
    play(match);
  }

  tell();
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
      sinceDrawn += real;
      sinceProposal += real;
      hear();
      const notice = busy ? null : mine().notice;
      ui.peerNotice(notice && NOTICE[notice]);
    },
    confirmed: agreed,
    ended: () => ended !== null,
    showResult(won, record, earned) {
      at = 'result';
      tell();
      ui.versus.showVersusResult({ won, record, earned }, {
        onRematch: rematch,
        onChange: pick,
        onLeave: leave,
      });
      mine().lobby();
    },
    away: (on) => sessions.forEach((session) => session.away(on)),
    leave,
  };
}
