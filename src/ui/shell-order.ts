// The order in which the screens show the shells: that of their vehicles. The order of SHELLS belongs to the
// rules. A ShellId with no place here does not pass the type check.
import type { ShellId } from '../contract';

const PLACE: Record<ShellId, number> = {
  lance: 0, rooster: 1, boulder: 2, shell: 3, mjolnir: 4, sword: 5, beam: 6, bomb1910: 7, molotov: 8,
};

export const SHELL_ORDER: readonly ShellId[] = (Object.keys(PLACE) as ShellId[]).sort((a, b) => PLACE[a] - PLACE[b]);
