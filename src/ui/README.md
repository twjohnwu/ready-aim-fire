# ui: HTML overlay and touch controls.

The top bar of a match holds Settings, New match (Disconnect between two devices) and, when trying the two-player mode in one page, Switch side. On every other screen Settings is alone in the top right corner. Its panel (`settings.ts`) has the groups Sound (`audio.ts`), Screen (full screen, screen direction) and Language.

`direction.ts` keeps the screen direction. "Landscape only" shows the rotate prompt and pauses while a phone is held upright; a button in the prompt switches to the other choice. "Follow the phone" puts the class `raf-upright` on the overlay instead, and the last section of `ui.css` holds the upright layout. There the HUD shows one vehicle at a time: that of the side on turn, or for two seconds the other one when something happens to it. While the player can drive, the own energy bar stays under the enemy's block.
