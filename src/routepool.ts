import type { OpenRoute, Route, RouteOptions } from './route.js';
import type { FetchFn } from './transport.js';

export type RouteState = 'opening' | 'open' | 'retrying' | 'closed';

export interface PoolOptions extends RouteOptions {
  /** Most accounts with a route at the same time. Set it from the result of `npm run routes`. */
  maxOpen?: number;
  /** Close a route this long after its last call. Cover traffic costs upload while it is open. */
  idleMs?: number;
  /** How long to wait for a tunnel, and then for an answer, before another route is opened beside it. */
  patience?: { setupMs: number; answerMs: number };
  /** Most routes one call may use, the first included. */
  maxTries?: number;
  /** Told about every call as it leaves: what the RPC provider will be able to see of it. */
  onCall?: (c: { account: string; exit?: string; body?: string }) => void;
  /** `why` comes with 'retrying'. */
  onChange?: (account: string, state: RouteState, route?: Route, why?: string) => void;
}

export interface Usage { sent: number; received: number }

/** One attempt at a route for an account. Usually the only one. */
interface Lane { route: Promise<Route>; /** Answered at least once. */ proven: boolean }
interface Slot { lanes: Lane[]; busy: number; lastUsed: number; idle?: ReturnType<typeof setTimeout> }

/**
 * One route per account. An account's calls go through its own route or fail. They never borrow
 * another account's route and never go direct. Routes open on first use and close when idle.
 *
 * Some exits accept a tunnel and then answer nothing. The Nym SDK takes 24 s to give up a name
 * lookup and longer for a connection. So when a route is slow, a second one is opened beside it,
 * the same call goes out on both, and the first answer wins. Calls here are reads, or a signed
 * transaction that the chain takes only once, so sending one twice does no harm. The provider then
 * sees the same account at two exits, which says nothing about the person's other accounts.
 */
export class RoutePool {
  private slots = new Map<string, Slot>();
  private waiting: Array<() => void> = [];
  private readonly o: Required<Pick<PoolOptions, 'maxOpen' | 'idleMs' | 'patience' | 'maxTries'>> & PoolOptions;
  private closed = false;
  /** Which account each exit has served. Two accounts on one exit would look like one visitor. */
  private exits = new Map<string, string>();
  private live = new Set<Route>();
  private past: Usage = { sent: 0, received: 0 };
  private seq = 0;

  constructor(private open: OpenRoute, opts: PoolOptions = {}) {
    // Tunnels took 8 to 13 s and first answers 10 to 17 s more in the live runs.
    this.o = { maxOpen: 4, idleMs: 60_000, patience: { setupMs: 25_000, answerMs: 15_000 }, maxTries: 3, ...opts };
  }

  openAccounts(): string[] { return [...this.slots.keys()]; }

  /** Bytes through every route so far, closed ones included. */
  usage(): Usage {
    const u = { ...this.past };
    for (const r of this.live) { const m = r.meter(); u.sent += m.sent; u.received += m.received; }
    return u;
  }

  /** The only network path that belongs to this account. */
  fetchFor(account: string): FetchFn {
    return async (input, init) => {
      const slot = await this.take(account);
      try {
        return await this.race(account, slot, input, init);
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

  private async race(account: string, slot: Slot, input: Parameters<FetchFn>[0], init: Parameters<FetchFn>[1]): Promise<Response> {
    type End = { lane: Lane; res: Response } | { lane: Lane; error: unknown };
    const running = new Map<Lane, Promise<End>>();
    const send = async (lane: Lane): Promise<End> => {
      try {
        const route = await lane.route;
        // It may have lost the race or been closed while it opened. Then nothing may leave on it.
        if (!slot.lanes.includes(lane)) throw new Error('route closed');
        this.o.onCall?.({ account, exit: route.exit, body: typeof init?.body === 'string' ? init.body : undefined });
        const res = await route.fetch(input, init);
        // Some providers turn a busy exit away. That is worth another exit, but only a new one.
        if (!lane.proven && (res.status === 403 || res.status === 429)) return { lane, error: new Error(`the provider refused this exit (HTTP ${res.status})`) };
        return { lane, res };
      } catch (error) {
        return { lane, error };
      }
    };

    for (let tries = 1; ; tries++) {
      const lane = slot.lanes[slot.lanes.length - 1];
      if (lane && !running.has(lane)) running.set(lane, send(lane));
      let why = '';
      let last: unknown;
      while (!why) {
        const canRetry = tries < this.o.maxTries;
        const end = await firstOf([...running.values()], canRetry && lane ? this.slow(lane) : undefined);
        if (typeof end === 'string') { why = end; break; }
        running.delete(end.lane);
        if ('res' in end) { this.settle(account, slot, end.lane); return end.res; }
        last = end.error;
        this.drop(slot, end.lane);
        if (this.closed) throw new Error('the wallet is locked');
        if (this.slots.get(account) !== slot) throw end.error; // closed on purpose
        // The caller gave up, so do not open anything more for it.
        if (init?.signal?.aborted) throw end.error;
        // An older lane failing changes nothing while the newest still runs.
        if (end.lane !== lane && running.has(lane)) continue;
        if (!canRetry) { if (running.size) continue; throw last; }
        why = message(end.error);
      }
      // Another call of this account may have opened the next route already.
      if (slot.lanes[slot.lanes.length - 1] === lane || slot.lanes.length === 0) {
        this.o.onChange?.(account, 'retrying', undefined, why);
        this.addLane(account, slot);
      }
    }
  }

  /** Resolves with a reason once a lane has used up our patience. */
  private slow(lane: Lane): Wait {
    const { setupMs, answerMs } = this.o.patience;
    let timer: ReturnType<typeof setTimeout>;
    let off = false;
    const done = new Promise<string>((say) => {
      const wait = (ms: number, why: string) => { clearTimeout(timer); if (!off) timer = setTimeout(() => say(why), ms); };
      wait(setupMs, `no tunnel after ${setupMs / 1000} s`);
      lane.route.then(() => wait(answerMs, `no answer ${answerMs / 1000} s after the tunnel came up`), () => {});
    });
    return { done, cancel: () => { off = true; clearTimeout(timer); } };
  }

  /** This lane answered, so the others are no longer needed. */
  private settle(account: string, slot: Slot, winner: Lane): void {
    winner.proven = true;
    if (slot.lanes.length > 1) void winner.route.then((r) => this.o.onChange?.(account, 'open', r));
    for (const l of slot.lanes) if (l !== winner) this.end(l);
    slot.lanes = slot.lanes.filter((l) => l === winner);
  }

  private drop(slot: Slot, lane: Lane): void {
    slot.lanes = slot.lanes.filter((l) => l !== lane);
    this.end(lane);
  }

  private end(lane: Lane): void {
    void lane.route.then((r) => this.shut(r), () => {});
  }

  private async take(account: string): Promise<Slot> {
    for (;;) {
      if (this.closed) throw new Error('the wallet is locked');
      const have = this.slots.get(account);
      if (have) {
        clearTimeout(have.idle);
        have.busy++;
        if (!have.lanes.length) this.addLane(account, have);
        return have;
      }
      if (this.slots.size < this.o.maxOpen) {
        const slot: Slot = { lanes: [], busy: 1, lastUsed: this.seq++ };
        this.slots.set(account, slot);
        this.o.onChange?.(account, 'opening');
        this.addLane(account, slot);
        return slot;
      }
      // Full. Close the route that has rested longest, or wait for a call to end.
      const rest = [...this.slots].filter(([, s]) => s.busy === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (rest) await this.forget(rest[0], rest[1]);
      else await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  private addLane(account: string, slot: Slot): void {
    const lane: Lane = { route: this.openFor(account), proven: false };
    slot.lanes.push(lane);
    // Whoever uses the lane sees its error. If it lost the race while opening, nobody is told.
    lane.route.then((r) => { if (slot.lanes.includes(lane)) this.o.onChange?.(account, 'open', r); }, () => {});
  }

  /** Exits are drawn at random. If another account ever used this one, draw again. */
  private async openFor(account: string): Promise<Route> {
    const { coverTraffic, steadyStream, exit, setupTimeoutMs, debug } = this.o;
    for (let left = 3; ; left--) {
      const route = await this.open({ coverTraffic, steadyStream, exit, setupTimeoutMs, debug });
      this.live.add(route);
      const owner = route.exit === undefined ? undefined : this.exits.get(route.exit);
      if (owner === undefined || owner === account) {
        if (route.exit) this.exits.set(route.exit, account);
        return route;
      }
      await this.shut(route);
      if (left <= 1) throw new Error('every exit offered was already used by another account');
    }
  }

  private async shut(route: Route): Promise<void> {
    if (!this.live.delete(route)) return;
    const m = route.meter();
    this.past.sent += m.sent;
    this.past.received += m.received;
    await route.close();
  }

  private restIdle(account: string, slot: Slot): void {
    clearTimeout(slot.idle);
    if (slot.busy > 0 || this.slots.get(account) !== slot) return;
    if (!slot.lanes.length) { this.slots.delete(account); this.o.onChange?.(account, 'closed'); return; }
    slot.idle = setTimeout(() => void this.forget(account, slot), this.o.idleMs);
  }

  private async forget(account: string, slot: Slot): Promise<void> {
    clearTimeout(slot.idle);
    if (this.slots.get(account) === slot) this.slots.delete(account);
    const shut = Promise.all(slot.lanes.splice(0).map((l) => l.route.then((r) => this.shut(r), () => {})));
    // A tunnel still being set up closes itself once it is up. Do not wait for that.
    let timer: ReturnType<typeof setTimeout>;
    await Promise.race([shut, new Promise((r) => { timer = setTimeout(r, 5_000); })]).finally(() => clearTimeout(timer));
    this.o.onChange?.(account, 'closed');
  }
}

interface Wait { done: Promise<string>; cancel: () => void }

const firstOf = async <T>(running: Array<Promise<T>>, wait?: Wait): Promise<T | string> => {
  try { return await Promise.race(wait ? [...running, wait.done] : running); } finally { wait?.cancel(); }
};

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0];
