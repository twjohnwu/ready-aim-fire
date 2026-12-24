// Entry point: find the page elements and start the game.
import { startGame } from './game/game';
import './style.css';

const canvas = document.querySelector<HTMLCanvasElement>('#game');
if (!canvas) throw new Error('missing <canvas id="game">');
const root = document.querySelector<HTMLElement>('#ui');
if (!root) throw new Error('missing <div id="ui">');

startGame(canvas, root);
