import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLang, onLangChange, setLang, t, TABLES, type Lang, type MessageKey } from '../src/i18n';
import { SHELLS, VEHICLES } from '../src/sim';
import { MAP_IDS } from '../src/sim/terrain';

const LANGS = Object.keys(TABLES) as Lang[];
const keys = (lang: Lang) => Object.keys(TABLES[lang]).sort() as MessageKey[];
const placeholders = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();

describe('tables', () => {
  it('has exactly the same keys in every language', () => {
    for (const lang of LANGS) expect(keys(lang)).toEqual(keys('zh-TW'));
  });

  it('has no empty value', () => {
    for (const lang of LANGS) {
      for (const key of keys(lang)) expect(TABLES[lang][key], `${lang} ${key}`).toMatch(/\S/);
    }
  });

  it('uses the same placeholders in every language', () => {
    for (const lang of LANGS) {
      for (const key of keys('zh-TW')) {
        expect(placeholders(TABLES[lang][key]), `${lang} ${key}`).toEqual(placeholders(TABLES['zh-TW'][key]));
      }
    }
  });

  it('names and describes every vehicle and shell', () => {
    for (const lang of LANGS) {
      for (const id of Object.keys(VEHICLES)) {
        for (const field of ['name', 'desc']) {
          expect(TABLES[lang], `${lang} ${id}`).toHaveProperty([`vehicle.${id}.${field}`]);
        }
      }
      for (const id of Object.keys(SHELLS)) {
        for (const field of ['name', 'desc', 'quote']) {
          expect(TABLES[lang], `${lang} ${id}`).toHaveProperty([`shell.${id}.${field}`]);
        }
      }
    }
  });
});

describe('map names', () => {
  it.each(LANGS)('%s has one of its own for every map', (lang) => {
    const names = MAP_IDS.map((map) => TABLES[lang][`map.${map}.name`]);
    for (const name of names) expect(name).toMatch(/\S/);
    expect(new Set(names).size).toBe(MAP_IDS.length);
  });
});

describe('language choice', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('is zh-TW outside a browser', () => {
    expect(getLang()).toBe('zh-TW');
  });

  it('changes what t returns and notifies listeners', () => {
    const heard: Lang[] = [];
    const stop = onLangChange((lang) => heard.push(lang));
    setLang('en-US');
    expect(t('action.fire')).toBe('Fire');
    expect(t('gauge.range', { blocks: 3 })).toBe('Range 3 blocks');
    setLang('zh-TW');
    expect(t('action.fire')).toBe('開火');
    stop();
    setLang('en-US');
    setLang('zh-TW');
    expect(heard).toEqual(['en-US', 'zh-TW']);
  });

  it('takes the stored choice first, then the browser language', async () => {
    const detected = async (language: string, stored: string | null) => {
      vi.resetModules();
      vi.stubGlobal('window', {});
      vi.stubGlobal('navigator', { language });
      vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'raf-lang' ? stored : null) });
      return (await import('../src/i18n')).getLang();
    };
    expect(await detected('zh-HK', null)).toBe('zh-TW');
    expect(await detected('fr-FR', null)).toBe('en-US');
    expect(await detected('en-US', 'zh-TW')).toBe('zh-TW');
    expect(await detected('zh-TW', 'en-US')).toBe('en-US');
    expect(await detected('zh-TW', 'nonsense')).toBe('zh-TW');
  });
});
