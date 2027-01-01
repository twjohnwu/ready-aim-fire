import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSound } from '../src/game/sound';

const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {} });
const node = () => ({
  gain: param(), frequency: param(), buffer: null, type: '', loop: false,
  connect() {}, start() {}, stop() {},
});

class FakeContext {
  static made: FakeContext[] = [];
  state = 'suspended';
  sampleRate = 8;
  currentTime = 0;
  destination = {};
  resumes = 0;
  oscillators = 0;
  constructor() {
    FakeContext.made.push(this);
  }
  resume() {
    this.resumes++;
    this.state = 'running';
    return Promise.resolve();
  }
  createOscillator() {
    this.oscillators++;
    return node();
  }
  createGain = node;
  createBufferSource = node;
  createBiquadFilter = node;
  createDynamicsCompressor = node;
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
}

function setup(stored: string | null = null) {
  FakeContext.made = [];
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const session = { type: 'auto' };
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('navigator', { audioSession: session });
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('localStorage', { getItem: () => stored, setItem() {} });
  const sound = createSound();
  const fire = () => sound.play([{ type: 'fired', side: 'player', shell: 'shell', proc: false }]);
  const gesture = (type = 'pointerup') => window.dispatchEvent(new Event(type));
  const show = (hidden: boolean) => {
    document.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  return { sound, fire, gesture, show, session };
}

describe('sound unlock', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('makes no context before a gesture', () => {
    const { fire, show } = setup();
    fire();
    show(false);
    expect(FakeContext.made).toHaveLength(0);
  });

  it('is unlocked by each kind of gesture, and then plays', () => {
    for (const type of ['pointerup', 'touchend', 'click', 'keydown']) {
      const { fire, gesture } = setup();
      gesture(type);
      fire();
      expect(FakeContext.made[0].state, type).toBe('running');
      expect(FakeContext.made[0].oscillators, type).toBe(1);
    }
  });

  it('resumes after an interruption, on return to the page or on the next gesture', () => {
    const { gesture, show } = setup();
    gesture();
    const audio = FakeContext.made[0];
    audio.state = 'interrupted';
    show(true);
    expect(audio.resumes).toBe(1);
    show(false);
    expect(audio.state).toBe('running');
    audio.state = 'suspended';
    gesture('touchend');
    expect(audio.resumes).toBe(3);
    gesture();
    expect(audio.resumes).toBe(3);
    expect(FakeContext.made.map(({ state }) => state)).toEqual(['running', 'running']); // the match's and that of the buttons
  });

  it('plays through the iOS silent switch only while not muted', () => {
    const { sound, gesture, session } = setup();
    gesture();
    expect(session.type).toBe('playback');
    sound.setMuted(true);
    expect(session.type).toBe('ambient');
  });

  it('stays silent with a stored mute', () => {
    const { fire, gesture, session } = setup('1');
    gesture();
    fire();
    expect(FakeContext.made[0].oscillators).toBe(0);
    expect(session.type).toBe('ambient');
  });
});
