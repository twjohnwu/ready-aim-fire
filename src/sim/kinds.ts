// What the small things of a map can be, one row each. One more kind is a row here, its name in SceneryKind and a model of
// the kit; a hazard has its name in HazardKind too. Nothing else in the rules asks what kind a piece is.
import type { HazardKind, SceneryKind } from '../contract';

export interface SceneryRow {
  /** In English, as the guidebook has it. */
  name: string;
  /** Its model in the kit. */
  model: string;
  /** A vehicle that comes over it breaks it; false for one that is left as it is, to hide in. */
  driven: boolean;
  /** It stands like a sword: a shot is stopped by it, and a wheel or track that runs into it is lost. */
  hazard: boolean;
  /** Who breaks one has harmed an animal, which the award for sparing them goes by. */
  animal: boolean;
}

export const SCENERY: Record<SceneryKind, SceneryRow> = {
  umbrella: { name: 'Umbrella', model: 'umbrella', driven: true, hazard: false, animal: false },
  bush: { name: 'Bush', model: 'bush', driven: false, hazard: false, animal: false },
  fence: { name: 'Fence', model: 'fence', driven: true, hazard: false, animal: false },
  sheep: { name: 'Sheep', model: 'sheep', driven: true, hazard: false, animal: true },
  cow: { name: 'Cow', model: 'cow', driven: true, hazard: false, animal: true },
  rabbit: { name: 'Rabbit', model: 'rabbit', driven: true, hazard: false, animal: true },
  forklift: { name: 'Forklift', model: 'forklift', driven: true, hazard: false, animal: false },
  camel: { name: 'Camel', model: 'camel', driven: true, hazard: false, animal: false },
  parasol: { name: 'Parasol', model: 'parasol', driven: true, hazard: false, animal: false },
  cafeTable: { name: 'Café table', model: 'cafeTable', driven: true, hazard: false, animal: false },
  merino: { name: 'Merino sheep', model: 'merino', driven: true, hazard: true, animal: true },
  deer: { name: 'Deer', model: 'deer', driven: true, hazard: true, animal: true },
};

/** Blocks that a hazard is high, as is a standing sword. */
export const HAZARD_HEIGHT = 2;

export const isHazard = (kind: string): kind is HazardKind => Object.hasOwn(SCENERY, kind) && SCENERY[kind as SceneryKind].hazard;

export const HAZARDS = Object.keys(SCENERY).filter(isHazard);
