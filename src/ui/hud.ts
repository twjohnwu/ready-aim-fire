// In-match overlay: HP bars, status, phase banner, buttons, stick, shell picker and keyboard.
import { SUDDEN_DEATH_TURNS, type HudView, type ShellId, type UiHandlers, type VehicleId } from '../contract';
import { SHELLS, VEHICLES } from '../sim/data';
import { createAimControls, FINE_STEP, type Turn } from './aim';
import { button, el, onChange, shownOf, tap, textOf } from './dom';
import { createStick } from './stick';

export interface Hud {
  show(): void;
  /** Hide the HUD and drop every held control. */
  hide(): void;
  /** Keep the HUD on screen but stop taking input (result screen). */
  freeze(): void;
  /** While blocked (rotate prompt) held controls are dropped and no input is taken. */
  block(on: boolean): void;
  update(view: HudView): void;
  stick(): { x: number; y: number };
}

const DRIVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1],
  KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};

const TURN_KEYS: Record<string, [number, number]> = {
  KeyQ: [-1, 0],
  KeyE: [1, 0],
  KeyR: [0, 1],
  KeyF: [0, -1],
};

/** The sudden-death countdown shows for this many last turns. */
const COUNTDOWN_FROM = 10;

const PHASE_NAMES = { move: '移動', aim: '瞄準', flight: '砲彈飛行中', over: '戰鬥結束' };

export function createHud(parent: HTMLElement, handlers: UiHandlers): Hud {
  const root = el('div', 'raf-hud', '', parent);
  root.hidden = true;

  let view: HudView | null = null;
  let live = false;
  let blocked = false;
  const held = new Set<string>();

  // The contract's yaw grows toward +x, which is screen LEFT when looking along the barrel,
  // so turning right on screen is a negative yaw delta.
  const turn: Turn = (right, up) => {
    if (active() && view?.canAim) handlers.onAimDelta(right ? -right : 0, up);
  };

  // Order matters: the drag surface is first so every other control sits on top of it.
  const aim = createAimControls(root, turn);

  function fighter(side: 'player' | 'computer') {
    const box = el('div', `raf-fighter raf-${side}`, '', root);
    const title = el('div', 'raf-fighter-title', '', box);
    el('span', '', side === 'player' ? '玩家' : '電腦', title);
    const zh = el('strong', '', '', title);
    const en = el('small', '', '', box);
    const bar = el('div', 'raf-bar raf-hp', '', box);
    const fill = el('i', '', '', bar);
    const hp = el('b', '', '', bar);
    const setName = onChange<VehicleId>((id) => {
      zh.textContent = VEHICLES[id].nameZh;
      en.textContent = VEHICLES[id].nameEn;
    });
    const setWidth = onChange<number>((v) => (fill.style.width = `${v}%`));
    const setHp = textOf(hp);
    return {
      box,
      update(state: HudView['player']) {
        setName(state.id);
        // The bar follows the true value; the number is rounded up, so 0 means destroyed.
        setWidth(Math.max(0, Math.min(100, (state.hp / state.maxHp) * 100)));
        // The small subtraction hides floating-point dust (9000.000000000004 must show 9000).
        setHp(`${Math.max(0, Math.ceil(state.hp - 1e-6))} / ${state.maxHp}`);
      },
    };
  }

  const player = fighter('player');
  const computer = fighter('computer');
  const showComputerBroken = shownOf(el('span', 'raf-broken', '故障', computer.box));

  const status = el('div', 'raf-status', '', player.box);
  const energyBar = el('div', 'raf-bar raf-energy', '', status);
  const energyFill = el('i', '', '', energyBar);
  const energyText = el('b', '', '', energyBar);
  const setEnergyWidth = onChange<number>((v) => (energyFill.style.width = `${v}%`));
  const setEnergy = textOf(energyText);
  const showBroken = shownOf(el('span', 'raf-broken', '故障：本回合無法移動', status));
  const setSpeed = textOf(el('span', '', '', status));
  const burn = el('span', 'raf-burn', '', status);
  const setBurn = textOf(burn);
  const showBurn = shownOf(burn);

  const centre = el('div', 'raf-centre', '', root);
  const banner = el('div', 'raf-banner', '', centre);
  const setBanner = textOf(banner);
  const setUrgent = onChange<boolean>((v) => banner.classList.toggle('raf-urgent', v));
  const countdown = el('div', 'raf-countdown', '', centre);
  const setCountdown = textOf(countdown);
  const showCountdown = shownOf(countdown);
  const angles = el('div', 'raf-angles', '', centre);
  const setAngles = textOf(angles);
  const showAngles = shownOf(angles);

  const stick = createStick(root);
  const showStick = onChange<boolean>((v) => {
    stick.node.hidden = !v;
    if (!v) stick.release();
  });

  const actions = el('div', 'raf-actions', '', root);
  const shellButton = button('raf-shell', '', actions);
  const shellName = el('strong', '', '', shellButton);
  const shellLeft = el('small', '', '', shellButton);
  const setShellName = textOf(shellName);
  const setShellLeft = textOf(shellLeft);
  const setShellEnabled = onChange<boolean>((v) => (shellButton.disabled = !v));
  const endMove = button('raf-main raf-end-move', '瞄準', actions);
  const fire = button('raf-main raf-fire', '開火', actions);
  const showEndMove = shownOf(endMove);
  const showFire = shownOf(fire);
  const showAim = onChange<boolean>((v) => {
    aim.surface.hidden = !v;
    aim.pad.hidden = !v;
    if (!v) aim.release();
  });

  const picker = el('div', 'raf-picker', '', root);
  picker.hidden = true;
  const panel = el('div', 'raf-picker-panel', '', picker);
  const pickerHead = el('div', 'raf-menu-head', '', panel);
  const closeButton = button('raf-back', '關閉', pickerHead);
  el('h2', '', '更換砲彈', pickerHead);
  const list = el('div', 'raf-cards', '', panel);
  const options = Object.values(SHELLS).map((s) => {
    const node = button('raf-card', '', list);
    node.style.setProperty('--shell', `#${s.color.toString(16).padStart(6, '0')}`);
    el('strong', 'raf-shell-name', s.nameZh, node);
    el('small', '', s.nameEn, node);
    el('span', '', s.descZh, node);
    node.addEventListener('click', () => {
      picker.hidden = true;
      if (live && canChangeShell()) handlers.onChangeShell(s.id);
    });
    return { id: s.id, node };
  });
  closeButton.addEventListener('click', () => (picker.hidden = true));

  const canChangeShell = () =>
    !!view &&
    view.turn === 'player' &&
    (view.phase === 'move' || view.phase === 'aim') &&
    view.shellChangesLeft > 0;
  const canEndMove = () => !!view && view.turn === 'player' && view.phase === 'move';

  const markCurrent = onChange<ShellId>((current) => {
    for (const o of options) o.node.disabled = o.id === current; // no change spent on the same shell
  });

  /** Driving, aiming, firing and ending the move are off behind the picker or the rotate prompt. */
  const active = () => live && !blocked && picker.hidden;

  const releaseTaps = [
    tap(shellButton, () => {
      if (!active() || !canChangeShell()) return;
      releaseAll();
      picker.hidden = false;
    }),
    tap(endMove, () => {
      if (active() && canEndMove()) handlers.onEndMove();
    }),
    tap(fire, () => {
      if (active() && view?.canAim) handlers.onFire();
    }),
  ];

  function releaseAll(): void {
    for (const release of releaseTaps) release();
    held.clear();
    stick.release();
    aim.release();
  }

  window.addEventListener('keydown', (e) => {
    if (!live || blocked || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!picker.hidden) {
      if (e.code === 'Escape') picker.hidden = true;
      return;
    }
    if (e.code in DRIVE_KEYS) held.add(e.code);
    else if (e.code in TURN_KEYS) {
      const [right, up] = TURN_KEYS[e.code];
      turn(right * FINE_STEP, up * FINE_STEP);
    } else if (e.code === 'Space') {
      if (!e.repeat && view?.canAim) handlers.onFire();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      if (!e.repeat && canEndMove()) handlers.onEndMove();
    } else return;
    e.preventDefault(); // no page scroll, and no second activation of a focused button
  });
  window.addEventListener('keyup', (e) => {
    held.delete(e.code);
    if (live && picker.hidden && e.code === 'Space') e.preventDefault();
  });
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', releaseAll);

  function update(next: HudView): void {
    view = next;
    const me = next.player;
    player.update(me);
    computer.update(next.computer);

    const energy = Math.max(0, Math.min(100, Math.floor(me.energy)));
    setEnergyWidth(energy);
    setEnergy(`能量 ${energy}`);
    setSpeed(`速度 ${me.speed}`);
    showBroken(me.brokenDown);
    showComputerBroken(next.computer.brokenDown);
    showBurn(me.burnStacks > 0);
    if (me.burnStacks > 0) setBurn(`燃燒 ${me.burnStacks} 層`);

    const dodge = next.turn === 'computer' && next.phase === 'flight' && next.canDrive;
    const owner = next.turn === 'player' ? '你的回合' : '電腦回合';
    setUrgent(dodge);
    setBanner(
      dodge ? '快閃！' : next.phase === 'over' ? PHASE_NAMES.over : `${owner}　${PHASE_NAMES[next.phase]}`,
    );
    const left = SUDDEN_DEATH_TURNS - next.quietTurns;
    const counting = next.phase !== 'over' && left > 0 && left <= COUNTDOWN_FROM;
    showCountdown(counting);
    if (counting) setCountdown(`驟死倒數：${left} 回合`);
    showAngles(next.canAim);
    if (next.canAim) {
      const range = Math.hypot(next.computer.x - me.x, next.computer.z - me.z);
      setAngles(
        `方位 ${next.yawDeg.toFixed(1)}°　仰角 ${next.pitchDeg.toFixed(1)}°　距離 ${range.toFixed(1)} 格`,
      );
    }

    showStick(next.canDrive);
    showAim(next.canAim);
    showEndMove(canEndMove());
    showFire(next.canAim);

    setShellName(SHELLS[next.playerShell].nameZh);
    setShellLeft(`可更換 ${next.shellChangesLeft} 次`);
    setShellEnabled(canChangeShell());
    markCurrent(next.playerShell);
    if (!picker.hidden && !canChangeShell()) picker.hidden = true;
  }

  function freeze(): void {
    live = false;
    picker.hidden = true;
    releaseAll();
  }

  return {
    show() {
      live = true;
      root.hidden = false;
    },
    hide() {
      freeze();
      root.hidden = true;
    },
    freeze,
    block(on) {
      blocked = on;
      if (on) releaseAll();
    },
    update,
    stick() {
      if (!active()) return { x: 0, y: 0 };
      let x = 0;
      let y = 0;
      for (const code of held) {
        x += DRIVE_KEYS[code][0];
        y += DRIVE_KEYS[code][1];
      }
      if (!x && !y) return stick.value();
      const length = Math.hypot(x, y);
      return { x: x / length, y: y / length };
    },
  };
}
