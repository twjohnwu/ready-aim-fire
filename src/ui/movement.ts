// How a vehicle moves, as one line of its block: the speed, its wheels seen from above, and what is wrong.
import type { VehicleId, VehicleState } from '../contract';
import { t } from '../i18n';
import { VEHICLES } from '../sim/data';
import { wheelZone, type Movement, type WheelZone } from '../sim/vehicle';
import { el, onChange, shownOf, textOf } from './dom';

/** A vehicle of the HUD's view; the game adds how it moves, which takes the terrain to know. */
export type Watched = VehicleState & { movement?: Movement };

const WHEEL_WIDTH = 6;
const WHEEL_HEIGHT = 8;
/** Where a zone is drawn, the front at the top. */
const columns = { left: 1, none: 7, right: 13 };
const rows = { front: 1, none: 8, rear: 15 };

function wheelMark(wheel: number, { side, end }: WheelZone, lost: boolean): string {
  const x = columns[side ?? 'none'];
  const y = rows[end ?? 'none'];
  const cross = lost
    ? `<path d="M${x} ${y}l${WHEEL_WIDTH} ${WHEEL_HEIGHT}m0 -${WHEEL_HEIGHT}l-${WHEEL_WIDTH} ${WHEEL_HEIGHT}"/>` : '';
  return `<g class="raf-wheel${lost ? ' raf-lost' : ''}" data-wheel="${wheel}" data-side="${side ?? 'none'}" `
    + `data-end="${end ?? 'none'}"><rect x="${x}" y="${y}" width="${WHEEL_WIDTH}" height="${WHEEL_HEIGHT}"/>${cross}</g>`;
}

/** The hull and its wheels seen from above; `hits` has a 1 for each damaged one. */
function wheelDiagram(id: VehicleId, hits: string): string {
  const marks = [...hits].map((hit, wheel) => wheelMark(wheel, wheelZone(id, wheel), hit === '1'));
  return `<svg viewBox="0 0 20 24" aria-hidden="true"><rect class="raf-hull" x="8" y="3" width="4" height="18"/>${marks.join('')}</svg>`;
}

export function createMovement(parent: Element) {
  const node = el('div', 'raf-movement', '', parent);
  const show = shownOf(node);
  const head = el('span', 'raf-movement-head', '', node);
  const setSpeed = textOf(el('span', 'raf-speed', '', head));
  const diagram = el('span', 'raf-wheels', '', head);
  diagram.setAttribute('role', 'img'); // said in words by its label
  const showDiagram = shownOf(diagram);
  const setLabel = onChange<string>((v) => diagram.setAttribute('aria-label', v));
  const draw = onChange<string>((key) => {
    const [id, hits] = key.split(':') as [VehicleId, string];
    diagram.innerHTML = wheelDiagram(id, hits);
  });

  function tag(): (text: string | null) => void {
    const span = el('span', 'raf-tag', '', node);
    const showTag = shownOf(span);
    const setText = textOf(span);
    return (text) => {
      showTag(text !== null);
      setText(text ?? '');
    };
  }
  const pull = tag();
  const turn = tag();
  const energy = tag();
  const crater = tag();

  /** The wheels as last shown, to tell a new hit; null before the first and while nothing is shown. */
  let last: { id: string; hits: boolean[] } | null = null;
  node.addEventListener('animationend', () => node.classList.toggle('raf-wheel-flash', false));

  function forget(): void {
    last = null;
    node.classList.toggle('raf-wheel-flash', false);
  }

  return {
    forget,
    /** Null shows nothing at all. */
    update(state: Watched | null): void {
      show(state !== null);
      if (!state) return forget();
      const { id, wheelsHit = [], movement } = state;
      const base = movement?.baseSpeed ?? VEHICLES[id].speed;
      const speed = movement?.speed ?? state.speed;
      setSpeed(t('hud.speed', { speed: movement && speed !== base ? `${speed}/${base}` : speed }));
      showDiagram(wheelsHit.length > 0);
      draw(`${id}:${wheelsHit.map(Number).join('')}`);
      setLabel(t('hud.wheelsLost', { lost: wheelsHit.filter(Boolean).length, total: wheelsHit.length }));
      pull(movement?.pull ? t(movement.pull > 0 ? 'hud.pullsLeft' : 'hud.pullsRight') : null);
      turn(movement && movement.turnFactor < 1 ? t('hud.slowTurn') : null);
      energy(movement && movement.energyFactor > 1 ? t('hud.energyCost', { factor: String(Math.round(movement.energyFactor * 100) / 100) }) : null);
      crater(movement?.craterSlowdown ? t('hud.inCrater', { slow: movement.craterSlowdown }) : null);
      if (last?.id === id && wheelsHit.some((hit, i) => hit && !last!.hits[i])) {
        node.classList.toggle('raf-wheel-flash', false);
        void node.offsetWidth; // so that the animation starts again
        node.classList.toggle('raf-wheel-flash', true);
      }
      last = { id, hits: [...wheelsHit] };
    },
  };
}
