# net: a match on two devices, over one link between them.

Each device reckons the whole match (`lockstep.ts`) from the setup and the inputs of both players; what comes from the other one is not trusted (`protocol.ts`).

## What is left to chance

A player may ask for a random vehicle or shell (`draw.ts`). The host draws them at the start, from the seed of the match, and sends what came out; a random map is left out of the start and drawn by both from that seed. `map` tells the guest the host's choice. "All random" (`all` in the start) draws the map and both picks. The first match of a session starts so at once, without waiting for the guest, which takes it only after its own `lobby`: that it is at the selection. After a match, of either kind, the same button of the host is only a proposal: `ready` with `all`, as for a rematch of an "All random" match. Only when both say `all` is everything drawn, and the guest takes no other such start: it never loses a pick to one. The guest is told of the proposal, and says `all` too by the button that accepts it or by Rematch; it proposes such a match itself only by a rematch of one, and the host agrees in the same two ways. A `ready` with `all` that names a vehicle or a shell, or is for the first match, proposes nothing. When only one of them has said `all`, both read that it will be an ordinary match for `DECLINE_NOTICE` seconds before the host starts it. Until the start the host may take its proposal back, by a `lobby` of its own; the guest cannot, since the start may be on its way. `ready` names the match it is for, and counts for the very next one only, so that one which crosses an "All random" start is dropped. Else each side gets its own pick, on the host's choice of map, also when both picks are random. A map that the URL of the host names does not hold in an "All random" match. `seeded` in the start says that the URL of the host names the seed: such a match counts for no award for luck, on either device. The guest takes a start only on the map that it was told of and with the picks that both have asked for in their `ready`, what is random among them just as the seed draws it, and an "All random" one only just as its seed draws it (`drawAll()`); it cannot tell a drawn seed from a chosen one.

## A repair

Every second the two compare a hash of their matches. When it differs, the host sends its match (`Snapshot`), and the guest takes it only when all of this holds:

1. `readMessage()`: every field is there, no other, each within what the rules can come to, and they fit each other.
2. `isCopyOf()`: it can have come from this setup, on this map, and from the last match both had alike: what cannot be undone is not undone.
3. `Lockstep.reckonTo()`: it is, to the last digit, what the rules make of that last match and of the inputs since.

The third is what decides. The rules have no choice (`trig.ts` has the same digits on every device, and the rolls are a part of the match), so exactly one match can be reached from there. The guest keeps its own copy of the last match that it found alike, never the host's, from the first tick on. It has all inputs since: its own, without which the host cannot have gone on, and the host's, which are sent before the host reckons with them, on a link that keeps the order. A copy for which one is missing is refused.

What happened in the ticks since that last match is told again after a repair (`onRewind`, then `onEvents` of each), since the guest may have gone wrong, and told so, in any of them. Whoever adds up what is told has to be able to take back `KEEP` ticks, as the ledger of the awards does.
The first two look at a copy without the inputs. They find what is impossible, not what merely was not so, and refuse nonsense before anything is reckoned with it.

A copy on which one of these checks itself fails (it throws) is refused as well, and the session ends.

What follows from that: a repair mends a guest whose own match went wrong. When it is the host's that did, or when the two devices would really reckon differently, the guest refuses, and the match ends without a result.

## The records of a match

Everything in a `Snapshot`, and so in the hash. "Alone" is what `readMessage()` and `isCopyOf()` find without the inputs; `reckonTo()` checks every row in full. `tests/repair.test.ts` changes every single value of copies taken at fourteen kinds of moments and expects each to be refused, and that every name is in this list.

| Record | Has to agree with | Alone |
|---|---|---|
| **Of a throw** | | |
| `struck` | the buildings that lost points since the turn began, and after them, as if at the end of their list, the spans of bridges, and last of all, one place after those, the boat of the drawbridge; on the way of the pellets, unless a span has fallen since the turn began, with which the shooter may have moved | yes |
| `throws` | Molotov: who caught fire this turn, or a Runner split since. Mjölnir: who has had a roll for the shock. Any other shell: nobody | yes, but for Mjölnir: a roll that failed leaves no other trace |
| `payloads`: `damage`, `throw`, `whole` | the shell, the vehicle, and how many were thrown | yes |
| `payloads`: `fuel`, instead of `throw` | the fuel tank whose fireball it is: up to four for each, and of a tank that was broken by the last match alike only those that it had in the air then | yes, but not how many have landed |
| `payloads`: `by`, only with `fuel` | the side whose shot broke that tank, or none for the map: only the side whose turn it is, once it has fired; the same for all fireballs of a tank, and for as long as any is in the air | yes, but not whether it was the shot or the map, in a match in which the map sends salvos or trains; only awards go by it: the animals harmed, and whose fire it is (`by` null in the event `burn` for the map's) |
| `fuel` of the `shots`: `cell`, `lit` | a tank that is gone since the last match alike, or had fireballs in the air by then, and has lit all whom it had lit by then; who was lit by it burns, or is a Runner split since | yes, but not which of those that burn |
| `missed` | a dodge on the way of this hammer | only that it is a hammer |
| `track` | a 1910 and its fuse | there, and the fuse; not the place |
| `projectiles`: `owner`, `shell`, `proc`, `fuse`, `rolling`, `fragment` | the side whose turn it is, its shell, its vehicle; a fireball of a fuel tank may be in the air in any phase and is of no throw | yes, but whether a kill was rolled, and the `owner` of a tank's fireball |
| `pos`, `vel` | the aim and the time since the shot | within bounds only |
| `nextId`, `id` | all that was thrown so far | above every shot in the air only |
| `settleLeft` | the time since the last impact | within bounds only |
| **Of a turn** | | |
| `lostBefore` | the points as the turn began, after the salvos that landed with it: of the last match alike, and one throw for each turn since and one point for each salvo whose cells reach the building | yes |
| `spansBefore` | as `lostBefore`, for the spans of bridges; the halves of a drawbridge lose nothing to a throw made while they were raised | yes |
| `hpLost` | damage since the turn began | only for a Runner that was lit and split |
| `fuelLit` | who caught fire this turn, or a Runner split since; a tank that is gone. With a Molotov in the air a new fire is of the throw, of a tank or of burning ground | yes, but not once a Molotov is down |
| `groundLit` | who caught fire on burning ground since the fires of this turn have burnt, or a Runner split since: pushed onto it by a train, at the end of the move, or at that of the dodge; the place, until the vehicle can have moved again | yes, but not once a Molotov is down |
| `driven` | whether the side that may drive has moved since it began to | only that a side may drive |
| `beamFired`, `beamReflected` | a beam of this turn, and the shields it met | no: nothing else tells an old cooldown from a new one |
| `brokenDown` | the roll as the turn began | no: a roll leaves no trace |
| `turn`, `phase`, `winner` | each other and the HP | yes, but the time at which a phase ends |
| **Of several turns** | | |
| `turnNumber` | not before the last match alike | yes |
| `quietTurns` | the turns without HP lost | within bounds, and at the end |
| `beamCooldown` (`player`, `computer`) | the turns since the last beam | within bounds only |
| `shieldTurns` | the turns since a reflection | within bounds, and who has shields |
| `burnStacks`, `burnTurnsLeft` | each other, and all that has set it on fire so far | each other; a new fire needs a Molotov of this turn, `fuelLit` or `groundLit` |
| `paralysis` | a shock, and the turns since | no: it follows from a roll |
| `shellChangesLeft`, `computerChangesLeft`, `playerShell`, `computerShell` | the picks and the swaps | the first swap; the shell in the air |
| `salvos`: `barrage`, `cells`, `lands`, `hidden` | the barrages of the map that fire in this match, their areas and the turn; the same until they land | yes, but which cells of the area were drawn |
| `nextSalvos` | the turn of the last draw and the rounds between two; the same until then | yes, but how many rounds were drawn |
| `trains`: `track`, `direction`, `arrives`, `hidden` | the tracks of the map on which trains run in this match, and the turn; one at a time, and the same until it comes | yes, but which way it runs, and which of several tracks whose turn had come together was drawn |
| `nextTrains` | as `nextSalvos` | yes, but how many rounds were drawn |
| `pushed` | a train that came with this turn or the one before; HP lost to it; the place, in the middle of a cell of its track, until the vehicle can have moved again | yes, but not whether there was room to push it |
| `passage`: `openings` (`opens`, `hidden`) | the drawbridge of the map, if it opens in this match, and the turn: the one that lasts and the one that comes, each the same until it is over, but that the third boat to sink cancels what has yet to open (never the one that lasts), and one may be `skipped` as it is to open; one sequence of draws since the last match alike (`openings.ts`) has to have all of it: these, the one `skipped`, the `nextOpening` and the boats `sunk`, so that none is left out that would last or be to come by now. While one lasts the middle part and the lane are just the walls, the water and the boat that it makes of them, with no vehicle, tank, sword or scenery there; else the deck of each half is whole or fallen | yes, but how many rounds were drawn |
| `passage`: `boat` (`cells`, `lost`) | the opening that lasts: its place of that turn, or of the one in which it sank, which is none before the one at which the last match alike had it afloat; never fewer points off than in the last match alike, and just so many new ones as the throws and salvos since, up to the turn in which it sank, can have taken: each side with the shell that it had, or can have changed to by the swaps that it has used | yes, but not whether a throw or a salvo drawn since reached it |
| `boatBefore` | as `lostBefore`, for the boat | yes |
| `nextOpening` | as `nextSalvos`, and the `openings`; null once the third boat has sunk, and only then | yes, but how many rounds were drawn |
| `skipped` | the turn as which began the last opening that was skipped, null before there is one: the same as in the last match alike, or a later turn on which one was to come or can have been drawn to, with no opening and no boat of it. Until the side whose turn it is has moved there is somebody on the middle part, who by the turn before has nowhere to slide to when the map sends no salvos and trains | yes, but on a later turn, and where the map sends any, not whether there was room |
| **Of the whole match** | | |
| `lost`, `collapsed` | each other, the terrain, and never less than before | yes |
| `passage`: `sunk` | the boats sunk so far: never fewer than in the last match alike, one more at most for each opening since that was not skipped, none in one in which the throws and salvos left cannot have been enough, and the third with the boat that has just gone down or none left to open | yes, but not whether a boat of an opening that is over was sunk |
| `spans` | as `lost`, for the spans of bridges: as many as the map has, none with more off than it had, and nothing off an unbreakable one; the deck of each stands undug until the last point is gone, and then all of it is the water that was under it, with nothing on it | yes |
| `height`, `kind`, `crater` of the `terrain` | the map and the last match alike: a cell only becomes a crater, loses its tree, or loses the part of a building that has lost the points for it; only rubble of a building that has just come down may be higher than what was there. No crater on or right beside a deck is deep (`nearDeck()`). Nothing becomes water but a span that has fallen, and no water becomes ground, except the middle part of a drawbridge and the lane of its boats, which `passage` accounts for | yes, but not whether a crater was dug or a tree felled |
| the bite in the `terrain` | one explosion with the radius that goes with the points; the same for good | yes, but not the place of a new one |
| `obstacles` | cells that hold a sword; there before, or a sword thrown since. And the hazards of the map (Merino sheep, deer), by the rule of the `scenery` | yes, but not whether one was broken |
| `fuel` of the `state` | the tanks of the map and of the last match alike: they only go, and with the ground when a crater is dug there, or the big tree of the map falls onto them | yes, but not whether one was used up or broken |
| `burning`: `cell`, `until`, `by` | grass, each cell for at most two more turns; alight in the last match alike, or lit since by as many fireballs as a Molotov or the tanks gone since can have thrown; it only goes out in its time or with the grass. `by`: the side whose turn it was, once it had fired, or none for the map; the same until it is lit again | yes, but not which cells were lit, nor whether by the shot or the map, in a match in which the map sends salvos or trains; only awards go by that, as with the `by` of the `payloads` |
| `scenery`: `kind`, `cell` | the small things of the map but for its hazards, and of the last match alike: they only go, and with the ground when that is dug up, buried or set alight | yes, but not what broke one that is gone |
| `harmed` (`player`, `computer`) | the animals broken so far by the vehicle, shots and fires of each side: never fewer than in the last match alike, nor more new ones than are gone since, and none of the side that waits until the shot of the turn; just as many as are gone in a match without salvos and trains, unless a span has fallen since, from which one may have come ashore over them | yes, but not which side broke one once a shot was fired, or whether the map did where it can |
| `id`, `maxHp`, `side` | the pick; a Runner that has split stays a bike | yes |
| `hp`, `energy`, `wheelsHit`, `speed`, `x`, `y`, `z`, `heading`, `yaw`, `pitch` | all that has happened to the vehicle | within bounds only; its middle is not on water, unless it has no HP left and a span was there |
| `rng` | every roll so far | no: any number is a place in the sequence |
| `map`, `difficulty`, `pvp` | the setup | yes |

The `state` holds the two vehicles (`player`, `computer`) and what is not in `shots`. The cracks (`cracked`) are not sent: they follow from `lost`; nor is the `fuel` of the `projectiles`, which is that of their `payloads`; nor are the `landmarks`, where the bridges are, how the `drawbridge` is made and the `deep` water, which are those of the map.

Not checked by anything: what the host's player does. The host may hold back or choose its inputs, as any player may, but not take one back.
