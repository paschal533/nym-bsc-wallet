import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RPC_URL, IP_ECHO_URLS, NYM_BOOTSTRAP_HOSTS } from '../src/config.js';

const csp = async () => {
  const html = await readFile('web/index.html', 'utf8');
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  if (!m) throw new Error('no CSP meta tag');
  return Object.fromEntries(m[1].split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
};

describe('page CSP fails closed', () => {
  it('lets connect-src reach only Nym bootstrap hosts and a wss gateway', async () => {
    const c = await csp();
    const https = c['connect-src'].filter((s: string) => s.startsWith('https://')).map((s: string) => new URL(s).hostname);
    expect(new Set(https)).toEqual(new Set(NYM_BOOTSTRAP_HOSTS));
    expect(c['connect-src']).not.toContain('https:');
    expect(c['connect-src']).not.toContain('*');
  });

  it('does not list the BSC RPC or the IP echo hosts, so a direct call is blocked', async () => {
    const all = Object.values(await csp()).flat().join(' ');
    for (const u of [DEFAULT_RPC_URL, ...IP_ECHO_URLS]) expect(all).not.toContain(new URL(u).hostname);
  });

  it('allows the WASM tunnel worker to run', async () => {
    const c = await csp();
    expect(c['script-src']).toContain("'wasm-unsafe-eval'");
    expect(c['worker-src']).toContain('blob:');
  });
});
