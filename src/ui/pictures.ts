// The pictures on the vehicle and shell cards. The overlay is handed their maker and asks it once
// for each; without one, or without a picture, a card is text only.
import type { ShellId, VehicleId } from '../contract';
import { el } from './dom';

export type PictureKind = 'vehicle' | 'shell';
export type Picture = (kind: PictureKind, id: VehicleId | ShellId) => Promise<string | null>;

/** Returns what puts the picture on a card; call it before the card's text is added. */
export function createPictures(picture?: Picture) {
  /** Kept so that a screen drawn again has its pictures at once. */
  const known = new Map<string, string | null>();
  const asked = new Map<string, Promise<string | null>>();

  return (card: Element, kind: PictureKind, id: VehicleId | ShellId, name: string): void => {
    if (!picture) return;
    const key = `${kind}:${id}`;
    if (known.get(key) === null) return;
    // Holds the picture's place, so the card does not grow under a finger when it arrives.
    const slot = el('span', `raf-picture raf-picture-${kind}`, '', card);
    const show = (url: string | null) => {
      if (url === null) {
        slot.hidden = true;
        return;
      }
      const image = el('img', '', '', slot);
      image.alt = name;
      image.src = url;
    };
    const url = known.get(key);
    if (url !== undefined) return show(url);
    let wait = asked.get(key);
    if (!wait) {
      wait = new Promise<string | null>((done) => done(picture(kind, id)))
        .catch(() => null)
        .then((made) => {
          known.set(key, made);
          return made;
        });
      asked.set(key, wait);
    }
    void wait.then(show);
  };
}
