// The sandstorm of Dubai: for one round nobody is shown where a shot would come down, and the computer aims less exactly.
import { type MatchState, PITCH_MAX, PITCH_MIN } from '../contract';
import type { Aim } from './computer';
import { mulberry32, type Rng } from './rng';
import { isOn } from './spells';

/** The most that it turns an aim of the computer aside, in radians; half of that is as rare as in a throw of two dice. */
export const STORM_YAW = 0.12;
export const STORM_PITCH = 0.06;

export const isStormy = (state: Pick<MatchState, 'storm' | 'turnNumber'>): boolean => isOn(state.storm, state);

/** The wind of one turn has its own generator, as rubble has, so that the rolls of the match stay as they are whoever plays it. */
export const windIn = (seed: number, turnNumber: number): Rng => (
  mulberry32(Math.imul(seed, 0x9e3779b1) ^ Math.imul(turnNumber + 1, 0xc2b2ae35) ^ 0x5a4d)
);

/** An aim of the computer as the storm has it, by rolls that are made in one alone. */
export function blownAside(aim: Aim, rng: Rng): Aim {
  const wobble = () => rng() + rng() - 1;
  const yaw = aim.yaw + wobble() * STORM_YAW;
  return { yaw, pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, aim.pitch + wobble() * STORM_PITCH)) };
}
