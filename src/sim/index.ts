import type { CreateSim, MatchConfig } from '../contract';
import { createMatch, resumeMatch, type SoloSim } from './match';
import type { TurnStart } from './resume';
import { mulberry32 } from './rng';

export { SHELLS, VEHICLES } from './data';
export { landmarkStage, type LandmarkStage } from './landmark';
export { createDuel, type Duel, type DuelConfig, mapOfDuel, type Snapshot } from './duel';
export type { SoloSim } from './match';
export type { TurnStart } from './resume';
export type { Mind } from './tactics';
export { wheelZone } from './vehicle';

export const createSim = ((config: MatchConfig): SoloSim => createMatch(config, mulberry32(config.seed))) satisfies CreateSim;

/** The match with this config from the start of that turn on, just as it went on then; null when it cannot have come to that. */
export const resumeSim = (config: MatchConfig, from: TurnStart): SoloSim | null => resumeMatch(config, mulberry32(config.seed), from);
