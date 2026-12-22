import { describe, expect, it } from 'vitest';
import { measure, type Seen } from '../src/linkability.js';
import { BEHAVIOURS, seeded, simulate, WORLD } from '../src/simulate.js';

const small = { ...WORLD, people: 15 };
const run = (i: number, world = small) => {
  const random = seeded(7);
  const { log, owner } = simulate(BEHAVIOURS[i], world, random);
  const m = measure(log, owner, random);
  return { ...m, of: (k: string) => m.scores.find((s) => s.attacker === k)!.rate };
};

describe('linkability score', () => {
  it('works out pure chance', () => {
    expect(run(0).chance).toBeCloseTo(3 / 59);
  });

  it('links nearly everyone when one tunnel carries the whole wallet', () => {
    const r = run(0);
    expect(r.of('same IP')).toBeGreaterThan(0.9);
    expect(r.of('arrives together (2 s)')).toBeGreaterThan(0.95);
  });

  it('shows that separate exits alone change nothing while accounts refresh together', () => {
    const r = run(1);
    expect(r.of('same IP')).toBeLessThan(0.3);
    expect(r.of('arrives together (2 s)')).toBeGreaterThan(0.95);
  });

  it('shows that a shared request counter undoes separate exits and separate clocks', () => {
    expect(run(2).of('request ids')).toBeGreaterThan(0.95);
    expect(run(3).of('request ids')).toBeLessThan(0.2);
  });

  it('still links accounts that come online together, and less so when only one is on screen', () => {
    const short = { ...small, sessionMs: 600_000 };
    expect(run(3, short).worst.rate).toBeGreaterThan(0.5);
    expect(run(4, short).worst.rate).toBeLessThan(run(3, short).worst.rate);
  });

  it('gives no credit for a tie, whatever the order of the accounts', () => {
    // Two people, no evidence at all: the first account listed must not win by default.
    const log: Seen[] = ['a1', 'a2', 'b1', 'b2'].map((account) => ({ t: 0, ip: account, account, id: 1 }));
    const owner = new Map(log.map((s) => [s.account, s.account[0]]));
    let right = 0;
    for (let s = 0; s < 300; s++) right += measure(log, owner, seeded(s)).scores.find((x) => x.attacker === 'request ids')!.right;
    expect(right / 1200).toBeGreaterThan(0.25);
    expect(right / 1200).toBeLessThan(0.42);
  });

  it('refuses a log where nobody has two accounts', () => {
    expect(() => measure([{ t: 0, ip: 'x', account: 'a' }], new Map([['a', 'p']]))).toThrow(/two accounts/);
  });
});
