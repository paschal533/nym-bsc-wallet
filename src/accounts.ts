import type { Address, Hex } from 'viem';
import { RefreshClocks, type ClockOptions } from './refresh.js';
import type { OpenRoute } from './route.js';
import { RoutePool, type PoolOptions, type Usage } from './routepool.js';
import { createWalletCore, type WalletCore } from './wallet.js';

export interface AccountState { native: bigint; tokens: Record<Address, bigint>; block: bigint }

export interface AccountsOptions {
  rpcUrl: string;
  openRoute: OpenRoute;
  tokens?: Address[];
  pool?: PoolOptions;
  clock?: ClockOptions;
  onState?: (account: Address, s: AccountState) => void;
  onError?: (account: Address, e: unknown) => void;
}

/**
 * Several accounts that do not vouch for each other. Each one has its own viem client on its own
 * Nym route, and only the account on screen refreshes. In the model (npm run linkability) that
 * beats separate clocks for all when a wallet is opened for minutes, not hours, because accounts
 * that come online together give each other away. It also keeps one route open instead of four.
 * Nothing here ever asks about two accounts in one call, so there is no multicall across them.
 */
export class Accounts {
  private cores = new Map<Address, WalletCore>();
  private checked = new Set<Address>();
  private pool: RoutePool;
  private clocks: RefreshClocks;
  private current?: Address;

  constructor(private o: AccountsOptions) {
    this.pool = new RoutePool(o.openRoute, o.pool);
    this.clocks = new RefreshClocks((a) => this.refresh(a as Address), o.clock);
  }

  /** Adds an account and touches no network. A fresh throwaway key unless one is given. */
  add(privateKey?: Hex): Address {
    let address: Address | undefined;
    const core = createWalletCore({ rpcUrl: this.o.rpcUrl, privateKey, fetchFn: (u, i) => this.pool.fetchFor(address!)(u, i) });
    address = core.account.address;
    if (!this.cores.has(address)) this.cores.set(address, core);
    return address;
  }

  get list(): Address[] { return [...this.cores.keys()]; }
  get onScreen(): Address | undefined { return this.current; }

  core(a: Address): WalletCore {
    const c = this.cores.get(a);
    if (!c) throw new Error('unknown account');
    return c;
  }

  /** Bring one account on screen. The one before it stops refreshing, and its route closes when idle. */
  show(a: Address): void {
    this.core(a);
    if (this.current === a) return;
    if (this.current) this.clocks.stop(this.current);
    this.current = a;
    this.clocks.start(a, true);
  }

  /** Nobody is looking: stop asking, so the route goes idle and closes. Saves the most data. */
  pause(): void {
    if (this.current) this.clocks.stop(this.current);
  }
  resume(): void {
    if (this.current) this.clocks.start(this.current, true);
  }

  /** Bytes through all routes so far. */
  usage(): Usage { return this.pool.usage(); }

  /** Stop everything and close every route. Calls after this fail. */
  async lock(): Promise<void> {
    this.clocks.stopAll();
    this.current = undefined;
    await this.pool.closeAll();
  }

  private async refresh(a: Address): Promise<void> {
    try {
      const c = this.core(a);
      const wanted = this.o.tokens ?? [];
      // Asked together, so they go out as one batch. If the chain check fails, none of it is shown.
      const [, block, native, ...held] = await Promise.all([
        this.checked.has(a) ? undefined : c.checkChain(),
        c.blockNumber(),
        c.nativeBalance(),
        ...wanted.map((t) => c.tokenBalance(t)),
      ]);
      this.checked.add(a);
      const tokens = Object.fromEntries(wanted.map((t, k) => [t, held[k]])) as Record<Address, bigint>;
      this.o.onState?.(a, { block, native, tokens });
    } catch (e) {
      this.o.onError?.(a, e);
    }
  }
}
