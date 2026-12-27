// The pictures on the vehicle and shell cards, of the menus and of the picker in a match. The overlay is handed
// their maker and asks it for each until it has it; without one, or without a picture, a card is text only.
import type { ShellId, VehicleId } from '../contract';
import { el } from './dom';

export type PictureKind = 'vehicle' | 'shell';
/** `wanted`: a card still waits. The maker may then answer undefined, for a picture it did not make. */
export type Picture = (
  kind: PictureKind, id: VehicleId | ShellId, wanted?: () => boolean,
) => Promise<string | null | undefined>;

export type AddPicture = ReturnType<typeof createPictures>;

export interface Placed {
  /** The card stays and has a new name after a language change. */
  rename(name: string): void;
  /** The card stays and is shown again: asks anew for a picture that was left while it was hidden. */
  ask(): void;
}

/** In the page, with nothing around it hidden: a closed picker keeps its cards, but nobody waits for theirs. */
function onScreen(node: Element): boolean {
  if (!node.isConnected) return false;
  for (let at: Element | null = node; at; at = at.parentElement) if ((at as HTMLElement).hidden) return false;
  return true;
}

/** Returns what puts the picture on a card. */
export function createPictures(picture?: Picture) {
  /** Kept so that a screen drawn again has its pictures at once. */
  const known = new Map<string, string | null>();
  const asked = new Map<string, Promise<string | null | undefined>>();
  /** The places that wait for each picture: a screen that has gone has taken its places out of the page. */
  const waiting = new Map<string, Element[]>();

  return (card: Element, kind: PictureKind, id: VehicleId | ShellId, name: string): Placed => {
    let image: HTMLImageElement | null = null;
    const rename = (next: string) => {
      name = next;
      if (image) image.alt = next;
    };
    const key = `${kind}:${id}`;
    if (!picture || known.get(key) === null) return { rename, ask: () => {} };
    // Holds the picture's place, so the card does not grow under a finger when it arrives.
    const slot = el('span', `raf-picture raf-picture-${kind}`, '', card);
    const show = (url: string | null | undefined) => {
      if (url === undefined || image) return; // left before its turn came; ask() asks again
      if (url === null) {
        slot.hidden = true;
        return;
      }
      image = el('img', '', '', slot);
      image.alt = name;
      image.src = url;
    };
    function ask(): void {
      const url = known.get(key);
      if (url !== undefined) return show(url);
      const others = (waiting.get(key) ?? []).filter((place) => place.isConnected && place !== slot);
      waiting.set(key, [...others, slot]);
      let wait = asked.get(key);
      if (!wait) {
        const wanted = () => waiting.get(key)!.some(onScreen);
        wait = new Promise<string | null | undefined>((done) => done(picture!(kind, id, wanted)))
          .catch(() => null)
          .then((made) => {
            if (made === undefined) asked.delete(key);
            else known.set(key, made);
            return made;
          });
        asked.set(key, wait);
      }
      void wait.then(show);
    }
    ask();
    return { rename, ask };
  };
}
