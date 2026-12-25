// Entry point: find the page elements, start the game and keep it up to date.
import { startGame } from './game/game';
import { t } from './i18n';
import { registerUpdates } from './pwa/register';
import { createUpdatePolicy } from './pwa/update';
import './style.css';

const canvas = document.querySelector<HTMLCanvasElement>('#game');
if (!canvas) throw new Error('missing <canvas id="game">');
const root = document.querySelector<HTMLElement>('#ui');
if (!root) throw new Error('missing <div id="ui">');

let toast: (text: string) => void = () => {};
const updates = createUpdatePolicy({
  reload: () => window.location.reload(),
  notify: () => toast(t('toast.updateReady')),
});
toast = startGame(canvas, root, updates.at);
registerUpdates(updates.ready);
