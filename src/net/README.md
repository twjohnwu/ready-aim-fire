# net: a match on two devices, over one link between them.

Each device reckons the whole match (`lockstep.ts`) from the setup and the inputs of both players; what comes from the other one is not trusted (`protocol.ts`).

## A repair

Every second the two compare a hash of their matches. When it differs, the host sends its match (`Snapshot`), and the guest takes it only when all of this holds:

1. `readMessage()`: every field is there, no other, each within what the rules can come to, and they fit each other.
2. `isCopyOf()`: it can have come from this setup, on this map, and from the last match both had alike: what cannot be undone is not undone.
3. `Lockstep.isReckoned()`: it is, to the last digit, what the rules make of that last match and of the inputs since.

The third is what decides. The rules have no choice (`trig.ts` has the same digits on every device, and the rolls are a part of the match), so exactly one match can be reached from there. The guest keeps its own copy of the last match that it found alike, never the host's, from the first tick on. It has all inputs since: its own, without which the host cannot have gone on, and the host's, which are sent before the host reckons with them, on a link that keeps the order. A copy for which one is missing is refused.
The first two look at a copy without the inputs. They find what is impossible, not what merely was not so, and refuse nonsense before anything is reckoned with it.

What follows from that: a repair mends a guest whose own match went wrong. When it is the host's that did, or when the two devices would really reckon differently, the guest refuses, and the match ends without a result.

## The records of a match

Everything in a `Snapshot`, and so in the hash. "Alone" is what `readMessage()` and `isCopyOf()` find without the inputs; `isReckoned()` checks every row in full. `tests/repair.test.ts` changes every single value of copies taken at five kinds of moments and expects each to be refused, and that every name is in this list.

| Record | Has to agree with | Alone |
|---|---|---|
| **Of a throw** | | |
| `struck` | the buildings that lost points since the turn began; on the way of the pellets | yes |
| `throws` | Molotov: who caught fire this turn, or a Runner split since. Mjölnir: who has had a roll for the shock. Any other shell: nobody | yes, but for Mjölnir: a roll that failed leaves no other trace |
| `payloads`: `damage`, `throw`, `whole` | the shell, the vehicle, and how many were thrown | yes |
| `missed` | a dodge on the way of this hammer | only that it is a hammer |
| `track` | a 1910 and its fuse | there, and the fuse; not the place |
| `projectiles`: `owner`, `shell`, `proc`, `fuse`, `rolling`, `fragment` | the side whose turn it is, its shell, its vehicle | yes, but whether a kill was rolled |
| `pos`, `vel` | the aim and the time since the shot | within bounds only |
| `nextId`, `id` | all that was thrown so far | above every shot in the air only |
| `settleLeft` | the time since the last impact | within bounds only |
| **Of a turn** | | |
| `lostBefore` | the points as the turn began: of the last match alike, and one throw for each turn since | yes |
| `hpLost` | damage since the turn began | only for a Runner that was lit and split |
| `beamFired`, `beamReflected` | a beam of this turn, and the shields it met | no: nothing else tells an old cooldown from a new one |
| `brokenDown` | the roll as the turn began | no: a roll leaves no trace |
| `turn`, `phase`, `winner` | each other and the HP | yes, but the time at which a phase ends |
| **Of several turns** | | |
| `turnNumber` | not before the last match alike | yes |
| `quietTurns` | the turns without HP lost | within bounds, and at the end |
| `beamCooldown` (`player`, `computer`) | the turns since the last beam | within bounds only |
| `shieldTurns` | the turns since a reflection | within bounds, and who has shields |
| `burnStacks`, `burnTurnsLeft` | each other, and the Molotovs so far | each other, and the throw in the air |
| `paralysis` | a shock, and the turns since | no: it follows from a roll |
| `shellChangesLeft`, `computerChangesLeft`, `playerShell`, `computerShell` | the picks and the swaps | the first swap; the shell in the air |
| **Of the whole match** | | |
| `lost`, `collapsed` | each other, the terrain, and never less than before | yes |
| `height`, `kind`, `crater` of the `terrain` | the map and the last match alike: a cell only becomes a crater, loses its tree, or loses the part of a building that has lost the points for it; only rubble of a building that has just come down may be higher than what was there | yes, but not whether a crater was dug or a tree felled |
| the bite in the `terrain` | one explosion with the radius that goes with the points; the same for good | yes, but not the place of a new one |
| `obstacles` | cells that hold a sword; there before, or a sword thrown since | yes, but not whether one was broken |
| `id`, `maxHp`, `side` | the pick; a Runner that has split stays a bike | yes |
| `hp`, `energy`, `wheelsHit`, `speed`, `x`, `y`, `z`, `heading`, `yaw`, `pitch` | all that has happened to the vehicle | within bounds only |
| `rng` | every roll so far | no: any number is a place in the sequence |
| `map`, `difficulty`, `pvp` | the setup | yes |

The `state` holds the two vehicles (`player`, `computer`) and what is not in `shots`. The cracks (`cracked`) are not sent: they follow from `lost`.

Not checked by anything: what the host's player does. The host may hold back or choose its inputs, as any player may, but not take one back.
