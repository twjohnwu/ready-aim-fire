// Entry point: find the page elements, start the game and keep it up to date.
import { startGame, type GamePage } from './game/game';
import { t } from './i18n';
import { registerUpdates } from './pwa/register';
import { createUpdatePolicy } from './pwa/update';
import { versionLine } from './ui/menus';
import { markUpdated, takeUpdated } from './ui/updated';
import './style.css';

const UPDATED_MS = 4500; // the word of an update is read on arrival, so it stays longer than other messages

const canvas = document.querySelector<HTMLCanvasElement>('#game');
if (!canvas) throw new Error('missing <canvas id="game">');
const root = document.querySelector<HTMLElement>('#ui');
if (!root) throw new Error('missing <div id="ui">');

// Stands in while the game starts, which reports its first screen before it can show anything.
let page: GamePage = { toast: () => {}, updating: () => {}, offerUpdate: () => {}, lock: () => {}, leave: () => null };
const updates = createUpdatePolicy({
  reload() {
    markUpdated();
    window.location.reload();
  },
  stayed: () => void takeUpdated(), // no new load came, so the next one is not to speak of an update
  notify: (players) => page.toast(t(players === 'two' ? 'toast.updateReadyTwo' : 'toast.updateReady')),
  leave: () => page.leave(),
  lock: (on) => page.lock(on),
  busy: (on) => page.updating(on),
  offer: (offer) => page.offerUpdate(offer),
});
page = startGame(canvas, root, updates.at);
if (takeUpdated()) page.toast(t('toast.updated', { version: versionLine() }), UPDATED_MS);
registerUpdates(updates);
