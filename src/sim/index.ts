import type { CreateSim } from '../contract';
import { createMatch } from './match';
import { mulberry32 } from './rng';

export { SHELLS, VEHICLES } from './data';
export { wheelZone } from './vehicle';

export const createSim: CreateSim = (config) => createMatch(config, mulberry32(config.seed));
