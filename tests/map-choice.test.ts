import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapId } from '../src/contract';
import { PEER_PAUSE, PROPOSAL_PAUSE, runLoopback, runSession, type Stage } from '../src/game/versus';
import { setLang, t } from '../src/i18n';
import { CHOOSABLE, DAMAGING_SHELLS, drawAll, drawMap, drawPick, drawsOf, RANDOM, type Wish } from '../src/net/draw';
import type { Lockstep } from '../src/net/lockstep';
import { createLoopback } from '../src/net/loopback';
import { PROTOCOL, readMessage, type MatchSetup } from '../src/net/protocol';
import { DECLINE_NOTICE, Session, type NextMatch } from '../src/net/session';
import { rulesKey } from '../src/net/signal';
import { MAP_IDS } from '../src/sim/terrain';
import { SHELL_ORDER } from '../src/ui/shell-order';
import type { OverlayUi } from '../src/ui';
import { setDifficulty } from '../src/ui/difficulty';
import { createMenus, forceMap, SHOWN_MAPS, type Menus } from '../src/ui/menus';
import { Clock, createDuelist } from './duelists';
import { install, type FakeElement } from './fakedom';

vi.mock('../src/ui/pairing', () => ({ createPairing: () => ({ render: () => {}, stop: () => {} }) }));

let page: ReturnType<typeof install>;
beforeEach(() => {
  page = install();
  setLang('en-US');
});
afterEach(() => {
  forceMap(undefined);
  setDifficulty('easy');
  setLang('zh-TW');
  page.reset();
  vi.unstubAllGlobals();
});

function screenOf(started: unknown[][] = []) {
  const root = page.document.createElement('div') as unknown as FakeElement;
  page.root.appendChild(root);
  const menus = createMenus(root as unknown as HTMLElement, (...args) => void started.push(args), () => {}, {
    mode: () => 'none', install: () => {},
  } as never);
  const screen = () => root.all('raf-screen')[0];
  return { root, menus, screen };
}

const names = (nodes: FakeElement[]) => nodes.map((n) => n.textContent);
const mapName = (id: (typeof MAP_IDS)[number]) => t(`map.${id}.name`);
const press = (node: FakeElement) => void page.press(node);

function toVehicles({ root, menus }: { root: FakeElement; menus: Menus }): void {
  menus.showTitle();
  press(root.all('raf-start')[0]);
}

describe('the map row against the computer', () => {
  it('shows on easy: "Random" first and chosen, then every map in the order shown', () => {
    const ui = screenOf();
    toVehicles(ui);
    const row = ui.screen().all('raf-map');
    expect(names(row)).toEqual(['Random', ...SHOWN_MAPS.map(mapName)]);
    expect(row.map((n) => n.classes().includes('raf-chosen'))).toEqual(row.map((_, i) => i === 0));
    for (const node of row) expect(node.all('raf-map-picture')).toHaveLength(1);
  });

  it.each(['hard', 'hell'] as const)('does not show on %s, and no map goes with the start', (difficulty) => {
    const started: unknown[][] = [];
    const ui = screenOf(started);
    toVehicles(ui);
    press(ui.screen().all('raf-map')[2]);
    ui.menus.showTitle();
    setDifficulty(difficulty);
    toVehicles(ui);
    expect(ui.screen().all('raf-map')).toHaveLength(0);
    press(ui.screen().all('raf-card')[1]);
    press(ui.screen().all('raf-card')[0]);
    expect(started[0]).toHaveLength(2);
  });

  it('sends the chosen map with the start, and keeps the choice marked', () => {
    const started: unknown[][] = [];
    const ui = screenOf(started);
    toVehicles(ui);
    press(ui.screen().all('raf-map')[3]);
    expect(ui.screen().all('raf-map')[3].classes()).toContain('raf-chosen');
    press(ui.screen().all('raf-card')[1]);
    press(ui.screen().all('raf-card')[0]);
    expect(started[0][2]).toBe(SHOWN_MAPS[2]);
  });
});

/** Two devices with their menus and sessions; what each was told to play. The seeds of their matches, the last one for all after it. */
const pair = (...seeds: number[]) => pairOn(undefined, ...seeds);

/** The same with a map that the URL of the host names. */
function pairOn(map: MapId | undefined, ...seeds: number[]) {
  return pairWith({ map }, ...seeds);
}

/** `seeded`: whose URL names a seed. */
function pairWith({ map, seeded }: { map?: MapId; seeded?: 'host' | 'guest' }, ...seeds: number[]) {
  const seedOf = () => (seeds.length > 1 ? seeds.shift()! : seeds[0] ?? 3);
  const clock = new Clock();
  const link = createLoopback({ schedule: clock.after });
  const sides = (['host', 'guest'] as const).map((role) => {
    const ui = screenOf();
    const matches: Lockstep[] = [];
    const luck: boolean[] = [];
    const stage: Stage = {
      play(match, lucky) {
        ui.menus.close();
        matches.push(match);
        luck.push(lucky === true);
      },
      repaired: () => {}, decided: () => false, ended: () => {}, title: () => {}, reconnect: () => {},
    };
    const versus = runSession(
      { versus: ui.menus, peerNotice: () => {}, offerSwitch: () => {} } as unknown as OverlayUi,
      stage, link[role], role, { pickMatch: () => ({ seed: seedOf(), map: role === 'host' ? map : undefined, seeded: seeded === role }), map: role === 'host' ? map : undefined },
    );
    return { ...ui, versus, matches, luck };
  });
  const settle = () => clock.to(clock.now + 100);
  /** Time passes on both, with their frames. */
  const wait = (seconds: number) => {
    for (let left = seconds; left > 0; left -= 0.1) {
      settle();
      for (const { versus } of sides) versus.frame(0.1, false);
    }
    settle();
  };
  sides.forEach((s) => s.versus.begin());
  settle();
  /** Until the screens have what the other one has done, and the player has read it. */
  const rest = () => wait(PEER_PAUSE + PROPOSAL_PAUSE + 0.1);
  return { clock, sides, settle, wait, rest };
}

const pick = (side: { screen(): FakeElement }, vehicle: number, shell: number) => {
  press(side.screen().all('raf-card')[vehicle]);
  press(side.screen().all('raf-card')[shell]);
};

describe('the map and the random choices of two players', () => {
  it('has the map row for the host only, and tells the guest the choice before the match', () => {
    const { sides: [host, guest], settle } = pair();
    expect(host.screen().all('raf-map')).toHaveLength(MAP_IDS.length + 1);
    expect(guest.screen().all('raf-map')).toHaveLength(0);
    expect(guest.screen().textContent).toContain(t('menu.mapChosen', { map: 'Random' }));
    press(host.screen().all('raf-map')[2]);
    settle();
    const line = t('menu.mapChosen', { map: mapName(SHOWN_MAPS[1]) });
    expect(guest.screen().textContent).toContain(line);
    pick(guest, 1, 0);
    expect(guest.screen().textContent).toContain(line);
    pick(host, 1, 0);
    settle();
    expect([host, guest].map((s) => s.matches[0].state.map)).toEqual([SHOWN_MAPS[1], SHOWN_MAPS[1]]);
    expect([host.luck, guest.luck]).toEqual([[false], [false]]);
  });

  it('draws a random vehicle and shell on the host when the match starts, the same on both', () => {
    const { sides: [host, guest], settle } = pair();
    press(guest.screen().all('raf-card')[0]);
    press(guest.screen().all('raf-card')[0]);
    press(host.screen().all('raf-card')[0]);
    press(host.screen().all('raf-card')[0]);
    settle();
    const [a, b] = [host.matches[0].rules.state, guest.matches[0].rules.state];
    expect([b.player.id, b.computer.id, b.playerShell, b.computerShell, b.map])
      .toEqual([a.player.id, a.computer.id, a.playerShell, a.computerShell, a.map]);
    expect(a.player.id).not.toBe('runnerBike');
  });

  it('starts "All random" without selection screens, with the same draw on both, and plays it to one end', () => {
    const { clock, sides: [host, guest], settle } = pair(11, 12);
    press(host.screen().all('raf-all-random')[0]);
    settle();
    expect([host.screen().hidden, guest.screen().hidden]).toEqual([true, true]);
    expect([host.luck, guest.luck]).toEqual([[true], [true]]);
    const [a, b] = [host.matches[0], guest.matches[0]];
    const drawn = (m: Lockstep) => {
      const { map, player, computer, playerShell, computerShell } = m.rules.state;
      return [map, player.id, computer.id, playerShell, computerShell];
    };
    expect([drawn(a), drawn(b)]).toEqual([allDrawnFrom(11), allDrawnFrom(11)]);
    expect(MAP_IDS).toContain(a.rules.state.map);

    // Short, so that the whole match is quick to play.
    for (const m of [a, b]) m.rules.state.player.hp = m.rules.state.computer.hp = 1500;
    Object.assign(b, { agreed: { tick: 0, match: structuredClone(b.rules.save()) } });
    const bots = [createDuelist(5, 0.01), createDuelist(6, 0.01)];
    const devices = [host.versus, guest.versus];
    for (let i = 0; i < 60 * 900 && !(a.settled && b.settled); i++) {
      clock.to(clock.now + 1000 / 60);
      [a, b].forEach((m, seat) => {
        const stick = m.state.winner ? { x: 0, z: 0 } : bots[seat](m, 1 / 60);
        m.step(1 / 60, stick);
        devices[seat].frame(1 / 60, false);
      });
    }
    expect([a.settled, b.settled]).toEqual([true, true]);
    expect(a.rules.hash()).toBe(b.rules.hash());
    expect([a.mismatches, b.mismatches]).toEqual([0, 0]);

    // A rematch draws everything again: the guest asks, then the host.
    for (const side of [guest, host]) {
      side.versus.showResult(true, { wins: 1, losses: 0 }, []);
      settle();
    }
    press(guest.screen().all('raf-primary')[0]);
    press(host.screen().all('raf-primary')[0]);
    settle();
    expect([host.luck, guest.luck]).toEqual([[true, true], [true, true]]);
    allDrawnFrom(12).forEach((one, i) => expect(one, `the second match must differ in all: ${i}`).not.toBe(allDrawnFrom(11)[i]));
    expect([drawn(host.matches[1]), drawn(guest.matches[1])]).toEqual([allDrawnFrom(12), allDrawnFrom(12)]);
  }, 120_000);

  it.each([['an "All random" match', true], ['any other', false]])('is only a wish after %s: a vehicle that the guest picks stands', (_name, first) => {
    const { sides: [host, guest], settle, wait } = pair(11, 12);
    if (first) press(host.screen().all('raf-all-random')[0]);
    else for (const side of [guest, host]) pick(side, 1, 1);
    settle();
    for (const side of [host, guest]) {
      side.matches[0].settled = true;
      side.versus.showResult(true, { wins: 1, losses: 0 }, []);
    }
    settle();
    for (const side of [host, guest]) press(side.screen().all('raf-change')[0]);
    press(host.screen().all('raf-all-random')[0]);
    settle();
    expect([host.matches.length, guest.matches.length]).toEqual([1, 1]);
    expect(host.screen().textContent).toContain(t('pvp.waitReady'));
    pick(guest, 7, 1);
    wait(DECLINE_NOTICE + 0.5);
    const [a, b] = [host.matches[1], guest.matches[1]];
    expect([b.state.player.id, b.state.playerShell]).toEqual([CHOOSABLE[6], SHELL_ORDER[1]]);
    expect([a.rules.hash(), host.luck[1], guest.luck[1]]).toEqual([b.rules.hash(), false, false]);
  });

  it('draws all again when the guest asks for a rematch of such a match, whichever of the two is first', () => {
    for (const guestFirst of [true, false]) {
      const { sides: [host, guest], settle, rest } = pair(11, 12);
      press(host.screen().all('raf-all-random')[0]);
      settle();
      for (const side of [host, guest]) {
        side.matches[0].settled = true;
        side.versus.showResult(true, { wins: 1, losses: 0 }, []);
      }
      rest();
      press(host.screen().all('raf-change')[0]);
      const asks = [() => press(host.screen().all('raf-all-random')[0]), () => press(guest.screen().all('raf-primary')[0])];
      for (const ask of guestFirst ? asks.reverse() : asks) {
        ask();
        rest();
      }
      expect([host.luck, guest.luck]).toEqual([[true, true], [true, true]]);
      expect(guest.matches[1].state.map).toBe(allDrawnFrom(12)[0]);
    }
  });

  it('cannot be pressed while the other player is not at the selection', () => {
    const clock = new Clock();
    const link = createLoopback({ schedule: clock.after });
    const host = screenOf();
    const session = runSession(
      { versus: host.menus, peerNotice: () => {}, offerSwitch: () => {} } as unknown as OverlayUi,
      { play: () => {}, repaired: () => {}, decided: () => false, ended: () => {}, title: () => {}, reconnect: () => {} },
      link.host, 'host', { pickMatch: () => ({ seed: 1 }) },
    );
    session.begin();
    const say = (message: object) => {
      link.guest.send({ v: PROTOCOL, ...message });
      clock.to(clock.now + 100);
    };
    say({ t: 'hello', build: rulesKey() });
    const [all] = host.screen().all('raf-all-random');
    expect(all.disabled).toBe(true);
    say({ t: 'lobby', m: 1 });
    expect(host.screen().all('raf-all-random')[0].disabled).toBe(false);
  });
});

/** Map, vehicles and shells of a match in which all is random, by the rules of draw.ts. */
function allDrawnFrom(seed: number): string[] {
  const draws = drawsOf(seed);
  const [player, computer] = [drawPick(RANDOM, draws), drawPick(RANDOM, draws)];
  return [drawMap(draws), player.vehicle, computer.vehicle, player.shell, computer.shell];
}

/** Two sessions without screens. */
function sessions(pickMatch: () => NextMatch = () => ({ seed: 11 })) {
  const own = new Clock();
  const link = createLoopback({ schedule: own.after });
  const nothing = () => {};
  const [host, guest] = (['host', 'guest'] as const).map((role) => new Session(link[role], role, {
    onOpen: nothing, onMatch: nothing, onPeer: nothing, onRepair: nothing, onEnd: nothing,
  }, { build: 'v1', pickMatch }));
  const settle = () => own.to(own.now + 100);
  /** Both show frames for as long as the word of a wish that only one of them has stands. */
  const told = () => {
    for (let i = 0; i < (DECLINE_NOTICE + 0.5) * 10; i++) for (const s of [host, guest]) s.frame(0.1);
    settle();
  };
  host.begin();
  guest.begin();
  settle();
  /** An "All random" match, played to its end. */
  const playAll = () => {
    guest.lobby();
    settle();
    host.allRandom();
    settle();
    expect([host.all, guest.all]).toEqual([true, true]);
    for (const { match } of [host, guest]) match!.settled = true;
  };
  return { host, guest, settle, told, playAll };
}

describe('after an "All random" match', () => {
  const again = (s: Session) => s.again();
  const random = (s: Session) => s.ready(RANDOM);
  const other = MAP_IDS.find((id) => id !== allDrawnFrom(11)[0])!;

  it.each<[string, (s: Session) => void, (s: Session) => void, boolean]>([
    ['both ask for a rematch', again, again, true],
    ['the host asks for a rematch, and the guest picks both random cards', again, random, false],
    ['the host picks both random cards, and the guest asks for a rematch', random, again, false],
    ['both pick both random cards', random, random, false],
  ])('%s: only a wish of both draws the map too', (_name, first, second, isAll) => {
    for (const guestFirst of [true, false]) {
      const { host, guest, settle, told, playAll } = sessions();
      playAll();
      host.chooseMap(other);
      guest.lobby(); // as its result shows
      if (guestFirst) second(guest);
      settle();
      first(host);
      settle();
      if (!guestFirst) second(guest);
      settle();
      if (!isAll) told();
      for (const s of [host, guest]) {
        expect([s.match!.settled, s.all, s.match!.state.map]).toEqual([false, isAll, isAll ? allDrawnFrom(11)[0] : other]);
      }
    }
  });

  it('the guest gets what it has picked when only the host asks for a rematch', () => {
    const { host, guest, settle, told, playAll } = sessions();
    playAll();
    const wish: Wish = { vehicle: 'tiger2', shell: 'lance' };
    guest.ready(wish);
    settle();
    host.again();
    settle();
    told();
    const { player, playerShell } = guest.match!.state;
    expect({ vehicle: player.id, shell: playerShell }).toEqual(wish);
    expect([host.all, guest.all]).toEqual([false, false]);
  });

  it('is all random again between both sides in one page', () => {
    vi.useFakeTimers();
    try {
      const ui = screenOf();
      const matches: Lockstep[] = [];
      const luck: boolean[] = [];
      let switchSeat = () => {};
      const versus = runLoopback(
        { versus: ui.menus, peerNotice: () => {}, offerSwitch: (run: () => void) => void (switchSeat = run) } as unknown as OverlayUi,
        {
          play(match, lucky) {
            ui.menus.close();
            matches.push(match);
            luck.push(lucky === true);
          },
          repaired: () => {}, decided: () => false, ended: () => {}, title: () => {}, reconnect: () => {},
        },
        { pickMatch: () => ({ seed: 11 }) },
      );
      versus.begin();
      vi.advanceTimersByTime(100);
      press(ui.screen().all('raf-all-random')[0]);
      vi.advanceTimersByTime(100);
      switchSeat();
      switchSeat(); // back at the host's
      for (const match of matches) match.settled = true;
      versus.frame(1 / 60, false);
      vi.advanceTimersByTime(100);
      versus.showResult(true, { wins: 1, losses: 0 }, []);
      press(ui.screen().all('raf-primary')[0]);
      vi.advanceTimersByTime(100);
      expect(matches[3]).not.toBe(matches[0]);
      expect(luck).toEqual([true, true, true, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a map that the URL of the host names', () => {
  const forced = MAP_IDS.find((id) => id !== allDrawnFrom(11)[0])!;

  it('goes before the choice of the host, but not before the draw of an "All random" match', () => {
    const { host, guest, settle, playAll } = sessions(() => ({ seed: 11, map: forced }));
    playAll();
    expect([host, guest].map((s) => s.match!.state.map)).toEqual([allDrawnFrom(11)[0], allDrawnFrom(11)[0]]);
    for (const s of [host, guest]) s.ready(RANDOM);
    settle();
    expect([host, guest].map((s) => [s.all, s.match!.state.map])).toEqual([[false, forced], [false, forced]]);
  });

  const picked = ({ screen }: { screen(): FakeElement }) => screen().all('raf-map').filter((n) => n.classes().includes('raf-chosen') && n.attributes['aria-pressed'] === 'true');

  it('is what the host sees as chosen, and cannot change, and what the guest is told and gets', () => {
    forceMap(forced);
    const { sides: [host, guest], settle } = pairOn(forced);
    expect(names(picked(host))).toEqual([mapName(forced)]);
    expect(host.screen().all('raf-map').map((n) => n.disabled)).toEqual([null, ...MAP_IDS].map(() => true));
    expect(guest.screen().textContent).toContain(t('menu.mapChosen', { map: mapName(forced) }));
    for (const side of [guest, host]) pick(side, 1, 1);
    settle();
    expect([host, guest].map((s) => s.matches[0].state.map)).toEqual([forced, forced]);
  });

  it('is shown as chosen against the computer too', () => {
    const ui = screenOf();
    toVehicles(ui);
    const own = SHOWN_MAPS.length - 1;
    expect(SHOWN_MAPS[own]).not.toBe(forced);
    press(ui.screen().all('raf-map')[own + 1]);
    forceMap(forced);
    toVehicles(ui);
    expect(names(picked(ui))).toEqual([mapName(forced)]);
    expect(ui.screen().all('raf-map').every((n) => n.disabled)).toBe(true);
    forceMap(undefined);
    toVehicles(ui);
    expect([names(picked(ui)), ui.screen().all('raf-map')[0].disabled]).toEqual([[mapName(SHOWN_MAPS[own])], false]);
  });

  it.each(['hard', 'hell'] as const)('is shown on %s too, where no map can be chosen otherwise', (difficulty) => {
    const ui = screenOf();
    setDifficulty(difficulty);
    forceMap(forced);
    toVehicles(ui);
    expect(names(picked(ui))).toEqual([mapName(forced)]);
    expect(ui.screen().all('raf-map').every((n) => n.disabled)).toBe(true);
    forceMap(undefined);
    toVehicles(ui);
    expect(ui.screen().all('raf-map')).toHaveLength(0);
  });
});

describe('a "ready" of the guest', () => {
  /** A host that has asked for its next match, and the guest's end of the link in the hands of the test. */
  function hostAlone() {
    const own = new Clock();
    const link = createLoopback({ schedule: own.after });
    const told: string[] = [];
    const session = new Session(link.host, 'host', {
      onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
      onRepair: () => {}, onEnd: (reason) => told.push(reason),
    }, { build: 'v1', pickMatch: () => ({ seed: 11 }) });
    session.begin();
    const say = (message: object) => {
      link.guest.send({ v: PROTOCOL, ...message });
      own.to(own.now + 10);
    };
    say({ t: 'hello', build: 'v1' });
    return { told, session, say };
  }
  const ready = { t: 'ready', vehicle: 'abrams', shell: 'shell' };

  it('counts for the very next match only', () => {
    const { told, session, say } = hostAlone();
    say({ t: 'lobby', m: 1 });
    session.allRandom();
    session.match!.settled = true;
    session.again();
    for (const m of [0, 1, 3, 4]) say({ ...ready, m });
    expect([told, session.peer.ready]).toEqual([['open', 'match'], false]);
    say({ ...ready, m: 2 });
    session.frame(1);
    expect(told).toEqual(['open', 'match']); // the player reads first that the guest wants no "All random" match
    for (let i = 0; i < DECLINE_NOTICE; i++) session.frame(1);
    expect(told).toEqual(['open', 'match', 'match']);
  });

  it('is none without the number of its match, or with a flag of another kind', () => {
    const message = { v: PROTOCOL, ...ready };
    expect([readMessage({ ...message, m: 2 }), readMessage({ ...message, m: 2, all: true })]).not.toContain(null);
    for (const wrong of [{}, { m: null }, { m: 2, all: false }, { m: 2, all: 1 }]) expect(readMessage({ ...message, ...wrong })).toBeNull();
    const { told, session, say } = hostAlone();
    session.ready(RANDOM);
    say(ready);
    expect(told).toEqual(['open', 'lost']);
  });

  it('gives no "All random" match for a vehicle that it names', () => {
    const { session, say } = hostAlone();
    say({ t: 'lobby', m: 1 });
    session.allRandom();
    session.match!.settled = true;
    session.again();
    say({ ...ready, m: 2, all: true });
    for (let i = 0; i < DECLINE_NOTICE; i++) session.frame(1);
    expect([session.match!.settled, session.all]).toEqual([false, false]);
  });
});

describe('a forged setup', () => {
  const pickOf = (vehicle: string, shell: string) => ({ vehicle, shell });
  const good = pickOf('abrams', 'shell');
  const start = { v: PROTOCOL, t: 'start', m: 1, seed: 1, host: 'player', delay: 6, ...drawAll(1), all: true };

  it.each<[string, object]>([
    ['an unknown vehicle', { computer: pickOf('zeppelin', 'shell') }],
    ['a vehicle nobody can choose', { computer: pickOf('runnerBike', 'shell') }],
    ['a vehicle left random', { computer: pickOf('random', 'shell') }],
    ['an unknown shell', { player: pickOf('abrams', 'nuke') }],
    ['a shell left random', { player: pickOf('abrams', 'random') }],
    ['an unknown map', { map: 'atlantis' }],
    ['a seeded mark of another kind', { seeded: false }],
  ])('with %s is refused by the guest, and the session ends', (_name, change) => {
    expect(readMessage(start)).not.toBeNull();
    expect(readMessage({ ...start, ...change })).toBeNull();
    const { told, say } = guestAlone();
    say({ ...start, ...change });
    expect(told).toEqual(['open', 'lost']);
  });

  function guestAlone() {
    const own = new Clock();
    const { host, guest } = createLoopback({ schedule: own.after });
    const told: string[] = [];
    const session = new Session(guest, 'guest', {
      onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
      onRepair: () => {}, onEnd: (reason) => told.push(reason),
    }, { build: 'v1' });
    session.begin();
    const say = (message: object) => {
      host.send({ v: PROTOCOL, ...message });
      own.to(own.now + 10);
    };
    say({ t: 'hello', build: 'v1' });
    return { told, session, say };
  }

  const otherMap = MAP_IDS.find((id) => id !== start.map)!;
  it.each<[string, object]>([
    ['another vehicle for the host', { player: { ...start.player, vehicle: CHOOSABLE.find((id) => id !== start.player.vehicle) } }],
    ['another shell for the guest', { computer: { ...start.computer, shell: SHELL_ORDER.find((id) => id !== start.computer.shell) } }],
    ['another map', { map: otherMap }], ['no map', { map: undefined }], ['another seed', { seed: 2 }],
  ])('that draws everything, with %s than its seed draws, is refused: the session ends', (_name, change) => {
    const { told, session, say } = guestAlone();
    session.lobby();
    say({ ...start, ...change });
    expect(told).toEqual(['open', 'lost']);
  });

  it.each<[string, MapId | null | undefined, MapId | undefined, string]>([
    ['the map that it was told of', otherMap, otherMap, 'match'], ['a random one, as it was told', null, undefined, 'match'],
    ['a random one, told of none', undefined, undefined, 'match'], ['another than it was told of', otherMap, start.map, 'lost'],
    ['a random one instead of what it was told of', otherMap, undefined, 'lost'], ['one instead of a random one', null, otherMap, 'lost'],
    ['one that it was never told of', undefined, otherMap, 'lost'],
  ])('of an ordinary match gives the guest %s, or it ends the session', (_name, shown, map, then) => {
    const { told, session, say } = guestAlone();
    if (shown !== undefined) say({ t: 'map', map: shown });
    session.ready({ vehicle: 'abrams', shell: 'shell' });
    say({ t: 'ready', m: 1, ...good });
    say({ t: 'start', m: 1, seed: 1, host: 'player', delay: 6, player: good, computer: good, ...(map && { map }) });
    expect(told).toEqual(['open', then]);
  });

  describe('of an ordinary match in which something is left to chance', () => {
    const SEED = 4;
    const mine: Wish = { vehicle: 'random', shell: 'lance' };
    const theirs: Wish = { vehicle: 'tiger2', shell: 'random' };
    const draws = drawsOf(SEED);
    const player = drawPick(theirs, draws); // the host moves first, and draws first
    const honest = { player, computer: drawPick(mine, draws) };
    const others = {
      vehicle: CHOOSABLE.find((id) => id !== honest.computer.vehicle)!, shell: DAMAGING_SHELLS.find((id) => id !== player.shell)!,
    };

    it.each<[string, object, object | null, string]>([
      ['as the seed draws it', honest, theirs, 'match'],
      ['another vehicle for the guest', { ...honest, computer: { ...honest.computer, vehicle: others.vehicle } }, theirs, 'lost'],
      ['another shell for the host', { ...honest, player: { ...player, shell: others.shell } }, theirs, 'lost'],
      ['another seed', { ...honest, seed: SEED + 1 }, theirs, 'lost'],
      ['a host that has not said what it asks for', honest, null, 'lost'],
    ])('with %s: match or lost', (_name, change, said, then) => {
      const { told, session, say } = guestAlone();
      session.ready(mine);
      if (said) say({ t: 'ready', m: 1, ...said });
      say({ t: 'start', m: 1, seed: SEED, host: 'player', delay: 6, ...change });
      expect(told).toEqual(['open', then]);
    });
  });

  it('that is not of everything drawn is refused once both have asked for that', () => {
    const { all: _, map: __, ...ordinary } = start;
    const { told, session, say } = guestAlone();
    session.lobby();
    say(start);
    session.match!.settled = true;
    session.again();
    say({ t: 'ready', m: 2, ...RANDOM, all: true });
    say({ ...ordinary, m: 2, host: 'computer' }); // just as the seed draws it but for the map
    expect(told).toEqual(['open', 'match', 'lost']);
  });

  it('that draws everything is taken only by a guest that is at the selection', () => {
    const early = guestAlone();
    early.say(start);
    expect(early.told).toEqual(['open', 'lost']);
    const ready = guestAlone();
    ready.session.lobby();
    ready.say(start);
    expect(ready.told).toEqual(['open', 'match']);
    const setup: Partial<MatchSetup> = { all: true };
    expect(ready.session.all).toBe(setup.all);
  });

  it('that draws everything is taken after a match only by a guest that has asked for that', () => {
    const ways: [string, (s: Session) => void, string][] = [
      ['is at the selection', () => {}, 'lost'], ['has picked', (s) => s.ready({ vehicle: 'tiger2', shell: 'lance' }), 'lost'],
      ['has picked both random cards', (s) => s.ready(RANDOM), 'lost'], ['asks for a rematch', (s) => s.again(), 'match'],
    ];
    for (const [name, ask, then] of ways) {
      const { told, session, say } = guestAlone();
      session.lobby();
      say(start);
      session.match!.settled = true;
      session.lobby();
      ask(session);
      say({ ...start, m: 2, host: 'computer' });
      expect(told, name).toEqual(['open', 'match', then]);
    }
  });
});

describe('a proposal of an "All random" match', () => {
  const PROPOSES = 'Opponent proposes: All random';
  const ACCEPT = 'Accept all random';
  const DECLINED = 'Opponent chose their own: ordinary match';
  type Side = ReturnType<typeof pair>['sides'][number];
  const text = (side: Side) => side.screen().textContent;
  const drawn = ({ matches }: Side) => {
    const { map, player, computer, playerShell, computerShell } = matches.at(-1)!.rules.state;
    return [map, player.id, computer.id, playerShell, computerShell];
  };

  /** Two devices on the result of their first match, "All random" or not. The seed of the next match is 12. */
  function afterMatch(all = false) {
    const both = pair(11, 12);
    const { sides: [host, guest], rest: settle } = both;
    if (all) press(host.screen().all('raf-all-random')[0]);
    else for (const side of [guest, host]) pick(side, 1, 1);
    settle();
    expect([host.luck, guest.luck]).toEqual([[all], [all]]);
    for (const side of [host, guest]) side.matches[0].settled = true;
    for (const side of [host, guest]) side.versus.showResult(true, { wins: 1, losses: 0 }, []);
    settle();
    const propose = () => {
      press(host.screen().all('raf-change')[0]);
      press(host.screen().all('raf-all-random')[0]);
      settle();
    };
    return { ...both, settle, host, guest, propose };
  }

  const ACCEPTS: [string, (guest: Side) => void][] = [
    ['by Rematch on its result', (guest) => press(guest.screen().all('raf-primary')[0])],
    ['by the button over its vehicles', (guest) => {
      press(guest.screen().all('raf-change')[0]);
      expect(text(guest)).toContain(PROPOSES);
      press(guest.screen().all('raf-all-random')[0]);
    }],
    ['by the button over its shells', (guest) => {
      press(guest.screen().all('raf-change')[0]);
      press(guest.screen().all('raf-card')[1]);
      expect(text(guest)).toContain(PROPOSES);
      press(guest.screen().all('raf-all-random')[0]);
    }],
  ];
  it.each(ACCEPTS)('after any other match reaches the guest, which accepts %s: all is drawn, the same on both', (_name, accept) => {
    const { host, guest, propose, settle } = afterMatch();
    expect(text(guest)).not.toContain(PROPOSES);
    propose();
    expect(text(guest)).toContain(PROPOSES);
    expect([host.matches.length, guest.matches.length]).toEqual([1, 1]);
    accept(guest);
    settle();
    expect([host.luck, guest.luck]).toEqual([[false, true], [false, true]]);
    expect([drawn(host), drawn(guest)]).toEqual([allDrawnFrom(12), allDrawnFrom(12)]);
  });

  it('finds a guest that is at its selection already, and names the button', () => {
    const { guest, propose } = afterMatch();
    press(guest.screen().all('raf-change')[0]);
    expect(guest.screen().all('raf-all-random')).toHaveLength(0);
    propose();
    expect(text(guest)).toContain(PROPOSES);
    expect(names(guest.screen().all('raf-all-random'))).toEqual([ACCEPT]);
  });

  it.each([['after it has read of it', false], ['before it could', true]])(
    'is declined by a guest that picks its own %s: the host reads so before the start of an ordinary match', (_name, before) => {
      const { host, guest, settle, wait } = afterMatch();
      const own = () => {
        press(guest.screen().all('raf-change')[0]);
        pick(guest, 7, 1);
        settle();
      };
      press(host.screen().all('raf-change')[0]);
      press(host.screen().all('raf-map')[2]);
      if (before) own();
      press(host.screen().all('raf-all-random')[0]);
      settle();
      expect(text(host).includes(DECLINED)).toBe(before);
      if (!before) own();
      expect([text(host).includes(DECLINED), host.matches.length, guest.matches.length]).toEqual([true, 1, 1]);
      wait(DECLINE_NOTICE - 2 * PEER_PAUSE - 0.5);
      expect([text(host).includes(DECLINED), host.matches.length]).toEqual([true, 1]);
      wait(2);
      expect([host.luck, guest.luck]).toEqual([[false, false], [false, false]]);
      const { state } = guest.matches[1];
      expect([state.map, state.player.id, state.playerShell]).toEqual([SHOWN_MAPS[1], CHOOSABLE[6], SHELL_ORDER[1]]);
      expect(host.matches[1].rules.hash()).toBe(guest.matches[1].rules.hash());
    },
  );

  it('is gone from the guest once the host takes it back, and Rematch is an ordinary one again', () => {
    const { host, guest, propose, settle } = afterMatch();
    propose();
    press(guest.screen().all('raf-change')[0]);
    expect(guest.screen().all('raf-all-random')).toHaveLength(1);
    press(host.screen().all('raf-change')[0]);
    settle();
    expect([text(guest).includes(PROPOSES), guest.screen().all('raf-all-random').length]).toEqual([false, 0]);
    guest.versus.showResult(true, { wins: 1, losses: 0 }, []);
    expect(text(guest)).not.toContain(PROPOSES);
    press(guest.screen().all('raf-primary')[0]);
    pick(host, 7, 1);
    settle(); // at once: nobody wishes for anything else
    expect([host.luck, guest.luck]).toEqual([[false, false], [false, false]]);
    expect([host.matches[1].state.player.id, guest.matches[1].state.player.id]).toEqual([CHOOSABLE[6], CHOOSABLE[0]]);
  });

  it('that the guest has accepted as the host took it back is a proposal of the guest', () => {
    for (const agrees of [true, false]) {
      const { host, guest, propose, settle, wait } = afterMatch();
      propose();
      press(host.screen().all('raf-change')[0]);
      press(guest.screen().all('raf-primary')[0]); // the word of it is on its way
      settle();
      expect([host.matches.length, text(host).includes(PROPOSES)]).toEqual([1, true]);
      if (agrees) press(host.screen().all('raf-all-random')[0]);
      else pick(host, 7, 1);
      settle();
      expect(text(guest).includes(DECLINED)).toBe(!agrees);
      wait(DECLINE_NOTICE + 0.5);
      expect([host.luck, guest.luck]).toEqual([[false, agrees], [false, agrees]]);
      expect(host.matches[1].rules.hash()).toBe(guest.matches[1].rules.hash());
    }
  });

  it('comes from the guest too, by a rematch of an "All random" match: the host agrees, or the guest reads that it does not', () => {
    for (const agree of ['raf-primary', 'raf-all-random', null]) {
      const { host, guest, settle, wait } = afterMatch(true);
      press(guest.screen().all('raf-primary')[0]);
      settle();
      expect(text(host)).toContain(PROPOSES);
      if (agree !== 'raf-primary') press(host.screen().all('raf-change')[0]);
      expect(text(host)).toContain(PROPOSES);
      if (agree) press(host.screen().all(agree)[0]);
      else pick(host, 7, 1);
      settle();
      expect([guest.matches.length, text(guest).includes(DECLINED)]).toEqual(agree ? [2, false] : [1, true]);
      wait(DECLINE_NOTICE + 0.5);
      expect([host.luck, guest.luck]).toEqual([[true, agree !== null], [true, agree !== null]]);
    }
  });

  it('is accepted by the other side in one page, on whichever of them the screen is', () => {
    vi.useFakeTimers();
    try {
      for (const seat of ['host', 'guest'] as const) {
        const ui = screenOf();
        const matches: Lockstep[] = [];
        const luck: boolean[] = [];
        let switchSeat = () => {};
        let seats = 0;
        const versus = runLoopback(
          { versus: ui.menus, peerNotice: () => {}, offerSwitch: (run: () => void) => void (switchSeat = run) } as unknown as OverlayUi,
          {
            play(match, lucky) {
              ui.menus.close();
              matches.push(match);
              luck.push(lucky === true);
            },
            repaired: () => {}, decided: () => false, ended: () => {}, title: () => {}, reconnect: () => {},
          },
          { pickMatch: () => ({ seed: 11 }) },
        );
        const go = () => {
          for (let i = 0; i < 10; i++) {
            vi.advanceTimersByTime(16);
            versus.frame(0.016, false);
          }
        };
        const over = () => {
          switchSeat(); // both matches are known by then
          if (seat === 'host' || seats++ > 0) switchSeat();
          for (const match of matches) match.settled = true;
          matches.length = luck.length = 0;
          versus.showResult(true, { wins: 1, losses: 0 }, []);
          go();
        };
        versus.begin();
        go();
        // The host proposes one after an ordinary match; the guest can only after one that was all random.
        if (seat === 'host') pick(ui, 1, 1);
        else press(ui.screen().all('raf-all-random')[0]);
        go();
        expect(luck).toEqual([seat === 'guest']);
        over();
        if (seat === 'host') {
          press(ui.screen().all('raf-change')[0]);
          press(ui.screen().all('raf-all-random')[0]);
        } else press(ui.screen().all('raf-primary')[0]);
        go();
        expect(luck).toEqual([true]);
        expect(matches[0].state.map).toBe(allDrawnFrom(11)[0]);
        over();
        // Without a wish for all of it, there is none.
        press(ui.screen().all('raf-change')[0]);
        pick(ui, 7, 1);
        go();
        expect([luck, matches[0].state.player.id]).toEqual([[false], CHOOSABLE[6]]);
        versus.leave();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('is told in both languages', () => {
    const { guest, host, propose, settle } = afterMatch();
    propose();
    press(guest.screen().all('raf-change')[0]);
    setLang('zh-TW');
    expect(text(guest)).toContain('對手提議：全部隨機');
    expect(names(guest.screen().all('raf-all-random'))).toEqual(['接受全部隨機']);
    pick(guest, 7, 1);
    settle();
    expect(text(host)).toContain('對手自選：一般對戰');
  });
});

describe('a forged proposal', () => {
  const wish = { t: 'ready', vehicle: 'random', shell: 'random' };

  /** One session, with the other end of the link in the hands of the test. */
  function alone(role: 'host' | 'guest') {
    const own = new Clock();
    const link = createLoopback({ schedule: own.after });
    const told: string[] = [];
    const session = new Session(link[role], role, {
      onOpen: () => told.push('open'), onMatch: () => told.push('match'), onPeer: () => {},
      onRepair: () => {}, onEnd: (reason) => told.push(reason),
    }, { build: 'v1', pickMatch: () => ({ seed: 11 }) });
    session.begin();
    const say = (message: object) => {
      link[role === 'host' ? 'guest' : 'host'].send({ v: PROTOCOL, ...message });
      own.to(own.now + 10);
    };
    const pass = (seconds: number) => {
      for (let i = 0; i < seconds * 10; i++) session.frame(0.1);
    };
    say({ t: 'hello', build: 'v1' });
    /** An ordinary match, played to its end. */
    const play = () => {
      session.ready({ vehicle: 'abrams', shell: 'shell' });
      if (role === 'host') say({ ...wish, m: 1 });
      else {
        const side = { vehicle: 'abrams', shell: 'shell' };
        say({ t: 'ready', m: 1, ...side });
        say({ t: 'start', m: 1, seed: 1, host: 'player', delay: 6, player: side, computer: side });
      }
      expect(told).toEqual(['open', 'match']);
      session.match!.settled = true;
      session.lobby();
    };
    return { told, session, say, pass, play };
  }

  it.each(['host', 'guest'] as const)('of a wrong type ends the session of the %s, as any malformed message', (role) => {
    for (const all of [false, 1, 'true', null, {}]) {
      const { told, session, say, play } = alone(role);
      play();
      say({ ...wish, m: 2, all });
      expect([told, session.peer.ready, session.peer.proposes === true]).toEqual([['open', 'match', 'lost'], false, false]);
    }
  });

  it.each(['host', 'guest'] as const)('at a wrong time is none for the %s', (role) => {
    const first = alone(role);
    first.say({ ...wish, m: 1, all: true });
    expect([first.session.peer.proposes === true, first.session.isReady]).toEqual([false, false]); // of the first match only the button of the host makes such a one
    first.session.allRandom();
    expect([first.told, first.session.isReady]).toEqual([['open'], false]);
    const later = alone(role);
    later.play();
    for (const m of [0, 1, 3, 9]) later.say({ ...wish, m, all: true });
    expect([later.told, later.session.peer.proposes === true, later.session.peer.ready]).toEqual([['open', 'match'], false, false]);
  });

  it('with a vehicle or a shell of its own is only a pick', () => {
    for (const own of [{ vehicle: 'abrams' }, { shell: 'shell' }]) {
      const { session, say, play } = alone('guest');
      play();
      say({ ...wish, ...own, m: 2, all: true });
      expect([session.peer.ready, session.peer.proposes === true]).toEqual([true, false]);
      session.allRandom();
      expect(session.isReady).toBe(false); // there is nothing to accept
    }
  });

  it('makes nobody play one: a start of it is refused by a guest that has not accepted', () => {
    const start = { t: 'start', m: 2, seed: 1, host: 'computer', delay: 6, ...drawAll(1), all: true };
    const ways: [string, (s: Session) => void, string][] = [
      ['has said nothing', () => {}, 'lost'], ['has picked both random cards', (s) => s.ready(RANDOM), 'lost'],
      ['has accepted', (s) => s.allRandom(), 'match'], ['has pressed Rematch', (s) => s.again(), 'match'],
    ];
    for (const [name, act, then] of ways) {
      const { told, session, say, play } = alone('guest');
      play();
      say({ ...wish, m: 2, all: true });
      act(session);
      say(start);
      expect(told, name).toEqual(['open', 'match', then]);
    }
  });

  it('gives a host that has picked its own an ordinary match, however often it comes', () => {
    const { told, session, say, pass, play } = alone('host');
    play();
    session.ready({ vehicle: 'tiger2', shell: 'lance' });
    for (let i = 0; i < 5; i++) {
      say({ ...wish, m: 2, all: true });
      pass(DECLINE_NOTICE / 4); // the wait does not begin anew each time
    }
    expect(told).toEqual(['open', 'match', 'match']);
    expect([session.all, session.match!.state.player.id]).toEqual([false, 'tiger2']);
  });

  it('cannot be taken back for a match under way, nor by a "lobby" of another number', () => {
    const { session, say, play } = alone('guest');
    play();
    say({ ...wish, m: 2, all: true });
    for (const m of [0, 1, 3]) say({ t: 'lobby', m });
    expect(session.peer.proposes).toBe(true);
    say({ t: 'lobby', m: 2 });
    expect([session.peer.proposes, session.peer.ready]).toEqual([false, false]);
    session.again();
    const mine = alone('host');
    mine.play();
    mine.session.takeBack(); // there is nothing
    expect(mine.session.isReady).toBe(false);
  });
});

describe('an "All random" match from a seed that the URL names', () => {
  it.each([['host', false], ['guest', true]] as const)('of the %s: it is one of luck, for both: %s', (seeded, luck) => {
    const { sides: [host, guest], settle } = pairWith({ seeded }, 11);
    press(host.screen().all('raf-all-random')[0]);
    settle();
    expect([host.luck, guest.luck]).toEqual([[luck], [luck]]);
  });
});

/** One device with its screens, and the other end of the link in the hands of the test. */
function facing(role: 'host' | 'guest') {
  const own = new Clock();
  const link = createLoopback({ schedule: own.after });
  const ui = screenOf();
  const matches: Lockstep[] = [];
  const versus = runSession(
    { versus: ui.menus, peerNotice: () => {}, offerSwitch: () => {} } as unknown as OverlayUi,
    {
      play(match) {
        ui.menus.close();
        matches.push(match);
      },
      repaired: () => {}, decided: () => false, ended: () => {}, title: () => {}, reconnect: () => {},
    },
    link[role], role, { pickMatch: () => ({ seed: 11 }) },
  );
  versus.begin();
  const sent: { t: string; m?: number; all?: boolean }[] = [];
  link[role === 'host' ? 'guest' : 'host'].onMessage((message) => void sent.push(message as never));
  const say = (message: object) => {
    link[role === 'host' ? 'guest' : 'host'].send({ v: PROTOCOL, ...message });
    own.to(own.now + 1);
  };
  const pass = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 100); i++) versus.frame(0.01, false);
    own.to(own.now + 1);
  };
  const wish = { t: 'ready', vehicle: 'random', shell: 'random' };
  say({ t: 'hello', build: rulesKey() });
  /** An ordinary match, played to its end, and its result, a while later. */
  const result = () => {
    pick(ui, 1, 1);
    const own = { vehicle: CHOOSABLE[0], shell: SHELL_ORDER[1] };
    say({ t: 'ready', m: 1, ...own });
    if (role === 'guest') {
      say({ t: 'start', m: 1, seed: 1, host: 'player', delay: 6, player: own, computer: own });
    }
    expect(matches).toHaveLength(1);
    matches[0].settled = true;
    versus.showResult(true, { wins: 1, losses: 0 }, []);
    pass(1);
  };
  return { ...ui, say, pass, result, matches, sent, wish, leave: () => ui.screen().all('raf-leave')[0] };
}

describe('the screens while the other device says much', () => {
  const wish = { t: 'ready', vehicle: 'random', shell: 'random', m: 2 };
  const FLOODS: [string, 'host' | 'guest', (i: number) => object][] = [
    ['away', 'host', (i) => ({ t: 'away', on: i % 2 === 0 })], ['away', 'guest', (i) => ({ t: 'away', on: i % 2 === 0 })],
    ['ready', 'host', (i) => ({ ...wish, ...(i % 2 === 0 && { all: true }) })], ['ready', 'guest', (i) => ({ ...wish, ...(i % 2 === 0 && { all: true }) })],
    ['lobby and ready', 'guest', (i) => (i % 2 === 0 ? wish : { t: 'lobby', m: 2 })],
    ['map', 'guest', (i) => ({ t: 'map', map: MAP_IDS[i % 2] })],
  ];

  it.each(FLOODS)('%s in turn, to the %s: Disconnect is never made anew', (_name, role, message) => {
    const side = facing(role);
    side.result();
    side.say(message(0));
    const button = side.leave();
    for (let i = 1; i <= 100; i++) side.say(message(i));
    expect(side.leave()).toBe(button);
    for (let i = 0; i < 100; i++) { // in one second
      side.say(message(i));
      side.pass(0.01);
      expect(side.leave()).toBe(button);
    }
    expect(side.screen().hidden).toBe(false);
  });

  it.each(FLOODS)('%s, to the %s: what is pressed as it comes still disconnects, on the result and while waiting', (name, role, message) => {
    for (const waiting of [false, true]) {
      const side = facing(role);
      side.result();
      if (waiting) press(side.screen().all('raf-primary')[0]); // Rematch
      const button = side.leave();
      const before = side.screen().textContent;
      page.send(button, 'pointerdown');
      side.say(message(0));
      side.pass(PEER_PAUSE);
      if (waiting || name !== 'map') expect(side.screen().textContent).not.toBe(before); // the result does not name the map
      page.send(button, 'pointerup');
      if (button.isConnected) page.send(button, 'click'); // a browser sends none to a node that is gone
      side.pass(0.01);
      expect(side.sent.at(-1), `waiting: ${waiting}`).toMatchObject({ t: 'bye', why: 'left' });
    }
  });

  it('without a way to a rematch once it is gone, on the same button', () => {
    const side = facing('guest');
    side.result();
    const button = side.leave();
    side.say({ t: 'bye', why: 'left' });
    expect([side.leave(), button.textContent, side.screen().all('raf-primary').length]).toEqual([button, t('pvp.toTitle'), 0]);
    expect(side.screen().textContent).toContain(t('pvp.end.left'));
  });

  it.each<[string, 'host' | 'guest', object]>([
    ['lobby', 'host', { t: 'lobby', m: 2 }], ['ready', 'guest', wish], ['map', 'guest', { t: 'map', map: MAP_IDS[1] }], ['away', 'guest', { t: 'away', on: false }],
  ])('the same %s again and again, to the %s: nothing is drawn anew', (_name, role, message) => {
    const side = facing(role);
    side.result();
    side.say(message);
    side.pass(1);
    const button = side.leave();
    for (let i = 0; i < 100; i++) {
      side.say(message);
      side.pass(0.05);
    }
    expect(side.leave()).toBe(button);
  });

  it('have the last word of it a moment later, and what comes after a pause at once', () => {
    const side = facing('guest');
    side.result();
    side.say({ t: 'away', on: true });
    expect(side.screen().textContent).toContain(t('pvp.away'));
    side.say({ t: 'away', on: false });
    side.say(wish);
    expect(side.screen().textContent).toContain(t('pvp.away'));
    side.pass(PEER_PAUSE);
    expect(side.screen().textContent).toContain(t('pvp.peerReady'));
  });
});

describe('a press just as a proposal comes or goes', () => {
  const rematch = (side: ReturnType<typeof facing>) => press(side.screen().all('raf-primary')[0]);
  const asked = ({ sent }: ReturnType<typeof facing>) => sent.filter(({ t: of, m }) => of === 'ready' && m === 2).map(({ all = false }) => all);

  it.each(['host', 'guest'] as const)('is no Rematch of the %s for half a second, then it accepts', (role) => {
    const side = facing(role);
    side.result();
    side.say({ ...side.wish, m: 2, all: true });
    expect(side.screen().textContent).toContain(t('pvp.proposesAll'));
    rematch(side);
    side.pass(PROPOSAL_PAUSE - 0.05);
    rematch(side);
    side.pass(0.01);
    expect([asked(side), side.matches.length, side.screen().all('raf-primary').length]).toEqual([[], 1, 1]);
    side.pass(0.05);
    rematch(side);
    side.pass(0.01);
    if (role === 'guest') expect(asked(side)).toEqual([true]);
    else expect(side.matches).toHaveLength(2);
  });

  it('is none either as the host takes it back, nor before the screen says so', () => {
    const side = facing('guest');
    side.result();
    side.say({ t: 'away', on: true }); // drawn at once: what follows waits for PEER_PAUSE
    side.say({ ...side.wish, m: 2, all: true });
    expect(side.screen().textContent).not.toContain(t('pvp.proposesAll'));
    side.pass(0.1);
    rematch(side);
    side.pass(1.2);
    expect([asked(side), side.screen().textContent.includes(t('pvp.proposesAll'))]).toEqual([[], true]);
    side.say({ t: 'lobby', m: 2 });
    rematch(side);
    side.pass(0.1);
    expect(asked(side)).toEqual([]);
    side.pass(PROPOSAL_PAUSE);
    rematch(side);
    side.pass(0.1);
    expect(asked(side)).toEqual([false]);
  });

  it('does not accept by the button over the vehicles, which has just come under the finger', () => {
    const side = facing('guest');
    side.result();
    press(side.screen().all('raf-change')[0]);
    side.say({ ...side.wish, m: 2, all: true });
    const accept = () => press(side.screen().all('raf-all-random')[0]);
    accept();
    side.pass(0.01);
    expect([asked(side), side.screen().all('raf-card').length > 0]).toEqual([[], true]);
    side.pass(PROPOSAL_PAUSE);
    accept();
    side.pass(0.01);
    expect(asked(side)).toEqual([true]);
  });

  it('nor does the host by the one over the shells, though its own "All random" of the first match is immediate', () => {
    const side = facing('host');
    side.result();
    press(side.screen().all('raf-change')[0]);
    press(side.screen().all('raf-card')[1]);
    side.say({ ...side.wish, m: 2, all: true });
    const accept = () => press(side.screen().all('raf-all-random')[0]);
    accept();
    side.pass(0.01);
    expect([asked(side), side.matches.length]).toEqual([[], 1]);
    side.pass(PROPOSAL_PAUSE);
    accept();
    side.pass(0.01);
    expect([asked(side), side.matches.length]).toEqual([[true], 2]);
  });
});
