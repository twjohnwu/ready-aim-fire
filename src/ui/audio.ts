// The sound group of the settings: a switch and a volume slider each for effects and music.
import { t, type MessageKey } from '../i18n';
import { button, el, localized, tap } from './dom';

/** What the group reads as it is built and sets as it is used. Volumes go from 0 to 100. */
export interface AudioHandlers {
  sound: {
    volume(): number;
    setVolume(value: number): void;
    /** Plays one note, to judge the volume by. */
    sample(): void;
  };
  music: {
    on(): boolean;
    setOn(value: boolean): void;
    volume(): number;
    setVolume(value: number): void;
  };
}

interface Row {
  on: boolean;
  slider: HTMLInputElement;
  toggle: HTMLButtonElement;
  label(): void;
}

export interface AudioRows {
  /** The first control, where the focus of the panel begins. */
  first: HTMLButtonElement;
  /** Sets the switch of the effects from outside. */
  setMuted(muted: boolean): void;
  /** Drops a press that is held. */
  release(): void;
}

/** Fills `parent`, under a heading that also says when nothing can be heard. The switch of the effects is told through `onMute`. */
export function createAudioRows(
  parent: HTMLElement,
  { sound, music }: AudioHandlers,
  onMute: (muted: boolean) => void,
): AudioRows {
  const heading = el('h3', '', '', parent);

  function addRow(
    [onKey, offKey, volumeKey]: MessageKey[],
    on: boolean,
    volume: number,
    setOn: (value: boolean) => void,
    setVolume: (value: number) => void,
  ): Row {
    const line = el('div', 'raf-audio-row', '', parent);
    const toggle = button('', '', line);
    const slider = el('input', '', '', line);
    Object.assign(slider, { type: 'range', min: '0', max: '100', step: '5' });
    slider.value = String(volume); // after the limits, which it is held to
    const number = el('output', '', slider.value, line);
    localized(() => slider.setAttribute('aria-label', t(volumeKey)));
    slider.addEventListener('input', () => {
      number.textContent = slider.value;
      setVolume(Number(slider.value));
      labelHeading();
    });
    // The zoom lock of the page stops the touches that would drag the slider; two fingers still get there.
    slider.addEventListener('touchmove', (e) => {
      if (e.touches.length === 1) e.stopPropagation();
    });
    const row: Row = {
      on, slider, toggle,
      label: () => (toggle.textContent = t(row.on ? onKey : offKey)),
    };
    localized(row.label);
    releases.push(tap(toggle, () => {
      row.on = !row.on;
      row.label();
      setOn(row.on);
      labelHeading();
    }));
    return row;
  }

  const releases: (() => void)[] = [];
  const effects = addRow(
    ['tool.soundOn', 'tool.soundOff', 'audio.soundVolume'], true, sound.volume(),
    (on) => onMute(!on), sound.setVolume,
  );
  effects.slider.addEventListener('change', () => sound.sample()); // let go of, or moved with a key
  const tunes = addRow(
    ['tool.musicOn', 'tool.musicOff', 'audio.musicVolume'], music.on(), music.volume(),
    music.setOn, music.setVolume,
  );

  function labelHeading(): void {
    const heard = [effects, tunes].some((row) => row.on && row.slider.value !== '0');
    heading.textContent = t(heard ? 'tool.audio' : 'tool.audioOff');
  }
  localized(labelHeading);

  return {
    first: effects.toggle,
    setMuted(muted) {
      effects.on = !muted;
      effects.label();
      labelHeading();
    },
    release() {
      for (const release of releases) release();
    },
  };
}
