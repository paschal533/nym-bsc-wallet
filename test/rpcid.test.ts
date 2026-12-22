import { createPublicClient, http } from 'viem';
import { describe, expect, it } from 'vitest';
import { CHAIN, DEFAULT_RPC_URL } from '../src/config.js';
import { blindRpcIds } from '../src/rpcid.js';
import type { FetchFn } from '../src/transport.js';
import { createWalletCore } from '../src/wallet.js';
import { fakeRpc } from './fake-rpc.js';

/** Records the ids that a provider would see on the wire. */
const spy = (inner: FetchFn) => {
  const ids: unknown[] = [];
  const fetchFn: FetchFn = async (u, i) => {
    const b = JSON.parse(String(i?.body));
    ids.push(Array.isArray(b) ? b.map((x) => x.id) : b.id);
    return inner(u, i);
  };
  return { ids, fetchFn };
};

describe('request ids', () => {
  it('viem on its own links two accounts through one shared counter (the problem)', async () => {
    const a = spy(fakeRpc().fetchFn), b = spy(fakeRpc().fetchFn);
    const mk = (f: FetchFn) => createPublicClient({ chain: CHAIN, transport: http(DEFAULT_RPC_URL, { fetchFn: f as typeof fetch }) });
    const ca = mk(a.fetchFn), cb = mk(b.fetchFn);
    for (let i = 0; i < 3; i++) { await ca.getGasPrice(); await cb.getGasPrice(); }
    const all = [...a.ids, ...b.ids].map(Number).sort((x, y) => x - y);
    expect(all).toEqual(all.map((_, i) => all[0] + i)); // together they form one unbroken run
  });

  it('the wallet sends the same id for every request of every account', async () => {
    const a = spy(fakeRpc().fetchFn), b = spy(fakeRpc().fetchFn);
    const wa = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: a.fetchFn });
    const wb = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: b.fetchFn });
    for (let i = 0; i < 3; i++) { await wa.blockNumber(); await wb.nativeBalance(); }
    expect(new Set([...a.ids, ...b.ids].flat())).toEqual(new Set([1]));
  });

  it('gives a batch ids 1..n and returns each reply to its own caller, even out of order', async () => {
    let sent: Array<{ id: number }> = [];
    const f = blindRpcIds(async (_u, i) => {
      sent = JSON.parse(String(i?.body));
      return new Response(JSON.stringify([...sent].reverse().map((c) => ({ jsonrpc: '2.0', id: c.id, result: `r${c.id}` }))));
    });
    const body = JSON.stringify([{ jsonrpc: '2.0', id: 77, method: 'a' }, { jsonrpc: '2.0', id: 'x', method: 'b' }]);
    const res = await (await f('https://rpc.test', { method: 'POST', body })).json();
    expect(sent.map((c) => c.id)).toEqual([1, 2]);
    expect(res).toEqual([{ jsonrpc: '2.0', id: 'x', result: 'r2' }, { jsonrpc: '2.0', id: 77, result: 'r1' }]);
  });

  it('leaves anything that is not JSON-RPC alone', async () => {
    const page = new Response('<html>rate limited</html>', { status: 429 });
    const get = blindRpcIds(async () => page);
    expect(await get('https://echo.test')).toBe(page);
    const post = await blindRpcIds(async () => new Response('<html>rate limited</html>', { status: 429 }))('https://rpc.test', { body: '{"jsonrpc":"2.0","id":9,"method":"a"}' });
    expect([post.status, await post.text()]).toEqual([429, '<html>rate limited</html>']);
  });
});
