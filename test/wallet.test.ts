import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTransaction, recoverTransactionAddress } from 'viem';
import { DEFAULT_RPC_URL, TESTNET_TOKENS } from '../src/config.js';
import { FlowLog } from '../src/flowlog.js';
import { instrumentFetch, mixnetTransport } from '../src/transport.js';
import { assertTestnet, createWalletCore } from '../src/wallet.js';
import { fakeRpc } from './fake-rpc.js';

afterEach(() => vi.restoreAllMocks());

describe('wallet core over an injected fetch', () => {
  it('does every read through the injected fetch and never the global one', async () => {
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    const rpc = fakeRpc({ balance: 5n * 10n ** 17n, tokenBalance: 42n });
    const log = new FlowLog();
    const w = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: instrumentFetch(rpc.fetchFn, log, 'mixnet', 'bsc-rpc') });

    expect(await w.checkChain()).toBe(97);
    const b1 = await w.blockNumber();
    const b2 = await w.blockNumber();
    expect(b2).toBe(b1 + 1n); // cacheTime 0, so each call is a real request
    expect(await w.nativeBalance()).toBe(5n * 10n ** 17n);
    expect(await w.tokenBalance(TESTNET_TOKENS.WBNB)).toBe(42n);
    expect(await w.gasPrice()).toBe(1_000_000_000n);
    expect(await w.nonce()).toBe(3);

    expect(globalFetch).not.toHaveBeenCalled();
    expect(new Set(rpc.calls.map((c) => new URL(c.url).origin))).toEqual(new Set([new URL(DEFAULT_RPC_URL).origin]));
    expect(log.flows.every((f) => f.via === 'mixnet' && f.ok && f.host === 'data-seed-prebsc-1-s1.bnbchain.org:8545')).toBe(true);
    expect(log.flows.flatMap((f) => f.rpc ?? [])).toEqual(
      expect.arrayContaining(['eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_call', 'eth_gasPrice', 'eth_getTransactionCount']),
    );
  });

  it('refuses BSC mainnet and any other chain', async () => {
    expect(() => assertTestnet(56)).toThrow(/mainnet is refused/);
    expect(() => assertTestnet(1)).toThrow(/expected BSC testnet/);
    const w = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: fakeRpc({ chainId: 56 }).fetchFn });
    await expect(w.checkChain()).rejects.toThrow(/mainnet is refused/);
  });

  it('refuses a plain http RPC URL', () => {
    expect(() => mixnetTransport('http://example.org', fetch)).toThrow(/https/);
  });

  it('uses a fresh key each time unless one is given', () => {
    const a = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: fakeRpc().fetchFn });
    const b = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: fakeRpc().fetchFn });
    expect(a.account.address).not.toBe(b.account.address);
  });

  it('signs a BEP-20 transfer offline for chain 97 without sending it', async () => {
    const rpc = fakeRpc();
    const w = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: rpc.fetchFn });
    const to = '0x000000000000000000000000000000000000dEaD';
    const raw = await w.signTokenTransfer({ token: TESTNET_TOKENS.LINK, to, amount: '1.5', decimals: 18, nonce: 0, gasPrice: 10n ** 9n });
    const tx = parseTransaction(raw);
    expect(tx.chainId).toBe(97);
    expect(tx.to?.toLowerCase()).toBe(TESTNET_TOKENS.LINK.toLowerCase());
    expect(tx.data?.startsWith('0xa9059cbb')).toBe(true); // transfer(address,uint256)
    expect(await recoverTransactionAddress({ serializedTransaction: raw as Parameters<typeof recoverTransactionAddress>[0]["serializedTransaction"] })).toBe(w.account.address);
    expect(rpc.calls).toHaveLength(0);
  });

  it('logs a failed call as a failed mixnet flow', async () => {
    const log = new FlowLog();
    const boom = instrumentFetch(async () => { throw new Error('tunnel down'); }, log, 'mixnet', 'bsc-rpc');
    const w = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: boom, timeoutMs: 2000 });
    await expect(w.blockNumber()).rejects.toThrow();
    expect(log.flows.length).toBeGreaterThan(0);
    expect(log.flows.every((f) => !f.ok && f.error === 'tunnel down')).toBe(true);
  });
});
