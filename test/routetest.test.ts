import { describe, expect, it } from 'vitest';
import { emptyMeter } from '../src/meter.js';
import type { OpenRoute } from '../src/route.js';
import { PASS, reasons, renderRouteTest, runRouteTest, type RouteTestDeps } from '../src/routetest.js';

/** A pretend Nym. `room` is how many routes can live at once. Time is virtual, so tests are instant. */
const world = (o: { room?: number; roomWithoutCover?: number; ips?: string[]; failFirst?: number; badReads?: number } = {}) => {
  let clock = 0, live = 0, opened = 0, peak = 0, fails = o.failFirst ?? 0;
  const openRoute: OpenRoute = async (opts) => {
    if (fails-- > 0) throw new Error('exit went quiet');
    const room = (opts?.coverTraffic ? o.room : (o.roomWithoutCover ?? o.room)) ?? 99;
    if (live >= room) throw new Error('no tunnel after 120 s');
    live++; peak = Math.max(peak, live);
    const ip = o.ips?.[opened] ?? `198.51.100.${opened + 1}`;
    opened++;
    let sent = 0, reads = 0, open = true;
    return {
      setupMs: 7_000,
      meter: () => ({ ...emptyMeter(), sent, wasmBytes: 30e6, gateways: ['gw.test'] }),
      close: async () => { if (open) live--; open = false; },
      fetch: async (_u, init) => {
        sent += 1000;
        if (!init?.body) return new Response(`${ip}\n`);
        const { method } = JSON.parse(String(init.body));
        if (method === 'eth_blockNumber' && reads++ < (o.badReads ?? 0)) throw new Error('timed out');
        return Response.json({ jsonrpc: '2.0', id: 1, result: method === 'eth_chainId' ? '0x61' : '0x10' });
      },
    };
  };
  const lines: string[] = [];
  const deps: RouteTestDeps = { openRoute, say: (l) => lines.push(l), sleep: async (ms) => { clock += ms; }, now: () => clock };
  return { deps, lines, stats: () => ({ live, opened, peak }) };
};

describe('go or no-go for several routes', () => {
  it('says GO when four routes work at once, and closes every one of them', async () => {
    const w = world();
    const t = await runRouteTest(w.deps);
    expect(t.rounds.map((r) => [r.routes, r.coverTraffic, r.pass])).toEqual([[1, true, true], [4, true, true]]);
    expect([t.verdict, t.best]).toEqual(['GO', 4]);
    expect(w.stats()).toMatchObject({ live: 0, peak: 4 });
  });

  it('steps down to what works, and tries cover traffic off once', async () => {
    const t = await runRouteTest(world({ room: 2, roomWithoutCover: 4 }).deps);
    expect(t.rounds.map((r) => [r.routes, r.coverTraffic, r.pass])).toEqual([[1, true, true], [4, true, false], [4, false, true], [3, true, false], [2, true, true]]);
    expect([t.verdict, t.best, t.bestWithoutCover]).toEqual(['GO WITH FEWER', 2, 4]);
  });

  it('says NO-GO when only one route ever works', async () => {
    const t = await runRouteTest(world({ room: 1 }).deps);
    expect([t.verdict, t.best]).toEqual(['NO-GO', 1]);
  });

  it('stops after the first round when there is no tunnel at all', async () => {
    const t = await runRouteTest(world({ room: 0 }).deps);
    expect(t.rounds).toHaveLength(1);
    expect(t.summary).toContain('says nothing yet');
  });

  it('gives a failed setup one more try', async () => {
    const t = await runRouteTest(world({ failFirst: 1 }).deps);
    expect(t.rounds[0].results[0].tries).toBe(2);
    expect(t.verdict).toBe('GO');
  });

  it('opens a route again when two share an exit', async () => {
    const ip = (n: number) => `198.51.100.${n}`;
    const t = await runRouteTest(world({ ips: [ip(1), ip(2), ip(3), ip(2), ip(5), ip(6)] }).deps);
    expect(t.rounds[1]).toMatchObject({ pass: true, reopenedForExit: 1, distinctExits: 4 });
  });

  it('fails the round when exits stay the same', async () => {
    const t = await runRouteTest(world({ ips: Array(40).fill('198.51.100.7') }).deps);
    expect(t.rounds[1].pass).toBe(false);
    expect(t.rounds[1].why).toContain('two routes left through the same exit');
  });

  it('allows one lost read but not two', async () => {
    expect((await runRouteTest(world({ badReads: 1 }).deps)).verdict).toBe('GO');
    expect((await runRouteTest(world({ badReads: 2 }).deps)).verdict).toBe('NO-GO');
  });

  it('fails a route that is slow, or that died while held open', () => {
    const ok = { tries: 1, setupMs: 1, exitIp: '198.51.100.1', chainId: 97, reads: Array(6).fill(900), failedReads: 0, aliveAfterHold: true };
    expect(reasons([ok])).toEqual([]);
    expect(reasons([{ ...ok, reads: Array(6).fill(PASS.maxMedianReadMs + 1) }])[0]).toContain('too slow');
    expect(reasons([{ ...ok, aliveAfterHold: false }])[0]).toContain('died');
  });

  it('never prints your own IP, and shouts if an exit has it', async () => {
    const t = await runRouteTest(world().deps);
    const clean = renderRouteTest(t, { where: 'test', directIp: '192.0.2.50', directBlocked: true });
    expect(clean).not.toContain('192.0.2.50');
    expect(clean).toContain('not seen at any of the 5 exits');
    expect(clean).toContain('| 4 | on | yes | 7.0 s |');
    expect(renderRouteTest(t, { where: 'test', directIp: '198.51.100.2' })).toContain('This is a leak');
  });
});
