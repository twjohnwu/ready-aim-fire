# render: the Three.js scene.

Terrain has two drawings behind one interface (`TerrainView` in `terrain.ts`), picked by `quality.ts`:

- high: quarter-block voxels. `voxels.ts` owns the chunks and their rebuilds, `sculpt.ts` and `cover.ts` fill the voxels of a cell, `volume.ts` merges them into quads.
- low: one textured box per cell, in `boxes.ts`.

Low is used when the device has 4 cores or fewer. `?q=low` and `?q=high` override this.
The rules stay on the grid of one-block cells; nothing here changes heights or collision.

Two rules get a short slow-motion scene (`cutscenes.ts`): a thrown-back beam and a rooster shot down by a machine gun.
`slowmo.ts` is the time scale. It stays inside the renderer: `src/sim` runs on at full speed and never waits for a scene.
