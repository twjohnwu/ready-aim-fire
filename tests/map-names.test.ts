// The names that two maps are shown under, and that their ids are what they were.
import { afterEach, describe, expect, it } from 'vitest';
import { AWARDS } from '../src/awards/table';
import { readParams } from '../src/game/params';
import { setLang, t } from '../src/i18n';
import { MAPS } from '../src/sim/maps';

afterEach(() => setLang('zh-TW'));

const NAMES = { 'en-US': { downtown: 'New York', warehouse: 'Port' }, 'zh-TW': { downtown: '紐約', warehouse: '港口' } } as const;

describe('the shown names of the maps', () => {
  it.each(['en-US', 'zh-TW'] as const)('are the new ones in %s', (lang) => {
    setLang(lang);
    // The picker, its line for a guest and the label in a match all read these two keys.
    expect(t('map.downtown.name')).toBe(NAMES[lang].downtown);
    expect(t('map.warehouse.name')).toBe(NAMES[lang].warehouse);
  });

  it('leave the ids as they were, in a link and in the registry', () => {
    for (const id of ['downtown', 'warehouse'] as const) {
      expect(readParams(`?map=${id}`).map).toBe(id);
      expect(MAPS[id].make).toBeTypeOf('function');
    }
  });

  it('touch nothing that the awards store: no counter goes by a map', () => {
    const keys = AWARDS.flatMap((a) => [a.id, ...[a.of].flat().map(String)]);
    expect(keys.filter((key) => /downtown|warehouse|new.?york|port\b/i.test(key))).toEqual([]);
  });
});
