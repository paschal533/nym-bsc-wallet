import type { Seen } from './linkability.js';
import { nextGap } from './refresh.js';

/** What a wallet does with several accounts. Each step removes one way to link them. */
export interface Behaviour {
  name: string;
  /** Everything through the person's one exit, or each account through its own. */
  routes: 'one' | 'per account';
  /**
   * All accounts refresh at the same moment, each on its own clock, or only the one on screen
   * refreshes at all while the person moves between them.
   */
  timing: 'together' | 'own clock' | 'on screen';
  /** viem's shared counter, or the same id for every request. */
  ids: 'shared counter' | 'blinded';
}

export const BEHAVIOURS: Behaviour[] = [
  { name: 'One Nym tunnel for the wallet', routes: 'one', timing: 'together', ids: 'shared counter' },
  { name: 'One route per account, refreshed together', routes: 'per account', timing: 'together', ids: 'blinded' },
  { name: 'One route per account, own clocks, viem ids', routes: 'per account', timing: 'own clock', ids: 'shared counter' },
  { name: 'One route per account, own clocks, blinded ids', routes: 'per account', timing: 'own clock', ids: 'blinded' },
  { name: 'One route per account, only the one on screen, blinded ids', routes: 'per account', timing: 'on screen', ids: 'blinded' },
];

export interface World {
  people: number;
  accountsEach: number;
  /** How long the provider watches. */
  watchMs: number;
  /** How long one wallet stays open. Equal to watchMs, everyone is online the whole time. */
  sessionMs: number;
  exits: number;
  callsPerRefresh: number;
  /** Wait for a new route when an account is first shown. 11 to 13 s in the live run. */
  setupMs: { from: number; to: number };
  /** Mixnet delay of one call: at least `base`, plus an exponential tail with mean `tail`. */
  delayMs: { base: number; tail: number };
}

/** 639 exits and 0.6 s to 2.6 s come from the research notes. The rest are plain guesses, stated with every result. */
export const WORLD: World = { people: 40, accountsEach: 4, watchMs: 3_600_000, sessionMs: 3_600_000, exits: 639, callsPerRefresh: 4, setupMs: { from: 11_000, to: 13_500 }, delayMs: { base: 600, tail: 700 } };

/** Small seeded generator (mulberry32), so a published number can be reproduced. */
export const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

/** The provider's log for a crowd whose wallets all behave the same way. Uses the wallet's real clock. */
export const simulate = (b: Behaviour, w: World, random: () => number): { log: Seen[]; owner: Map<string, string> } => {
  const log: Seen[] = [];
  const owner = new Map<string, string>();
  const exit = () => `exit-${Math.floor(random() * w.exits)}`;
  for (let p = 0; p < w.people; p++) {
    const from = random() * (w.watchMs - w.sessionMs);
    const mine = Array.from({ length: w.accountsEach }, (_, i) => `p${p}a${i}`);
    const shared = exit();
    const route = new Map(mine.map((a) => [a, b.routes === 'one' ? shared : exit()]));
    for (const a of mine) owner.set(a, `p${p}`);
    const due: Array<{ t: number; account: string }> = [];
    const tick = (group: string[], start: number, end: number) => {
      for (let t = start; t < end; t += nextGap({ random })) for (const account of group) due.push({ t, account });
    };
    const end = from + w.sessionMs;
    if (b.timing === 'together') tick(mine, from + random() * 5_000, end);
    if (b.timing === 'own clock') for (const a of mine) tick([a], from + nextGap({ random }), end);
    if (b.timing === 'on screen') {
      // The session is cut at random points, one stretch per account.
      const cuts = [0, ...Array.from({ length: mine.length - 1 }, random).sort((x, y) => x - y), 1];
      mine.forEach((a, i) => {
        // Even an account that is left at once has asked for its balance by then.
        const first = from + cuts[i] * w.sessionMs + w.setupMs.from + random() * (w.setupMs.to - w.setupMs.from);
        tick([a], first, Math.max(from + cuts[i + 1] * w.sessionMs, first + 1));
      });
    }
    let id = 0;
    for (const { t, account } of due.sort((x, y) => x.t - y.t)) {
      for (let k = 0; k < w.callsPerRefresh; k++) {
        const delay = w.delayMs.base - Math.log(1 - random()) * w.delayMs.tail;
        log.push({ t: t + delay, ip: route.get(account)!, account, id: b.ids === 'blinded' ? 1 : id++ });
      }
    }
  }
  return { log, owner };
};
