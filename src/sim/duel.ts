// A match between two humans: the same rules, reckoned with the same digits on every device.
import type { MatchConfig } from '../contract';
import { createRules, type Duel } from './match';
import { mulberry32 } from './rng';
import { exactly } from './trig';

export type { Duel } from './match';
export type { Snapshot } from './snapshot';

export function createDuel(config: MatchConfig & Required<Pick<MatchConfig, 'pvp'>>): Duel {
  const rules = exactly(() => createRules(config, mulberry32(config.seed)));
  return {
    ...rules,
    step: (dt, drives) => exactly(() => rules.step(dt, drives)),
    fire: (side) => exactly(() => rules.fire(side)),
    passTurn: (side) => exactly(() => rules.passTurn(side)),
    preview: (side) => exactly(() => rules.preview(side)),
  };
}
