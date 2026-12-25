// The Audio button of the tools and its panel: a switch and a volume slider each for effects and music.
import { t, type MessageKey } from '../i18n';
import { button, el, localized, tap, translated } from './dom';

/** What the panel reads as it is built and sets as it is used. Volumes go from 0 to 100. */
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

/**
 * Pressing `opener` opens the panel, over a match that goes on. The switch of the effects is told
 * through `onMute`; returns what sets it from outside.
 */
export function createAudioPanel(
  parent: HTMLElement,
  opener: HTMLButtonElement,
  { sound, music }: AudioHandlers,
  onMute: (muted: boolean) => void,
  onToggle: (open: boolean) => void,
): (muted: boolean) => void {
  const root = el('div', 'raf-confirm', '', parent);
  root.hidden = true;
  const panel = el('div', 'raf-confirm-panel', '', root);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  localized(() => panel.setAttribute('aria-label', t('tool.audio')));

  function addRow(
    [onKey, offKey, volumeKey]: MessageKey[],
    on: boolean,
    volume: number,
    setOn: (value: boolean) => void,
    setVolume: (value: number) => void,
  ): Row {
    const line = el('div', 'raf-audio-row', '', panel);
    const toggle = button('', '', line);
    const slider = el('input', '', '', line);
    Object.assign(slider, { type: 'range', min: '0', max: '100', step: '5' });
    slider.value = String(volume); // after the limits, which it is held to
    const number = el('output', '', slider.value, line);
    localized(() => slider.setAttribute('aria-label', t(volumeKey)));
    slider.addEventListener('input', () => {
      number.textContent = slider.value;
      setVolume(Number(slider.value));
      labelOpener();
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
      labelOpener();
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
  const close = translated(button('', '', el('div', 'raf-confirm-row', '', panel)), 'audio.close');
  releases.push(tap(close, () => set(false)));

  function labelOpener(): void {
    const heard = [effects, tunes].some((row) => row.on && row.slider.value !== '0');
    opener.textContent = t(heard ? 'tool.audio' : 'tool.audioOff');
  }
  localized(labelOpener);
  opener.setAttribute('aria-haspopup', 'dialog');

  function set(open: boolean): void {
    if (root.hidden !== open) return;
    root.hidden = !open;
    for (const release of releases) release();
    onToggle(open);
    (open ? effects.toggle : opener).focus();
  }

  releases.push(tap(opener, () => set(true)));
  // During a match the keys belong to the game, unless this button was reached with the keyboard.
  for (const type of ['keydown', 'keyup'] as const) {
    opener.addEventListener(type, (e) => {
      if ((e.code === 'Space' || e.code === 'Enter') && opener.matches(':focus-visible')) e.stopPropagation();
    });
  }

  // Beside the panel, pressed and released: not where a drag of a slider ends.
  let beside = false;
  root.addEventListener('pointerdown', (e) => (beside = e.target === root));
  root.addEventListener('click', (e) => {
    if (beside && e.target === root) set(false);
  });
  root.addEventListener('keyup', (e) => e.stopPropagation()); // the game takes the space bar's from a button
  root.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab') return;
    // The focus goes round inside the panel.
    const [from, to] = e.shiftKey ? [effects.toggle, close] : [close, effects.toggle];
    if (e.target !== from) return;
    e.preventDefault();
    to.focus();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') set(false);
  });

  return (muted) => {
    effects.on = !muted;
    effects.label();
    labelOpener();
  };
}
