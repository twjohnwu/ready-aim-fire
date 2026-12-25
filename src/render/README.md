# render: the Three.js scene.

Terrain has two drawings behind one interface (`TerrainView` in `terrain.ts`), picked by `quality.ts`:

- high: quarter-block voxels. `voxels.ts` owns the chunks and their rebuilds, `sculpt.ts` and `cover.ts` fill the voxels of a cell, `volume.ts` merges them into quads.
- low: one textured box per cell, in `boxes.ts`.

Low is used when the device has 2 cores or fewer. `?q=low` and `?q=high` override this.
The rules stay on the grid of one-block cells; nothing here changes heights or collision.

Around the map lies country that only the picture knows: `surround.ts` builds it once per match into a few merged meshes, `outskirts.ts` and, for New York and the later maps, `themes/` say what each map has there (`themes/index.ts` lists every map with its light, weather, landmarks and, from `looks.ts`, the look of its buildings), `skins.ts` holds its looks and noise.
A shot that leaves the map is seen to land there (`Projectiles.settle`), a moment before the rules end it; other views ask for heights off the map through `beyond.ts`.
The patches and bumps in `skins.ts` repeat those of `sculpt.ts`, so the ground runs on across the border: change both together.

Some rules get a short slow-motion scene (`cutscenes.ts`): a thrown-back beam, a rooster shot down by a machine gun, any other shell that the Abrams shoots down (`gunscenes.ts`, which has the gun of both), a dodge of the Stokes mortar or the howitzer (`dodgescene.ts`), and the three instant kills (`killscenes.ts`: lance, boulder, rooster). What they share is in `scene.ts`, and the shot they show in `filmedshot.ts`. One shot gets one scene: an instant kill goes first, then whatever is stopped first. A scene that cannot be shown, for example of a shot fired point-blank, leaves the plain effect of `effects.ts`.
`slowmo.ts` is the time scale and stays inside the renderer. While `inScene()` is true the game does not step `src/sim` and ignores the player's controls (`src/game/hold.ts`, at most 4 s per scene), so nothing in the match moves until the scene is over.
What a 1910 shell takes down falls in pieces (`collapse.ts`); the terrain below already shows the crater and the rubble. While `collapsing()` is true, for a large building only, the game waits as it does for a scene.
The Rampart Runner comes apart in `split.ts`: `inScene()` is true and `sceneAwaits()` is `'split'` until the bike is out. After a thrown-back beam or an instant kill it begins shortly after the cue of that scene and cuts off the rest of it, so that both stay within one hold of 4 s. A Tiger II that cannot move is drawn by `breakdown.ts`, from the state; it never holds the match.
In a dodge the vehicle is only drawn aside (`Cutscenes.shift`), and is back where the rules have it before the scene ends; its after-images are copies that go with the scene.
Where the armour of the Tiger II or the Suppressor Heavy Tank halves a hit, which is what `halved` of the `damage` event says, `plating.ts` shows an iron-grey cover with a shine running over it; it never holds the match either.
The camera cuts to a scene, also from the top view. `endScene()` ends one early, for example on the way back to the title. A scene tells `onSceneCue` when the beam strikes the barrier, when it is back, when the rooster or another shell bursts, when a vehicle slips aside and when the shot has missed it, and when an instant kill takes effect; `sceneAwaits()` names the cue that shows the result, and `heldUntil` the events that wait for it, so the game holds their HP bar, banner, toast and sound until then. An instant kill holds everything from its impact on, the end of the match included.
