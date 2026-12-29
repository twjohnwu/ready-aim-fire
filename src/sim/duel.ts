// A match between two humans: the same rules, reckoned with the same digits on every device.
import type { MatchConfig } from '../contract';
import { createRules, drawStart, type Duel } from './match';
import { mulberry32 } from './rng';
import type { GeneratedMap } from './terrain';
import { exactly } from './trig';

export type { Duel } from './match';
export type { Snapshot } from './snapshot';

export type DuelConfig = MatchConfig & Required<Pick<MatchConfig, 'pvp'>>;

/** The map of this match as it was before anything happened to it. */
export const mapOfDuel = (config: DuelConfig): GeneratedMap => exactly(() => drawStart(config, mulberry32(config.seed)).world);

export function createDuel(config: DuelConfig): Duel {
  const rules = exactly(() => createRules(config, mulberry32(config.seed)));
  return {
    ...rules,
    step: (dt, drives) => exactly(() => rules.step(dt, drives)),
    endMove: (side) => exactly(() => rules.endMove(side)),
    fire: (side) => exactly(() => rules.fire(side)),
    passTurn: (side) => exactly(() => rules.passTurn(side)),
    preview: (side) => exactly(() => rules.preview(side)),
  };
}
