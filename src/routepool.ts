import type { OpenRoute, Route, RouteOptions } from './route.js';
import type { FetchFn } from './transport.js';

export interface PoolOptions extends RouteOptions {
  /** Most routes open at the same time. Set it from the result of `npm run routes`. */
  maxOpen?: number;
  /** Close a route this long after its last call. Cover traffic costs upload while it is open. */
  idleMs?: number;
  /** Failed calls in a row before a route is given up and the next call opens a new one. */
  maxFailures?: number;
}

interface Slot { route: Promise<Route>; busy: number; lastUsed: number; failures: number; idle?: ReturnType<typeof setTimeout> }

/**
 * One route per account. An account's calls go through its own route or fail. They never borrow
 * another account's route and never go direct. Routes open on first use and close when idle.
 */
export class RoutePool {
  private slots = new Map<string, Slot>();
  private waiting: Array<() => void> = [];
  private readonly o: Required<Pick<PoolOptions, 'maxOpen' | 'idleMs' | 'maxFailures'>> & RouteOptions;
  private closed = false;
  private seq = 0;

  constructor(private open: OpenRoute, opts: PoolOptions = {}) {
    this.o = { maxOpen: 4, idleMs: 120_000, maxFailures: 2, ...opts };
  }

  openAccounts(): string[] { return [...this.slots.keys()]; }

  /** The only network path that belongs to this account. */
  fetchFor(account: string): FetchFn {
    return async (input, init) => {
      const slot = await this.take(account);
      try {
        const res = await (await slot.route).fetch(input, init);
        slot.failures = 0;
        return res;
      } catch (e) {
        if (++slot.failures >= this.o.maxFailures) this.forget(account, slot);
        throw e;
      } finally {
        slot.busy--;
        slot.lastUsed = this.seq++;
        this.restIdle(account, slot);
        this.waiting.shift()?.();
      }
    };
  }

  async close(account: string): Promise<void> {
    const s = this.slots.get(account);
    if (s) await this.forget(account, s);
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    for (const w of this.waiting.splice(0)) w();
    await Promise.all([...this.slots.keys()].map((a) => this.close(a)));
  }

  private async take(account: string): Promise<Slot> {
    for (;;) {
      if (this.closed) throw new Error('the wallet is locked');
      const have = this.slots.get(account);
      if (have) { clearTimeout(have.idle); have.busy++; return have; }
      if (this.slots.size < this.o.maxOpen) {
        const slot: Slot = { route: this.open({ coverTraffic: this.o.coverTraffic, exit: this.o.exit, setupTimeoutMs: this.o.setupTimeoutMs }), busy: 1, lastUsed: this.seq++, failures: 0 };
        // A setup that fails frees its place at once. The caller sees the error through `route`.
        slot.route.catch(() => { if (this.slots.get(account) === slot) this.slots.delete(account); });
        this.slots.set(account, slot);
        return slot;
      }
      // Full. Close the route that has rested longest, or wait for a call to end.
      const rest = [...this.slots].filter(([, s]) => s.busy === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (rest) await this.forget(rest[0], rest[1]);
      else await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  private restIdle(account: string, slot: Slot): void {
    clearTimeout(slot.idle);
    if (slot.busy === 0 && this.slots.get(account) === slot) slot.idle = setTimeout(() => void this.forget(account, slot), this.o.idleMs);
  }

  private async forget(account: string, slot: Slot): Promise<void> {
    clearTimeout(slot.idle);
    if (this.slots.get(account) === slot) this.slots.delete(account);
    await slot.route.then((r) => r.close(), () => {});
  }
}
