// Background music, composed for this game and played by a small step sequencer on the audio clock.
// Also what the two audio settings, effects (sound.ts) and music, have in common.
import type { MapId } from '../contract';

// ---------- settings ----------

/** At the top of the slider, on the scale of the effects' master gain. */
const MUSIC_LEVEL = 0.35;
/** 60% of the slider is 0.36 of the level: a quarter of the effects' master gain. */
export const MUSIC_VOLUME = 60;
const MUSIC_KEY = 'raf-music';
const MUSIC_VOLUME_KEY = 'raf-music-volume';

/** The gain of a slider at 0 to 100, so that equal steps sound about equal. */
export const gainOf = (volume: number): number => (volume / 100) ** 2;

export function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: the defaults
  }
}

export function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked: the setting lasts for this visit only
  }
}

export function loadVolume(key: string, otherwise: number): number {
  const stored = load(key) ?? '';
  return /^\d{1,3}$/.test(stored) && Number(stored) <= 100 ? Number(stored) : otherwise;
}

const audible = { effects: false, music: false };

/**
 * iOS mutes Web Audio while the ring/silent switch is on silent, unless the page says
 * it is playing media (Safari 16.4 and later). With all off, it leaves other apps' music alone.
 */
export function setAudible(part: keyof typeof audible, on: boolean): void {
  audible[part] = on;
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = audible.effects || audible.music ? 'playback' : 'ambient';
}

// ---------- the pieces ----------

export const BAR = 16; // steps

/**
 * Bars are separated by `|`. A lead note is a name, an octave and its length in steps (`F#4/3`, two
 * when left out), `-` a rest. Every bar has one chord; the other parts repeat a bar of 16 steps:
 * bass R root, 5 fifth, 8 octave; beat k kick, s snare; hat h.
 */
export interface Section {
  chords: string;
  lead: string;
  bass: string;
  beat: string;
  hat: string;
}

export interface Piece {
  /** Beats of four steps a minute. */
  bpm: number;
  wave: OscillatorType;
  sections: Section[];
  /** Takes the place of the drums while the match is tense, with a fast arpeggio over the chord. */
  tense?: { beat: string; hat: string };
  /** Played once instead of round and round. */
  once?: boolean;
}

const NONE = '................';
const CALM = { bass: 'R...5...R...5.8.', beat: 'k...s...k...s...', hat: '..h...h...h...h.' };
const DRIVE = { bass: 'R.RR..R.5.R.8.R.', beat: 'k...s..kk...s...', hat: 'h.h.h.h.h.h.h.h.' };
const PUSH = { bass: 'R..R..R.R..R..8.', beat: 'k.k.s...k.k.s..s', hat: 'h.hhh.h.h.hhh.h.' };
const HALF = { bass: 'R.......R.....5.', beat: 'k.......s.......', hat: 'h...h...h...h...' };
const TENSE = { beat: 'k..ks..kk.k.s.ss', hat: 'hhhhhhhhhhhhhhhh' };

const STROLL = 'B4 D5 - B4 G4/4 A4 B4 | G4/6 E4 G4 A4 B4/4 | C5 E5 - C5 G4/4 C5 D5 | A4/6 F#4 A4/4 -/4'
  + '| B4 D5 - G5 F#5/4 E5 D5 | D5/6 B4 F#4 A4 B4/4';
const SIEGE = 'A4/3 A4 E4/3 A4 B4 C5/4 | B4/3 G4/3 E4 A4/8 | C5/3 C5 A4/3 C5 D5 E5/4 | D5/3 B4/3 G4 D5/6 -'
  + '| E5/3 E5 C5/3 A4 C5 E5/4 | D5/3 C5/3 B4 C5/4 A4/4';
const GALLOP = 'D5/4 A4 D5 F5/3 E5/3 D5 | E5/4 C5 G4 C5/8 | D5/4 Bb4 D5 F5/3 G5/3 F5 | E5/3 F5/3 E5 C5/6 -'
  + '| A5/4 F5 D5 F5/3 E5/3 D5 | G5/4 E5 C5 E5/8';
const MARCH = 'G4/3 G4/3 C5 E5/4 D5 C5 | E5/3 D5/3 C5 G4/8 | F4/3 F4/3 Bb4 D5/4 C5 Bb4 | C5/3 A4/3 F4 C5/6 -'
  + '| G4/3 C5/3 E5 G5/4 E5 C5 | Bb4/3 Eb5/3 F5 G5/8';

/** G major, 24 bars. */
export const MENU: Piece = {
  bpm: 104,
  wave: 'triangle',
  sections: [
    { ...CALM, chords: 'G Em C D G Bm C D', lead: `${STROLL} | E5 D5 C5 E5 D5 C5 A4 C5 | D5/8 - A4 B4 C5` },
    {
      ...CALM,
      bass: 'R.....R.5...R...',
      chords: 'Em C G D Em C Am D',
      lead: 'E5/4 B4/4 G4 A4 B4/4 | C5/3 D5/3 E5 G5/8 | D5/4 B4/4 G4 B4 D5/4 | C5/3 B4/3 A4 F#4/8'
        + '| G5/4 E5/4 B4 E5 F#5/4 | G5/3 F#5/3 E5 C5/8 | A4 C5 E5 C5 D5/4 C5/4 | A4/3 B4/3 C5 D5/6 -',
    },
    { ...CALM, chords: 'G Em C D G Bm C G', lead: `${STROLL} | E5 D5 C5 E5 G5/4 E5/4 | D5/4 B4/4 G4/6 -` },
  ],
};

/** 32 bars each: a tune, the tune with another end, a second tune and a thinner passage. */
export const BATTLES: Piece[] = [
  { // A minor
    bpm: 144,
    wave: 'square',
    tense: TENSE,
    sections: [
      { ...DRIVE, chords: 'Am Am F G Am Am F E', lead: `${SIEGE} | A4 C5 F5/4 E5 C5 A4/4 | B4/3 C5/3 B4 G#4/6 -` },
      { ...DRIVE, chords: 'Am Am F G Am Am G Am', lead: `${SIEGE} | D5 B4 G4 B4 D5 E5 G5 D5 | E5/3 D5/3 B4 A4/6 -` },
      {
        ...PUSH,
        chords: 'Dm Am Dm Am F C G E',
        lead: 'F5/4 D5 F5 A5/4 F5/4 | E5/4 C5 E5 A4/8 | D5/3 E5/3 F5 E5 D5 A4/4 | C5/3 B4/3 A4 E4/8'
          + '| A4/4 C5/4 F5 E5 C5/4 | G4/4 C5/4 E5 D5 C5/4 | B4 D5 G5/4 F5 D5 B4/4 | G#4/3 B4/3 E5 E5/8',
      },
      {
        ...HALF,
        chords: 'Am F Dm E Am F G E',
        lead: 'A5 - E5 - C5/4 A4/4 | A4 - C5 - F5/8 | A5 - F5 - D5/4 F5/4 | E5 - B4 - G#4/8'
          + '| A4 B4 C5 E5 A4 B4 C5 E5 | A4 C5 F5 A5 G5 F5 E5 C5 | D5/3 E5/3 D5 B4/4 G4/4 | G#4 B4 E5 B4 G#4/4 -/4',
      },
    ],
  },
  { // D minor, galloping
    bpm: 152,
    wave: 'square',
    tense: TENSE,
    sections: [
      {
        ...DRIVE,
        bass: 'R.RRR.RRR.RR5.55',
        chords: 'Dm C Bb C Dm C Gm A',
        lead: `${GALLOP} | Bb4 D5 G5 D5 F5/3 D5/3 Bb4 | A4/3 C#5/3 E5 A4/6 -`,
      },
      {
        ...DRIVE,
        bass: 'R.RRR.RRR.RR5.55',
        chords: 'Dm C Bb C Dm C Bb Dm',
        lead: `${GALLOP} | D5 F5 Bb5/4 A5 F5 D5/4 | E5/3 F5/3 E5 D5/6 -`,
      },
      {
        ...PUSH,
        chords: 'F C Gm Dm F C Bb A',
        lead: 'C5 F5 A5/4 G5 F5 C5/4 | E5 G5 C5/4 D5 E5 G4/4 | Bb4 D5 G5/4 F5 D5 Bb4/4 | A4/3 D5/3 E5 F5/8'
          + '| A5/3 G5/3 F5 C5/4 F5/4 | G5/3 F5/3 E5 C5/4 E5/4 | F5/3 D5/3 Bb4 D5 F5 G5/4 | E5/3 C#5/3 A4 E5/8',
      },
      {
        ...HALF,
        chords: 'Dm Dm Gm Gm Bb C A A',
        lead: 'D5 D5 - A4 C5 D5 -/4 | F5 F5 - D5 E5 F5 -/4 | G5 G5 - D5 F5 G5 -/4 | Bb5/4 A5/4 G5/4 D5/4'
          + '| F5 D5 Bb4 D5 F5 D5 Bb4 D5 | G5 E5 C5 E5 G5 E5 C5 E5 | A5/3 G5/3 E5 C#5/4 E5/4 | A4 C#5 E5 G5 A5/4 -/4',
      },
    ],
  },
  { // C major with borrowed chords, a cocky march
    bpm: 138,
    wave: 'square',
    tense: TENSE,
    sections: [
      {
        ...DRIVE,
        bass: 'R..R5...R..R5.8.',
        chords: 'C C Bb F C Eb F G',
        lead: `${MARCH} | A5/3 G5/3 F5 C5 D5 F5/4 | G5/3 F5/3 D5 B4/6 -`,
      },
      {
        ...DRIVE,
        bass: 'R..R5...R..R5.8.',
        chords: 'C C Bb F C Eb Bb C',
        lead: `${MARCH} | D5 F5 Bb5 F5 D5 C5 Bb4 D5 | E5/3 D5/3 E5 C5/6 -`,
      },
      {
        ...PUSH,
        chords: 'Am Em F C Am Em F G',
        lead: 'E5/6 C5 A4/4 C5/4 | B4/6 G4 E4/8 | C5/6 A4 F4/4 A4/4 | G4/3 C5/3 D5 E5/8'
          + '| A5/6 E5 C5/4 E5/4 | G5/6 E5 B4/8 | A4 C5 F5/4 E5 D5 C5/4 | D5/3 E5/3 F5 G5/8',
      },
      {
        ...HALF,
        chords: 'C Bb F C Ab Bb G G',
        lead: 'C5 C5 G4 C5 E5 - C5 - | Bb4 Bb4 F4 Bb4 D5 - Bb4 - | A4 A4 F4 A4 C5 - F5 - | E5 D5 C5 D5 E5/4 G5/4'
          + '| Eb5/4 C5/4 Ab4/4 C5/4 | F5/4 D5/4 Bb4/4 D5/4 | G5/3 F5/3 D5 G5/3 F5/3 D5 | B4 D5 F5 D5 G5/4 -/4',
      },
    ],
  },
];

/** F to C, 3.6 s. */
export const VICTORY: Piece = {
  bpm: 132,
  wave: 'square',
  once: true,
  sections: [{
    bass: 'R...R...5...8...', beat: 'k...k...k.k.ssss', hat: NONE,
    chords: 'F C', lead: 'A4 C5 F5 A5 G5/3 F5/3 E5 | G5/10 -/6',
  }],
};

/** A to D minor, 3.3 s. */
export const DEFEAT: Piece = {
  bpm: 144,
  wave: 'triangle',
  once: true,
  sections: [{
    bass: 'R.......5.......', beat: 'k.......k.......', hat: NONE,
    chords: 'A Dm', lead: 'A4/3 F4/3 G4 E4/4 C#4/4 | D4/12 -/4',
  }],
};

/** The same map always has the same piece, on both devices of a match between two humans. */
export function battleOf(map: MapId): Piece {
  let sum = 0;
  for (const letter of map) sum = sum * 31 + letter.charCodeAt(0);
  return BATTLES[sum % BATTLES.length];
}

// ---------- from the notation to notes ----------

/** Peak level, and seconds to rise and to die away; `sustain` is what is left of the level by then. */
const VOICES = {
  lead: { level: 0.32, attack: 0.008, release: 0.03, sustain: 0.55 },
  pad: { level: 0.09, attack: 0.12, release: 0.15, sustain: 0.9 },
  bass: { level: 0.5, attack: 0.008, release: 0.03, sustain: 0.6 },
  arp: { level: 0.12, attack: 0.005, release: 0.02, sustain: 0.4 },
  kick: { level: 0.7, attack: 0.002, release: 0.08, sustain: 0.9 },
  snare: { level: 0.35, attack: 0.002, release: 0.09, sustain: 0.8 },
  hat: { level: 0.12, attack: 0.002, release: 0.03, sustain: 0.8 },
};
type Voice = keyof typeof VOICES;
/** How long a stroke of the drums sounds, in seconds: less than any step, so that none overlap. */
const STROKES: Partial<Record<Voice, number>> = { kick: 0.095, snare: 0.095, hat: 0.04 };
const BASS_HOLD = 3; // steps

export interface Note {
  voice: Voice;
  /** MIDI number; 0 for the drums. */
  pitch: number;
  seconds: number;
  /** Heard only while the match is tense, or only while it is not. */
  only?: 'tense' | 'calm';
}

export interface Score {
  piece: Piece;
  /** Seconds of a step. */
  step: number;
  /** What begins at each step. */
  notes: Note[][];
}

const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const classOf = (name: string) => SEMITONES[name[0]] + (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0);
/** The lowest pitch of this class from `floor` up. */
const above = (floor: number, pitch: number) => floor + ((((pitch - floor) % 12) + 12) % 12);
const list = (text: string, by: string) => text.split(by).map((part) => part.trim());

export function compile(piece: Piece): Score {
  const step = 60 / piece.bpm / 4;
  const notes: Note[][] = [];
  const add = (at: number, voice: Voice, pitch: number, steps: number, only?: Note['only']) => {
    (notes[at] ??= []).push({ voice, pitch, seconds: STROKES[voice] ?? steps * step, only });
  };
  const drums = (at: number, beat: string, hat: string, only?: Note['only']) => {
    for (let i = 0; i < BAR; i++) {
      if (beat[i] !== '.') add(at + i, beat[i] === 'k' ? 'kick' : 'snare', 0, 1, only);
      if (hat[i] !== '.') add(at + i, 'hat', 0, 1, only);
    }
  };
  let start = 0;
  for (const section of piece.sections) {
    const bars = list(section.lead, '|');
    list(section.chords, ' ').forEach((name, bar) => {
      let at = start;
      for (const token of list(bars[bar], ' ')) {
        const [, pitch, octave, length] = /^(?:([A-G][#b]?)(\d)|-)(?:\/(\d+))?$/.exec(token)!;
        const steps = Number(length ?? 2);
        if (pitch) add(at, 'lead', 12 * (Number(octave) + 1) + classOf(pitch), steps);
        at += steps;
      }
      const root = classOf(name);
      const chord = [root, root + (name.endsWith('m') ? 3 : 4), root + 7];
      for (const pitch of chord) add(start, 'pad', above(55, pitch), BAR);
      for (let i = 0; i < BAR; i++) {
        const degree = section.bass[i];
        if (degree === '.') continue;
        let steps = 1;
        while (steps < BASS_HOLD && i + steps < BAR && section.bass[i + steps] === '.') steps++;
        add(start + i, 'bass', above(40, root) + (degree === '5' ? 7 : degree === '8' ? 12 : 0), steps);
      }
      drums(start, section.beat, section.hat, piece.tense && 'calm');
      if (piece.tense) {
        drums(start, piece.tense.beat, piece.tense.hat, 'tense');
        const low = above(67, root);
        const climb = [low, low + chord[1] - root, low + 7, low + 12];
        for (let i = 0; i < BAR; i++) add(start + i, 'arp', climb[i % 4], 1, 'tense');
      }
      start += BAR;
    });
  }
  return { piece, step, notes: Array.from({ length: start }, (_, at) => notes[at] ?? []) };
}

// ---------- the player ----------

export const LOOK_AHEAD = 0.3; // s
const TICK = 50; // ms
const LATE = 0.05; // s, after which a note that the timer missed is left out
export const CROSS_FADE = 0.8; // s
const PHRASE_FADE = 0.3; // s, from the battle to the phrase of the result
const CUT = 0.06; // s, when music is switched off
/** What is left of the music under a scene or a wind-up. */
export const DUCK = 0.35;
/** And under the long sound of a hazard of the map, which is fainter than a scene's. */
export const HAZARD_DUCK = 0.25;

/** A gain that moves in straight lines, from wherever it is. */
function createFader(audio: AudioContext, param: AudioParam, value: number) {
  let from = value;
  let to = value;
  let start = 0;
  let end = 0;
  param.setValueAtTime(value, audio.currentTime);
  /** `down` is how long it takes if that is a fall from where it is now. */
  return (next: number, seconds: number, down = seconds): void => {
    const now = audio.currentTime;
    from = now >= end ? to : from + ((to - from) * (now - start)) / (end - start);
    to = next;
    start = now;
    end = now + (next < from ? down : seconds);
    param.cancelScheduledValues(now);
    param.setValueAtTime(from, now);
    param.linearRampToValueAtTime(to, end);
  };
}

/** One piece being played; two at once during a cross-fade. */
interface Deck {
  score: Score;
  /** The audio clock at the first step, and the next step to schedule, counted on through the loops. */
  origin: number;
  next: number;
  tense: boolean;
  /** When it has faded away. */
  until: number;
  fade: (level: number, seconds: number) => void;
  bus: GainNode;
  /** Where the drums go in. */
  into: Partial<Record<Voice, AudioNode>>;
  /** Notes that sound or are about to, each with what takes it apart. */
  live: Map<AudioScheduledSourceNode, () => void>;
  closed: boolean;
}

export interface Music {
  /** Plays on this context from now on, through `out`; `noise` is what the drums are made of. */
  attach(audio: AudioContext, out: AudioNode, noise: AudioBuffer): void;
  menu(): void;
  battle(map: MapId): void;
  /** The phrase of the result, once; then the menu's music, or nothing. */
  result(won: boolean, menuAfter: boolean): void;
  /**
   * Every frame of a match: a scene or a wind-up is on, the match is close to its end, and a long hazard
   * sound is sounding. The music goes down to the lowest level that one of them asks for.
   */
  follow(ducked: boolean, tense: boolean, hazard?: boolean): void;
  on(): boolean;
  setOn(value: boolean): void;
  /** 0 to 100. */
  volume(): number;
  setVolume(value: number): void;
}

export function createMusic(): Music {
  let on = load(MUSIC_KEY) !== '0';
  let volume = loadVolume(MUSIC_VOLUME_KEY, MUSIC_VOLUME);
  let audio: AudioContext | null = null;
  let noise: AudioBuffer | null = null;
  let input: GainNode | null = null;
  let setLevel: Deck['fade'] = () => {};
  let setDuck: ReturnType<typeof createFader> = () => {};
  const scores = new Map<Piece, Score>();
  /** What fits the screen, whether it can be heard or not, and what follows a phrase. */
  let piece: Piece | null = null;
  let after: Piece | null = null;
  /** Where the piece goes on when it is heard again. */
  let bar = 0;
  let decks: Deck[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  /** What is left of the music just now. */
  let duckedTo = 1;
  let tense = false;

  const level = () => MUSIC_LEVEL * gainOf(volume);

  function release(deck: Deck): void {
    if (!deck.closed || deck.live.size > 0) return;
    deck.bus.disconnect();
    for (const node of Object.values(deck.into)) node.disconnect();
  }

  function play(deck: Deck, note: Note, at: number): void {
    const { level: peak, attack, release: fall, sustain } = VOICES[note.voice];
    const end = at + note.seconds;
    const gain = audio!.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + attack);
    gain.gain.linearRampToValueAtTime(peak * sustain, end - fall);
    gain.gain.linearRampToValueAtTime(0, end);
    gain.connect(deck.into[note.voice] ?? deck.bus);
    let source: AudioScheduledSourceNode;
    if (note.voice === 'snare' || note.voice === 'hat') {
      const hiss = audio!.createBufferSource();
      hiss.buffer = noise;
      source = hiss;
    } else {
      const osc = audio!.createOscillator();
      if (note.voice === 'kick') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(150, at);
        osc.frequency.exponentialRampToValueAtTime(48, end);
      } else {
        osc.type = note.voice === 'lead' ? deck.score.piece.wave : note.voice === 'arp' ? 'square' : 'triangle';
        osc.frequency.setValueAtTime(440 * 2 ** ((note.pitch - 69) / 12), at);
      }
      source = osc;
    }
    source.connect(gain);
    source.start(at);
    source.stop(end);
    const drop = () => {
      source.disconnect();
      gain.disconnect();
      deck.live.delete(source);
      release(deck);
    };
    deck.live.set(source, drop);
    source.onended = drop;
  }

  function schedule(deck: Deck, now: number): void {
    const { step, notes, piece: { once } } = deck.score;
    for (;;) {
      const at = deck.origin + deck.next * step;
      if (at >= Math.min(now + LOOK_AHEAD, deck.until) || (once && deck.next >= notes.length)) return;
      if (deck.next % BAR === 0) deck.tense = tense;
      if (at > now - LATE) {
        for (const note of notes[deck.next % notes.length]) {
          if (!note.only || (note.only === 'tense') === deck.tense) play(deck, note, Math.max(at, now));
        }
      }
      deck.next++;
    }
  }

  /** Lets nothing more of it be heard, within a moment while the clock runs. */
  function close(deck: Deck): void {
    deck.closed = true;
    if (audio!.state === 'running') {
      deck.fade(0, CUT);
      for (const source of deck.live.keys()) source.stop(audio!.currentTime + CUT);
    } else {
      for (const [source, drop] of deck.live) {
        source.stop();
        drop(); // nothing ends while the clock stands still
      }
    }
    release(deck);
  }

  function open(next: Piece, delay: number, seconds: number): void {
    let score = scores.get(next);
    if (!score) scores.set(next, (score = compile(next)));
    const bus = audio!.createGain();
    bus.connect(input!);
    const filter = (type: BiquadFilterType, hz: number) => {
      const node = audio!.createBiquadFilter();
      node.type = type;
      node.frequency.value = hz;
      node.connect(bus);
      return node;
    };
    const first = bar * BAR;
    const deck: Deck = {
      score,
      origin: audio!.currentTime + delay - first * score.step,
      next: first,
      tense: false,
      until: Infinity,
      fade: createFader(audio!, bus.gain, 0),
      bus,
      into: { snare: filter('bandpass', 1900), hat: filter('highpass', 6500) },
      live: new Map(),
      closed: false,
    };
    deck.fade(1, seconds);
    decks.push(deck);
  }

  function fadeOut(seconds: number): void {
    const end = audio!.currentTime + seconds;
    for (const deck of decks) {
      if (deck.until <= end) continue;
      deck.until = end;
      deck.fade(0, seconds);
    }
  }

  function pump(): void {
    const now = audio!.currentTime;
    for (const deck of decks) {
      const { step, notes, piece: { once } } = deck.score;
      if (once && deck.until === Infinity && now >= deck.origin + notes.length * step) {
        deck.until = now;
        piece = after;
        bar = 0;
        if (piece) open(piece, LATE, CROSS_FADE);
      }
      if (now >= deck.until) close(deck);
      else schedule(deck, now);
    }
    decks = decks.filter((deck) => !deck.closed);
    sync();
  }

  /** Starts or stops the timer, as music can be heard now or not. */
  function sync(): void {
    const can = audio?.state === 'running' && on && volume > 0 && !document.hidden && piece !== null;
    if (can === (timer !== null)) return;
    if (can) {
      open(piece!, LATE, CROSS_FADE);
      timer = setInterval(pump, TICK);
      return pump();
    }
    clearInterval(timer!);
    timer = null;
    const deck = decks.find((d) => d.until === Infinity);
    if (deck) {
      const played = (audio!.currentTime - deck.origin) / deck.score.step;
      bar = Math.max(0, Math.floor(played / BAR)) % (deck.score.notes.length / BAR);
    }
    decks.forEach(close);
    decks = [];
  }

  function change(next: Piece, then: Piece | null = null): void {
    follow(false, false); // what the last frame of a match has set
    after = then;
    if (piece === next) return;
    piece = next;
    bar = 0;
    // A phrase is heard in full from its first note, sooner than a hazard sound would let the music back;
    // where nothing plays yet, that note is at most LATE away.
    if (next.once) setDuck(1, timer ? PHRASE_FADE : LATE);
    if (!timer) return sync();
    const seconds = next.once ? PHRASE_FADE : CROSS_FADE;
    fadeOut(seconds);
    open(next, next.once ? PHRASE_FADE : LATE, next.once ? CUT : CROSS_FADE);
    pump();
  }

  function follow(duck: boolean, near: boolean, hazard = false): void {
    tense = near;
    const next = Math.min(duck ? DUCK : 1, hazard ? HAZARD_DUCK : 1);
    if (next === duckedTo) return;
    setDuck(next, 0.5, 0.15);
    duckedTo = next;
  }

  document.addEventListener('visibilitychange', sync);

  return {
    attach(context, out, hiss) {
      audio = context;
      noise = hiss;
      const master = audio.createGain();
      master.connect(out);
      setLevel = createFader(audio, master.gain, level());
      input = audio.createGain();
      input.connect(master);
      setDuck = createFader(audio, input.gain, duckedTo);
      setAudible('music', on && volume > 0);
      audio.onstatechange = sync;
      sync();
    },
    menu: () => change(MENU),
    battle: (map) => change(battleOf(map)),
    result: (won, menuAfter) => change(won ? VICTORY : DEFEAT, menuAfter ? MENU : null),
    follow,
    on: () => on,
    setOn(value) {
      on = value;
      store(MUSIC_KEY, value ? '1' : '0');
      if (audio) setAudible('music', on && volume > 0);
      sync();
    },
    volume: () => volume,
    setVolume(value) {
      volume = value;
      store(MUSIC_VOLUME_KEY, String(value));
      setLevel(level(), 0.05);
      if (audio) setAudible('music', on && volume > 0);
      sync();
    },
  };
}
