import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { PAGE_CSP } from '../src/csp.js';
import { servePage } from '../src/localserver.js';
import { meterSource } from '../src/meter.js';
import { openRouteOn, serveRoute, type MixModule, type Port } from '../src/route.js';

/** Two ends joined in memory, copying what crosses, as a real worker would. */
const pair = (mix: Partial<MixModule>) => {
  let toPage: (m: unknown) => void = () => {}, toWorker: (m: unknown) => void = () => {}, fail: (e: Error) => void = () => {};
  const setups: Array<Record<string, unknown>> = [];
  const state = { terminated: 0 };
  serveRoute(
    { post: (m) => queueMicrotask(() => toPage(structuredClone(m))), onMessage: (f) => { toWorker = f; } },
    { setupMixTunnel: async (o) => { setups.push(o); }, mixFetch: async () => new Response('ok'), disconnectMixTunnel: async () => {}, ...mix },
  );
  const port: Port = {
    post: (m) => queueMicrotask(() => toWorker(structuredClone(m))),
    onMessage: (f) => { toPage = f; },
    onError: (f) => { fail = f; },
    terminate: () => { state.terminated++; },
  };
  return { spawn: () => port, setups, state, crash: (m: string) => fail(new Error(m)) };
};

describe('one route in its own worker', () => {
  it('gives every route a fresh identity, with cover traffic on unless told otherwise', async () => {
    const a = pair({}), b = pair({});
    await openRouteOn(a.spawn);
    await openRouteOn(b.spawn, { coverTraffic: false, exit: 'nym-address' });
    expect(a.setups[0].clientId).not.toBe(b.setups[0].clientId);
    expect(a.setups[0]).toMatchObject({ disableCoverTraffic: false });
    // Lookups stay in the tunnel: every resolver is https on a bare IP, so nothing is looked up to reach it.
    for (const u of a.setups[0].dohEndpoints as string[]) expect(u).toMatch(/^https:\/\/\d+\.\d+\.\d+\.\d+\/dns-query$/);
    expect((a.setups[0].dohEndpoints as string[])[0]).toBe('https://1.1.1.1/dns-query');
    expect(a.setups[0]).not.toHaveProperty('preferredIpr');
    expect(b.setups[0]).toMatchObject({ disableCoverTraffic: true, preferredIpr: 'nym-address' });
  });

  it('carries a request and its reply across unchanged', async () => {
    let got: unknown;
    const p = pair({ mixFetch: async (u, i) => { got = [u, i]; return new Response('{"x":1}', { status: 429, headers: { 'x-a': 'b' } }); } });
    const r = await openRouteOn(p.spawn);
    const res = await r.fetch('https://rpc.test/', { method: 'POST', headers: { A: '1' }, body: 'hi' });
    expect(got).toEqual(['https://rpc.test/', { method: 'POST', headers: [['a', '1']], body: 'hi' }]);
    expect([res.status, res.headers.get('x-a'), await res.json()]).toEqual([429, 'b', { x: 1 }]);
  });

  it('refuses plain http', async () => {
    const r = await openRouteOn(pair({}).spawn);
    await expect(r.fetch('http://rpc.test/')).rejects.toThrow(/https/);
  });

  it('fails calls when the worker crashes or the route is closed, and never goes direct', async () => {
    const p = pair({ mixFetch: () => new Promise(() => {}) });
    const r = await openRouteOn(p.spawn);
    const call = r.fetch('https://rpc.test/');
    await new Promise((x) => setTimeout(x, 5));
    p.crash('worker died');
    await expect(call).rejects.toThrow('worker died');
    await expect(r.fetch('https://rpc.test/')).rejects.toThrow('worker died');
    const q = pair({});
    const s = await openRouteOn(q.spawn);
    await s.close();
    expect(q.state.terminated).toBe(1);
    await expect(s.fetch('https://rpc.test/')).rejects.toThrow('route closed');
  });

  it('gives up on a setup that hangs and kills its worker', async () => {
    const p = pair({ setupMixTunnel: () => new Promise(() => {}) });
    await expect(openRouteOn(p.spawn, { setupTimeoutMs: 20 })).rejects.toThrow(/no tunnel after/);
    expect(p.state.terminated).toBe(1);
  });

  it('honours a timeout on one call', async () => {
    const r = await openRouteOn(pair({ mixFetch: () => new Promise(() => {}) }).spawn);
    await expect(r.fetch('https://rpc.test/', { signal: AbortSignal.timeout(20) })).rejects.toThrow();
  });
});

describe('meter', () => {
  it('counts WebSocket bytes and names the gateway', async () => {
    // A stand-in socket inside a real thread, so the patched globals stay in there.
    const code = `
      const { parentPort } = require('node:worker_threads');
      globalThis.WebSocket = class extends EventTarget { send(d) { this.dispatchEvent(new MessageEvent('message', { data: new Uint8Array(7) })); } };
      globalThis.report = (m) => parentPort.postMessage(m);
      ${meterSource('globalThis.report')}
      const ws = new WebSocket('wss://gw.test:9001/');
      ws.send(new Uint8Array(100)); ws.send('abc'); console.log('hello');
      console.log('[smolmix] connecting to IPR 6QrE.7LmN@GateWayKey1...');
      setTimeout(() => {}, 5000);`;
    const w = new Worker(code, { eval: true, stdout: true });
    let m: unknown;
    for (let i = 0; i < 2; i++) m = await new Promise((r) => w.once('message', r)); // one at the exit line, one on the clock
    await w.terminate();
    expect(m).toMatchObject({ sent: 103, received: 14, gateways: ['gw.test:9001'], exit: 'GateWayKey1', log: ['log: hello', 'log: [smolmix] connecting to IPR 6QrE.7LmN@GateWayKey1...'] });
  });
});

describe('local page server', () => {
  let stop = () => {};
  afterEach(() => stop());

  it('serves the page with the security policy, and takes posts from that page only', async () => {
    const posts: unknown[] = [];
    const { server, origin } = await servePage('web', (p, b) => posts.push([p, b]));
    stop = () => server.close();
    const page = await fetch(`${origin}/routes.html`);
    expect(page.headers.get('content-security-policy')).toBe(PAGE_CSP);
    expect(page.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    const post = (o: string) => fetch(`${origin}/say`, { method: 'POST', headers: { origin: o }, body: '{"line":"x"}' });
    expect((await post('https://evil.test')).status).toBe(403);
    expect((await post(origin)).status).toBe(204);
    expect(posts).toEqual([['/say', { line: 'x' }]]);
    expect((await fetch(`${origin}/..%2fpackage.json`)).status).toBe(404);
  });

  it('uses the same policy as the wallet page', async () => {
    const html = await readFile('web/index.html', 'utf8');
    expect(html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1]).toBe(PAGE_CSP);
  });
});
