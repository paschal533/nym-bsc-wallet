import { describe, expect, it } from 'vitest';
import { FlowLog, median } from '../src/flowlog.js';
import { renderReport } from '../src/report.js';
import { startTunnel, type MixFetchModule } from '../src/tunnel.js';

describe('report and tunnel', () => {
  it('computes medians', () => {
    expect(median([])).toBeUndefined();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('renders flows, IP verdict and leaks from recorded data only', () => {
    const log = new FlowLog();
    log.add({ label: 'bsc-rpc', via: 'mixnet', host: 'rpc.test', method: 'POST', rpc: ['eth_blockNumber'], ok: true, ms: 900 });
    log.add({ label: 'bsc-rpc', via: 'mixnet', host: 'rpc.test', method: 'POST', rpc: ['eth_blockNumber'], ok: true, ms: 1100 });
    const md = renderReport({
      app: 'spike', node: 'v22', tunnelReadyMs: 8000, coverTraffic: false, flows: log, chainId: 97,
      ip: { mixnet: [{ url: 'u', ip: '198.51.100.9' }], direct: [{ url: 'u', ip: '203.0.113.7' }], verdict: 'PASS', reason: 'differs' },
      leaks: [{ source: 'net', host: 'evil.test', port: 443, allowed: false }], socketsSeen: 4,
    });
    expect(md).toContain('| bsc-rpc | mixnet | rpc.test | 2 | 2 | 1000 ms |');
    expect(md).toContain('Verdict: **PASS**');
    expect(md).toContain('LEAK net evil.test:443');
    expect(md).toContain('Tunnel ready: 8000 ms');
    expect(md).toContain('Cover traffic: OFF');
  });

  it('times tunnel setup through an injected loader', async () => {
    let opts: unknown;
    const mod: MixFetchModule = {
      setupMixTunnel: async (o) => { opts = o; await new Promise((r) => setTimeout(r, 20)); },
      mixFetch: async () => new Response('x'),
      disconnectMixTunnel: async () => {},
    };
    const { readyMs } = await startTunnel(async () => mod, { disableCoverTraffic: true });
    expect(readyMs).toBeGreaterThanOrEqual(15);
    expect(opts).toMatchObject({ disableCoverTraffic: true, connectTimeoutMs: 60_000 });
  });
});
