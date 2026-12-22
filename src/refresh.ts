/**
 * Refresh timing. A wallet that updates every account at the same moment links them, whatever exit
 * each one uses. Here every account has its own clock. Gaps are drawn from an exponential
 * distribution, so when one account refreshes says nothing about when another will.
 */
export interface ClockOptions {
  /** Average gap between two refreshes of one account. */
  meanMs?: number;
  /** Shortest gap, so a lucky draw does not hammer the RPC. */
  minMs?: number;
  random?: () => number;
}

export const nextGap = ({ meanMs = 45_000, minMs = 8_000, random = secureRandom }: ClockOptions = {}): number =>
  minMs - Math.log(1 - random()) * Math.max(0, meanMs - minMs);

/** Math.random is predictable from its outputs, and these gaps go out on the wire. */
export const secureRandom = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

export class RefreshClocks {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(private refresh: (account: string) => Promise<unknown>, private opts: ClockOptions = {}) {}

  /**
   * Start an account's clock. `now` is for the one account on screen. The others wait for their
   * own first tick, because loading them all when the wallet opens would link them.
   */
  start(account: string, now = false): void {
    if (this.timers.has(account)) return;
    this.arm(account, now ? 0 : nextGap(this.opts));
  }
  stop(account: string): void {
    clearTimeout(this.timers.get(account));
    this.timers.delete(account);
  }
  stopAll(): void {
    for (const a of [...this.timers.keys()]) this.stop(a);
  }
  private arm(account: string, ms: number): void {
    const timer = setTimeout(async () => {
      try { await this.refresh(account); } catch { /* the caller shows errors; the clock keeps going */ }
      // Drawn after the refresh ends, and only if nobody stopped or restarted the clock meanwhile.
      if (this.timers.get(account) === timer) this.arm(account, nextGap(this.opts));
    }, ms);
    this.timers.set(account, timer);
  }
}
