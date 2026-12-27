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
export const PITCH_MAX = (80 * Math.PI) / 180;
/** Sudden death: the match ends after this many turns in a row with no HP lost by either side. */
export const SUDDEN_DEATH_TURNS = 30;

export type Side = 'player' | 'computer';
export type VehicleId =
  | 'ballista' | 'mangonel' | 'trebuchet' | 'howitzer' | 'mortar'
  | 'tiger2' | 'abrams' | 'runner' | 'runnerBike' | 'quarryback';
export type ShellId = 'lance' | 'boulder' | 'rooster' | 'shell' | 'beam' | 'bomb1910' | 'molotov' | 'mjolnir' | 'sword';
export type MapId =
  | 'city' | 'downtown' | 'battlefield' | 'railway' | 'highway'
  | 'forest' | 'warehouse' | 'river' | 'beach'
  | 'farm' | 'airport' | 'taipei' | 'tokyo' | 'london' | 'paris' | 'dubai' | 'shanghai' | 'hongkong';
/** move: turn owner drives. aim: turn owner aims. flight: shot in the air, the DEFENDER may drive. */
export type Phase = 'move' | 'aim' | 'flight' | 'over';
/** How well the computer plays. It changes the computer's decisions only, never the rules. */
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
  x: number; z: number; y: number; // y = ground height under the centre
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
  /** Turns of the opponent for which the shields cannot reflect a beam: 0 = ready, null = no shields. */
  shieldTurns: number | null;
  /**
   * Mjölnir: 'paralysed' from the shock until its lost turn has passed (no moving, dodging or gun block);
   * then 'immune' to another shock until the end of its next turn of its own.
   */
  paralysis: 'paralysed' | 'immune' | null;
}

export interface ProjectileState {
  id: number;
  owner: Side;
  shell: ShellId;
  pos: Vec3;
  vel: Vec3;
  /** Instant-kill effect rolled at launch (holy light / meteor / rooster glow). */
  proc: boolean;
  /** bomb1910 only: seconds until it explodes. */
  fuse: number;
  /** bomb1910 only: true once it is rolling on the ground. */
  rolling: boolean;
  /** Molotov fireball fragment (visual and burn carrier, no impact damage). */
  fragment: boolean;
}

/** What can stand on a ground cell. */
export type ObstacleKind = 'sword';

/** It stands on top of its cell's column until something breaks it. */
export interface Obstacle { kind: ObstacleKind; cell: number }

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
  /** The standing cells of the buildings that are damaged: they are drawn with cracks. */
  cracked: number[];
  playerShell: ShellId;
  shellChangesLeft: number; // player only, starts at 5
  computerShell: ShellId; // what the computer will fire / fired this turn
  winner: Side | null;
  /** Turns in a row (both sides counted) in which no vehicle lost HP. */
  quietTurns: number;
  /** Own turns, the current one included, on which a side cannot fire the beam; 0 = ready. */
  beamCooldown: Record<Side, number>;
  difficulty: Difficulty;
  /** Two humans play: 'computer' is the second one, and no difficulty applies. */
  pvp?: boolean;
  /** The swaps the second human has left; only in a match between two humans. */
  computerChangesLeft?: number;
}

export type DamageCause = 'direct' | 'blast' | 'burn' | 'reflect' | 'kill';

/** What broke an obstacle. */
export type BreakCause = 'shot' | 'blast' | 'beam' | 'vehicle' | 'crater';

export type SimEvent =
  | { type: 'phase'; turn: Side; phase: Phase }
  | { type: 'fired'; side: Side; shell: ShellId; proc: boolean }
  | { type: 'beam'; side: Side; from: Vec3; to: Vec3; result: 'vehicle' | 'terrain' | 'none' | 'reflected' }
  | { type: 'impact'; pos: Vec3; shell: ShellId; on: 'ground' | 'vehicle'; radius: number }
  | { type: 'damage'; side: Side; amount: number; cause: DamageCause; part: PartBox['role'] | null;
      crit: boolean; halved: boolean; hpAfter: number }
  | { type: 'dodged'; side: Side }
  | { type: 'blocked'; side: Side } // machine gun shot the shell down
  | { type: 'shield'; side: Side } // shield soldier animation (ballista, mangonel, trebuchet)
  | { type: 'shieldDown'; side: Side; turns: number } // after a reflection; turns of the opponent
  | { type: 'shieldReady'; side: Side } // the shields can reflect again
  | { type: 'passed'; side: Side } // turn ended without a shot
  | { type: 'wheelHit'; side: Side; wheel: number }
  | { type: 'burn'; side: Side; stacks: number } // stacks 0 = fire went out
  | { type: 'breakdown'; side: Side }
  | { type: 'shock'; pos: Vec3; radius: number } // Mjölnir came down or struck
  | { type: 'split'; pos: Vec3 } // a flying sword split at the top of its arc: into five, a Mangonel's into three
  | { type: 'swordLanded'; cell: number } // it stays standing there
  | { type: 'swordBroken'; cell: number; cause: BreakCause }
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
  | { type: 'over'; winner: Side };

export interface MatchConfig {
  playerVehicle: VehicleId;
  playerShell: ShellId;
  seed: number;
  map?: MapId; // random when omitted
  computerVehicle?: VehicleId; // random when omitted (20% tiger2, 10% each other)
  difficulty?: Difficulty; // easy when omitted
  /** Set for a match between two humans: the first shell of the second one, on the 'computer' side. */
  pvp?: { computerShell: ShellId };
}

/** World-space drive input for the human player; length is clamped to 1. */
export interface DriveInput { x: number; z: number }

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
  /** MatchState.quietTurns, for the sudden-death countdown. */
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
