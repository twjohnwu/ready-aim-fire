// @ts-expect-error: this project has no types for Node
import { readFileSync } from 'node:fs';

const ENTRY = new URL('../src/ui/ui.css', import.meta.url);
const IMPORT = /^@import '(\.\/[^']+)';\n/gm;

/** The parts that a stylesheet of imports alone names, in that order; an import in a comment is none. */
export function imports(entry: string): string[] {
  const code = entry.replace(/\/\*[\s\S]*?\*\//g, '');
  // A rule in ui.css itself would be missed here.
  if (code.replace(IMPORT, '').trim()) throw new Error('ui.css may only import');
  return Array.from(code.matchAll(IMPORT), ([, part]) => part);
}

/** The whole stylesheet as written: the parts that ui.css imports, joined in that order. */
export function sheet(): string {
  return imports(readFileSync(ENTRY, 'utf8')).map((part) => readFileSync(new URL(part, ENTRY), 'utf8')).join('');
}
