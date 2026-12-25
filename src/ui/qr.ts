// A QR code as a drawing that stays sharp at every size.
import { correction, generate } from 'lean-qr';
import { toSvgSource } from 'lean-qr/extras/svg';
import { el } from './dom';

/**
 * Level M: a screen is clean and evenly lit, so less correction and larger squares scan better.
 * The library raises the level by itself where that costs no size.
 */
export const drawQr = (text: string) => generate(text, { minCorrectionLevel: correction.M });

/** Black on white with the empty margin of four squares that scanners need. */
export function qrPicture(text: string, parent: Element): void {
  const node = el('div', 'raf-qr', '', parent);
  node.innerHTML = toSvgSource(drawQr(text), { on: '#000', off: '#fff', pad: 4 }); // numbers and fixed colours only
}
