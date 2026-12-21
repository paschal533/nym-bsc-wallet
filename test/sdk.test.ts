import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

// Checks the real Nym SDK we build on, without opening a tunnel.
describe('installed Nym SDK', () => {
  it('is mix-fetch 3.x with the Node build of mix-tunnel', async () => {
    const pkg = JSON.parse(await readFile('node_modules/@nymproject/mix-fetch/package.json', 'utf8'));
    expect(pkg.version).toMatch(/^3\./);
    const tunnel = JSON.parse(await readFile('node_modules/@nymproject/mix-tunnel/package.json', 'utf8'));
    expect(tunnel.exports['.'].node).toBe('./dist/node/node.js');
  });

  it('exports the functions the spike uses', async () => {
    const m = await import('@nymproject/mix-fetch');
    for (const k of ['setupMixTunnel', 'mixFetch', 'createMixFetch', 'disconnectMixTunnel', 'getTunnelState']) {
      expect(typeof (m as Record<string, unknown>)[k]).toBe('function');
    }
  });
});
