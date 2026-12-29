// How much one search may look at before it is given up. It is counted, never timed, and by what the answer needs alone: what the search before has left in
// memory costs as much as the first time. So two devices, or a forecast and the match, give up at the very same place.

/** What is looked for only once: what came of it, how many places that took by itself, and what else it needed, which is counted on its own. */
export interface Found<T> { value?: T; isDone: boolean; looked: number; needs: Set<Found<unknown>> }

/** Thrown out of a search that has looked at more than it may. */
export class OutOfLooks extends Error {}

const toFind = <T>(): Found<T> => ({ isDone: false, looked: 0, needs: new Set() });

export class Looks {
  private left = 0;
  private paid = new Set<Found<unknown>>();
  private own = toFind<unknown>(); // what is being looked for

  constructor(private readonly most: number) {}

  /** The answer to a question by looking at so much at most; null when that is not enough. */
  answer<T>(search: () => T): T | null {
    [this.left, this.paid, this.own] = [this.most, new Set(), toFind()];
    try {
      return search();
    } catch (error) {
      if (error instanceof OutOfLooks) return null;
      throw error;
    }
  }

  has(places: number): boolean {
    return this.left >= places;
  }

  spend(places: number): void {
    this.left -= places;
    this.own.looked += places;
    if (this.left < 0) throw new OutOfLooks();
  }

  /** What `find` tells of this key: of all of one answer it is counted once, whether it is `known` from the answer before or not. */
  once<K, T>(known: Map<K, Found<T>>, key: K, find: () => T): T {
    const before = known.get(key);
    // One that was given up is not begun again when there is not even as much left as it had taken by then.
    if (before && (before.isDone || !this.has(this.costOf(before)))) {
      this.use(before);
      return before.value!;
    }
    const [outer, one] = [this.own, toFind<T>()];
    known.set(key, one);
    outer.needs.add(one);
    this.paid.add(one);
    this.own = one;
    one.value = find();
    one.isDone = true;
    this.own = outer;
    return one.value;
  }

  /** Counts something that is known already, with all that it needed. */
  use(one: Found<unknown>): void {
    this.own.needs.add(one);
    this.pay(one);
  }

  private pay(one: Found<unknown>): void {
    if (this.paid.has(one)) return;
    this.paid.add(one);
    this.left -= one.looked;
    if (this.left < 0) throw new OutOfLooks();
    for (const need of one.needs) this.pay(need);
  }

  private costOf(one: Found<unknown>, seen = new Set<Found<unknown>>()): number {
    if (this.paid.has(one) || seen.has(one)) return 0;
    seen.add(one);
    let cost = one.looked;
    for (const need of one.needs) cost += this.costOf(need, seen);
    return cost;
  }
}
