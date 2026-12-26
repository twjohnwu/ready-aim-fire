# sim: pure game rules (no Three.js, no DOM).

A tree is one cell of `Block.Leaf` higher than its ground, and belongs to no building. One of `CHRISTMAS_TREE` height (`maps/builder.ts`) is a decorated Christmas tree on the maps that have them: Tokyo, Paris and downtown.
The highway is strewn with cars, vans and trucks (Metal, two cells wide), which come down like buildings; `roadOpen()` keeps a way along the road free.
Whatever explodes fells the trees within its blast radius, and any shot, the beam included, the tree it strikes (`fellTrees()` in `terrain.ts`): the cell is open ground of the kind around it from then on, told by `terrainChanged` alone. Only the large crater leaves scorched earth there, and takes buildings.
