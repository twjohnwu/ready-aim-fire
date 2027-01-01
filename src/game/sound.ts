// A tiny WebAudio synth: firing, explosion, hit, beam and the sequences' own, with no asset files.
import type { SceneryCause, ShellId, Side, SimEvent, SpellKind, Vec3, VehicleId } from '../contract';
import { endsPress, isReleasedOn, restingBounds } from '../ui/dom';
import { gainOf, load, loadVolume, setAudible, store, type Music } from './music';

const MUTE_KEY = 'raf-muted';
const VOLUME_KEY = 'raf-sound-volume';
const VOLUME = 0.5; // phone speakers lose the low notes; the compressor stops clipping
/** Events that browsers count as a user gesture; iOS versions differ in which. */
const GESTURES = ['pointerup', 'touchend', 'click', 'keydown'] as const;
/** How loud what is left of a scene's sound stays beside a runner that then comes apart. */
const DUCKED = 0.2;

/**
 * The moments of a slow-motion scene that come with events: `Rise` as it begins, `Strike` at the cue
 * that shows its result ('killed', 'returned'), where it stands in place of the ordinary blast and hit.
 */
export type SceneSound =
  | `${'lance' | 'boulder' | 'rooster'}${'Rise' | 'Strike'}`
  | 'reflectRise' | 'reflectStrike' | 'interceptRise';

/** A vehicle on the move, at `speed` blocks a second. */
export interface Motion { id: VehicleId; speed: number }

/**
 * What keeps running while a vehicle drives: an engine or the creak of wood (`hz`), a second voice
 * above it, the noise of the ground, and a wobble that makes clanks, creaks or footsteps of them.
 */
interface Gait {
  wave: OscillatorType; hz: number; level: number;
  over?: [OscillatorType, number, number]; // wave, hz, level
  ground: [BiquadFilterType, number, number]; // filter, cutoff, level
  beat: [number, number]; // times a second, depth from 0 to 1
}
const SIEGE: Gait = {
  wave: 'sawtooth', hz: 95, level: 0.05, over: ['triangle', 217, 0.03], ground: ['lowpass', 220, 0.14], beat: [2.6, 0.8],
};
export const GAITS: Record<VehicleId, Gait> = {
  ballista: SIEGE,
  mangonel: { ...SIEGE, hz: 85, beat: [2.3, 0.8] },
  trebuchet: { ...SIEGE, hz: 70, beat: [1.8, 0.8] },
  howitzer: {
    wave: 'triangle', hz: 130, level: 0.04, over: ['square', 1700, 0.015], ground: ['bandpass', 1400, 0.14], beat: [11, 0.7],
  },
  mortar: { wave: 'sine', hz: 90, level: 0.06, ground: ['bandpass', 700, 0.16], beat: [6.5, 1] },
  tiger2: {
    wave: 'sawtooth', hz: 46, level: 0.11, over: ['square', 1150, 0.012], ground: ['bandpass', 900, 0.09], beat: [9, 0.7],
  },
  abrams: { wave: 'sawtooth', hz: 72, level: 0.08, over: ['sine', 930, 0.035], ground: ['bandpass', 1200, 0.07], beat: [13, 0.3] },
  quarryback: {
    wave: 'sawtooth', hz: 36, level: 0.12, over: ['square', 780, 0.012], ground: ['lowpass', 500, 0.11], beat: [6, 0.7],
  },
  runner: { wave: 'sawtooth', hz: 62, level: 0.11, over: ['square', 124, 0.04], ground: ['lowpass', 400, 0.08], beat: [16, 0.5] },
  runnerBike: { wave: 'square', hz: 145, level: 0.07, over: ['sawtooth', 291, 0.04], ground: ['bandpass', 2000, 0.04], beat: [31, 0.6] },
};
/** How loud the other side's driving is beside the local player's. */
const THEIRS = 0.6;
const FADE = 0.08; // s, so that stopping does not click
const TUNE_FADE = 0.2; // s for the truck's tune to go as the result sounds
const FIRE_LEVEL = 0.12;
const ROTOR_LEVEL = 0.07;
const NOISE_SECONDS = 1; // s of noise there is; what asks for longer loops it
/** Seconds an airliner takes to pass, which is as long as it is seen (`FLIGHT` in render/themes/hongkong.ts). */
export const JET_SECONDS = 10;

/** Scenery that breaks is heard by what broke it: run over, burnt, or else blown apart. */
type Breaking = 'runOver' | 'blast' | 'fire';
const breakingOf = (cause: SceneryCause): Breaking => (
  cause === 'vehicle' || cause === 'train' ? 'runOver' : cause === 'fire' ? 'fire' : 'blast'
);
/** Seconds in which all that breaks the same way is one sound. */
const BREAKING_GAP = 0.2;
/** Seconds a toll of the bell rings, and the pitches of the first seat's turn and the other's. */
const TOLL = 0.9;
/** As how many columns of a building a stage of what hangs sounds that comes down. */
const DROP_WEIGHT = 12;
const TOLL_HIGH = 660;
const TOLL_LOW = 440;
/** The same for the great bell of a clock tower. */
const STRIKE_HIGH = 220;
const STRIKE_LOW = 165;

/**
 * The tunes of Taipei's garbage truck, both out of copyright: the opening phrase of each as notes with their
 * lengths, in units of `unit` seconds; '-' is a rest. Für Elise, and the first four bars of the theme of A Maiden's Prayer
 * in E-flat major (triplets, so twelve units to the quarter note).
 */
export const TUNES: Record<'elise' | 'prayer', { unit: number; notes: [string, number][] }> = {
  elise: {
    unit: 0.17,
    notes: [
      ['E5', 1], ['D#5', 1], ['E5', 1], ['D#5', 1], ['E5', 1], ['B4', 1], ['D5', 1], ['C5', 1],
      ['A4', 2], ['-', 1], ['C4', 1], ['E4', 1], ['A4', 1], ['B4', 2], ['-', 1], ['E4', 1], ['G#4', 1], ['B4', 1],
      ['C5', 2], ['-', 1], ['E4', 1], ['E5', 1], ['D#5', 1], ['E5', 1], ['D#5', 1], ['E5', 1], ['B4', 1], ['D5', 1], ['C5', 1],
      ['A4', 2], ['-', 1], ['C4', 1], ['E4', 1], ['A4', 1], ['B4', 2], ['-', 1], ['E4', 1], ['C5', 1], ['B4', 1], ['A4', 4],
    ],
  },
  prayer: {
    unit: 0.05,
    notes: [
      ['A#4', 4], ['D#5', 4], ['G5', 4], ['A#5', 4], ['D#6', 4], ['G6', 18], ['F6', 6],
      ['F6', 9], ['D#6', 3], ['D#6', 4], ['D6', 4], ['C6', 4], ['C6', 12], ['-', 16],
      ['D4', 4], ['F4', 4], ['A#4', 4], ['D5', 4], ['F5', 4], ['D6', 18], ['C6', 6],
      ['C6', 9], ['A#5', 3], ['A#5', 4], ['G#5', 4], ['G5', 4], ['G5', 12],
    ],
  },
};
const SEMITONES: Record<string, number> = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
/** The pitch of a note such as 'D#5', from A4 at 440 Hz. */
const hzOf = (note: string): number => (
  440 * 2 ** ((SEMITONES[note[0]] + (note[1] === '#' ? 1 : 0)) / 12 + Number(note.slice(-1)) - 4)
);

/** The sounds of a press, by what the button is for; the fire button has the gun's. */
function toneOf(button: HTMLElement): 'click' | 'confirm' | 'back' | 'tick' | 'sweep' | 'page' | 'chime' | null {
  const is = (name: string) => button.classList.contains(name);
  if (is('raf-fire')) return null;
  // The yes that resets the awards: its dialog stands beside the awards screen.
  if (is('raf-yes') && button.closest('.raf-confirm')?.parentElement?.querySelector('.raf-awards:not([hidden])')) return 'sweep';
  if (is('raf-primary') || is('raf-yes')) return 'confirm';
  if (is('raf-back') || is('raf-no') || is('raf-leave')) return 'back';
  if (is('raf-mode') || (is('raf-card') && button.closest('.raf-picker'))) return 'tick';
  // The icons that opened a screen close it again.
  if (is('raf-open') && (is('raf-to-guide') || is('raf-to-awards'))) return 'back';
  if (is('raf-to-guide') || is('raf-settings-guide') || is('raf-settings-book')) return 'page';
  if (is('raf-to-awards')) return 'chime';
  return 'click';
}

/**
 * The medal chimes, bronze to legend: the peak level and the rising notes. A legend adds a sparkle.
 * Notes of A minor and C major, which the battle pieces are in.
 */
const MEDALS: [number, number[]][] = [
  [0.16, [1319, 1760]],
  [0.18, [1319, 1568, 2093]],
  [0.2, [1319, 1760, 2637]],
  [0.22, [1319, 1760, 2637]],
];
/** Awards listed with a result that get a tick of their own, and the seconds between two. */
const MOST_TICKS = 6;
const TICK_GAP = 0.12;

/** Where the impacts of a step are heard from, and what they are. */
export interface Place {
  /** The local player's vehicle. */
  ear: Vec3;
  wet(pos: Vec3): boolean;
  /** The shot was split into pellets. */
  pellets: boolean;
}

export interface Sound {
  /**
   * `scene` is the moment of a sequence these events come with; 'windUp' as a crew starts to load.
   * `shooter` is the vehicle whose loading or launch is to be heard.
   */
  play(events: SimEvent[], scene?: SceneSound | 'windUp', shooter?: VehicleId, place?: Place): void;
  /**
   * A moment no event stands for: 'deflect' as the beam strikes the barrier, 'shotDown' as the
   * rooster bursts, 'fuse' while the fuse of a 1910 shell burns, 'shellsFall', 'fireworksRun', 'trainRun', 'tramRun' and 'scootersRun' as a salvo, or what
   * runs over a track of the map, is seen to come, 'tollHigh' and 'tollLow' as a turn begins on a map with a bell tower ('strikeHigh' and
   * 'strikeLow' where it is a clock tower outside the field), 'clang' as that
   * comes down, 'truckTune' as a turn begins beside Taipei's garbage truck, 'jet' as an airliner sets out to pass over. 'hush' cuts off what is still to sound.
   */
  effect(
    name: 'deflect' | 'shotDown' | 'fuse' | 'crackle' | 'splitStart' | 'splitBurst' | 'shellsFall' | 'trainRun' | 'tramRun' | 'scootersRun'
      | 'tollHigh' | 'tollLow' | 'strikeHigh' | 'strikeLow' | 'clang' | 'truckTune' | 'jet' | 'hush' | 'fireworksRun',
  ): void;
  /**
   * Whether one of the long sounds of what the map lets come can be heard now, which the music makes room for:
   * those of the salvos and of what runs over a track, the truck's tune and the jet, and the map's other
   * sounds that last 0.8 s or longer (horns, bells, bridges, water, sand); not those of engines or of blows,
   * nor the toll and the strike with which every turn on a map with a tower begins.
   */
  hazardSounding(): boolean;
  /** Once a frame: whether any ground burns, which crackles in a loop for as long. */
  burning(on: boolean): void;
  /** Likewise whether any helicopter hovers, whose rotor beats in one loop however many there are. */
  rotor(on: boolean): void;
  /** Once a frame for each side: what it drives, a 'skid' as it dodges, or null while it stands. */
  drive(side: Side, motion: Motion | 'skid' | null): void;
  /** The chime of an award notice, by the metal it is shown in: 1 bronze to 4 legend. */
  medal(level: number): void;
  /** The result as it comes on screen, `awards` of them listed; 'none' for a match cut off. */
  outcome(result: 'won' | 'lost' | 'none', awards?: number): void;
  /**
   * While on, the sounds of the match wait where they are, to go on from there; those of the buttons and the
   * music do not.
   */
  hold(on: boolean): void;
  /** Takes the button listeners away. */
  dispose(): void;
  muted(): boolean;
  setMuted(value: boolean): void;
  /** 0 to 100; at 0 nothing is played, as when muted. */
  volume(): number;
  setVolume(value: number): void;
  /** One short note to judge the volume by. */
  sample(): void;
}

/** When and how a sound swells and dies; without any of it, it starts at once and falls all the way. */
interface Shape {
  /** Seconds from now. */
  at?: number;
  /** Seconds to swell to the level, and to die away at the end. */
  attack?: number;
  release?: number;
  into?: AudioNode;
}

/**
 * `root` is the overlay whose buttons are heard; `ignored` is true for a press that does nothing.
 * `attach` gives the music the audio context, once there is one.
 */
export function createSound(
  root?: HTMLElement,
  ignored: (button: HTMLElement) => boolean = () => false,
  attach?: Music['attach'],
): Sound {
  let muted = load(MUTE_KEY) === '1';
  let volume = loadVolume(VOLUME_KEY, 100);
  /** Nothing is to be heard, by the switch or by the slider. */
  const silent = () => muted || volume === 0;
  /** What the effects' master gain stands at. */
  const master = () => (muted ? 0 : VOLUME * gainOf(volume));
  let ctx: AudioContext | null = null;
  let out: GainNode | null = null;
  // The buttons and the music have a context of their own: only a whole context can be stopped and go on later.
  let front: AudioContext | null = null;
  let frontOut: GainNode | null = null;
  /** The match waits, and its context with it. */
  let stopped = false;
  /** Its context has been told to go on, and is about to. */
  let waking = false;
  let noise: AudioBuffer | null = null;
  // Everything that goes on for a while sounds through a bus of its own, so that it can be cut off.
  /** Each bus still wired up, with the number of its sources that have yet to end. */
  const buses = new Map<GainNode, number>();
  /** The bus behind each node that stands between a source and it. */
  const busOf = new WeakMap<AudioNode, GainNode>();
  let sceneBus: GainNode | null = null;
  let wreckBus: GainNode | null = null;
  let shotBus: GainNode | null = null;
  /** Times of the audio clock: until when a breaking bottle or thunder is not heard again, the next pop and tick. */
  let burningUntil = 0;
  let thunderUntil = 0;
  /** Likewise a sword going into the ground, and one breaking. */
  let thunkUntil = 0;
  let ringUntil = 0;
  let nextPop = 0;
  let nextTick = 0;
  /** When the next toll may begin, and until when each way of breaking is not heard again. */
  let nextToll = 0;
  /** Until when the garbage truck's tune sounds. */
  let tuneUntil = 0;
  /** Its bus and notes, to cut it off by. */
  let tuneBus: GainNode | null = null;
  let tuneNotes: OscillatorNode[] = [];
  /** Likewise for the jet that passes. */
  let jetUntil = 0;
  let jetBus: GainNode | null = null;
  let jetSources: AudioScheduledSourceNode[] = [];
  /** The buses through which a long hazard sound goes, each with when the last such sound on it ends. */
  const hazards = new Map<GainNode, number>();
  /** The latest stop that `tone` and `rumble` have scheduled since it was last set to 0. */
  let lastStop = 0;
  const brokenUntil = new Map<Breaking, number>();

  /** A refusal leaves the game silent; the next gesture tries again. */
  function resume(audio: AudioContext): boolean {
    // Besides 'suspended', iOS has 'interrupted' (call, lock screen, app switch).
    if (audio.state === 'running' || audio.state === 'closed') return false;
    audio.resume().catch(() => {});
    return true;
  }

  /** The way out of a context: a master gain for its effects, and what keeps the loud ones from clipping. */
  function wire(audio: AudioContext): { out: GainNode; limiter: DynamicsCompressorNode } {
    const gain = audio.createGain();
    gain.gain.value = master();
    const limiter = audio.createDynamicsCompressor();
    gain.connect(limiter);
    limiter.connect(audio.destination);
    return { out: gain, limiter };
  }

  // Browsers only allow audio from a user gesture.
  function unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!ctx) {
      ctx = new AudioContext();
      ({ out } = wire(ctx));
      front = new AudioContext();
      const { out: into, limiter } = wire(front);
      frontOut = into;
      noise = ctx.createBuffer(1, ctx.sampleRate * NOISE_SECONDS, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      setAudible('effects', !silent());
      attach?.(front, limiter, noise); // beside `frontOut`: the music has a volume of its own
    }
    for (const audio of stopped ? [front!] : [ctx, front!]) {
      if (!resume(audio)) continue;
      // Older iOS also wants a sound started inside the gesture: one silent sample.
      const kick = audio.createBufferSource();
      kick.buffer = audio.createBuffer(1, 1, audio.sampleRate);
      kick.connect(audio.destination);
      kick.start();
    }
  }
  // Capture: audio is unlocked before the button that was pressed acts.
  for (const type of GESTURES) window.addEventListener(type, unlock, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!stopped) quiet();
    } else if (ctx) {
      if (!stopped) resume(ctx);
      resume(front!);
    }
  });

  function setMaster(seconds: number): void {
    if (!ctx) return;
    out!.gain.setTargetAtTime(master(), ctx.currentTime, seconds);
    frontOut!.gain.setTargetAtTime(master(), front!.currentTime, seconds);
  }

  interface Voice {
    id: VehicleId;
    speed: number;
    master: GainNode;
    pitched: [OscillatorNode, number][];
    stop(): void;
  }
  const voices = new Map<Side, Voice>();
  const loudness = (side: Side, speed: number) => (side === 'player' ? 1 : THEIRS) * (0.55 + 0.45 * pace(speed));
  const pace = (speed: number) => Math.min(1.2, Math.max(0.3, speed / 5));
  const pitch = (hz: number, speed: number) => hz * (0.75 + 0.35 * pace(speed));

  /** One sustained voice of a few nodes, taken apart again when the vehicle stops. */
  function start(audio: AudioContext, side: Side, { id, speed }: Motion): void {
    const gait = GAITS[id];
    const now = audio.currentTime;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    const gain = (level: number, into: AudioNode | AudioParam): GainNode => {
      const node = audio.createGain();
      node.gain.value = level;
      node.connect(into as AudioNode);
      nodes.push(node);
      return node;
    };
    const master = gain(1, out!);
    master.gain.setValueAtTime(0.001, now);
    master.gain.exponentialRampToValueAtTime(loudness(side, speed), now + FADE);
    const [beat, depth] = gait.beat;
    const wobble = gain(1 - depth / 2, master);
    const pitched: Voice['pitched'] = [];
    const osc = (type: OscillatorType, hz: number, into: AudioNode): OscillatorNode => {
      const node = audio.createOscillator();
      node.type = type;
      node.frequency.value = hz;
      node.connect(into);
      nodes.push(node);
      sources.push(node);
      return node;
    };
    for (const [type, hz, level] of [[gait.wave, gait.hz, gait.level] as const, ...(gait.over ? [gait.over] : [])]) {
      pitched.push([osc(type, pitch(hz, speed), gain(level, wobble)), hz]);
    }
    const [type, cutoff, level] = gait.ground;
    const filter = audio.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = cutoff;
    filter.connect(gain(level, wobble));
    const ground = audio.createBufferSource();
    ground.buffer = noise;
    ground.loop = true;
    ground.connect(filter);
    nodes.push(filter, ground);
    sources.push(ground);
    osc('square', beat, gain(depth / 2, wobble.gain));
    for (const source of sources) source.start();
    voices.set(side, {
      id, speed, master, pitched,
      stop() {
        const end = audio.currentTime;
        master.gain.cancelScheduledValues(end);
        master.gain.setValueAtTime(loudness(side, this.speed), end);
        master.gain.exponentialRampToValueAtTime(0.001, end + FADE);
        for (const source of sources) source.stop(end + FADE);
        sources[0].onended = () => {
          for (const node of nodes) node.disconnect();
        };
      },
    });
  }

  function park(side: Side): void {
    voices.get(side)?.stop();
    voices.delete(side);
  }

  /** The fire on the ground, while it sounds: what takes it apart again. */
  let fire: (() => void) | null = null;

  /** Low noise that flickers, over the whole of the burning. */
  function kindle(audio: AudioContext): () => void {
    const now = audio.currentTime;
    const level = audio.createGain();
    level.gain.setValueAtTime(0.001, now);
    level.gain.exponentialRampToValueAtTime(FIRE_LEVEL, now + 0.3);
    level.connect(out!);
    const flicker = audio.createGain();
    flicker.gain.value = 0.6;
    flicker.connect(level);
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 700;
    filter.connect(flicker);
    const hiss = audio.createBufferSource();
    hiss.buffer = noise;
    hiss.loop = true;
    hiss.connect(filter);
    const depth = audio.createGain();
    depth.gain.value = 0.4;
    depth.connect(flicker.gain as unknown as AudioNode);
    const beat = audio.createOscillator();
    beat.type = 'square';
    beat.frequency.value = 7.3;
    beat.connect(depth);
    hiss.start();
    beat.start();
    return () => {
      const end = audio.currentTime;
      level.gain.cancelScheduledValues(end);
      level.gain.setValueAtTime(FIRE_LEVEL, end);
      level.gain.exponentialRampToValueAtTime(0.001, end + FADE);
      hiss.stop(end + FADE);
      beat.stop(end + FADE);
      hiss.onended = () => {
        for (const node of [hiss, beat, filter, depth, flicker, level]) node.disconnect();
      };
    };
  }

  function douse(): void {
    fire?.();
    fire = null;
  }

  /** The rotor of the helicopters, while it sounds: what takes it apart again. */
  let blades: (() => void) | null = null;

  /** Low noise that is chopped, over the whole time that one hovers. */
  function chop(audio: AudioContext): () => void {
    const now = audio.currentTime;
    const level = audio.createGain();
    level.gain.setValueAtTime(0.001, now);
    level.gain.exponentialRampToValueAtTime(ROTOR_LEVEL, now + 1);
    level.connect(out!);
    const beat = audio.createGain();
    beat.gain.value = 0.55;
    beat.connect(level);
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    filter.connect(beat);
    const wash = audio.createBufferSource();
    wash.buffer = noise;
    wash.loop = true;
    wash.connect(filter);
    const depth = audio.createGain();
    depth.gain.value = 0.45;
    depth.connect(beat.gain as unknown as AudioNode);
    const blade = audio.createOscillator();
    blade.type = 'sawtooth';
    blade.frequency.value = 10.8;
    blade.connect(depth);
    wash.start();
    blade.start();
    return () => {
      const end = audio.currentTime;
      level.gain.cancelScheduledValues(end);
      level.gain.setValueAtTime(ROTOR_LEVEL, end);
      level.gain.exponentialRampToValueAtTime(0.001, end + FADE);
      wash.stop(end + FADE);
      blade.stop(end + FADE);
      wash.onended = () => {
        for (const node of [wash, blade, filter, depth, beat, level]) node.disconnect();
      };
    };
  }

  function land(): void {
    blades?.();
    blades = null;
  }

  /** Stops all that runs on by itself. */
  function quiet(): void {
    for (const side of [...voices.keys()]) park(side);
    douse();
    land();
    cutJet();
  }

  /** Gain that falls from level to silence over the given seconds, or swells first. */
  function envelope(audio: AudioContext, level: number, seconds: number, shape: Shape = {}): GainNode {
    const { at = 0, attack = 0, release, into = out! } = shape;
    const start = audio.currentTime + at;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(attack > 0 ? 0.001 : level, start);
    if (attack > 0) gain.gain.exponentialRampToValueAtTime(level, start + attack);
    if (release !== undefined) gain.gain.setValueAtTime(level, start + seconds - release);
    gain.gain.exponentialRampToValueAtTime(0.001, start + seconds);
    gain.connect(into);
    return gain;
  }

  /** `via` is a pitch to pass through at the given share of the way. */
  function tone(audio: AudioContext, type: OscillatorType, from: number, to: number,
    level: number, seconds: number, shape: Shape = {}, via?: [number, number]): OscillatorNode {
    const start = audio.currentTime + (shape.at ?? 0);
    const osc = audio.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    if (via) osc.frequency.exponentialRampToValueAtTime(via[0], start + seconds * via[1]);
    osc.frequency.exponentialRampToValueAtTime(to, start + seconds);
    osc.connect(envelope(audio, level, seconds, shape));
    count(osc, shape.into);
    osc.start(start);
    osc.stop(start + seconds);
    lastStop = Math.max(lastStop, start + seconds);
    return osc;
  }

  /** Filtered noise; the second of it there is loops for what asks for longer. */
  function rumble(audio: AudioContext, cutoff: number, level: number, seconds: number,
    shape: Shape = {}, type: BiquadFilterType = 'lowpass'): void {
    const start = audio.currentTime + (shape.at ?? 0);
    const source = audio.createBufferSource();
    source.buffer = noise;
    source.loop = seconds > NOISE_SECONDS;
    const filter = audio.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = cutoff;
    source.connect(filter);
    filter.connect(envelope(audio, level, seconds, shape));
    count(source, shape.into);
    source.start(start);
    source.stop(start + seconds);
    lastStop = Math.max(lastStop, start + seconds);
  }

  function bus(audio: AudioContext): GainNode {
    const gain = audio.createGain();
    gain.connect(out!);
    buses.set(gain, 0);
    busOf.set(gain, gain);
    return gain;
  }

  /** Takes a bus apart; what has yet to sound through it is not heard. */
  function retire(gain: GainNode | null): void {
    if (!gain || !buses.delete(gain)) return;
    gain.disconnect();
    hazards.delete(gain);
    if (sceneBus === gain) sceneBus = null;
    if (wreckBus === gain) wreckBus = null;
    if (shotBus === gain) shotBus = null;
  }

  /** A source that sounds through a bus: the bus is retired when the last of them has ended. */
  function count(source: AudioScheduledSourceNode, into?: AudioNode): void {
    const gain = into && busOf.get(into);
    if (!gain) return;
    buses.set(gain, (buses.get(gain) ?? 0) + 1);
    source.onended = () => {
      const left = buses.get(gain);
      if (left === undefined) return; // retired already
      if (left > 1) buses.set(gain, left - 1);
      else retire(gain);
    };
  }

  /** A sharp spit of electricity. */
  function zap(audio: AudioContext, at: number, level: number): void {
    rumble(audio, 2500, level, 0.04, { at }, 'highpass');
    tone(audio, 'square', 2400, 700, level * 0.4, 0.03, { at });
  }

  /** The engine sputters and dies, with arcs over it and smoke escaping at the end. */
  function breakdown(audio: AudioContext): void {
    tone(audio, 'sawtooth', 95, 32, 0.35, 0.65);
    for (const [at, cutoff] of [[0, 500], [0.13, 420], [0.24, 330], [0.4, 250], [0.52, 180]]) {
      rumble(audio, cutoff, 0.55, 0.1, { at });
    }
    for (const at of [0.04, 0.17, 0.29, 0.47]) zap(audio, at, 0.35);
    rumble(audio, 3500, 0.18, 0.4, { at: 0.62, attack: 0.05 }, 'highpass');
  }

  /** Mjölnir's shock: a sharp crack, the thunder that rolls after it, and a deep blow under both. */
  function thunder(audio: AudioContext): void {
    if (audio.currentTime < thunderUntil) return; // the pellets of a split shot make one clap
    thunderUntil = audio.currentTime + 0.4;
    const into = bus(audio);
    rumble(audio, 3000, 0.6, 0.08, { into }, 'highpass');
    tone(audio, 'square', 1800, 90, 0.15, 0.09, { into });
    rumble(audio, 900, 0.45, 0.25, { into, at: 0.04 });
    rumble(audio, 260, 0.55, 0.9, { into, at: 0.1, attack: 0.08 });
    tone(audio, 'sine', 70, 28, 0.4, 0.8, { into, at: 0.05 });
  }

  /** A short buzz of current through a vehicle. */
  function buzz(audio: AudioContext): void {
    const shape = { at: 0.18, attack: 0.02, release: 0.08 };
    tone(audio, 'sawtooth', 110, 104, 0.18, 0.35, shape);
    tone(audio, 'square', 223, 214, 0.08, 0.35, shape);
    for (const at of [0.2, 0.31, 0.43]) zap(audio, at, 0.18);
  }

  /** The flying sword splits: steel drawn, ringing upwards. */
  function shing(audio: AudioContext): void {
    const into = bus(audio);
    rumble(audio, 5000, 0.25, 0.25, { into, attack: 0.08 }, 'highpass');
    tone(audio, 'triangle', 1400, 3600, 0.2, 0.3, { into, attack: 0.02 });
    tone(audio, 'sine', 4200, 4300, 0.1, 0.45, { into, at: 0.06 });
  }

  /** A blade goes into the ground and stands there, humming. */
  function thunk(audio: AudioContext): void {
    if (audio.currentTime < thunkUntil) return; // the swords of one throw come down together
    thunkUntil = audio.currentTime + 0.2;
    const into = bus(audio);
    tone(audio, 'sine', 170, 60, 0.4, 0.12, { into });
    rumble(audio, 600, 0.35, 0.07, { into });
    tone(audio, 'triangle', 1250, 1180, 0.07, 0.2, { into, at: 0.02 });
  }

  /** A blade snaps: a short ring of metal. */
  function ring(audio: AudioContext): void {
    if (audio.currentTime < ringUntil) return; // all that one blast breaks ring once
    ringUntil = audio.currentTime + 0.25;
    const into = bus(audio);
    rumble(audio, 3500, 0.2, 0.04, { into }, 'highpass');
    tone(audio, 'triangle', 2350, 2320, 0.2, 0.3, { into });
    tone(audio, 'sine', 3730, 3700, 0.12, 0.25, { into });
  }

  /** The sheets of a shuddering runner knocking against each other, until the cue 0.45 s later. */
  function rattle(audio: AudioContext, into: AudioNode): void {
    [0, 0.07, 0.12, 0.19, 0.23, 0.29, 0.33, 0.38, 0.41].forEach((at, i) => {
      tone(audio, 'square', 900 + (i % 3) * 330, 700 + (i % 3) * 250, 0.12 + i * 0.008, 0.035, { at, into });
      rumble(audio, 3000, 0.15, 0.03, { at, into }, 'bandpass');
    });
  }

  /** The shell bursts apart, the bike revs as it rolls clear, and pieces land. */
  function burst(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 2500, 0.65, 0.25, { into });
    tone(audio, 'square', 520, 470, 0.18, 0.4, { into });
    tone(audio, 'triangle', 1310, 1240, 0.25, 0.5, { into });
    tone(audio, 'sawtooth', 70, 140, 0.2, 0.2, { into, at: 0.28, attack: 0.03 });
    tone(audio, 'sawtooth', 100, 150, 0.22, 0.4, { into, at: 0.5, attack: 0.03 }, [240, 0.5]);
    [0.45, 0.63, 0.82].forEach((at, i) => {
      tone(audio, 'triangle', 1900 - i * 260, 1300 - i * 150, 0.14 - i * 0.02, 0.08, { into, at });
      rumble(audio, 2800, 0.1, 0.05, { into, at }, 'highpass');
    });
  }

  /** Cock-a-doodle-doo; `pace` below 1 hurries it. */
  function crow(audio: AudioContext, into: AudioNode, pace = 1): void {
    const cry = (from: number, to: number, at: number, seconds: number, via?: [number, number]) => {
      const shape = { into, at: at * pace, attack: 0.015, release: seconds * pace * 0.25 };
      tone(audio, 'sawtooth', from, to, 0.45, seconds * pace, shape, via);
      tone(audio, 'square', from * 2.01, to * 2.01, 0.12, seconds * pace, shape, via && [via[0] * 2.01, via[1]]);
    };
    cry(520, 660, 0, 0.11);
    cry(700, 760, 0.15, 0.09);
    cry(880, 800, 0.28, 0.14);
    cry(850, 520, 0.46, 0.6, [1250, 0.35]);
  }

  /** Metal or wood struck once: a knock, a click or a clank. */
  function knock(audio: AudioContext, into: AudioNode, at: number, pitch: number, level: number): void {
    tone(audio, 'square', pitch, pitch * 0.6, level, 0.05, { into, at });
    rumble(audio, pitch * 5, level, 0.035, { into, at }, 'bandpass');
  }

  /** Something drawn tight or sliding: a pitch that climbs or falls as long as it takes. */
  function creak(audio: AudioContext, into: AudioNode, at: number, seconds: number, from: number, to: number): void {
    const shape = { into, at, attack: seconds * 0.3, release: seconds * 0.15 };
    tone(audio, 'sawtooth', from, to, 0.16, seconds, shape);
    tone(audio, 'square', from * 1.07, to * 1.04, 0.07, seconds, shape);
  }

  /** Air rushing after what has been let go. */
  function whoosh(audio: AudioContext, at: number, seconds: number, level: number, pitch: number): void {
    rumble(audio, pitch, level, seconds, { at, attack: seconds * 0.35 }, 'bandpass');
  }

  // What the crews do before the release, at the times of the poses in render/firing.ts.
  const WIND_UPS: Partial<Record<VehicleId, (audio: AudioContext, into: AudioNode) => void>> = {
    ballista(audio, into) {
      creak(audio, into, 0.2, 0.72, 90, 330); // the bow is drawn
      knock(audio, into, 1.07, 260, 0.35); // the bolt is in the groove
    },
    mangonel(audio, into) {
      [0.2, 0.34, 0.48, 0.61].forEach((at) => { // four pulls on the ratchet
        knock(audio, into, at, 700, 0.18);
        knock(audio, into, at + 0.06, 620, 0.14);
      });
      tone(audio, 'sine', 140, 60, 0.45, 0.14, { into, at: 1.02 }); // the stone in the bucket
      knock(audio, into, 1.02, 180, 0.25);
    },
    trebuchet(audio, into) {
      creak(audio, into, 0.05, 0.7, 55, 85); // the weight is cranked up
      tone(audio, 'sine', 130, 55, 0.45, 0.14, { into, at: 1.08 }); // the stone in the sling
      knock(audio, into, 1.08, 170, 0.25);
      creak(audio, into, 1.18, 0.22, 120, 48); // and drops
      rumble(audio, 700, 0.35, 0.2, { into, at: 1.2, attack: 0.18 }, 'bandpass');
    },
    howitzer(audio, into) {
      rumble(audio, 3200, 0.25, 0.22, { into, at: 0.68, attack: 0.05 }, 'bandpass'); // the shell slides in
      creak(audio, into, 0.68, 0.22, 500, 340);
      knock(audio, into, 0.9, 240, 0.45); // and the breech shuts
      knock(audio, into, 0.96, 520, 0.2);
    },
    mortar(audio, into) {
      rumble(audio, 3800, 0.2, 0.18, { into, at: 0.6, attack: 0.04 }, 'bandpass'); // down the tube
      tone(audio, 'sine', 900, 500, 0.12, 0.18, { into, at: 0.6 });
      tone(audio, 'sine', 210, 170, 0.6, 0.2, { into, at: 0.78 }); // tonk
      tone(audio, 'triangle', 430, 350, 0.15, 0.12, { into, at: 0.78 });
    },
  };

  /** The shot leaves a gun; a heavier one booms lower and louder. */
  function gunShot(audio: AudioContext, weight: number, boom: number, clank: number): void {
    tone(audio, 'square', boom * 2.6, boom * 0.7, 0.3 * weight, 0.18);
    rumble(audio, boom * 24, 0.65 * weight, 0.24);
    tone(audio, 'sine', boom * 1.2, boom * 0.4, 0.6 * weight, 0.4);
    knock(audio, out!, 0.14, clank, 0.18 * weight); // the recoil
  }

  // The last part of each vehicle's firing: the one launch sound, made after the plain `fire`.
  const LAUNCHES: Record<VehicleId, (audio: AudioContext) => void> = {
    ballista(audio) {
      tone(audio, 'triangle', 330, 105, 0.6, 0.3); // twang
      tone(audio, 'square', 660, 215, 0.14, 0.18);
      rumble(audio, 2600, 0.35, 0.04, {}, 'highpass');
      whoosh(audio, 0.02, 0.35, 0.4, 1800);
    },
    mangonel(audio) {
      tone(audio, 'sine', 115, 45, 0.75, 0.25); // the arm strikes the crossbar
      rumble(audio, 500, 0.6, 0.15);
      whoosh(audio, 0.04, 0.4, 0.35, 900);
    },
    trebuchet(audio) {
      tone(audio, 'sine', 75, 28, 0.85, 0.45);
      rumble(audio, 300, 0.65, 0.3);
      whoosh(audio, 0, 0.6, 0.35, 650);
    },
    howitzer(audio) {
      gunShot(audio, 1, 62, 420);
      rumble(audio, 450, 0.15, 0.7); // the report rolls on
    },
    mortar(audio) {
      tone(audio, 'sine', 120, 45, 0.7, 0.18);
      rumble(audio, 700, 0.55, 0.14);
      tone(audio, 'sine', 500, 1700, 0.14, 0.6, { at: 0.05, attack: 0.3 }); // whistling away
    },
    tiger2: (audio) => gunShot(audio, 1.05, 68, 500),
    abrams: (audio) => gunShot(audio, 1, 85, 640),
    quarryback: (audio) => gunShot(audio, 0.95, 78, 380),
    runner: (audio) => gunShot(audio, 0.7, 120, 760),
    runnerBike: (audio) => gunShot(audio, 0.55, 165, 950),
  };

  /** A bottle shatters, its fuel catches and burns out. */
  function molotov(audio: AudioContext, into: AudioNode): void {
    [0, 0.03, 0.065, 0.11].forEach((at, i) => {
      rumble(audio, 4200 + i * 500, 0.5 - i * 0.1, 0.04, { into, at }, 'highpass');
    });
    for (const [hz, level] of [[2630, 0.15], [3410, 0.11], [4720, 0.08]]) {
      tone(audio, 'triangle', hz, hz * 0.98, level, 0.35, { into });
    }
    rumble(audio, 420, 0.65, 0.55, { into, at: 0.18, attack: 0.12 }); // whoomp
    tone(audio, 'sine', 95, 45, 0.4, 0.4, { into, at: 0.18, attack: 0.08 });
    rumble(audio, 900, 0.2, 1, { into, at: 0.55, attack: 0.15 });
    [0.36, 0.45, 0.58, 0.66, 0.79, 0.86, 0.98, 1.11, 1.17, 1.32, 1.46, 1.63].forEach((at, i) => {
      rumble(audio, 2000 + (i % 4) * 600, 0.32 - i * 0.022, 0.025 + (i % 3) * 0.01, { into, at }, 'bandpass');
    });
  }

  // The build-ups last as long as the slowed scene takes to its cue: 1.14 s to 'killed' (the flock's
  // 1.78 s), 1.38 s to 'returned' (the barrier is struck at 0.82 s), 0.9 s to 'burst'.
  const SCENES: Record<SceneSound, (audio: AudioContext, into: AudioNode) => void> = {
    /** A shimmering chord gathers. */
    lanceRise(audio, into) {
      for (const hz of [523, 659, 784]) {
        tone(audio, 'sine', hz * 0.75, hz, 0.14, 1.2, { into, attack: 1.1, release: 0.08 });
      }
      [0.3, 0.48, 0.63, 0.76, 0.87, 0.97, 1.05].forEach((at, i) => {
        tone(audio, 'sine', 2093 + (i % 3) * 540, 2093 + (i % 3) * 540, 0.04 + i * 0.008, 0.12, { into, at });
      });
    },
    /** A choir breaks out over a deep blow, and its light lingers. */
    lanceStrike(audio, into) {
      tone(audio, 'sine', 80, 28, 0.7, 0.7, { into });
      rumble(audio, 900, 0.35, 0.35, { into });
      for (const hz of [523, 659, 784, 1047]) {
        tone(audio, 'triangle', hz, hz * 1.006, 0.13, 1.3, { into });
        tone(audio, 'sine', hz * 1.01, hz * 1.01, 0.05, 1.5, { into, attack: 0.15 });
      }
      for (const hz of [1568, 2093]) tone(audio, 'sine', hz, hz, 0.06, 1.7, { into, at: 0.2, attack: 0.3 });
    },
    /** A roar grows under a falling whistle. */
    boulderRise(audio, into) {
      rumble(audio, 320, 0.8, 1, { into, at: 0.15, attack: 0.95, release: 0.04 });
      tone(audio, 'sawtooth', 40, 75, 0.25, 1.15, { into, attack: 1.05, release: 0.05 });
      tone(audio, 'sine', 1900, 320, 0.22, 1.15, { into, attack: 0.7, release: 0.1 });
    },
    boulderStrike(audio, into) {
      rumble(audio, 500, 0.9, 1, { into });
      tone(audio, 'sine', 65, 24, 0.75, 1, { into });
      tone(audio, 'sawtooth', 110, 30, 0.1, 0.4, { into });
      rumble(audio, 160, 0.4, 0.95, { into, at: 0.5, attack: 0.1 });
      [0.14, 0.23, 0.37, 0.46, 0.64, 0.79, 1.02, 1.2].forEach((at, i) => {
        rumble(audio, 2200 - i * 130, 0.2 - i * 0.015, 0.05, { into, at }, 'bandpass');
      });
    },
    /** The crow, then wings that beat faster and faster. */
    roosterRise(audio, into) {
      crow(audio, into);
      let at = 0.8;
      for (let i = 0; i < 16; i++, at += 0.085 - i * 0.0028) {
        rumble(audio, 1100 + (i % 2) * 500, 0.22 + i * 0.012, 0.035, { into, at, attack: 0.008 }, 'bandpass');
      }
    },
    /** A punchy blast and a cloud of feathers. */
    roosterStrike(audio, into) {
      rumble(audio, 1600, 0.8, 0.4, { into });
      tone(audio, 'sine', 130, 38, 0.8, 0.45, { into });
      tone(audio, 'square', 260, 70, 0.12, 0.18, { into });
      rumble(audio, 4000, 0.28, 0.85, { into, at: 0.03, attack: 0.08 }, 'highpass');
    },
    /** Shields clatter up, and the barrier hums into being. */
    reflectRise(audio, into) {
      [0, 0.05, 0.11, 0.16, 0.23, 0.29].forEach((at, i) => {
        tone(audio, 'square', 420 + (i % 3) * 130, 300 + (i % 3) * 90, 0.11, 0.05, { into, at });
        rumble(audio, 2200, 0.16, 0.045, { into, at }, 'bandpass');
      });
      tone(audio, 'sine', 110, 220, 0.3, 0.62, { into, at: 0.2, attack: 0.5, release: 0.06 });
      tone(audio, 'triangle', 220, 447, 0.14, 0.62, { into, at: 0.2, attack: 0.5, release: 0.06 });
    },
    /** The thrown-back beam strikes the shooter. */
    reflectStrike(audio, into) {
      rumble(audio, 1200, 0.7, 0.35, { into });
      tone(audio, 'sine', 100, 35, 0.6, 0.45, { into });
      tone(audio, 'triangle', 420, 110, 0.35, 0.15, { into });
    },
    /** The rooster comes in crowing, and the machine gun answers. */
    interceptRise(audio, into) {
      crow(audio, into, 0.4);
      for (let i = 0; i < 7; i++) {
        const at = 0.31 + i * 0.085;
        rumble(audio, 1800, 0.55, 0.05, { into, at }, 'bandpass');
        tone(audio, 'square', 170, 70, 0.28, 0.045, { into, at });
      }
    },
  };

  /** The barrier rings as the beam strikes it, and the beam sweeps back. */
  function deflect(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 4500, 0.5, 0.07, { into }, 'highpass');
    tone(audio, 'square', 700, 1800, 0.15, 0.1, { into });
    tone(audio, 'triangle', 2093, 2093, 0.3, 0.6, { into });
    tone(audio, 'sine', 3136, 3120, 0.2, 0.5, { into });
    rumble(audio, 1400, 0.4, 0.55, { into, at: 0.06, attack: 0.38 }, 'bandpass');
    tone(audio, 'sawtooth', 260, 900, 0.1, 0.55, { into, at: 0.06, attack: 0.38 });
  }

  /** A squawk cut short, a soft poof, and feathers fluttering down. */
  function shotDown(audio: AudioContext, into: AudioNode): void {
    tone(audio, 'sawtooth', 900, 1500, 0.4, 0.1, { into, release: 0.008 });
    rumble(audio, 750, 0.55, 0.3, { into, at: 0.1, attack: 0.02 });
    tone(audio, 'sine', 120, 50, 0.3, 0.16, { into, at: 0.1 });
    for (let i = 0; i < 9; i++) {
      rumble(audio, 2600, 0.16 - i * 0.014, 0.05, { into, at: 0.24 + i * 0.075, attack: 0.02 }, 'bandpass');
    }
  }

  /** What each shell sounds like where it lands; a beam has no impact, and a bottle breaks instead. */
  const IMPACTS: Partial<Record<ShellId, (audio: AudioContext, into: AudioNode) => void>> = {
    shell(audio, into) {
      rumble(audio, 3500, 0.4, 0.04, { into }, 'highpass');
      rumble(audio, 600, 0.65, 0.5, { into });
      tone(audio, 'sine', 95, 32, 0.45, 0.4, { into });
    },
    boulder(audio, into) {
      tone(audio, 'sine', 70, 26, 0.65, 0.55, { into });
      tone(audio, 'triangle', 190, 80, 0.25, 0.12, { into });
      rumble(audio, 240, 0.65, 0.9, { into });
    },
    lance(audio, into) {
      rumble(audio, 4000, 0.35, 0.03, { into }, 'highpass');
      tone(audio, 'triangle', 1900, 1760, 0.3, 0.4, { into });
      tone(audio, 'sine', 2870, 2840, 0.18, 0.3, { into });
      tone(audio, 'sine', 150, 60, 0.4, 0.18, { into });
    },
    rooster(audio, into) {
      tone(audio, 'sine', 420, 80, 0.55, 0.09, { into });
      rumble(audio, 1400, 0.45, 0.14, { into });
      tone(audio, 'sawtooth', 800, 500, 0.3, 0.24, { into, at: 0.08, release: 0.04 }, [1450, 0.3]);
    },
    /** A crack, a deep long boom, then what it threw up comes down. */
    bomb1910(audio, into) {
      rumble(audio, 3000, 0.45, 0.08, { into }, 'highpass');
      tone(audio, 'sine', 62, 20, 0.65, 1.4, { into });
      rumble(audio, 420, 0.65, 1, { into });
      tone(audio, 'sawtooth', 95, 30, 0.1, 0.5, { into });
      rumble(audio, 180, 0.35, 0.9, { into, at: 0.55, attack: 0.1 });
      for (let i = 0; i < 14; i++) {
        const at = 0.35 + i * 0.1 + (i % 3) * 0.025;
        rumble(audio, 1100 + (i % 5) * 450, 0.22 - i * 0.012, 0.05, { into, at }, 'bandpass');
      }
    },
  };

  /** Water thrown up, in place of a blast. */
  function splash(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 1100, 0.7, 0.45, { into, attack: 0.02 }, 'bandpass');
    rumble(audio, 3200, 0.25, 0.7, { into, at: 0.08, attack: 0.12 }, 'highpass');
    tone(audio, 'sine', 320, 90, 0.3, 0.16, { into });
  }

  /** Far from the local player a blast is quieter and duller. */
  function from(audio: AudioContext, pos: Vec3, place?: Place): AudioNode {
    const into = (shotBus ??= bus(audio));
    const far = place ? Math.min(1, Math.max(0, (Math.hypot(pos.x - place.ear.x, pos.z - place.ear.z) - 12) / 30)) : 0;
    if (far === 0) return into;
    const muffle = audio.createBiquadFilter();
    muffle.type = 'lowpass';
    muffle.frequency.value = 6000 - 4800 * far;
    muffle.connect(into);
    const level = audio.createGain();
    level.gain.value = 1 - 0.45 * far;
    level.connect(muffle);
    busOf.set(level, into);
    return level;
  }

  function impacts(audio: AudioContext, events: SimEvent[], place?: Place): void {
    let heard = false;
    for (const e of events) {
      if (e.type !== 'impact') continue;
      if (e.shell === 'molotov') {
        // The bottle and the fireballs it scatters are one sound, and so is a volley of them.
        if (audio.currentTime < burningUntil) continue;
        burningUntil = audio.currentTime + 1.5;
        molotov(audio, from(audio, e.pos, place));
      } else if (place?.pellets && e.shell !== 'bomb1910' && e.barrage === undefined) {
        // Small pops one after another, not all at once.
        const at = Math.max(audio.currentTime, nextPop);
        nextPop = at + 0.07;
        const into = from(audio, e.pos, place);
        const delay = at - audio.currentTime;
        rumble(audio, place.wet(e.pos) ? 1100 : 1800, 0.3, 0.07, { into, at: delay }, 'bandpass');
        tone(audio, 'sine', 210, 70, 0.22, 0.09, { into, at: delay });
      } else if (!heard) {
        heard = true;
        (place?.wet(e.pos) ? splash : IMPACTS[e.shell])?.(audio, from(audio, e.pos, place));
      }
    }
  }

  /** Masonry coming down, longer and louder with the number of columns, to the full at 40. */
  function collapse(audio: AudioContext, cells: number): void {
    const size = Math.min(1, cells / 40);
    const into = (shotBus ??= bus(audio));
    const crash = 0.5 + 1.4 * size; // s of falling
    // The groan as it gives way.
    tone(audio, 'sawtooth', 85, 38, 0.12 + 0.08 * size, 0.45, { into, attack: 0.1 });
    for (const at of [0.04, 0.13]) knock(audio, into, at, 240, 0.12);
    // The fall, in overlapping stretches of noise, of which there is a second.
    for (let at = 0.15; at < 0.15 + crash; at += 0.5) {
      const seconds = Math.min(0.9, 0.4 + crash + 0.15 - at);
      rumble(audio, 320, 0.25 + 0.2 * size, seconds, { into, at, attack: 0.2 });
    }
    const clatters = 3 + Math.round(9 * size);
    for (let i = 0; i < clatters; i++) {
      const at = 0.3 + (i / clatters) * crash + (i % 3) * 0.03;
      rumble(audio, 900 + (i % 4) * 500, 0.14 + 0.08 * size, 0.05, { into, at }, 'bandpass');
    }
    // Dust settling.
    rumble(audio, 3000, 0.05 + 0.06 * size, 0.6, { into, at: crash, attack: 0.25 }, 'highpass');
  }

  /** A helicopter comes down: its rotor winds down as it falls, and it strikes the ground. */
  function crash(audio: AudioContext): void {
    tone(audio, 'sawtooth', 220, 60, 0.12, 0.7, { attack: 0.05 });
    rumble(audio, 700, 0.6, 0.5, { at: 0.7 });
    tone(audio, 'sine', 90, 30, 0.6, 0.5, { at: 0.7 });
  }

  /** A train's horn, two long blasts of a chord. */
  function horn(audio: AudioContext, into: AudioNode): void {
    for (const at of [0, 0.5]) {
      for (const hz of [311, 370]) {
        tone(audio, 'sawtooth', hz, hz * 0.99, 0.14, at ? 0.7 : 0.4, { into, at, attack: 0.04, release: 0.1 });
      }
    }
  }

  /** The horn of a ferry that casts off: one long, low note. */
  function shipHorn(audio: AudioContext, into: AudioNode): void {
    for (const hz of [147, 220]) tone(audio, 'sawtooth', hz, hz * 0.98, 0.16, 1.3, { into, attack: 0.08, release: 0.3 });
  }

  /** The horn of barges that are on their way: two shorter notes, lower than that of the ferry. */
  function bargeHorn(audio: AudioContext, into: AudioNode): void {
    for (const at of [0, 0.75]) {
      for (const hz of [98, 131]) tone(audio, 'sawtooth', hz, hz * 0.98, 0.18, 0.55, { into, at, attack: 0.06, release: 0.15 });
    }
  }

  /** A can emptied into the tank: three notes going up. */
  function refill(audio: AudioContext): void {
    const into = bus(audio);
    [523, 784, 1047].forEach((hz, i) => {
      tone(audio, 'triangle', hz, hz * 1.12, 0.2, 0.14, { into, at: i * 0.08 });
    });
    rumble(audio, 1800, 0.12, 0.25, { into, attack: 0.1 }, 'bandpass');
  }

  /** A fuel tank bursts: the clang of its sheet, and the fuel catching. */
  function tankBurst(audio: AudioContext): void {
    const into = bus(audio);
    tone(audio, 'square', 520, 180, 0.18, 0.12, { into });
    rumble(audio, 2600, 0.4, 0.06, { into }, 'highpass');
    rumble(audio, 500, 0.6, 0.45, { into, at: 0.03, attack: 0.06 });
    tone(audio, 'sine', 110, 40, 0.35, 0.4, { into, at: 0.03 });
  }

  /** Water under pressure: a hydrant bursts with a knock and hisses, its jet drops off. */
  function hiss(audio: AudioContext, into: AudioNode): void {
    tone(audio, 'square', 340, 150, 0.12, 0.08, { into });
    rumble(audio, 2400, 0.3, 1.1, { into, at: 0.02, attack: 0.05, release: 0.6 }, 'highpass');
    rumble(audio, 900, 0.16, 0.8, { into, at: 0.02, attack: 0.08, release: 0.4 }, 'bandpass');
  }

  /** Something hot goes out in water. */
  function fizzle(audio: AudioContext): void {
    rumble(audio, 3200, 0.2, 0.35, { into: bus(audio), attack: 0.03, release: 0.25 }, 'highpass');
  }

  /** A long hazard sound goes through this bus until `until` of the audio clock. */
  function lasts(into: GainNode, until: number): void {
    hazards.set(into, Math.max(hazards.get(into) ?? 0, until));
  }

  /** A hazard sound, through the scene's bus unless it is given one of its own. */
  function hazard(audio: AudioContext, run: (audio: AudioContext, into: AudioNode) => void,
    into: GainNode = (sceneBus ??= bus(audio))): void {
    lastStop = 0;
    run(audio, into);
    // Each source reads the clock anew, so only the stops as scheduled tell when the last one ends.
    lasts(into, lastStop);
  }

  /** Shells on their way down: a whistle that falls until they strike, when they are seen to. */
  function shellsFall(audio: AudioContext, into: AudioNode): void {
    tone(audio, 'sine', 2100, 420, 0.22, 1.2, { into, attack: 0.5, release: 0.08 });
    tone(audio, 'sine', 1900, 380, 0.12, 1.15, { into, at: 0.05, attack: 0.5, release: 0.08 });
    rumble(audio, 1600, 0.18, 1, { into, at: 0.2, attack: 0.9, release: 0.05 }, 'bandpass');
  }

  /** Three rockets go up and burst one after the other, each with a crackle after it. */
  function fireworksRun(audio: AudioContext, into: AudioNode): void {
    for (let i = 0; i < 3; i++) {
      const up = i * 0.2;
      tone(audio, 'sine', 700, 1900 + i * 150, 0.12, 0.6, { into, at: up, attack: 0.1, release: 0.05 });
      rumble(audio, 500, 0.45, 0.35, { into, at: up + 0.6 });
      for (let k = 0; k < 4; k++) rumble(audio, 4200, 0.12, 0.03, { into, at: up + 0.75 + k * 0.09 }, 'highpass');
    }
  }

  /** The train goes by: its weight on the rails, and the wheels over the joints. */
  function trainRun(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 260, 0.6, 1, { into, attack: 0.3, release: 0.2 });
    rumble(audio, 260, 0.55, 1, { into, at: 0.75, attack: 0.15 });
    tone(audio, 'sawtooth', 58, 44, 0.2, 1.7, { into, attack: 0.3, release: 0.4 });
    for (let i = 0; i < 9; i++) {
      for (const at of [i * 0.18, i * 0.18 + 0.05]) rumble(audio, 1400, 0.22, 0.03, { into, at }, 'bandpass');
    }
  }

  /** A tram's bell, struck twice and twice again by a foot on the pedal. */
  function tramBell(audio: AudioContext, into: AudioNode): void {
    for (const at of [0, 0.16, 0.55, 0.71]) {
      tone(audio, 'sine', 1318, 1312, 0.26, 0.45, { into, at });
      tone(audio, 'sine', 3560, 3540, 0.09, 0.22, { into, at });
      rumble(audio, 4200, 0.08, 0.02, { into, at }, 'highpass');
    }
  }

  /** The tram goes by: the hum of its motors, lighter than a train, and its few wheels over the joints. */
  function tramRun(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 340, 0.4, 1, { into, attack: 0.3, release: 0.2 });
    rumble(audio, 340, 0.35, 0.9, { into, at: 0.7, attack: 0.15, release: 0.3 });
    tone(audio, 'triangle', 150, 118, 0.16, 1.6, { into, attack: 0.3, release: 0.4 });
    for (const at of [0.25, 0.33, 0.75, 0.83, 1.2, 1.28]) rumble(audio, 1700, 0.18, 0.03, { into, at }, 'bandpass');
  }

  /** Small engines that start off at a green light. */
  function revs(audio: AudioContext): void {
    const into = bus(audio);
    [0, 0.18, 0.34].forEach((at, i) => {
      tone(audio, 'sawtooth', 92 + i * 14, 210 + i * 22, 0.09, 0.5, { into, at, attack: 0.05, release: 0.15 });
    });
  }

  /** The swarm goes by: a buzz of many small engines, none quite in tune, that falls as they pass. */
  function scootersRun(audio: AudioContext, into: AudioNode): void {
    [168, 181, 203, 226].forEach((hz, i) => {
      tone(audio, 'sawtooth', hz, hz * 0.8, 0.07, 1.4, { into, at: i * 0.07, attack: 0.35, release: 0.45 });
    });
    rumble(audio, 900, 0.16, 1, { into, at: 0.2, attack: 0.4, release: 0.4 }, 'bandpass');
  }

  const BREAKS: Record<Breaking, (audio: AudioContext, into: AudioNode) => void> = {
    /** A soft crunch underfoot. */
    runOver(audio, into) {
      rumble(audio, 900, 0.22, 0.1, { into });
      tone(audio, 'triangle', 210, 90, 0.14, 0.08, { into });
    },
    /** A light puff apart. */
    blast(audio, into) {
      rumble(audio, 2200, 0.2, 0.14, { into, attack: 0.01 }, 'bandpass');
    },
    /** Dry leaves catching. */
    fire(audio, into) {
      [0, 0.05, 0.12].forEach((at) => rumble(audio, 3200, 0.14, 0.04, { into, at }, 'highpass'));
    },
  };

  function breaking(audio: AudioContext, events: SimEvent[]): void {
    for (const e of events) {
      if (e.type !== 'sceneryBroken') continue;
      const way = breakingOf(e.cause);
      if (audio.currentTime < (brokenUntil.get(way) ?? 0)) continue;
      brokenUntil.set(way, audio.currentTime + BREAKING_GAP);
      BREAKS[way](audio, bus(audio));
    }
  }

  /** One stroke of the bell; a second turn that begins at once tolls after it. */
  function toll(audio: AudioContext, pitch: number): { into: AudioNode; at: number } {
    const into = bus(audio);
    const at = Math.max(0, nextToll - audio.currentTime);
    nextToll = audio.currentTime + at + TOLL;
    tone(audio, 'sine', pitch, pitch * 0.995, 0.3, TOLL, { into, at });
    tone(audio, 'sine', pitch * 2.76, pitch * 2.75, 0.08, TOLL * 0.5, { into, at });
    return { into, at };
  }

  /** A stroke of a clock tower: that of the bell, deeper, with a hum under it. */
  function strike(audio: AudioContext, pitch: number): void {
    const when = toll(audio, pitch);
    tone(audio, 'triangle', pitch / 2, pitch / 2, 0.18, TOLL, when);
  }

  /** One of the two tunes, by chance, as a chime; not again before it has ended. */
  function truckTune(audio: AudioContext): void {
    if (audio.currentTime < tuneUntil) return;
    const { unit, notes } = Math.random() < 0.5 ? TUNES.elise : TUNES.prayer;
    const into = (tuneBus = bus(audio));
    tuneNotes = [];
    let at = 0;
    lastStop = 0;
    for (const [note, units] of notes) {
      const seconds = units * unit;
      if (note !== '-') {
        tuneNotes.push(
          tone(audio, 'triangle', hzOf(note), hzOf(note), 0.4, seconds, { into, at }),
          tone(audio, 'square', hzOf(note), hzOf(note), 0.075, seconds, { into, at }),
        );
      }
      at += seconds;
    }
    tuneUntil = audio.currentTime + at;
    lasts(into, lastStop);
  }

  /** The match is over: a tune under way fades out, and none starts before the next 'hush'. */
  function cutTune(): void {
    tuneUntil = Infinity;
    if (!ctx || !tuneBus) return;
    const end = ctx.currentTime + TUNE_FADE;
    tuneBus.gain.setValueAtTime(1, ctx.currentTime);
    tuneBus.gain.exponentialRampToValueAtTime(0.001, end);
    // Also those that have yet to begin, which then are never heard.
    for (const note of tuneNotes) note.stop(end);
    hazards.delete(tuneBus);
    tuneBus = null;
    tuneNotes = [];
  }

  /** A jet passing over: a low roar and a whine that falls, which swell to the middle of the pass and fade. */
  function jet(audio: AudioContext): void {
    if (audio.currentTime < jetUntil) return;
    const into = (jetBus = bus(audio));
    const swell = { into, attack: JET_SECONDS / 2 };
    jetSources = [[320, 0.7], [1100, 0.12]].map(([cutoff, level]) => {
      const source = audio.createBufferSource();
      source.buffer = noise;
      source.loop = true; // the pass is longer than the noise there is
      const filter = audio.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoff;
      source.connect(filter);
      filter.connect(envelope(audio, level, JET_SECONDS, swell));
      count(source, into);
      source.start();
      source.stop(audio.currentTime + JET_SECONDS);
      return source;
    });
    lastStop = 0;
    jetSources.push(tone(audio, 'sawtooth', 96, 62, 0.07, JET_SECONDS, swell)); // the last to stop
    jetUntil = audio.currentTime + JET_SECONDS;
    lasts(into, lastStop);
  }

  /** A jet under way fades out, and another may be heard. */
  function cutJet(): void {
    if (!ctx || !jetBus) return;
    const end = ctx.currentTime + TUNE_FADE;
    jetBus.gain.setValueAtTime(1, ctx.currentTime);
    jetBus.gain.exponentialRampToValueAtTime(0.001, end);
    for (const source of jetSources) source.stop(end);
    hazards.delete(jetBus);
    jetBus = null;
    jetSources = [];
    jetUntil = 0;
  }

  /** The bell strikes the ground, cracked: it no longer rings true. */
  function clang(audio: AudioContext): void {
    const into = bus(audio);
    rumble(audio, 3000, 0.3, 0.08, { into }, 'highpass');
    tone(audio, 'square', 311, 297, 0.16, 0.7, { into });
    tone(audio, 'triangle', 447, 415, 0.2, 0.6, { into });
    tone(audio, 'sine', 1193, 1150, 0.1, 0.35, { into });
  }

  /** A bridge or a vehicle goes into the water: the splash, and the gurgle after it. */
  function plunge(audio: AudioContext, into: AudioNode): void {
    splash(audio, into);
    rumble(audio, 420, 0.5, 0.7, { into, at: 0.1, attack: 0.1 });
    for (let i = 0; i < 5; i++) tone(audio, 'sine', 170 + (i % 3) * 60, 300 + (i % 3) * 70, 0.12, 0.09, { into, at: 0.5 + i * 0.13 });
  }

  /** The bell of a bridge that is to open: six quick strokes. */
  function alarm(audio: AudioContext, into: AudioNode): void {
    for (let i = 0; i < 6; i++) {
      tone(audio, 'sine', 880, 876, 0.24, 0.32, { into, at: i * 0.24 });
      tone(audio, 'sine', 2429, 2420, 0.07, 0.16, { into, at: i * 0.24 });
    }
  }

  /** The halves of a bridge going up or down: a low motor, and the teeth of its gear. */
  function winch(audio: AudioContext, into: AudioNode): void {
    tone(audio, 'sawtooth', 62, 70, 0.14, 1.7, { into, attack: 0.2, release: 0.3 });
    for (let i = 0; i < 11; i++) rumble(audio, 700, 0.16, 0.05, { into, at: 0.1 + i * 0.15 }, 'bandpass');
  }

  /** Wind that rises and falls, with the sand in it. */
  function gust(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 420, 0.4, 2.4, { into, attack: 0.9, release: 1 }, 'bandpass');
    rumble(audio, 900, 0.22, 1.8, { into, at: 0.5, attack: 0.7, release: 0.8 }, 'bandpass');
    rumble(audio, 5200, 0.07, 2.2, { into, attack: 0.8, release: 0.9 }, 'highpass');
  }

  /** Jets of water going up: a hiss that swells, over a low rush. */
  function jets(audio: AudioContext, into: AudioNode): void {
    rumble(audio, 2600, 0.24, 2, { into, attack: 0.5, release: 0.9 }, 'highpass');
    rumble(audio, 500, 0.3, 1.8, { into, at: 0.1, attack: 0.4, release: 0.8 });
  }

  /** A long sound of the map as a voice: through a bus of its own, and the music makes room for it. */
  const long = (run: (audio: AudioContext, into: AudioNode) => void) => (
    (audio: AudioContext) => hazard(audio, run, bus(audio))
  );

  const VOICES = {
    plunge: long(plunge),
    alarm: long(alarm),
    winch: long(winch),
    horn: long(horn),
    shipHorn: long(shipHorn),
    bargeHorn: long(bargeHorn),
    tramBell: long(tramBell),
    revs,
    refill,
    tankBurst,
    hiss: long(hiss),
    fizzle,
    fire(audio: AudioContext) {
      tone(audio, 'square', 180, 50, 0.5, 0.18);
      rumble(audio, 1800, 0.6, 0.2);
    },
    hit(audio: AudioContext) {
      tone(audio, 'triangle', 420, 110, 0.7, 0.15);
    },
    beam(audio: AudioContext) {
      tone(audio, 'sawtooth', 1400, 200, 0.4, 0.45);
    },
    breakdown,
    thunder,
    buzz,
    shing,
    thunk,
    ring,
    gust: long(gust),
    jets: long(jets),
    crash,
  };

  const VOICE_OF: Partial<Record<SimEvent['type'], keyof typeof VOICES>> = {
    fired: 'fire', damage: 'hit', beam: 'beam', breakdown: 'breakdown',
    shock: 'thunder', paralysed: 'buzz',
    split: 'shing', swordLanded: 'thunk', swordBroken: 'ring',
    trainAnnounced: 'horn', fuelTaken: 'refill', fuelBroken: 'tankBurst', spanFell: 'plunge',
    bridgeAnnounced: 'alarm', bridgeOpened: 'winch', bridgeClosed: 'winch', boatSunk: 'plunge',
    dropStage: 'ring', bargesAnnounced: 'bargeHorn', stackGone: 'plunge', hydrantBurst: 'hiss', shotLost: 'fizzle', helicopterDown: 'crash',
  };

  /** What a map lets come is heard as it is told of and as it begins. */
  const SPELL_VOICE: Record<SpellKind, keyof typeof VOICES> = { storm: 'gust', fountain: 'jets' };

  /** The context to play on, if anything of the match may sound now. */
  const audible = (): AudioContext | null => (!silent() && (ctx?.state === 'running' || waking) ? ctx : null);
  /** The same for the buttons. */
  const audibleFront = (): AudioContext | null => (!silent() && front?.state === 'running' ? front : null);

  /** Short notes, each with a fainter partial out of tune above it: the ring of metal. */
  function medal(audio: AudioContext, level: number): void {
    const into = bus(audio);
    const [loud, notes] = MEDALS[Math.min(Math.max(level, 1), MEDALS.length) - 1];
    notes.forEach((hz, i) => {
      const at = i * 0.09;
      const seconds = i === notes.length - 1 ? 0.34 : 0.16;
      tone(audio, 'triangle', hz, hz, loud, seconds, { at, into });
      tone(audio, 'sine', hz * 2.76, hz * 2.76, loud * 0.3, seconds * 0.7, { at, into });
    });
    if (level < MEDALS.length) return;
    [3136, 3520, 4186, 3520].forEach((hz, i) => tone(audio, 'sine', hz, hz, 0.07, 0.12, { at: 0.36 + i * 0.07, into }));
  }

  /**
   * Percussive or bare, so as not to clash with the phrase the music plays at the same time: the
   * sparkles are notes of F major, which the victory phrase begins in; the thud and ticks have no key.
   */
  function outcome(audio: AudioContext, result: 'won' | 'lost' | 'none', awards: number): void {
    const into = bus(audio);
    if (result === 'won') {
      rumble(audio, 4500, 0.2, 0.9, { attack: 0.22, into }, 'highpass');
      [2794, 3520, 4186].forEach((hz, i) => tone(audio, 'sine', hz, hz, 0.08, 0.25, { at: 0.2 + i * 0.11, into }));
    } else if (result === 'lost') {
      tone(audio, 'sine', 100, 38, 0.6, 0.6, { into });
      rumble(audio, 220, 0.3, 0.35, { into });
    } else {
      // An open fifth, neither glad nor sad.
      tone(audio, 'sine', 523, 523, 0.14, 0.5, { attack: 0.03, into });
      tone(audio, 'sine', 784, 784, 0.08, 0.5, { attack: 0.03, into });
    }
    for (let i = 0; i < Math.min(awards, MOST_TICKS); i++) {
      rumble(audio, 6000, 0.08, 0.035, { at: 0.2 + i * TICK_GAP, into }, 'highpass');
    }
  }

  /** A press: about 40 ms of it, but for the sweep of a reset, the page of the guide and the chime of the awards. */
  function press(audio: AudioContext, kind: NonNullable<ReturnType<typeof toneOf>>): void {
    const into = frontOut!;
    if (kind === 'click') tone(audio, 'triangle', 950, 620, 0.18, 0.04, { into });
    else if (kind === 'confirm') {
      tone(audio, 'triangle', 1050, 1050, 0.16, 0.05, { into });
      tone(audio, 'sine', 1575, 1575, 0.12, 0.07, { into });
    } else if (kind === 'back') tone(audio, 'triangle', 420, 290, 0.2, 0.05, { into });
    else if (kind === 'sweep') {
      tone(audio, 'sine', 320, 70, 0.3, 0.3, { into });
      rumble(audio, 600, 0.2, 0.3, { into, attack: 0.08 });
    }
    else if (kind === 'page') {
      rumble(audio, 2600, 0.12, 0.08, { into, attack: 0.03 }, 'bandpass');
      rumble(audio, 4200, 0.08, 0.07, { into, at: 0.07, attack: 0.015 }, 'bandpass');
    } else if (kind === 'chime') {
      press(audio, 'click');
      tone(audio, 'sine', 2637, 2637, 0.06, 0.2, { into, at: 0.04 });
      tone(audio, 'sine', 3520, 3520, 0.04, 0.24, { into, at: 0.11 });
    }
    else tone(audio, 'square', 1900, 1700, 0.07, 0.018, { into });
  }

  /** A lift of the finger that the menus may yet ignore: it waits for its click, which they stop if they do. */
  let held: { button: HTMLButtonElement; kind: NonNullable<ReturnType<typeof toneOf>> } | null = null;
  // Not captured: the button has acted by now, so turning the sound on is heard and turning it off not.
  function pressed(event: Event): void {
    const button = (event.target as Element | null)?.closest?.('button') as HTMLButtonElement | null | undefined;
    // A touch is heard as the finger lifts, which a second finger gets no click for; a key only clicks.
    if (event.type === 'click' && (event as MouseEvent).detail !== 0) {
      const waited = held?.button === button ? held : null;
      held = null;
      const audio = waited && audibleFront();
      if (audio) press(audio, waited.kind);
      return;
    }
    if (event.type === 'pointerup') held = null;
    const audio = audibleFront();
    if (!audio || !button || button.disabled || ignored(button)) return;
    if (event.type === 'pointerup') {
      const release = event as PointerEvent;
      if (!endsPress(release)) return; // dropped as something covered the button: it has not acted
      const r = restingBounds(button);
      // A button that hid itself as it acted has no box left to be outside of.
      const gone = r.right === r.left;
      if (release.button !== 0 || (!gone && !isReleasedOn(button, release))) return;
    }
    const kind = toneOf(button);
    if (!kind) return;
    // Prevented: maybe the second one of a double tap, which only the time of its click settles.
    if (!event.defaultPrevented) press(audio, kind);
    else if (event.type === 'pointerup') held = { button, kind };
  }
  for (const type of ['pointerup', 'click']) root?.addEventListener(type, pressed);

  return {
    drive(side, motion) {
      const audio = audible();
      if (audio && motion === 'skid') {
        rumble(audio, 1600, 0.16, 0.25, { attack: 0.03 }, 'bandpass');
        return;
      }
      const voice = voices.get(side);
      if (!audio || !motion || motion === 'skid' || document.hidden) return park(side);
      if (voice?.id !== motion.id) {
        park(side);
        start(audio, side, motion);
      } else if (Math.abs(voice.speed - motion.speed) > 0.2) {
        voice.speed = motion.speed;
        voice.master.gain.setTargetAtTime(loudness(side, motion.speed), audio.currentTime, FADE);
        for (const [osc, hz] of voice.pitched) osc.frequency.setTargetAtTime(pitch(hz, motion.speed), audio.currentTime, FADE);
      }
    },
    medal(level) {
      const audio = audible();
      if (audio) medal(audio, level);
    },
    outcome(result, awards = 0) {
      cutTune();
      cutJet();
      jetUntil = Infinity; // none before the next 'hush'
      const audio = audible();
      if (audio) outcome(audio, result, awards);
    },
    hold(on) {
      if (on === stopped) return;
      stopped = on;
      waking = false;
      if (!ctx || ctx.state === 'closed') return;
      if (on) return void ctx.suspend().catch(() => {});
      // Asked also while it still runs: it may be about to stop. A refusal leaves it to the next gesture.
      waking = true;
      const settle = () => (waking = false);
      ctx.resume().then(settle, settle);
    },
    dispose() {
      for (const type of ['pointerup', 'click']) root?.removeEventListener(type, pressed);
    },
    play(events, scene, shooter, place) {
      const audio = audible();
      if (!audio) return;
      const wanted = new Set<keyof typeof VOICES>();
      let launch = shooter;
      for (const e of events) {
        let voice = VOICE_OF[e.type];
        // The beam has a sound of its own as it leaves.
        if (e.type === 'fired' && e.shell === 'beam') {
          voice = undefined;
          launch = undefined;
        }
        if (e.type === 'trainAnnounced' && e.kind) voice = e.kind === 'tram' ? 'tramBell' : 'revs';
        if (e.type === 'ferryMoved' && e.leaves) voice = 'shipHorn';
        if (e.type === 'damage' && e.cause === 'drowned') voice = 'plunge';
        if (e.type === 'shotLost' && e.fountain) voice = 'plunge';
        if (e.type === 'spell' && e.stage !== 'over') voice = SPELL_VOICE[e.kind];
        // Burn ticks have no hit sound of their own.
        if (voice && !(e.type === 'damage' && e.cause === 'burn')) wanted.add(voice);
      }
      if (launch && wanted.delete('fire')) LAUNCHES[launch](audio);
      if (scene === 'windUp') {
        retire(shotBus);
        shotBus = bus(audio);
        if (shooter) WIND_UPS[shooter]?.(audio, shotBus);
      } else if (scene) {
        if (scene.endsWith('Strike')) {
          wanted.delete('hit');
        }
        if (scene.endsWith('Rise')) retire(sceneBus);
        sceneBus ??= bus(audio);
        SCENES[scene](audio, sceneBus);
      }
      for (const voice of wanted) VOICES[voice](audio);
      breaking(audio, events);
      // The strike of a scene stands for the blast.
      if (!(scene && scene !== 'windUp' && scene.endsWith('Strike'))) impacts(audio, events, place);
      const cells = events.reduce((sum, e) => sum + (e.type === 'collapse' || e.type === 'buildingBitten' || e.type === 'spanFell' || e.type === 'slabFell' ? e.cells.length : e.type === 'dropStage' ? DROP_WEIGHT : 0), 0);
      // One that only cracks sounds like the smallest of them.
      if (cells > 0 || events.some((e) => e.type === 'buildingHit' || e.type === 'buildingBitten' || e.type === 'spanHit' || e.type === 'slabHit')) collapse(audio, Math.max(cells, 1));
    },
    effect(name) {
      if (name === 'hush') {
        quiet();
        for (const node of [...buses.keys()]) retire(node);
        burningUntil = thunderUntil = thunkUntil = ringUntil = nextPop = nextTick = nextToll = tuneUntil = jetUntil = 0;
        brokenUntil.clear();
        return;
      }
      const audio = audible();
      if (!audio) return;
      switch (name) {
        case 'deflect':
          return deflect(audio, (sceneBus ??= bus(audio)));
        case 'shotDown':
          return shotDown(audio, (sceneBus ??= bus(audio)));
        case 'fuse':
          if (audio.currentTime < nextTick) return;
          nextTick = audio.currentTime + 0.18;
          return rumble(audio, 5000, 0.12, 0.09, {}, 'highpass');
        case 'crackle':
          zap(audio, 0, 0.2);
          zap(audio, 0.11, 0.12);
          zap(audio, 0.24, 0.16);
          return;
        case 'splitStart':
          // The scene that caused it makes room.
          sceneBus?.gain.setValueAtTime(1, audio.currentTime);
          sceneBus?.gain.exponentialRampToValueAtTime(DUCKED, audio.currentTime + 0.2);
          if (sceneBus) hazards.delete(sceneBus); // and the music need not make room for what is faded
          sceneBus = null;
          retire(wreckBus);
          wreckBus = bus(audio);
          return rattle(audio, wreckBus);
        case 'splitBurst':
          return burst(audio, (wreckBus ??= bus(audio)));
        case 'shellsFall':
          return hazard(audio, shellsFall);
        case 'trainRun':
          return hazard(audio, trainRun);
        case 'tramRun':
          return hazard(audio, tramRun);
        case 'scootersRun':
          return hazard(audio, scootersRun);
        case 'tollHigh':
          return void toll(audio, TOLL_HIGH);
        case 'tollLow':
          return void toll(audio, TOLL_LOW);
        case 'strikeHigh':
          return strike(audio, STRIKE_HIGH);
        case 'strikeLow':
          return strike(audio, STRIKE_LOW);
        case 'clang':
          return clang(audio);
        case 'truckTune':
          return truckTune(audio);
        case 'jet':
          return jet(audio);
        case 'fireworksRun':
          return hazard(audio, fireworksRun);
      }
    },
    hazardSounding() {
      // Not `audible()`: a context that has yet to go on again is not heard.
      if (silent() || stopped || ctx?.state !== 'running') return false;
      for (const until of hazards.values()) if (ctx.currentTime < until) return true;
      return false;
    },
    burning(on) {
      const audio = audible();
      if (!on || !audio || document.hidden) return douse();
      fire ??= kindle(audio);
    },
    rotor(on) {
      const audio = audible();
      if (!on || !audio || document.hidden) return land();
      blades ??= chop(audio);
    },
    muted: () => muted,
    setMuted(value) {
      muted = value;
      if (value) quiet();
      // What is already scheduled goes quiet with it, over some 30 ms so as not to click.
      setMaster(0.01);
      setAudible('effects', !silent());
      store(MUTE_KEY, value ? '1' : '0');
    },
    volume: () => volume,
    setVolume(value) {
      volume = value;
      if (value === 0) quiet();
      setMaster(0.02);
      setAudible('effects', !silent());
      store(VOLUME_KEY, String(value));
    },
    sample() {
      const audio = audibleFront();
      if (audio) tone(audio, 'triangle', 520, 780, 0.6, 0.18, { into: frontOut! });
    },
  };
}
