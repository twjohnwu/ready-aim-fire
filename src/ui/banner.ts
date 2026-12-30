// Hit banner at the top centre: a CSS badge over the name of what happened. One at a time.
import { onLangChange, t, type MessageKey } from '../i18n';
import { el } from './dom';
import { createMatchTimers, type MatchTimers } from './timers';

export const BANNER_MS = 1400; // same as the raf-pop animation in css/notices.css

/** Severity colour: grey blast, blue hull, gold turret and barrel, red kill, green for a shot stopped. */
export type HitTone = 'blast' | 'hull' | 'gold' | 'kill' | 'guard';

export interface HitBanner {
  /** Whose vehicle it happened to. */
  who: MessageKey;
  label: MessageKey;
  /** Added after the label, the same in every language. */
  suffix: string;
  /** One character inside the badge. */
  symbol: MessageKey;
  tone: HitTone;
}

export interface BannerSlot {
  show(banner: HitBanner): void;
  clear(): void;
}

export function createBannerSlot(parent: HTMLElement, timers: MatchTimers = createMatchTimers()): BannerSlot {
  const slot = el('div', 'raf-hit-slot', '', parent);
  slot.setAttribute('aria-live', 'polite');
  let cancel = () => {};
  /** Writes the text of the banner on screen; a language change calls it again. */
  let paint: (() => void) | null = null;
  onLangChange(() => paint?.());

  function clear(): void {
    paint = null;
    cancel();
    slot.textContent = '';
  }

  return {
    show({ who, label, suffix, symbol, tone }) {
      clear(); // a new node, so the pop starts again
      const node = el('div', `raf-hit raf-hit-${tone}`, '', slot);
      const badge = el('i', '', '', el('div', 'raf-hit-badge', '', node));
      const line = el('strong', '', '', node);
      const whose = el('small', '', '', line);
      const what = el('span', '', '', line);
      paint = () => {
        badge.textContent = t(symbol);
        whose.textContent = t(who);
        what.textContent = t(label) + suffix;
      };
      paint();
      cancel = timers.after(BANNER_MS, clear);
    },
    clear,
  };
}
