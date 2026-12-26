# sim: pure game rules (no Three.js, no DOM).

A tree is one cell of `Block.Leaf` higher than its ground, and belongs to no building. One of `CHRISTMAS_TREE` height (`maps/builder.ts`) is a decorated Christmas tree on the maps that have them: Tokyo, Paris and downtown.
The highway is strewn with cars, vans and trucks (Metal, two cells wide), which come down like buildings; `roadOpen()` keeps a way along the road free.
Whatever explodes fells the trees within its blast radius, and any shot, the beam included, the tree it strikes (`fellTrees()` in `terrain.ts`): the cell is open ground of the kind around it from then on, told by `terrainChanged` alone. Only the large crater leaves scorched earth there, and takes buildings.
The computer plays easy, hard or hell (`computer.ts` for easy, `tactics.ts` for the other two); the difficulty changes its decisions only, never the rules. Easy and hard dodge now and then, once they are hurt, for as long as the shot flies.
Hell flies the player's shot ahead in a copy of the match (`forecast()` in `projectile.ts`), without a look at rolls to come. It stays where the shot does it no harm, drives the shortest way out where it does, and saves its energy when no place in reach is safe. What a Molotov scatters counts as chance, so it dodges the bottle only.
At the start of its own turn hell backs away, once, from a player closer than 6 blocks, behind cover where that costs about the same; in the rest of the turn it does not drive back.
