/**
 * How well can an RPC provider tell which accounts belong to one person? This plays the provider.
 * It is given only what a provider's log holds, guesses one sibling for every account, and is
 * scored against the truth. 100% means every guess was right. Compare with `chance`.
 */
export interface Seen {
  /** Arrival time at the provider, ms. */
  t: number;
  /** Source IP: an exit gateway, or the person's own address. */
  ip: string;
  account: string;
  /** JSON-RPC id. */
  id?: number;
}

export interface Score {
  attacker: string;
  right: number;
  accounts: number;
  rate: number;
  /** 95% Wilson interval of the rate. */
  low: number;
  high: number;
}

export interface Linkability { chance: number; scores: Score[]; /** The strongest attacker's score. */ worst: Score }

type Guess = (a: string, b: string) => number;

const push = <K, V>(m: Map<K, V[]>, k: K, v: V): void => { const xs = m.get(k); if (xs) xs.push(v); else m.set(k, [v]); };

/** Order-free pair scores for one kind of evidence. Higher means "more likely the same person". */
const attackers = (log: Seen[]): Record<string, Guess> => {
  const by = new Map<string, Seen[]>();
  for (const s of [...log].sort((x, y) => x.t - y.t)) push(by, s.account, s);
  const accountsOnIp = new Map<string, Set<string>>();
  for (const s of log) accountsOnIp.set(s.ip, (accountsOnIp.get(s.ip) ?? new Set()).add(s.account));
  const start = Math.min(...log.map((s) => s.t));
  const span = Math.max(...log.map((s) => s.t)) - start || 1;

  // A shared IP counts more when few accounts use it.
  const ips = new Map([...by].map(([a, xs]) => [a, new Set(xs.map((x) => x.ip))]));
  const ip: Guess = (a, b) => [...ips.get(a)!].reduce((n, x) => n + (ips.get(b)!.has(x) ? 1 / (accountsOnIp.get(x)!.size - 1 || 1) : 0), 0);

  // How often they arrive close together, above what two busy strangers would do by chance.
  const near = (w: number): Guess => (a, b) => {
    const xs = by.get(a)!, ys = by.get(b)!;
    let hits = 0, j = 0;
    for (const x of xs) {
      while (j < ys.length && ys[j].t < x.t - w) j++;
      if (j < ys.length && ys[j].t <= x.t + w) hits++;
    }
    const expected = xs.length * (1 - Math.exp((-2 * w * ys.length) / span));
    return (hits - expected) / Math.sqrt(expected + 1);
  };

  // Accounts of one person come and go together, when the wallet opens and closes.
  const session: Guess = (a, b) => {
    const xs = by.get(a)!, ys = by.get(b)!;
    return -Math.abs(xs[0].t - ys[0].t) - Math.abs(xs[xs.length - 1].t - ys[ys.length - 1].t);
  };

  // One account goes quiet as another appears, when a person switches from one to the other. The
  // wallet is open source, so the attacker also knows how long a new route takes to come up.
  const handover = (setup: number): Guess => (a, b) => {
    const xs = by.get(a)!, ys = by.get(b)!;
    const gap = (from: Seen[], to: Seen[]) => {
      const g = to[0].t - from[from.length - 1].t - setup;
      return g >= -3_000 ? Math.abs(g) : Infinity; // 3 s for the mixnet's jitter
    };
    return -Math.min(gap(xs, ys), gap(ys, xs));
  };

  // One counter shared by two accounts only ever climbs, and never gives both the same id. So each
  // id from one must fit between the ids the other sent just before and just after it.
  const fits = (xs: Seen[], ys: Seen[]): number => {
    let ok = 0, n = 0, j = 0;
    const own = new Set(xs.map((x) => x.id));
    for (const y of ys) {
      while (j < xs.length && xs[j].t < y.t) j++;
      // Skip calls closer than the mixnet's own jitter, since those can arrive out of order.
      let lo = j - 1, hi = j;
      while (lo >= 0 && y.t - xs[lo].t < 4_000) lo--;
      while (hi < xs.length && xs[hi].t - y.t < 4_000) hi++;
      if (lo < 0 || hi >= xs.length || y.id === undefined) continue;
      n++;
      if (!own.has(y.id) && xs[lo].id! < y.id && y.id < xs[hi].id!) ok++;
    }
    return n < 4 ? 0 : ok / n;
  };
  const ids: Guess = (a, b) => fits(by.get(a)!, by.get(b)!) + fits(by.get(b)!, by.get(a)!);

  return { 'same IP': ip, 'arrives together (2 s)': near(2_000), 'arrives together (10 s)': near(10_000), 'online at the same time': session, 'one takes over from the other': handover(0), 'takes over after a route setup': handover(11_000), 'request ids': ids };
};

const wilson = (k: number, n: number): [number, number] => {
  const z = 1.96, p = k / n, d = 1 + z ** 2 / n, m = p + z ** 2 / (2 * n), s = z * Math.sqrt((p * (1 - p)) / n + z ** 2 / (4 * n ** 2));
  return [Math.max(0, (m - s) / d), Math.min(1, (m + s) / d)];
};

/** `owner` maps every account to its person. Only the scoring reads it, never an attacker. */
export const measure = (log: Seen[], owner: ReadonlyMap<string, string>, random: () => number = Math.random): Linkability => {
  const accounts = [...new Set(log.map((s) => s.account))];
  const siblings = (a: string) => accounts.filter((b) => b !== a && owner.get(b) === owner.get(a));
  const scorable = accounts.filter((a) => siblings(a).length > 0);
  if (!scorable.length) throw new Error('nobody in this log has two accounts');
  const chance = scorable.reduce((n, a) => n + siblings(a).length / (accounts.length - 1), 0) / scorable.length;

  const scores = Object.entries(attackers(log)).map(([attacker, guess]): Score => {
    let right = 0;
    for (const a of scorable) {
      let best = -Infinity, pick: string[] = [];
      for (const b of accounts) {
        if (b === a) continue;
        const g = guess(a, b);
        if (g > best) { best = g; pick = [b]; } else if (g === best) pick.push(b);
      }
      // No evidence either way is a coin toss among the ties, not a win for whoever is listed first.
      if (owner.get(pick[Math.floor(random() * pick.length)]) === owner.get(a)) right++;
    }
    const [low, high] = wilson(right, scorable.length);
    return { attacker, right, accounts: scorable.length, rate: right / scorable.length, low, high };
  });
  return { chance, scores, worst: scores.reduce((x, y) => (y.rate > x.rate ? y : x)) };
};
