// What the small things of a map can be, one row each. One more kind is a row here, its name in SceneryKind and a model of
// the kit; a hazard has its name in HazardKind too. Nothing else in the rules asks what kind a piece is.
import type { HazardKind, SceneryKind } from '../contract';

export interface SceneryRow {
  /** In English, as the guidebook has it. */
  name: string;
  /** Its model in the kit. */
  model: string;
  /** Blocks from what it stands on to its top, for the one shot that does not pass it: a 1910 shell. */
  height: number;
  /** A vehicle that comes over it breaks it; false for one that is left as it is, to hide in. */
  driven: boolean;
  /** It stands like a sword: a shot is stopped by it, and a wheel or track that runs into it is lost. */
  hazard: boolean;
  /** Who breaks one has harmed an animal, which the award for sparing them goes by. */
  animal: boolean;
}

/** Blocks that a hazard is high, as is a standing sword. */
export const HAZARD_HEIGHT = 2;

export const SCENERY: Record<SceneryKind, SceneryRow> = {
  umbrella: { name: 'Umbrella', model: 'umbrella', height: 1.75, driven: true, hazard: false, animal: false },
  bush: { name: 'Bush', model: 'bush', height: 0.875, driven: false, hazard: false, animal: false },
  fence: { name: 'Fence', model: 'fence', height: 0.875, driven: true, hazard: false, animal: false },
  sheep: { name: 'Sheep', model: 'sheep', height: 1.5, driven: true, hazard: false, animal: true },
  cow: { name: 'Cow', model: 'cow', height: 1.5, driven: true, hazard: false, animal: true },
  rabbit: { name: 'Rabbit', model: 'rabbit', height: 1.5, driven: true, hazard: false, animal: true },
  forklift: { name: 'Forklift', model: 'forklift', height: 1.375, driven: true, hazard: false, animal: false },
  camel: { name: 'Camel', model: 'camel', height: 2, driven: true, hazard: false, animal: false },
  parasol: { name: 'Parasol', model: 'parasol', height: 1.75, driven: true, hazard: false, animal: false },
  cafeTable: { name: 'Café table', model: 'cafeTable', height: 0.75, driven: true, hazard: false, animal: false },
  merino: { name: 'Merino sheep', model: 'merino', height: HAZARD_HEIGHT, driven: true, hazard: true, animal: true },
  deer: { name: 'Deer', model: 'deer', height: HAZARD_HEIGHT, driven: true, hazard: true, animal: true },
};

export const isHazard = (kind: string): kind is HazardKind => Object.hasOwn(SCENERY, kind) && SCENERY[kind as SceneryKind].hazard;

export const HAZARDS = Object.keys(SCENERY).filter(isHazard);
