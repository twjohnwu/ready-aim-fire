# tests: Vitest files (*.test.ts), node environment.

Recorded digests of matches and maps are in `fixtures/*.json` (helper: `digests.ts`). After a change of
the rules on purpose, update them with `RAF_UPDATE_DIGESTS=1 npm test -- difficulty maps`.

New or touched UI tests use the shared stand-in DOM in `fakedom.ts`, not one of their own.
