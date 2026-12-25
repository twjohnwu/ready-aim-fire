# render: the Three.js scene.

Terrain has two drawings behind one interface (`TerrainView` in `terrain.ts`), picked by `quality.ts`:

- high: quarter-block voxels. `voxels.ts` owns the chunks and their rebuilds, `sculpt.ts` and `cover.ts` fill the voxels of a cell, `volume.ts` merges them into quads.
- low: one textured box per cell, in `boxes.ts`.

Low is used when the device has 2 cores or fewer. `?q=low` and `?q=high` override this.
The rules stay on the grid of one-block cells; nothing here changes heights or collision.

Some rules get a short slow-motion scene (`cutscenes.ts`): a thrown-back beam, a rooster shot down by a machine gun, and the three instant kills (`killscenes.ts`: lance, boulder, rooster). What they share is in `scene.ts`. A scene that cannot be shown, for example of a shot fired point-blank, leaves the plain effect of `effects.ts`.
`slowmo.ts` is the time scale and stays inside the renderer. While `inScene()` is true the game does not step `src/sim` and ignores the player's controls (`src/game/hold.ts`, at most 4 s per scene), so nothing in the match moves until the scene is over.
The camera cuts to a scene, also from the top view. `endScene()` ends one early, for example on the way back to the title. A scene tells `onSceneCue` when the beam strikes the barrier, when it is back, when the rooster bursts and when an instant kill takes effect; `sceneAwaits()` names the cue that shows the result, and `heldUntil` the events that wait for it, so the game holds their HP bar, banner, toast and sound until then. An instant kill holds everything from its impact on, the end of the match included.
