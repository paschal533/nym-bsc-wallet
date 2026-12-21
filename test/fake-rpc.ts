import { encodeAbiParameters, numberToHex } from 'viem';
import type { FetchFn } from '../src/transport.js';

export interface FakeRpc { fetchFn: FetchFn; calls: Array<{ url: string; method: string }> }

/** A fake BSC JSON-RPC endpoint behind a fetch function. Never touches the network. */
export const fakeRpc = (opts: { chainId?: number; balance?: bigint; tokenBalance?: bigint; block?: bigint } = {}): FakeRpc => {
  const calls: FakeRpc['calls'] = [];
  let block = opts.block ?? 50_000_000n;
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case 'eth_chainId': return numberToHex(opts.chainId ?? 97);
      case 'eth_blockNumber': return numberToHex(block++);
      case 'eth_getBalance': return numberToHex(opts.balance ?? 0n);
      case 'eth_gasPrice': return numberToHex(1_000_000_000n);
      case 'eth_getTransactionCount': return '0x3';
      case 'eth_call': {
        const data = (params[0] as { data: string }).data;
        if (!data.startsWith('0x70a08231')) throw new Error(`unexpected call ${data.slice(0, 10)}`);
        return encodeAbiParameters([{ type: 'uint256' }], [opts.tokenBalance ?? 0n]);
      }
      default: throw new Error(`fake rpc: no ${method}`);
    }
  };
  const fetchFn: FetchFn = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body));
    const one = (m: { id: number; method: string; params: unknown[] }) => {
      calls.push({ url, method: m.method });
      return { jsonrpc: '2.0', id: m.id, result: answer(m.method, m.params ?? []) };
    };
    const res = Array.isArray(body) ? body.map(one) : one(body);
    return new Response(JSON.stringify(res), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchFn, calls };
};
