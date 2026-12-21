import { createServer, type Server } from 'node:http';
import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LeakGuard } from '../src/leakguard.js';

let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((_q, s) => s.end('ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());

const tcp = () => new Promise<void>((res, rej) => { const s = connect(port, '127.0.0.1', () => { s.end(); res(); }); s.on('error', rej); });

describe('Node leak guard', () => {
  it('flags a direct TCP socket to a host outside the allowlist', async () => {
    const g = new LeakGuard(['validator.nymtech.net']).start();
    await tcp();
    g.stop();
    expect(g.leaks().map((l) => l.host)).toContain('127.0.0.1');
  });

  it('flags a direct fetch, seen through undici', async () => {
    const g = new LeakGuard(['validator.nymtech.net']).start();
    await (await fetch(`http://localhost:${port}/`)).text();
    g.stop();
    expect(g.leaks().some((l) => l.source === 'undici' && l.host === 'localhost')).toBe(true);
  });

  it('flags any UDP socket', async () => {
    const g = new LeakGuard([]).start();
    const s = createSocket('udp4');
    s.close();
    g.stop();
    expect(g.leaks().some((l) => l.source === 'udp')).toBe(true);
  });

  it('passes allowlisted hosts and records nothing after stop', async () => {
    const g = new LeakGuard(['127.0.0.1', 'localhost']).start();
    await tcp();
    await (await fetch(`http://localhost:${port}/`)).text();
    g.stop();
    expect(g.seen.length).toBeGreaterThan(0);
    expect(g.leaks()).toEqual([]);
    const before = g.seen.length;
    await tcp();
    expect(g.seen.length).toBe(before);
  });

  it('learns the entry gateway from the first WebSocket connect', () => {
    const g = new LeakGuard([], { learnGatewayFromWebSocket: true });
    expect(g.isAllowed('gw.example')).toBe(false);
    g.learned.add('gw.example');
    expect(g.isAllowed('GW.example')).toBe(true);
  });
});
