import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Accounts, type AccountState } from '../src/accounts.js';
import { providerView, type Sent } from '../src/providerview.js';
import { firstContact, renderWalk, runWalk } from '../src/walk.js';
import { DEFAULT_RPC_URL, TESTNET_TOKENS } from '../src/config.js';
import { emptyMeter } from '../src/meter.js';
import { nextGap, RefreshClocks } from '../src/refresh.js';
import type { OpenRoute } from '../src/route.js';
import { RoutePool, type PoolOptions } from '../src/routepool.js';
import { fakeRpc } from './fake-rpc.js';

/** Records what each route carried, as the provider behind its exit would see it. */
const routes = (o: { fail?: (n: number) => boolean; setupFails?: number; exits?: string[] } = {}) => {
  const all: Array<{ n: number; open: boolean; bodies: string[] }> = [];
  let setupFails = o.setupFails ?? 0;
  const open: OpenRoute = async () => {
    if (setupFails-- > 0) throw new Error('no tunnel');
    const me = { n: all.length, open: true, bodies: [] as string[] };
    all.push(me);
    const rpc = fakeRpc();
    return {
      setupMs: 1, exit: o.exits ? o.exits[me.n] : `exit${me.n}`,
      meter: () => ({ ...emptyMeter(), sent: 10 * me.bodies.length, received: me.bodies.length }),
      close: async () => { me.open = false; },
      fetch: async (u, i) => {
        if (!me.open) throw new Error('route closed');
        me.bodies.push(String(i?.body));
        if (o.fail?.(me.n)) throw new Error('exit silent');
        return rpc.fetchFn(u, i);
      },
    };
  };
  return { all, open, live: () => all.filter((r) => r.open).length };
};
const call = { method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('route pool', () => {
  it('opens a route on first use, keeps it for that account only, and closes it when idle', async () => {
    const r = routes();
    const p = new RoutePool(r.open, { idleMs: 1000 });
    expect(r.all).toHaveLength(0);
    await Promise.all([p.fetchFor('a')('https://x', call), p.fetchFor('a')('https://x', call), p.fetchFor('b')('https://x', call)]);
    expect(r.all.map((x) => x.bodies.length)).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(1001);
    expect([r.live(), p.openAccounts()]).toEqual([0, []]);
  });

  it('closes the longest-rested route when full, and never opens more than allowed', async () => {
    const r = routes();
    const p = new RoutePool(r.open, { maxOpen: 2 });
    for (const a of ['a', 'b', 'a', 'c']) await p.fetchFor(a)('https://x', call);
    expect(p.openAccounts()).toEqual(['a', 'c']);
    await Promise.all(['a', 'b', 'c', 'd', 'e'].map((a) => p.fetchFor(a)('https://x', call)));
    expect(r.live()).toBeLessThanOrEqual(2);
  });

  /** Routes that take 10 s to open. `answers[n]` is how long exit n takes, or 'never', or 'error'. */
  const timed = (answers: Array<number | 'never' | 'error' | 429>, setup: Array<number | 'never'> = []) => {
    const r = routes();
    let k = 0;
    const open: OpenRoute = async (o) => {
      const i = k++, s = setup[i] ?? 10_000;
      await new Promise((ok) => { if (s !== 'never') setTimeout(ok, s); });
      const route = await r.open(o), a = answers[i] ?? 1_000;
      return { ...route, fetch: async (u, init) => {
        const res = await route.fetch(u, init);
        if (a === 429) return new Response('', { status: 429 });
        await new Promise((ok) => { if (typeof a === 'number') setTimeout(ok, a); else if (a === 'error') setTimeout(ok, 500); });
        if (a === 'error') throw new Error('operation timed out');
        return res;
      } };
    };
    const states: string[] = [];
    const p = new RoutePool(open, { onChange: (_a, s, _r, why) => states.push(why ? `${s}: ${why}` : s) });
    const time = async () => {
      const t0 = Date.now();
      let at = NaN;
      const got = p.fetchFor('a')('https://x', call).then((x) => { at = (Date.now() - t0) / 1000; return x.status; }, (e: Error) => { at = (Date.now() - t0) / 1000; return e.message; });
      await vi.advanceTimersByTimeAsync(170_000);
      return [await got, at];
    };
    return { r, p, states, time, count: () => k };
  };

  it('opens a second route beside a silent one after 15 s, and says so', async () => {
    const direct = vi.spyOn(globalThis, 'fetch');
    const t = timed(['never', 1_000]);
    expect(await t.time()).toEqual([200, 36]); // 10 s tunnel, 15 s patience, 10 s tunnel, 1 s answer
    expect(t.states.slice(0, 5)).toEqual(['opening', 'open', 'retrying: no answer 15 s after the tunnel came up', 'open', 'open']);
    expect(t.r.all[0].open).toBe(false);
    expect(direct).not.toHaveBeenCalled();
  });

  it('keeps the first route if it answers after all, and closes the spare', async () => {
    const t = timed([20_000, 60_000]);
    expect(await t.time()).toEqual([200, 30]);
    expect(t.count()).toBe(2);
    expect(t.r.live()).toBe(0); // both closed by now, one as the loser and one for resting
  });

  it('moves on at once when a route fails or a new exit is refused', async () => {
    expect(await timed(['error']).time()).toEqual([200, 21.5]);
    expect(await timed([429]).time()).toEqual([200, 21]);
  });

  it('does not wait for a tunnel that never comes up', async () => {
    expect(await timed([1_000, 1_000], ['never']).time()).toEqual([200, 36]);
  });

  it('gives up after three routes, with the last error', async () => {
    const t = timed(['error', 'error', 'error', 'error']);
    expect(await t.time()).toEqual(['operation timed out', 31.5]);
    expect([t.count(), t.p.openAccounts(), t.r.live()]).toEqual([3, [], 0]);
  });

  it('opens one spare, not two, when two calls wait on the same silent route', async () => {
    const t = timed(['never', 1_000]);
    const both = [t.p.fetchFor('a')('https://x', call), t.p.fetchFor('a')('https://x', call)];
    await vi.advanceTimersByTimeAsync(40_000);
    expect((await Promise.all(both)).map((x) => x.status)).toEqual([200, 200]);
    expect(t.count()).toBe(2);
  });

  it('replaces a route that worked before and then went silent', async () => {
    let quiet = false;
    const r = routes();
    const p = new RoutePool(async (o) => {
      const route = await r.open(o), first = r.all.length === 1;
      return { ...route, fetch: (u, i) => (quiet && first ? new Promise(() => {}) : route.fetch(u, i)) };
    }, {});
    await p.fetchFor('a')('https://x', call);
    quiet = true;
    const again = p.fetchFor('a')('https://x', call);
    await vi.advanceTimersByTimeAsync(15_001);
    expect((await again).status).toBe(200);
    expect(r.all.map((x) => x.open)).toEqual([false, true]);
  });

  it('does not reopen a route that was closed on purpose', async () => {
    const t = timed([5_000]);
    const got = expect(t.p.fetchFor('a')('https://x', call)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(5_000);
    const shut = t.p.closeAll();
    await vi.advanceTimersByTimeAsync(60_000);
    await shut; await got;
    expect([t.count(), t.r.live()]).toEqual([1, 0]);
  });

  it('frees the place of a setup that failed', async () => {
    const r = routes({ setupFails: 1 });
    const p = new RoutePool(r.open, { maxOpen: 1, maxTries: 1 });
    await expect(p.fetchFor('a')('https://x', call)).rejects.toThrow('no tunnel');
    expect((await p.fetchFor('b')('https://x', call)).status).toBe(200);
  });
});

describe('exits and data', () => {
  it('draws another exit when one was used by a different account, even after that route closed', async () => {
    const r = routes({ exits: ['X', 'X', 'Y', 'X'] });
    const p = new RoutePool(r.open, {});
    await p.fetchFor('a')('https://x', call);
    await p.close('a');
    await p.fetchFor('b')('https://x', call);
    expect(r.all.map((x) => [x.open, x.bodies.length])).toEqual([[false, 1], [false, 0], [true, 1]]);
    await p.close('a');
    await p.fetchFor('a')('https://x', call); // its own old exit is fine
    expect(r.all[3].bodies).toHaveLength(1);
  });

  it('fails rather than share when every exit offered is taken', async () => {
    const r = routes({ exits: Array(9).fill('X') });
    const p = new RoutePool(r.open, { maxTries: 1 });
    await p.fetchFor('a')('https://x', call);
    await expect(p.fetchFor('b')('https://x', call)).rejects.toThrow(/already used/);
    expect(r.live()).toBe(1);
  });

  it('counts data over open and closed routes, once each', async () => {
    const p = new RoutePool(routes().open, {});
    await p.fetchFor('a')('https://x', call);
    await p.fetchFor('b')('https://x', call);
    await p.close('a');
    expect(p.usage()).toEqual({ sent: 20, received: 2 });
    await p.closeAll();
    expect(p.usage()).toEqual({ sent: 20, received: 2 });
  });
});

describe('the walk through every account', () => {
  const walk = async (exits?: string[]) => {
    const r = routes({ exits });
    let onRoute: (...x: Parameters<NonNullable<PoolOptions['onChange']>>) => void = () => {};
    const sent: Sent[] = [], errors: string[] = [];
    let listener: (a: string, s: AccountState) => void = () => {};
    const accounts = new Accounts({
      rpcUrl: DEFAULT_RPC_URL, openRoute: r.open, clock: { meanMs: 9_000, minMs: 4_000 },
      pool: { idleMs: 20_000, onChange: (...x) => onRoute(...x), onCall: (c) => sent.push({ t: Date.now(), exit: c.exit, body: c.body }) },
      onState: (a, s) => listener(a, s), onError: (_a, e) => errors.push(String(e)),
    });
    for (let i = 0; i < 4; i++) accounts.add();
    const run = runWalk({ accounts, sent, errors, openRoute: r.open, say: () => {}, onState: (f) => { listener = f; }, onRoute: (f) => { onRoute = f; }, costs: true, now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(400_000);
    return { r, result: await run };
  };

  it('passes when no exit saw two accounts, and leaves nothing open', async () => {
    const { r, result } = await walk();
    expect(result.why).toEqual([]);
    expect(result.steps.map((s) => s.refreshes > 0)).toEqual(Array(8).fill(true));
    expect(new Set(result.visitors.map((v) => v.exit)).size).toBe(8); // the second round gets new routes
    expect(result.visitors.every((v) => v.addresses.length === 1 && v.ids.join() === '1,2,3')).toBe(true);
    expect(result.costs.map((c) => c.works)).toEqual([true, true, true]);
    expect(r.live()).toBe(0);
    const md = renderWalk(result, 'test');
    expect(md).toContain('**PASS.**');
    for (const s of result.steps) expect(md).not.toContain(s.account); // only shortened addresses are printed
  });

  it('does not pass when the exits cannot be named', async () => {
    const { result } = await walk([]);
    expect(result.pass).toBe(false);
    expect(result.why.join()).toContain('cannot vouch');
  });

  it('splits a first request into its parts, and admits what the log did not say', () => {
    const line = (ms: number, l: string) => ({ ms, line: l });
    const trail = [
      line(10_000, "[dns] resolving 'rpc.test' over DoH..."), line(18_000, "[dns] endpoint https://9.9.9.9/dns-query timed out for 'rpc.test'; rotating"),
      line(21_000, "[dns] resolved 'rpc.test' => 192.0.2.9 via https://1.1.1.1/dns-query"), line(22_000, '[fetch] TCP connected to 192.0.2.9:8545'),
      line(24_000, '[fetch] origin lock RELEASED for rpc.test:8545'), line(25_500, '[fetch] 200 OK (300 bytes, reusable=true)'),
    ];
    const of = (t: typeof trail) => firstContact('a', { exit: 'X', meter: () => ({ ...emptyMeter(), trail: t }) });
    expect(of(trail)).toMatchObject({ lookupMs: 11_000, resolver: '1.1.1.1', failedLookups: ['9.9.9.9 timed out after 8.0 s'], connectMs: 3_000, answerMs: 1_500 });
    const refused = [trail[0], line(11_500, "[dns] endpoint https://9.9.9.9/dns-query failed for 'rpc.test': IO error: refused; rotating")];
    expect(of(refused).failedLookups).toEqual(['9.9.9.9 IO error: refused after 1.5 s']);
    expect(of(trail.slice(0, 2))).toMatchObject({ failedLookups: ['9.9.9.9 timed out after 8.0 s'], lookupMs: undefined, connectMs: undefined, answerMs: undefined });
  });

  it('spots two accounts behind one exit', () => {
    const [a, b] = ['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40)];
    const v = providerView([a, b].map((x) => ({ t: 0, exit: 'X', body: JSON.stringify({ id: 1, params: [x] }) })), [a, b]);
    expect(v).toMatchObject([{ exit: 'X', addresses: [a, b], calls: 2, ids: [1] }]);
  });
});

describe('refresh clocks', () => {
  it('draws gaps with the right average and floor', () => {
    const xs = Array.from({ length: 20_000 }, () => nextGap({ meanMs: 45_000, minMs: 8_000 }));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(8_000);
    expect(xs.reduce((a, b) => a + b) / xs.length / 45_000).toBeCloseTo(1, 1);
  });

  it('keeps going after a failed refresh and stops when told', async () => {
    let n = 0;
    const c = new RefreshClocks(async () => { n++; throw new Error('offline'); }, { meanMs: 100, minMs: 100 });
    c.start('a', true);
    await vi.advanceTimersByTimeAsync(350);
    expect(n).toBe(4);
    c.stop('a');
    await vi.advanceTimersByTimeAsync(1000);
    expect(n).toBe(4);
  });
});

describe('several accounts', () => {
  const setup = () => {
    const r = routes();
    const seen: string[] = [];
    const w = new Accounts({ rpcUrl: DEFAULT_RPC_URL, openRoute: r.open, tokens: [TESTNET_TOKENS.WBNB], clock: { meanMs: 1000, minMs: 1000 }, onState: (a) => seen.push(a) });
    return { r, w, seen, a: w.add(), b: w.add(), c: w.add() };
  };

  it('never lets one route carry two addresses, and sends the same id everywhere', async () => {
    const { r, w, a, b, seen } = setup();
    w.show(a); await vi.advanceTimersByTimeAsync(2_500);
    w.show(b); await vi.advanceTimersByTimeAsync(2_500);
    expect(new Set(seen)).toEqual(new Set([a, b]));
    const who = r.all.map((x) => w.list.filter((adr) => x.bodies.join().toLowerCase().includes(adr.slice(2).toLowerCase())));
    expect(who).toEqual([[a], [b]]);
    // Every refresh is the same batch, whether the account is new, returning or already open.
    for (const s of r.all.flatMap((x) => x.bodies)) { expect(JSON.parse(s).map((c: { id: number; method: string }) => [c.id, c.method])).toEqual([[1, 'eth_chainId'], [2, 'eth_blockNumber'], [3, 'eth_getBalance'], [4, 'eth_call']]); }
  });

  it('refreshes only the account on screen, and touches no other one', async () => {
    const { r, w, a, seen } = setup();
    expect(r.all).toHaveLength(0);
    w.show(a);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.all).toHaveLength(1);
    expect(new Set(seen)).toEqual(new Set([a]));
  });

  it('goes quiet when paused, lets the route close, and loads again on resume', async () => {
    const { r, w, a, seen } = setup();
    w.show(a); await vi.advanceTimersByTimeAsync(1_500);
    w.pause(); await vi.advanceTimersByTimeAsync(61_000);
    const n = seen.length;
    expect(r.live()).toBe(0);
    w.resume(); await vi.advanceTimersByTimeAsync(500);
    expect([r.live(), seen.length]).toEqual([1, n + 1]);
  });

  it('shows nothing when the RPC is on another chain', async () => {
    const r = routes(), seen: string[] = [], errors: string[] = [];
    const w = new Accounts({ rpcUrl: DEFAULT_RPC_URL, onState: (a) => seen.push(a), onError: (_a, e) => errors.push(String(e)),
      openRoute: async (o) => ({ ...(await r.open(o)), fetch: fakeRpc({ chainId: 56 }).fetchFn }) });
    w.show(w.add()); await vi.advanceTimersByTimeAsync(500);
    expect([seen, errors.length]).toEqual([[], 1]);
  });

  it('closes everything on lock', async () => {
    const { r, w, a, seen } = setup();
    w.show(a); await vi.advanceTimersByTimeAsync(1_500);
    await w.lock();
    const n = seen.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect([r.live(), seen.length]).toEqual([0, n]);
    const call = expect(w.core(a).blockNumber()).rejects.toThrow(/locked/);
    await vi.advanceTimersByTimeAsync(5_000); // viem waits before its one retry
    await call;
  });
});
