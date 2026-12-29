// The shelling that Battlefield has from the start, and every map from sudden death on: barrages as any other, see barrage.ts.
import { MAP_D, MAP_W } from '../contract';
import type { Barrage } from './barrage';

/** The round from which on every map is shelled where the two vehicles are, so that a match comes to an end. */
export const SUDDEN_DEATH_ROUND = 30;

/** What Battlefield has for all of the match, at places by chance. */
export const SHELLING: Barrage = {
  id: 'shelling', area: { rect: [0, MAP_W - 1, 0, MAP_D - 1] }, shells: 5, rounds: [2, 4],
  modes: { easy: 'marked', hard: 'marked', hell: 'hidden', pvp: 'marked' },
};

/** As much again on every map once sudden death begins, beside its own events: each shell is aimed at one of the two sides. */
const SUDDEN_DEATH: Barrage = { ...SHELLING, id: 'suddenDeath', first: SUDDEN_DEATH_ROUND, aimedFrom: SUDDEN_DEATH_ROUND };

/** The barrages of a map that has declared these: with the one of sudden death, the last to be drawn. */
export const withSuddenDeath = (own: readonly Barrage[] = []): Barrage[] => [...own, SUDDEN_DEATH];
