// Turns sim events into messages: hit banners, and short toasts for the rest.
import type { MatchState, RunKind, Side, SimEvent, VehicleId } from '../contract';
import { t, type MessageKey } from '../i18n';
import { wheelZone } from '../sim';
import { BOATS_MAX } from '../sim/drawbridge';
import { JET_TURNS } from '../sim/hydrants';
import { isHazard } from '../sim/kinds';
import type { HitBanner, HitTone } from '../ui/banner';

/** The same text is not repeated within this time (pellets report one by one). */
const REPEAT_MS = 1200;

const TRACKED: ReadonlySet<VehicleId> = new Set<VehicleId>(['tiger2', 'abrams', 'quarryback']);

/** Names the damaged zone and what it now does to driving. */
function wheelText(who: string, id: VehicleId, index: number): string {
  const { side, end } = wheelZone(id, index);
  const parts = {
    side: side ? t(`side.${side}`) : '',
    end: end ? t(`end.${end}`) : '',
    part: t(TRACKED.has(id) ? 'part.track' : end ? 'part.wheel' : 'part.wheels'),
  };
  const zone = t(side && end ? 'zone.sideEnd' : side ? 'zone.side' : end ? 'zone.end' : 'zone.plain', parts);
  const effects = [
    side && t('effect.pull', { side: parts.side }),
    end === 'front' && t('effect.turn'),
    end === 'rear' && t('effect.energy'),
  ].filter(Boolean).join(t('effect.separator'));
  return t('toast.zoneDamaged', { who, zone, effects });
}

/** A banner and its weight: of the events of one step, the heaviest is shown. */
type Ranked = [rank: number, banner: HitBanner];

type Hit =
  | 'dodged' | 'blocked' | 'kill' | 'reflect' | 'blast'
  | 'salvo' | RunKind | 'bridge' | 'drowned' | 'crushed' | 'fell' | 'dropped' | 'turret' | 'barrel' | 'track' | 'wheel' | 'body' | 'hit';

function ranked(rank: number, side: Side, tone: HitTone, hit: Hit, suffix = ''): Ranked {
  return [rank, {
    who: `banner.who.${side}`, tone, symbol: `badge.${hit}`, label: `banner.${hit}`, suffix,
  }];
}

/** What is told of each stage of what is drawn with this model of the kit. */
const DROPS: Record<string, readonly MessageKey[]> = {
  hangingShip: ['toast.drop.hangingShip.1', 'toast.drop.hangingShip.2', 'toast.drop.hangingShip.3'],
};

/** Burn damage has no banner: no shot landed, and its toast already reports the fire. `dropped`: the sides that have lost their deck in this step. */
function bannerFor(e: SimEvent, dropped: ReadonlySet<Side>, vehicleOf?: (side: Side) => VehicleId): Ranked | null {
  if (e.type === 'dodged') return ranked(2, e.side, 'guard', 'dodged');
  if (e.type === 'blocked') return ranked(2, e.side, 'guard', 'blocked');
  if (e.type !== 'damage' || e.cause === 'burn' || e.amount <= 0) return null;
  if (e.cause === 'kill') return ranked(6, e.side, 'kill', 'kill');
  if (e.cause === 'drowned') return ranked(6, e.side, 'kill', 'drowned');
  if (e.cause === 'crushed') return ranked(6, e.side, 'kill', 'crushed');
  if (e.cause === 'reflect') return ranked(5, e.side, 'gold', 'reflect');
  if (e.cause === 'blast') return ranked(1, e.side, 'blast', 'blast');
  if (e.cause === 'salvo') return ranked(1, e.side, 'blast', 'salvo');
  if (e.cause === 'train' || e.cause === 'tram' || e.cause === 'scooters') return ranked(3, e.side, 'hull', e.cause);
  if (e.cause === 'bridge') return ranked(3, e.side, 'hull', 'bridge');
  if (e.cause === 'fell') return ranked(3, e.side, 'hull', dropped.has(e.side) ? 'dropped' : 'fell');
  // Barrel hits are critical, and so is every direct hit on a mortar.
  const crit = e.crit ? ' ×1.5' : '';
  switch (e.part) {
    case 'turret':
      return ranked(4, e.side, 'gold', 'turret', crit);
    case 'barrel':
      return ranked(4, e.side, 'gold', 'barrel', crit);
    case 'wheel': {
      const tracked = vehicleOf !== undefined && TRACKED.has(vehicleOf(e.side));
      return ranked(3, e.side, 'hull', tracked ? 'track' : 'wheel', crit);
    }
    case 'body':
      return ranked(3, e.side, 'hull', 'body', crit);
    default: // the event names no part
      return ranked(3, e.side, 'hull', 'hit', crit);
  }
}

export interface Announcer {
  announce(events: SimEvent[]): void;
  /**
   * Takes over the fires of a match whose events were not all heard here; nothing is told of them. What was
   * told before may be told again at once.
   */
  sync(state: Pick<MatchState, Side>): void;
}

/** vehicleOf tells which vehicle a side drives now: a wheel event does not say. `clock`: ms, for a match that can wait. */
export function createAnnouncer(
  toast: (text: string) => void, vehicleOf?: (side: Side) => VehicleId,
  showBanner?: (banner: HitBanner) => void,
  clock: () => number = () => performance.now(),
): Announcer {
  const shownAt = new Map<string, number>();
  const burn: Record<Side, number> = { player: 0, computer: 0 };

  function textFor(e: SimEvent): string | null {
    const who = 'side' in e ? t(`who.${e.side}`) : '';
    switch (e.type) {
      case 'fired':
        return e.side === 'computer' ? t('toast.fired', { shell: t(`shell.${e.shell}.name`) }) : null;
      case 'passed':
        return e.side === 'computer' ? t('toast.passed') : null;
      case 'shieldDown':
        return t('toast.shieldDown', { who, turns: e.turns });
      case 'shieldReady':
        return t('toast.shieldReady', { who });
      case 'sceneryBroken': // the wheel that it takes is told next
        return who && e.cause === 'vehicle' && isHazard(e.kind) ? t('toast.hornedAnimal', { who }) : null;
      case 'wheelHit':
        return vehicleOf
          ? wheelText(who, vehicleOf(e.side), e.wheel)
          : t('toast.wheelLost', { who });
      case 'burn': {
        if (e.stacks === burn[e.side]) return null;
        burn[e.side] = e.stacks;
        return e.stacks > 0 ? t('toast.burn', { who, stacks: e.stacks }) : t('toast.burnOut', { who });
      }
      case 'breakdown':
        return t('toast.breakdown', { who, vehicle: t('vehicle.tiger2.name') });
      case 'paralysed':
        return t('toast.paralysed', { who });
      case 'turnSkipped':
        return t('toast.turnSkipped', { who });
      case 'trainAnnounced':
        return t(`toast.${e.kind ?? 'train'}Announced`, { turns: e.turns });
      case 'salvoAnnounced': // shells are told by their marks
        return e.fires ? t('toast.fireworksAnnounced', { turns: e.turns }) : null;
      case 'shotLost':
        if (e.fountain) return t('toast.shotLostInFountain');
        return e.fragment ? null : t('toast.shotLost'); // of a fireball the bottle has told
      case 'spell':
        return e.stage === 'announced' ? t(`toast.${e.kind}Announced`, { turns: e.turns }) : t(`toast.${e.kind}${e.stage === 'begun' ? 'Begun' : 'Over'}`);
      case 'bridgeAnnounced':
        return t('toast.bridgeAnnounced', { turns: e.turns });
      case 'bridgeSkipped':
        return t('toast.bridgeSkipped');
      case 'ferryMoved':
        return e.leaves ? t('toast.ferryLeaves') : e.arrives ? t('toast.ferryArrives') : null;
      case 'bargesAnnounced':
        return t('toast.bargesAnnounced', { turns: e.turns });
      case 'bargesCame':
        return t('toast.bargesCame');
      case 'hydrantBurst':
        return t('toast.hydrantBurst', { turns: JET_TURNS - 1 });
      case 'helicopterArrived':
        return t('toast.helicopterArrived');
      case 'helicopterMoved':
        return t('toast.helicopterMoved');
      case 'helicopterDown':
        return t('toast.helicopterDown');
      case 'slabFell': // what comes down in stages is told by its stage, and what stood on a deck by that
        if (e.rides || e.stage !== undefined) return null;
        return t(e.deckOf === undefined ? 'toast.slabFell' : 'toast.deckFell');
      case 'dropStage':
        return t(DROPS[e.model ?? '']?.[e.stage - 1] ?? 'toast.dropped');
      case 'boatSunk':
        return t('toast.boatSunk', { sunk: e.sunk, most: BOATS_MAX });
      case 'transform':
        burn[e.side] = 0; // the bike starts without fire, and no burn event says so
        return t('toast.transform', {
          who, from: t('vehicle.runner.name'), to: t(`vehicle.${e.to}.name`),
        });
      default:
        return null;
    }
  }

  return {
    sync({ player, computer }) {
      shownAt.clear();
      burn.player = player.burnStacks;
      burn.computer = computer.burnStacks;
    },
    announce(events) {
      const now = clock();
      let best: Ranked | null = null;
      const dropped = new Set(events.flatMap((e) => (e.type === 'droppedOff' ? [e.side] : [])));
      for (const e of events) {
        const hit = bannerFor(e, dropped, vehicleOf);
        if (hit && (!best || hit[0] >= best[0])) best = hit;
        const text = textFor(e);
        if (text === null || now - (shownAt.get(text) ?? -REPEAT_MS) < REPEAT_MS) continue;
        shownAt.set(text, now);
        toast(text);
      }
      if (best) showBanner?.(best[1]);
    },
  };
}
