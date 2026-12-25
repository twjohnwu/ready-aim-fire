// The key two devices must share to play together: a digest of the code that both reckon a match
// and speak with each other by. Unlike the version on screen, other commits leave it as it is.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const isRulesFile = (path) => (path === 'src/contract.ts' || /^src\/(sim|net)\//.test(path))
  && !path.includes('/.'); // .DS_Store and the like are not the same on every machine

/** Eight hex characters for the files that count among these, given as { path from the root: content }. */
export function rulesKey(files) {
  const hash = createHash('sha256');
  for (const path of Object.keys(files).filter(isRulesFile).sort()) {
    // Without \r: a checkout with Windows line endings must give the same key.
    hash.update(`${path}\0${files[path].replace(/\r/g, '')}\0`);
  }
  return hash.digest('hex').slice(0, 8);
}

/** Reads a file or folder of the project, by its path from the root. */
const at = (path) => new URL(`../${path}`, import.meta.url);

const filesUnder = (folder) => readdirSync(at(folder), { withFileTypes: true }).flatMap((entry) => {
  const path = `${folder}/${entry.name}`;
  return entry.isDirectory() ? filesUnder(path) : [path];
});

/** The key of the project as it is on disk. */
export function projectRulesKey() {
  const paths = ['src/contract.ts', ...filesUnder('src/sim'), ...filesUnder('src/net')].filter(isRulesFile);
  return rulesKey(Object.fromEntries(paths.map((path) => [path, readFileSync(at(path), 'utf8')])));
}
