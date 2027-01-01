// Aim gauges: a draggable elevation scale on the left edge and a bearing strip under the turn banner.
import { PITCH_MAX, PITCH_MIN, type HudView } from '../contract';
import { t } from '../i18n';
import type { Turn } from './aim';
import { el, localized, onChange, restingBounds, textOf, translated } from './dom';

const RAD = Math.PI / 180;
const MIN_DEG = Math.round(PITCH_MIN / RAD);
const MAX_DEG = Math.round(PITCH_MAX / RAD);
const STRIP_DEG = 45; // each side of the enemy; the pointer stops at the ends, the number does not
const TICK_DEG = 5;
const LABEL_DEG = 15;

export interface Gauges {
  show(on: boolean): void;
  update(view: HudView): void;
  /** Drop a held drag. */
  release(): void;
}

const percent = (value: number, min: number, max: number) =>
  Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

/** Ticks every TICK_DEG from min to max; every LABEL_DEG is longer and numbered. */
function ticks(parent: Element, min: number, max: number, side: 'bottom' | 'left'): void {
  for (let deg = min; deg <= max; deg += TICK_DEG) {
    const major = deg % LABEL_DEG === 0;
    const tick = el('i', major ? 'raf-major' : '', '', parent);
    tick.style[side] = `${percent(deg, min, max)}%`;
    if (major) el('small', '', `${side === 'left' ? Math.abs(deg) : deg}`, tick);
  }
}

/**
 * The elevation gauge goes into `edge`, the bearing strip and distance tag into `centre`.
 * The gauge turns through the same handler as the drag surface. In a sandstorm only it is left: the other two tell where the enemy is.
 */
export function createGauges(edge: HTMLElement, centre: HTMLElement, turn: Turn): Gauges {
  const elevation = el('div', 'raf-elevation', '', edge);
  localized(() => elevation.setAttribute('aria-label', t('gauge.elevation')));
  translated(el('b', '', '', elevation), 'gauge.elevation');
  const scale = el('div', 'raf-scale', '', elevation);
  ticks(scale, MIN_DEG, MAX_DEG, 'bottom');
  const pitchTag = el('span', 'raf-pointer', '', scale);

  const bearing = el('div', 'raf-bearing', '', centre);
  const strip = el('div', 'raf-strip', '', bearing);
  ticks(strip, -STRIP_DEG, STRIP_DEG, 'left');
  const yawTag = el('span', 'raf-pointer', '', strip);
  const range = el('div', 'raf-range', '', centre);

  const setPitchText = textOf(pitchTag);
  const setPitchAt = onChange<number>((v) => (pitchTag.style.bottom = `${v}%`));
  const setYawText = textOf(yawTag);
  const setYawAt = onChange<number>((v) => (yawTag.style.left = `${v}%`));
  const setRange = textOf(range);

  let [shown, stormy] = [false, false];
  function showEnemy(): void {
    bearing.hidden = range.hidden = !shown || stormy;
  }

  let pointer: number | null = null;
  let pitch = 0; // radians: the last value shown or asked for
  function drag(e: PointerEvent): void {
    const r = restingBounds(scale);
    const share = Math.max(0, Math.min(1, (r.bottom - e.clientY) / r.height));
    const target = PITCH_MIN + share * (PITCH_MAX - PITCH_MIN);
    const delta = target - pitch;
    pitch = target; // several moves can arrive before the next update
    if (delta) turn(0, delta);
  }
  elevation.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    elevation.setPointerCapture(e.pointerId);
    drag(e);
  });
  elevation.addEventListener('pointermove', (e) => {
    if (e.pointerId === pointer) drag(e);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    elevation.addEventListener(type, (e) => {
      if (e.pointerId === pointer) pointer = null;
    });
  }

  return {
    show(on) {
      shown = on;
      elevation.hidden = !on;
      showEnemy();
    },
    update({ player, computer, yawDeg, pitchDeg, stormy: hides = false }) {
      pitch = pitchDeg * RAD;
      setPitchText(`${pitchDeg.toFixed(1)}°`);
      setPitchAt(percent(pitchDeg, MIN_DEG, MAX_DEG));
      stormy = hides;
      showEnemy();
      if (stormy) return;

      const dx = computer.x - player.x;
      const dz = computer.z - player.z;
      const off = (yawDeg * RAD - Math.atan2(dx, dz)) % (2 * Math.PI);
      // Yaw grows toward screen left, so the sign is flipped: positive here is to the right.
      const right = -Math.atan2(Math.sin(off), Math.cos(off)) / RAD;
      const size = Math.abs(right).toFixed(1);
      setYawText(
        size === '0.0' ? '0.0°' : t(right > 0 ? 'gauge.right' : 'gauge.left', { deg: size }),
      );
      setYawAt(percent(right, -STRIP_DEG, STRIP_DEG));
      setRange(t('gauge.range', { blocks: Math.hypot(dx, dz).toFixed(1) }));
    },
    release() {
      pointer = null;
    },
  };
}
