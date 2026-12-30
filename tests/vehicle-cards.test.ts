import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VehicleId } from '../src/contract';
import { setLang, t, TABLES, type Lang } from '../src/i18n';
import { DODGE_COST } from '../src/sim/damage';
import { createUi, type OverlayHandlers } from '../src/ui';
import { install, type FakeElement } from './fakedom';

const LANGS = Object.keys(TABLES) as Lang[];
const NINE: VehicleId[] = ['ballista', 'mangonel', 'trebuchet', 'howitzer', 'mortar', 'tiger2', 'abrams', 'runner', 'quarryback'];
const ENERGY = /energy|能量/i;

describe('the history of a vehicle', () => {
  it.each(LANGS)('is there for all nine and states no ability, in %s', (lang) => {
    for (const id of NINE) {
      const text = TABLES[lang][`vehicle.${id}.desc`];
      expect(text, id).toMatch(/\S/);
      expect(text, id).not.toMatch(/energy|chance|%|能量|機率/i);
    }
  });
});

describe('move energy', () => {
  let page: ReturnType<typeof install>;

  beforeEach(() => {
    page = install();
    setLang('en-US');
  });
  afterEach(() => setLang('zh-TW'));

  function open(button: string): FakeElement {
    const handlers = {
      onStart() {}, onRestart() {}, onResultMenu() {}, onQuit() {}, onMute() {}, pairing: { onPairing() {}, onLink() {} },
      audio: {
        sound: { volume: () => 50, setVolume() {}, sample() {} },
        music: { on: () => true, setOn() {}, volume: () => 50, setVolume() {} },
      },
    };
    createUi(page.root as unknown as HTMLElement, handlers as unknown as OverlayHandlers).showTitle();
    void page.click(page.root.all(button)[0]);
    return page.root;
  }

  it.each(LANGS)('is on no vehicle card, in %s', (lang) => {
    setLang(lang);
    const cards = open('raf-start').all('raf-select')[0].all('raf-card').slice(1); // after the random one
    expect(cards).toHaveLength(NINE.length);
    for (const card of cards) expect(card.textContent).not.toMatch(ENERGY);
  });

  it.each(LANGS)('says on the card of the howitzer that it dodges direct hits, in %s', (lang) => {
    setLang(lang);
    const cards = open('raf-start').all('raf-select')[0].all('raf-card');
    const howitzer = cards.find((card) => card.textContent.includes(t('vehicle.howitzer.name')))!;
    expect(howitzer.textContent).toMatch(lang === 'en-US' ? /10% dodge of direct hits/ : /10% 閃避直擊/);
  });

  it.each(LANGS)('is no figure on the vehicle page of the guidebook, which says what a dodge takes, in %s', (lang) => {
    setLang(lang);
    const entries = open('raf-to-guide').all('raf-guide-entry');
    expect(entries.length).toBeGreaterThanOrEqual(NINE.length);
    for (const node of entries) {
      expect(node.querySelectorAll('dd').map((n) => n.attributes['data-figure'])).toEqual(['hp', 'speed', 'wheels']);
      for (const name of node.querySelectorAll('dt')) expect(name.textContent).not.toMatch(ENERGY);
    }
    const howitzer = entries.find((n) => n.attributes['data-id'] === 'howitzer')!;
    expect(howitzer.querySelectorAll('li').map((n) => n.textContent)).toContain(
      t('guide.ability.dodge', { chance: 10, cost: DODGE_COST }),
    );
  });

  it.each(LANGS)('leaves the full arc of the Trebuchet told in the guidebook, in %s', (lang) => {
    setLang(lang);
    const told = open('raf-to-guide').all('raf-guide-entry').filter((n) => (
      n.querySelectorAll('li').some((li) => /full arc|完整彈道/i.test(li.textContent))
    ));
    expect(told.map((n) => n.attributes['data-id'])).toEqual(['trebuchet']);
  });
});
