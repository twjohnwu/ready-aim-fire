// Turns sim events into the short Traditional Chinese messages in the middle of the screen.
import type { Side, SimEvent } from '../contract';
import { SHELLS, VEHICLES } from '../sim';

/** The same text is not repeated within this time (pellets report one by one). */
const REPEAT_MS = 1200;

const WHO: Record<Side, string> = { player: '我方', computer: '敵方' };

export interface Announcer {
  announce(events: SimEvent[]): void;
}

export function createAnnouncer(toast: (textZh: string) => void): Announcer {
  const shownAt = new Map<string, number>();
  const burn: Record<Side, number> = { player: 0, computer: 0 };

  function textFor(e: SimEvent): string | null {
    switch (e.type) {
      case 'fired':
        return e.side === 'computer' ? `敵方發射：${SHELLS[e.shell].nameZh}` : null;
      case 'dodged':
        return `${WHO[e.side]}閃避成功！`;
      case 'blocked':
        return `${WHO[e.side]}機槍擋下砲彈！`;
      case 'damage':
        // Every direct hit on a mortar is critical, wherever it lands.
        if (!e.crit) return null;
        return `${WHO[e.side]}${e.part === 'barrel' ? '砲管' : ''}中彈，特效傷害！`;
      case 'wheelHit':
        return `${WHO[e.side]}輪子被擊毀，速度 -1`;
      case 'burn': {
        if (e.stacks === burn[e.side]) return null;
        burn[e.side] = e.stacks;
        return e.stacks > 0 ? `${WHO[e.side]}燃燒 ${e.stacks} 層` : `${WHO[e.side]}火焰熄滅`;
      }
      case 'breakdown':
        return `${WHO[e.side]}${VEHICLES.tiger2.nameZh}故障，本回合無法移動`;
      case 'transform':
        burn[e.side] = 0; // the bike starts without fire, and no burn event says so
        return `${WHO[e.side]}${VEHICLES.runner.nameZh}分離出${VEHICLES[e.to].nameZh}！`;
      case 'procEffect':
        return `${SHELLS[e.shell].nameZh}發動必殺！`;
      case 'beam':
        return e.result === 'reflected' ? '光束被盾牌反彈！' : null;
      default:
        return null;
    }
  }

  return {
    announce(events) {
      const now = performance.now();
      for (const e of events) {
        const text = textFor(e);
        if (text === null || now - (shownAt.get(text) ?? -REPEAT_MS) < REPEAT_MS) continue;
        shownAt.set(text, now);
        toast(text);
      }
    },
  };
}
