// Shared contract between src/sim (rules), src/render (Three.js), src/ui (HTML overlay)
// and src/game (wiring). Changed only with the main session's permission, additively.
// If something is missing, report it; do not work around it with a private copy.
//
// World: 1 unit = 1 block, y is up. The map is MAP_W (x) by MAP_D (z) cells.
// Cell (cx, cz) covers x in [cx, cx+1), z in [cz, cz+1). Cell index = cz * MAP_W + cx.
// Angles are radians. Yaw 0 points along +z; direction for (yaw, pitch) is
// (sin(yaw)*cos(pitch), sin(pitch), cos(yaw)*cos(pitch)).

export const MAP_W = 64;
export const MAP_D = 40;
export const GRAVITY = 5; // blocks / s^2
export const MUZZLE_SPEED = 20; // blocks / s, same for every vehicle and ballistic shell
export const PITCH_MIN = (-15 * Math.PI) / 180;
export const PITCH_MAX = Math.PI / 2; // straight up: what is shot there comes down on the vehicle itself
/** The HP verdict: the match ends after this many turns in a row with no HP lost by either side. */
export const SUDDEN_DEATH_TURNS = 30;

export type Side = 'player' | 'computer';
export type VehicleId =
  | 'ballista' | 'mangonel' | 'trebuchet' | 'howitzer' | 'mortar'
  | 'tiger2' | 'abrams' | 'runner' | 'runnerBike' | 'quarryback';
export type ShellId = 'lance' | 'boulder' | 'rooster' | 'shell' | 'beam' | 'bomb1910' | 'molotov' | 'mjolnir' | 'sword';
export type MapId =
  | 'downtown' | 'battlefield' | 'railway' | 'highway'
  | 'forest' | 'warehouse' | 'beach'
  | 'farm' | 'airport' | 'taipei' | 'tokyo' | 'london' | 'paris' | 'dubai' | 'shanghai' | 'hongkong';
/** move: turn owner drives. aim: turn owner aims. flight: shot in the air, the DEFENDER may drive. */
export type Phase = 'move' | 'aim' | 'flight' | 'over';
/** How well the computer plays, and which barrages and trains of the map come (see Scheduled.modes); no other rule goes by it. */
export type Difficulty = 'easy' | 'hard' | 'hell';

export interface Vec3 { x: number; y: number; z: number }

export enum Block {
  Grass, Dirt, Sand, Stone, Road, Rail, Wood, Leaf, Brick, Concrete, Metal, Water, Scorched,
  /** What a collapsed building leaves on its footprint. */
  Rubble,
}

export interface Terrain {
  /** Solid column height per cell, in blocks. Open ground is 3; craters go lower. */
  height: Uint8Array;
  /** Block kind of the top of each column. */
  kind: Uint8Array;
  /** 1 where the cell is a crater (slows vehicles by 2). */
  crater: Uint8Array;
  /** What lies over the ground, a new object whenever that changes; left out on a map with nothing of the kind. */
  roof?: Roof;
  /** The wall of water that stands over the ground just now, for shots alone; left out when none does. It follows from MatchState.fountain. */
  fountain?: { readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number; readonly top: number };
  /** The cells of the hydrants whose jets run, by MatchState.hydrants, a new list whenever that changes; left out when there are none. */
  jets?: readonly number[];
}

/** A slab over the ground, as a part of a building: whoever is under it drives and shoots there as anywhere. */
export interface Slab {
  readonly cells: readonly number[];
  /** The heights of its underside and of its top. */
  readonly bottom: number;
  readonly top: number;
  readonly kind: Block;
  /** The model that it is drawn with when it comes down in stages, which one slab of that at most has; else plates of its kind. */
  readonly model?: string;
  /** Vehicles stand and drive on its top too, where they get onto it: see src/sim/deck.ts. */
  readonly deck?: true;
  /** It stands on a deck, as a car or a truck does, and is gone with that. */
  readonly rides?: true;
}

/** One piece of what falls: under it is who has the middle of the hull on one of its cells, below its own `bottom`. */
export interface FallPart {
  readonly cells: readonly number[];
  /** Infinity for what comes down under the open sky. */
  readonly bottom: number;
}

/** A fall that is to come: that of a whole slab, or one stage of something that comes down in stages. */
export interface Fall {
  /** Who is under one of these is harmed. */
  readonly parts: readonly FallPart[];
  /** The points that are left until it comes. */
  readonly left: number;
  /** Any shot that strikes it takes a point too, and not only those that take them off buildings. */
  readonly any?: true;
  /** The damage; Infinity for all that a vehicle has left, 0 for none. */
  readonly harm: number;
  /** It is that of the deck of the building with this place in the list: who is on that falls with it, for FALL_DAMAGE. */
  readonly deck?: number;
  /** The ways off that deck: what tells which others fall with it. */
  readonly leads?: Leads;
  /**
   * What a shot can strike now for a point of it, whichever slab this one is of: the cells of all its slabs that hang, and those of
   * the columns of it that stand.
   */
  readonly on: readonly number[];
  readonly columns: readonly number[];
  /** It is a stage of something that comes down in stages. */
  readonly staged?: true;
}

/** Something that comes down in stages, and how far it has come. */
export interface Drop {
  /** Its place in the list of the buildings, the same all match long: what tells two of a kind apart. */
  readonly id: number;
  readonly cells: readonly number[];
  readonly stage: number;
  readonly stages: number;
  readonly model?: string;
  /** What of it stands on the ground from its last fall on, up to `top`: what is drawn as the model, lying there. A hull may have kept it from that. */
  readonly wreck?: { readonly cells: readonly number[]; readonly top: number; readonly stands: boolean };
}

/** Where one gets off a deck, by the widest vehicle and with no other deck left than the two that a way leads over: see layLeads(). */
export interface Leads {
  /** Onto the ground: the cells beside it onto which it leads; none when it does not. */
  readonly ground: readonly number[];
  /** Onto these decks, by their places in the list. */
  readonly to: readonly number[];
}

/** The decks that hang, by the cell. */
export interface Decks {
  /** The height on which vehicles stand, 0 where there is no deck: what stands on it is a part of Roof.top alone. */
  readonly top: Uint8Array;
  /** The place of its building in the list, -1 where there is none. */
  readonly of: Int16Array;
  /** 1 where the fuel tank or the piece of scenery of the cell is on the deck, and not on the ground under that. */
  readonly holds: Uint8Array;
}

/** The slabs that hang now. It follows from the points that the buildings have lost, and is not sent. */
export interface Roof {
  /** Per cell the underside and the top of the slab over it, 0 and 0 where there is none. */
  readonly bottom: Uint8Array;
  readonly top: Uint8Array;
  /** Each with the points that its building starts with, and those that it has left until it falls. */
  readonly slabs: readonly (Slab & { readonly points: number; readonly left: number })[];
  /** What is to come down, of each building in the order of its stages. */
  readonly falls: readonly Fall[];
  /** The decks among them; left out when none hangs. */
  readonly decks?: Decks;
  /** Left out when nothing on the map comes down in stages. */
  readonly drops?: readonly Drop[];
  /** What holds all of them: from the lower coordinates of it to the upper ones. */
  readonly box: Readonly<Record<'x' | 'y' | 'z', readonly [from: number, to: number]>>;
}

/** One box of a vehicle's blocky model, in hull-local space (forward = +z, up = +y, origin on the ground). */
export interface PartBox {
  /** body/turret/barrel/wheel boxes are hit boxes as well as visuals; deco is visual only. */
  role: 'body' | 'turret' | 'barrel' | 'wheel' | 'deco';
  /** hull: fixed to the hull. turret: rotates with yaw about pivot. barrel: yaw and pitch about pivot. */
  attach: 'hull' | 'turret' | 'barrel';
  center: [number, number, number];
  size: [number, number, number];
  color: number; // 0xRRGGBB
  /** For role 'wheel': index into VehicleState.wheelsHit. */
  wheel?: number;
}

export interface VehicleDef {
  id: VehicleId;
  nameZh: string;
  nameEn: string;
  descZh: string; // one or two short lines for the select screen
  speed: number; // blocks per second
  wheels: number; // number of wheel / track hit zones
  maxHp: number;
  /** Turret and barrel pivot in hull-local space. */
  pivot: [number, number, number];
  /** Distance from pivot to the muzzle along the barrel. */
  muzzleLen: number;
  /** Collision radius for driving, in blocks. */
  radius: number;
  parts: PartBox[];
  /** Made of wood: a fire takes more off it. */
  wooden?: boolean;
  /** Offered on the vehicle select screen (false for runnerBike). */
  selectable: boolean;
}

export interface ShellDef {
  id: ShellId;
  nameZh: string;
  nameEn: string;
  quoteZh: string;
  descZh: string;
  color: number;
}

export interface VehicleState {
  side: Side;
  id: VehicleId;
  x: number; z: number; y: number; // y = the height of the ground under the centre, or of the deck that it is on
  heading: number; // hull yaw
  yaw: number; // turret yaw, absolute (not relative to the hull)
  pitch: number;
  hp: number; maxHp: number;
  energy: number; // 0..100
  speed: number; // current speed after wheel hits and crater, >= 1
  wheelsHit: boolean[];
  burnStacks: number; // 0..3
  burnTurnsLeft: number;
  brokenDown: boolean; // Tiger II: cannot move until its next turn
  pushed: boolean; // by a train or the tram: cannot drive in its next move phase, that of a turn that has just begun included
  /** Turns of the opponent for which the shields cannot reflect a beam: 0 = ready, null = no shields. */
  shieldTurns: number | null;
  /**
   * Mjölnir: 'paralysed' from the shock until its lost turn has passed (no moving, dodging or gun block);
   * then 'immune' to another shock until the end of its next turn of its own.
   */
  paralysis: 'paralysed' | 'immune' | null;
  /** The deck that it is on, by the place of its building in the list; there only while it is on one, and not on the ground. */
  deck?: number;
}

export interface ProjectileState {
  id: number;
  /** Who threw it; of a fireball of a fuel tank, which is nobody's, the side whose turn it was. */
  owner: Side;
  shell: ShellId;
  pos: Vec3;
  vel: Vec3;
  /** Instant-kill effect rolled at launch (holy light / meteor / rooster glow). */
  proc: boolean;
  /** bomb1910 only: seconds until it explodes, all that it has until it first touches something. */
  fuse: number;
  /** bomb1910 only: true once it is rolling on the ground. */
  rolling: boolean;
  /** Molotov fireball fragment (visual and burn carrier, no impact damage). */
  fragment: boolean;
  /** A fireball of the fuel tank that lay on this cell, and of nobody's shot. */
  fuel?: number;
}

/** The scenery that stands like a sword: it stops a shot, and takes a wheel or track that runs into it. */
export type HazardKind = 'merino' | 'deer';

/** What can stand on a ground cell. */
export type ObstacleKind = 'sword' | HazardKind;

/** It stands on top of its cell's column until something breaks it. */
export interface Obstacle { kind: ObstacleKind; cell: number }

/** Shells that the map itself has fired, all of them still to come down. */
export interface Salvo {
  /** The id of the barrage of the map that they are of. */
  barrage: string;
  /** Where they come down, each on the middle of a cell of its own, or several of an aimed one on the same; in the order of the cells. */
  cells: number[];
  /** The turnNumber of the turn as which begins they do. */
  lands: number;
  /** Nobody is told: no marker is to show it, and the computer does not look at it, but for the one on hell at one that is aimed. */
  hidden: boolean;
  /** They are fireworks, which only light the grass (src/sim/fireworks.ts); left out for shells. The computer on hell knows of hidden ones. */
  fires?: true;
  /** Each shell was aimed at one of the two sides, at where that was as the salvo was drawn (sudden death); left out for others. */
  aimed?: true;
}

/** What a map lets come for one round (src/sim/spells.ts): it is there from the turn as which it begins on, for each side's turn once. */
export interface Spell {
  begins: number;
  /** Nobody is told before that: nothing is to show it. */
  hidden: boolean;
}
export type SpellKind = 'storm' | 'fountain';

/** What runs over a track of the map: a train, the tram of Hong Kong, or the scooters of Taipei; train.ts has the rules of each. */
export type RunKind = 'train' | 'tram' | 'scooters';

/** A train, or whatever else runs there, on its way to one of the tracks of the map. */
export interface TrainRun {
  /** The id of the track. */
  track: string;
  /** Along the axis of the track: 1 towards the higher coordinates, -1 towards the lower ones. */
  direction: 1 | -1;
  /** The turnNumber of the turn as which begins it runs over the whole track. */
  arrives: number;
  /** Nobody is told: nothing is to show it, and the computer does not look at it, but for one that it `foresees` (train.ts). */
  hidden: boolean;
}

/** A cell of grass that is alight. Who stops on it, or begins a turn there, is set on fire. */
export interface BurningCell {
  cell: number;
  /** The turnNumber of the turn as which begins it is out. */
  until: number;
  /** The side whose shot has lit it; none when that was a fuel tank that the map broke. */
  by?: Side;
}

/** The fire hydrants of a map, each on a cell of its own, all in the order of the cells. The rules are in src/sim/hydrants.ts. */
export interface Hydrants {
  /** Those that have not burst. */
  readonly whole: readonly number[];
  /** Those that have, for as long as their water rises: until the turn with this turnNumber begins. */
  readonly jets: readonly { readonly cell: number; readonly until: number }[];
}

/** What small things of a map can be; the table of them is SCENERY in src/sim/kinds.ts. */
export type SceneryKind = 'umbrella' | 'bush' | 'fence' | 'sheep' | 'cow' | 'rabbit' | 'forklift' | 'camel' | 'parasol' | 'cafeTable' | HazardKind;

/** It is driven through and is no cover. A match has the hazards among them in MatchState.obstacles, which stop a shot. */
export interface Scenery { kind: SceneryKind; cell: number }

/**
 * A piece of a bridge that falls as a whole: a deck over water, driven on as ground. A shot takes points off it as off a
 * building, and with none left all of it is gone. What is left of it tells spanStage() in src/sim/span.ts.
 */
export interface Span {
  readonly cells: readonly number[];
  /** The height of the water under each cell. */
  readonly under: readonly number[];
  /** What it starts with. */
  readonly points: number;
  /** Nothing takes points off it. */
  readonly unbreakable?: true;
  lost: number;
}

/** One time that the drawbridge of the map opens, for OPEN_TURNS turns (src/sim/drawbridge.ts). */
export interface Opening {
  /** The turnNumber of the turn as which begins it does. */
  opens: number;
  /** Nobody is told: nothing is to show it. The computer on hell knows it all the same. */
  hidden: boolean;
}

/** The boat of an opening: where it is, or where it has sunk, until the bridge closes. */
export interface Boat {
  readonly cells: readonly number[];
  /** Points taken off it: with all of them it has sunk. */
  lost: number;
}

/** What the drawbridge of a match does, and what became of its boats. */
export interface Passage {
  /** Those that are drawn and not over, in their order: at most the one that lasts and the one after it. */
  openings: Opening[];
  /** Null while the bridge is closed. */
  boat: Boat | null;
  /** The boats sunk so far; with BOATS_MAX of them it opens no more. */
  sunk: number;
}

/** One half of the middle part of a drawbridge: it turns up about its hinge. */
export interface BridgeHalf {
  /** The place of its deck in MatchState.spans. */
  readonly span: number;
  /** The row of its cells at the hinge, which is a wall while it is raised, up to the height `top`. */
  readonly hinge: readonly number[];
  readonly top: number;
  /** Its deck while it is down: one value for each cell of the span. */
  readonly height: readonly number[];
  readonly kind: readonly Block[];
}

/** The drawbridge of a map. Its middle part is two spans that open together; the boats go through between them. */
export interface Drawbridge {
  /** The axis of the road over it. */
  readonly along: 'x' | 'z';
  /** The half at the lower coordinates first. */
  readonly halves: readonly [BridgeHalf, BridgeHalf];
  readonly boat: {
    /** What it takes to sink one. */
    readonly points: number;
    /** All cells it may pass over, and the height of the water of each. */
    readonly lane: readonly number[];
    readonly under: readonly number[];
    /** The way it goes across the road: 1 towards the higher coordinates. */
    readonly direction: 1 | -1;
    /** The height of its top. */
    readonly top: number;
    /** Its cells in each turn of an opening. */
    readonly places: readonly (readonly number[])[];
  };
}

/** The ferry of a map: a piece of level ground that goes to and fro between two piers, one place on with each turn of a crossing. It never changes. */
export interface Ferry {
  /** The axis that it goes along. */
  readonly along: 'x' | 'z';
  /** Its deck, which is as high as the piers. */
  readonly height: number;
  readonly kind: Block;
  /** All cells that it ever covers, in their order, and the height of the water of each. */
  readonly lane: readonly number[];
  readonly under: readonly number[];
  /** Its cells at each place, in their order: at the first pier, on the water, at the second one. Which one it has tells placeAt() in src/sim/ferryplan.ts. */
  readonly places: readonly (readonly number[])[];
}

/** Who is on the ferry: the side that has any of its hull over the deck, and the turnNumber of the turn in which it came there. */
export interface Aboard {
  readonly side: Side;
  readonly since: number;
}

/**
 * The barges of a map in this match, stacked with containers: columns of the terrain that are there for a round, now and then. Which rounds
 * tells visitAt() in src/sim/bargeplan.ts, by the seed. It never changes.
 */
export interface Barges {
  /** Nobody is told before they come. */
  readonly hidden: boolean;
  readonly seed: number;
  /** From one visit to the next. */
  readonly rounds: readonly [least: number, most: number];
  /** The cells of each barge, and of each stack on one. */
  readonly hulls: readonly (readonly number[])[];
  readonly stacks: readonly (readonly number[])[];
  /** The cells of all barges, in their order, and the height of the water of each. */
  readonly cells: readonly number[];
  readonly under: readonly number[];
  /** The height of a barge where nothing is stacked, and of the top of a stack. */
  readonly deck: number;
  readonly top: number;
  /** What a stack has as they come. */
  readonly points: number;
}

/** One that hovers over the middle of this cell. */
export interface Helicopter {
  cell: number;
  /** The cell that its bomb is on the way to, one of the salvo that lands next; null as long as it has dropped none. */
  bomb: number | null;
}

/** What is left of one that was shot down. */
export interface HelicopterWreck {
  /** Over which cell it hovered. */
  from: number;
  /** On which cell the middle of the wreck lies; null when there was no room for one. */
  at: number | null;
  /** The turnNumber of the turn in which it fell. */
  turn: number;
  /** Points taken off it: with all of them it is rubble. And how many that were as this turn began. */
  lost: number;
  before: number;
}

/** The helicopters of a match. It is never changed in place: each change makes a new one. */
export interface Helicopters {
  /** Those in the air, in the order in which they came. */
  up: readonly Helicopter[];
  /** All that were shot down so far, in their order. */
  wrecks: readonly HelicopterWreck[];
  /** The turnNumber of the turn as which begins the next one comes; null while there are as many as there may be. */
  next: number | null;
}

/** One thing that the map has built or scattered, as it was laid out: how it is by now is for the terrain to tell. */
export interface MapObject {
  /** Its place in the list of the buildings, the same all match long. */
  readonly id: number;
  /** The shape of a piece of scattered cover; all else that is built, a car or a container too, is a 'building'. */
  readonly kind: 'barrier' | 'crates' | 'container' | 'building';
  readonly cells: readonly number[];
  /** Of each of these cells the top of its column, the kind of that, and the ground under it. */
  readonly height: readonly number[];
  readonly block: readonly Block[];
  readonly ground: readonly number[];
  /** The cells right beside it, and how high those were. */
  readonly beside: readonly (readonly [cell: number, height: number])[];
  /** It is not there from the start: a stage of something that comes down lets it stand, all of it or nothing. */
  readonly rises?: true;
  /** Of what rises: the one whose stages these are, by its place in that list, from how many of them on it stands, and no longer after how many. */
  readonly stages?: { readonly of: number; readonly from: number; readonly to: number };
}

export interface MatchState {
  map: MapId;
  terrain: Terrain;
  player: VehicleState;
  computer: VehicleState;
  turn: Side;
  phase: Phase;
  turnNumber: number;
  projectiles: ProjectileState[];
  /** At most one for each cell, in the order of the cells. */
  obstacles: Obstacle[];
  /** At most one for each barrage of the map, in their order. */
  salvos: Salvo[];
  /** At most one, whatever tracks the map has. */
  trains: TrainRun[];
  /** The cells on which a fuel tank lies, in their order. It is flat: nothing is stopped or covered by it. */
  fuel: number[];
  /** The ground that is alight, at most once for each cell and in the order of the cells. */
  burning: BurningCell[];
  /** The small things of the map that are left but for the hazards, at most one for each cell and in the order of the cells. */
  scenery: Scenery[];
  /**
   * The buildings that the map has given a name, each with its cells as generated; left out when there are none. It never
   * changes: how such a building is by now tells landmarkStage() in src/sim/landmark.ts.
   */
  landmarks?: Readonly<Record<string, readonly number[]>>;
  /** All that the map has built or scattered, for the picture alone; left out when there is nothing. It never changes. */
  objects?: readonly MapObject[];
  /** The spans of the bridges, in the order of the map; left out when there are none. */
  spans?: readonly Span[];
  /**
   * The cells of deep water, those under a span too, in their order; left out when there are none. It never changes. The
   * vehicle whose middle comes to be over one, with no deck left there, drowns; any other water only blocks the way.
   */
  deep?: readonly number[];
  /** The drawbridge, when the map has one that opens in this match; else both are left out. It never changes. */
  drawbridge?: Drawbridge;
  passage?: Passage;
  /** The ferry, when the map has one, and who is aboard, null for nobody; else both are left out. */
  ferry?: Ferry;
  aboard?: Aboard | null;
  /** The barges, when the map has some that come in this match, and what each of their stacks has lost in this visit, 0 while they are away; else both are left out. */
  barges?: Barges;
  stacks?: readonly number[];
  /** The sandstorm that is to come or is there, null for none by now; left out of a match in which none comes. */
  storm?: Spell | null;
  /** The same of the fountain show; the wall itself is in the terrain while it stands. */
  fountain?: Spell | null;
  /** Left out when the map has none. */
  hydrants?: Hydrants;
  /** Of a match in which helicopters drop the bombs of the map; else left out. */
  helicopters?: Helicopters;
  /** The standing cells of the buildings that are damaged: they are drawn with cracks. */
  cracked: number[];
  playerShell: ShellId;
  shellChangesLeft: number; // player only, starts at 5
  computerShell: ShellId; // what the computer will fire / fired this turn
  winner: Side | null;
  /** Turns in a row (both sides counted) in which no vehicle lost HP. */
  quietTurns: number;
  /** The animals that each side's vehicle, shots and fires have broken so far: a win with none of the own is an award. */
  harmed: Record<Side, number>;
  /** Own turns, the current one included, on which a side cannot fire the beam; 0 = ready. */
  beamCooldown: Record<Side, number>;
  difficulty: Difficulty;
  /** Two humans play: 'computer' is the second one, and no difficulty applies. */
  pvp?: boolean;
  /** The swaps the second human has left; only in a match between two humans. */
  computerChangesLeft?: number;
}

/**
 * 'salvo': the blast of a shell that the map has fired; any other blast is of a side's shot. A RunKind: run over by that.
 * 'drowned': all that it had left, with no motorbike after it, as its bridge fell into deep water. 'bridge': it slid off a
 * drawbridge that opened, which never takes the last hit point. 'crushed': a roof fell on it and took all that it had left, once.
 * 'fell': something that hangs over it let a part of its load down on it, for less than that, or the deck that it was on fell with it, or a
 * helicopter was shot down over it.
 */
export type DamageCause = 'direct' | 'blast' | 'salvo' | RunKind | 'burn' | 'reflect' | 'kill' | 'drowned' | 'bridge' | 'crushed' | 'fell';

/** What broke an obstacle. */
export type BreakCause = 'shot' | 'blast' | 'beam' | 'vehicle' | 'crater' | 'train';

/** What broke a piece of scenery. 'fire': its ground was set alight; 'rubble': a building came down on it. */
export type SceneryCause = BreakCause | 'fire' | 'rubble';

export type SimEvent =
  | { type: 'phase'; turn: Side; phase: Phase }
  | { type: 'fired'; side: Side; shell: ShellId; proc: boolean }
  /** `slab`: as for an impact. */
  | { type: 'beam'; side: Side; from: Vec3; to: Vec3; result: 'vehicle' | 'terrain' | 'none' | 'reflected'; slab?: Block }
  /**
   * `barrage`: it is a shell of this barrage of the map, and no side's shot. `slab`: what the slab is of that it went off against or on.
   * `struck`: whose vehicle it has hit, when it is on one: another may be right over that, or under it. `vehicle`: what that was as it was
   * hit, which it may not be any more once all of the blast is told. `by`: whose doing it is, 'field' when that is the map's: a shell of it, or
   * what a fuel tank throws that it broke.
   */
  | { type: 'impact'; pos: Vec3; shell: ShellId; on: 'ground' | 'vehicle'; radius: number; barrage?: string; slab?: Block; struck?: Side; vehicle?: VehicleId; by: Side | 'field' }
  /** The map has fired at these cells; it lands with the turn that begins so many turns from now. Not told of a hidden salvo. */
  | { type: 'salvoAnnounced'; barrage: string; cells: number[]; turns: number; fires?: true }
  /** It lands now, a hidden one too: the impact of each shell, and what comes of it, follows. `fires`: of fireworks, the grass that they light. */
  | { type: 'salvoLanded'; barrage: string; cells: number[]; fires?: true }
  /**
   * A train comes over this track with the turn that begins so many turns from now. Not told of a hidden one. `kind`: what it is
   * when it is no train.
   */
  | { type: 'trainAnnounced'; track: string; direction: TrainRun['direction']; turns: number; kind?: Exclude<RunKind, 'train'> }
  /** It runs over the track now, a hidden one too: what comes of it follows. */
  | { type: 'trainPassed'; track: string; direction: TrainRun['direction']; kind?: Exclude<RunKind, 'train'> }
  /** After the damage: the train or the tram has pushed the vehicle along the track; the tram also one that had no way to go, `to` where it was. */
  | { type: 'pushed'; side: Side; from: Vec3; to: Vec3 }
  /**
   * `by`: whose doing it is, as for an impact: of all that a shot sets off the side that fired it, also of a beam that is thrown back at that one;
   * of a fire the side that has lit it first, in whosever turn it burns.
   */
  | { type: 'damage'; side: Side; amount: number; cause: DamageCause; part: PartBox['role'] | null;
      crit: boolean; halved: boolean; hpAfter: number; by: Side | 'field' }
  | { type: 'dodged'; side: Side }
  | { type: 'blocked'; side: Side } // machine gun shot the shell down
  | { type: 'shield'; side: Side } // shield soldier animation (ballista, mangonel, trebuchet)
  | { type: 'shieldDown'; side: Side; turns: number } // after a reflection; turns of the opponent
  | { type: 'shieldReady'; side: Side } // the shields can reflect again
  | { type: 'passed'; side: Side } // turn ended without a shot
  | { type: 'wheelHit'; side: Side; wheel: number }
  /**
   * stacks 0 = fire went out. `by` is always there when burning ground lit it: the side that had lit the ground, null for the
   * map. A fireball that lands on the vehicle has none when it is of the shot of the side on turn, and null when it is of a fuel
   * tank that the map broke.
   */
  | { type: 'burn'; side: Side; stacks: number; by?: Side | null }
  | { type: 'breakdown'; side: Side }
  | { type: 'shock'; pos: Vec3; radius: number } // Mjölnir came down or struck
  | { type: 'split'; pos: Vec3 } // a flying sword split at the top of its arc: into five, a Mangonel's into three
  | { type: 'swordLanded'; cell: number } // it stays standing there
  | { type: 'swordBroken'; cell: number; cause: BreakCause }
  | { type: 'fuelTaken'; side: Side; cell: number; energy: number } // touched by a vehicle: used up, for as much energy as there was room for
  /** A fuel tank is gone; its fireballs are in the air as those of a Molotov, unless the match is over, and land with the same impacts. */
  | { type: 'fuelBroken'; cell: number }
  /** This grass is alight from now on, or again, and until the turn with the turnNumber `until` begins, if nothing puts it out before. */
  | { type: 'groundLit'; cells: number[]; until: number }
  /** It no longer is: its time is over, or it is no longer grass. */
  | { type: 'groundOut'; cells: number[] }
  /**
   * With the `side` whose vehicle, shot or fire it was; without one for a salvo, a train, a vehicle that one pushes, and the
   * fuel tanks that those break. After a hazard that a wheel or track ran into, or came down on with the ground (the cause is
   * then the crater, and the side that of the shot), comes its wheelHit.
   */
  | { type: 'sceneryBroken'; cell: number; kind: SceneryKind; cause: SceneryCause }
  | { type: 'sceneryBroken'; side: Side; cell: number; kind: SceneryKind; cause: SceneryCause }
  | { type: 'paralysed'; side: Side } // by a shock
  | { type: 'turnSkipped'; side: Side } // the turn a paralysed vehicle loses
  | { type: 'transform'; side: Side; to: VehicleId } // runner -> runnerBike
  | { type: 'procEffect'; shell: ShellId; pos: Vec3 } // instant kill landed
  /** What these cells are from now on, one value of each layer for each: by the end of a step later events may have changed them again. */
  | { type: 'terrainChanged'; cells: number[]; height: number[]; kind: Block[]; crater: number[] }
  /** The rest of a damaged building came down; its cells, also in the terrainChanged just before. */
  | { type: 'collapse'; cells: number[] }
  /** A building has cracks from now on, but is whole; its standing cells. */
  | { type: 'buildingHit'; cells: number[] }
  /** A building lost these cells, also in the terrainChanged just before; what is `left` stands, with cracks. */
  | { type: 'buildingBitten'; cells: number[]; left: number[] }
  /** A span of a bridge has lost points and has so many left, at least one; it stands, with all of its cells. */
  | { type: 'spanHit'; cells: number[]; left: number }
  /** A span has come down: its cells, also in the terrainChanged just before, are water from now on. */
  | { type: 'spanFell'; cells: number[] }
  /** A slab over the ground has lost points and has so many left, at least one; it hangs, with all of its cells. */
  | { type: 'slabHit'; cells: number[]; left: number }
  /**
   * One has come down from this height, and nothing hangs there any more: the ground of its cells, also in the terrainChanged just
   * before, is rubble from now on, as high as it was, but for the craters. After it comes the damage of who was under it.
   * `stage`: that of what it is a part of, whose dropStage follows; what then stands there is in the terrainChanged.
   * `deckOf`: it was the deck of the building with this place in the list. `rides`: it stood on one, and harms and buries nothing.
   */
  | { type: 'slabFell'; cells: number[]; bottom: number; top: number; kind: Block; stage?: number; deckOf?: number; rides?: true }
  /** After the slabFell of its deck, and before the damage of it: the vehicle has fallen to the ground. */
  | { type: 'droppedOff'; side: Side; from: Vec3; to: Vec3 }
  /** Something that hangs has come down by one more stage, the first one being 1: what fell on these cells, and its `parts` and its `harm` as in Fall. `drop`: the id of its Drop. */
  | { type: 'dropStage'; drop: number; cells: number[]; parts: FallPart[]; stage: number; stages: number; harm: number; kind: Block; model?: string }
  /** Fuel tanks have come down with it, and lie on these cells from now on. */
  | { type: 'fuelDropped'; cells: number[] }
  /** After a spanFell: the vehicle that was on it has come out of the shallow water onto the bank. */
  | { type: 'ashore'; side: Side; from: Vec3; to: Vec3 }
  /** The drawbridge opens with the turn that begins so many turns from now. Not told of a hidden opening. */
  | { type: 'bridgeAnnounced'; turns: number }
  /** It is open now, a hidden one too: its cells are in the terrainChanged just before, and the boat is on these. */
  | { type: 'bridgeOpened'; boat: number[] }
  /** It was to open now, a hidden one too, but somebody on it had nowhere to slide to: it stays closed, and no boat comes. */
  | { type: 'bridgeSkipped' }
  /** It is closed again and the boat is gone. */
  | { type: 'bridgeClosed' }
  | { type: 'boatMoved'; from: number[]; to: number[] }
  /** The boat has lost points and has so many left, at least one. */
  | { type: 'boatHit'; cells: number[]; left: number }
  /** It sinks: its cells, also in the terrainChanged just before, are water from now on. So many are sunk in this match by now. */
  | { type: 'boatSunk'; cells: number[]; sunk: number }
  /** After a bridgeOpened, and after the damage of it: the vehicle has slid off the middle part onto the road beside it. */
  | { type: 'slid'; side: Side; from: Vec3; to: Vec3 }
  /**
   * The ferry has come from these cells to those, which are in the terrainChanged just before, with who is aboard. `leaves`: it has cast
   * off from a pier; `arrives`: it is at one now. `aboard`: who has come with it, to the middle of the cells `to`, for the picture: by the time
   * that this is shown the ferry may have sailed again.
   */
  | { type: 'ferryMoved'; from: number[]; to: number[]; leaves?: true; arrives?: true; aboard?: Side }
  /** The vehicle has come aboard, or has stopped on the deck, and stands in the middle of that now. */
  | { type: 'boarded'; side: Side; from: Vec3; to: Vec3 }
  /** The barges come with the turn that begins so many turns from now. Not told of hidden ones. */
  | { type: 'bargesAnnounced'; turns: number }
  /** They are there now, with all of their stacks, or gone, hidden ones too: their cells are in the terrainChanged just before. */
  | { type: 'bargesCame' }
  | { type: 'bargesLeft' }
  /** The stack with this place in Barges.stacks has lost points and has so many left, at least one. */
  | { type: 'stackHit'; stack: number; left: number }
  /** It has none left and is gone: these cells, also in a terrainChanged just before, are the deck of the barge from now on. */
  | { type: 'stackGone'; stack: number; cells: number[] }
  /** A fuel tank has gone with the ground under it: nothing burns. */
  | { type: 'fuelLost'; cell: number }
  /** What the map lets come for a round is told of, so many turns ahead; is there, a hidden one too; or is over. */
  | { type: 'spell'; kind: SpellKind; stage: 'announced'; turns: number }
  | { type: 'spell'; kind: SpellKind; stage: 'begun' | 'over' }
  /** `lots`: what came as a turn began has destroyed both, and the winner was drawn. */
  | { type: 'over'; winner: Side; lots?: true }
  /** A fire hydrant has burst: a jet of water rises there until the turn with the turnNumber `until` begins. */
  | { type: 'hydrantBurst'; cell: number; until: number }
  /** The water on these cells has run out. */
  | { type: 'jetEnded'; cells: number[] }
  /** A shot has flown or rolled into a jet, or into the water of the `fountain`, and is gone without an explosion. `fragment`: it was a fireball. */
  | { type: 'shotLost'; pos: Vec3; shell: ShellId; fragment: boolean; fountain?: true }
  /** A helicopter hovers over this cell from now on; it was over another one before; it was shot down: its wreck stands on `cells`, about `at`. */
  | { type: 'helicopterArrived'; cell: number }
  | { type: 'helicopterMoved'; from: number; to: number }
  | { type: 'helicopterDown'; from: number; at: number | null; cells: number[] };

export interface MatchConfig {
  playerVehicle: VehicleId;
  playerShell: ShellId;
  seed: number;
  map?: MapId; // random when omitted
  computerVehicle?: VehicleId; // random when omitted (20% tiger2, 10% each other)
  difficulty?: Difficulty; // easy when omitted
  /** Set for a match between two humans: the first shell of the second one, on the 'computer' side. */
  pvp?: { computerShell: ShellId };
  /**
   * The side that has the first of the two starts of a map that declares its own: the player when omitted, the host of
   * a match between two humans. On any other map 'player' starts on the left, whoever that is.
   */
  firstSeat?: Side;
}

/** World-space drive input for the human player; length is clamped to 1. */
export interface DriveInput { x: number; z: number }

/** What the player is shown of the way of a shot: it takes no account of the hazards among the animals, which would stop it. */
export interface AimPreview {
  points: Vec3[]; // sampled path from the muzzle
  /** Landing point; null unless the vehicle shows the full path (trebuchet) or the shell is the beam. */
  landing: Vec3 | null;
  /** Beam only: true when it would now be thrown back by the target's shields. */
  reflected?: boolean;
}

export interface Sim {
  readonly state: MatchState;
  /** Advance real time. drive applies to the player when the player may drive. Returns events in order. */
  step(dt: number, drive: DriveInput): SimEvent[];
  /** Player: finish driving and go to aim. False if not allowed now. */
  endMove(): boolean;
  /** Player: set turret angles (clamped). Ignored outside the player's aim phase. */
  setAim(yaw: number, pitch: number): void;
  /** Player: change shell during own move or aim phase. Costs one change. False if refused. */
  changeShell(id: ShellId): boolean;
  /** Player: fire. False if not in the player's aim phase, or if the equipped shell is cooling down. */
  fire(): boolean;
  /** Player: end the turn without a shot. Only in the aim phase with a cooling shell equipped; else false. */
  passTurn(): boolean;
  /** Path of the player's current aim: first half of the flight, or full for the trebuchet. */
  preview(): AimPreview;
}

/** Implemented in src/sim/index.ts */
export type CreateSim = (config: MatchConfig) => Sim;

// ---------- render ----------

export type ViewMode = 'top' | 'barrel';

export interface Renderer {
  /** Build terrain and both vehicles for a new match. */
  loadMatch(state: MatchState): void;
  /** Call every frame after sim.step: moves vehicles, turrets, projectiles, camera; advances effects. */
  frame(state: MatchState, dt: number): void;
  /** Play effects for sim events (explosions, damage numbers, beam, shield soldier, terrain rebuild...). */
  handle(events: SimEvent[], state: MatchState): void;
  /** top: straight down over the player. barrel: at the player's gun, looking along it. */
  setView(mode: ViewMode): void;
  setAimLine(preview: AimPreview | null): void;
  /** Current camera yaw, so the game can turn screen-space stick input into world space. */
  cameraYaw(): number;
  /** True from the loss of the graphics context until it is restored: nothing is drawn meanwhile. */
  contextLost(): boolean;
  resize(): void;
  dispose(): void;
}

/** Implemented in src/render/index.ts */
export type CreateRenderer = (canvas: HTMLCanvasElement) => Renderer;

// ---------- ui ----------

export interface HudView {
  turn: Side;
  phase: Phase;
  player: VehicleState;
  computer: VehicleState;
  playerShell: ShellId;
  shellChangesLeft: number;
  computerShell: ShellId;
  yawDeg: number;
  pitchDeg: number;
  /** True when the stick should be shown (player may drive now). */
  canDrive: boolean;
  canAim: boolean;
  /** The round that MatchState.turnNumber is of, the first one 1. */
  round: number;
  /** MatchState.quietTurns, for the countdown to the HP verdict. */
  quietTurns: number;
  /** The player's entry of MatchState.beamCooldown. */
  beamCooldown: number;
  /** The player may only pass, not fire: the equipped shell is cooling down. */
  canPass: boolean;
  difficulty: Difficulty;
  /** The opponent is a human, so it has no difficulty. */
  pvp?: boolean;
  /** The other device has yet to confirm the end of the match, so it can still be left without a result. */
  unconfirmed?: boolean;
  /** A sandstorm is there: nothing is to tell where the opponent is, nor where a shot would come down. */
  stormy?: boolean;
}

export interface UiHandlers {
  onStart(vehicle: VehicleId, shell: ShellId): void;
  onEndMove(): void;
  /** Drag on the play area or the fine-adjust buttons, in radians. */
  onAimDelta(dYaw: number, dPitch: number): void;
  onFire(): void;
  /** "Pass turn", offered instead of fire while the equipped shell is cooling down. */
  onPass(): void;
  onChangeShell(id: ShellId): void;
  onRestart(): void;
  /** The sound button was toggled. */
  onMute(muted: boolean): void;
  /** "New match" pressed during play: back to the title, no result recorded. */
  onQuit(): void;
}

export interface Ui {
  showTitle(): void; // title -> vehicle select -> shell select -> handlers.onStart
  showHud(): void;
  updateHud(view: HudView): void;
  /** Short message in the middle of the screen (e.g. dodged, blocked, critical hit). */
  toast(textZh: string): void;
  showResult(winner: Side): void;
  /** Stick or keyboard, screen space: x right, y up, length <= 1. Zero when idle. */
  stick(): { x: number; y: number };
  /** True while the game must not advance (rotate-phone prompt showing). Held inputs are released. */
  paused(): boolean;
  /** Full-screen message for a fatal start-up problem (for example no WebGL). */
  showError(textZh: string): void;
  /** Set the sound button's state at start-up. */
  setMuted(muted: boolean): void;
}

/** Implemented in src/ui/index.ts */
export type CreateUi = (root: HTMLElement, handlers: UiHandlers) => Ui;
