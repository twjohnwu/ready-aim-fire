// Player-facing text in every language, and the current choice.
import { enUS } from './en-US';
import { zhTW, type MessageKey, type Messages } from './zh-TW';

export type { MessageKey, Messages };

/** To add a language: write its table and add one line here. */
export const TABLES = {
  'zh-TW': zhTW,
  'en-US': enUS,
} satisfies Record<string, Messages>;

export type Lang = keyof typeof TABLES;

const KEY = 'raf-lang';
const LANGS = Object.keys(TABLES) as Lang[];
const listeners = new Set<(lang: Lang) => void>();
let current: Lang | null = null;

/** The stored choice, else by the browser's language. */
function detect(): Lang {
  // Outside a browser (tests): Node has its own navigator, so the window is what tells.
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'zh-TW';
  try {
    const stored = localStorage.getItem(KEY);
    if (stored !== null && Object.hasOwn(TABLES, stored)) return stored as Lang;
  } catch {
    // storage blocked: go by the browser's language
  }
  return navigator.language.startsWith('zh') ? 'zh-TW' : 'en-US';
}

export function getLang(): Lang {
  return (current ??= detect());
}

export function setLang(lang: Lang): void {
  current = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // storage blocked: the choice lasts for this visit only
  }
  for (const listener of listeners) listener(lang);
}

/** Returns a function that removes the listener. */
export function onLangChange(listener: (lang: Lang) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The language after the current one, for the switch button. */
export function nextLang(): Lang {
  return LANGS[(LANGS.indexOf(getLang()) + 1) % LANGS.length];
}

export const switchLabel = () => LANGS.map((lang) => TABLES[lang]['lang.short']).join(' / ');

/** Text for the key, with each {name} replaced from params. */
export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  return TABLES[getLang()][key].replace(/\{(\w+)\}/g, (whole, name: string) =>
    String(params[name] ?? whole),
  );
}
