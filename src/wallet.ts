import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { CHAIN, MAINNET_CHAIN_ID, TESTNET_CHAIN_ID } from './config.js';
import { mixnetTransport, type FetchFn } from './transport.js';

export const assertTestnet = (chainId: number): void => {
  if (chainId === MAINNET_CHAIN_ID) throw new Error('BSC mainnet is refused in this spike');
  if (chainId !== TESTNET_CHAIN_ID) throw new Error(`expected BSC testnet (97), RPC reports ${chainId}`);
};

export interface WalletCore {
  client: PublicClient;
  account: PrivateKeyAccount;
  /** Checks the RPC is really BSC testnet. Call before anything else. */
  checkChain(): Promise<number>;
  blockNumber(): Promise<bigint>;
  nativeBalance(addr?: Address): Promise<bigint>;
  tokenBalance(token: Address, addr?: Address): Promise<bigint>;
  gasPrice(): Promise<bigint>;
  nonce(addr?: Address): Promise<number>;
  /** Builds and signs a BEP-20 transfer offline. Nothing is sent. */
  signTokenTransfer(args: { token: Address; to: Address; amount: string; decimals: number; nonce: number; gasPrice: bigint }): Promise<Hex>;
}

/**
 * Wallet core. The key lives in memory only and is a fresh throwaway key unless one
 * is passed in. The client's only network path is fetchFn.
 */
export const createWalletCore = (opts: { rpcUrl: string; fetchFn: FetchFn; privateKey?: Hex; timeoutMs?: number; retries?: number }): WalletCore => {
  const account = privateKeyToAccount(opts.privateKey ?? generatePrivateKey());
  const client = createPublicClient({ chain: CHAIN, transport: mixnetTransport(opts.rpcUrl, opts.fetchFn, opts.timeoutMs, opts.retries) });
  const me = (a?: Address) => a ?? account.address;
  return {
    client: client as PublicClient,
    account,
    async checkChain() {
      const id = await client.getChainId();
      assertTestnet(id);
      return id;
    },
    blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    nativeBalance: (a) => client.getBalance({ address: me(a) }),
    tokenBalance: (token, a) => client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [me(a)] }),
    gasPrice: () => client.getGasPrice(),
    nonce: (a) => client.getTransactionCount({ address: me(a) }),
    async signTokenTransfer({ token, to, amount, decimals, nonce, gasPrice }) {
      const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, parseUnits(amount, decimals)] });
      return account.signTransaction({ chainId: TESTNET_CHAIN_ID, type: 'legacy', to: token, data, nonce, gasPrice, gas: 100_000n, value: 0n });
    },
  };
};
