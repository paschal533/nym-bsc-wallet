/** One JSON-RPC call as it left, with the exit it left through. */
export interface Sent { t: number; exit?: string; body?: string }

export interface Visitor { exit: string; addresses: string[]; calls: number; ids: unknown[]; first: number; last: number }

/**
 * What an RPC provider can put together: one visitor per exit, and the addresses each one asked
 * about. Built from our own record of what was sent, not from a provider's log. Addresses are read
 * out of the request bodies, as a provider would, and not taken from the wallet's own bookkeeping.
 */
export const providerView = (sent: Sent[], accounts: readonly string[]): Visitor[] => {
  const by = new Map<string, Visitor>();
  for (const s of sent) {
    const exit = s.exit ?? 'exit not known';
    const v = by.get(exit) ?? { exit, addresses: [], calls: 0, ids: [], first: s.t, last: s.t };
    by.set(exit, v);
    v.calls++;
    v.last = s.t;
    const body = s.body?.toLowerCase() ?? '';
    for (const a of accounts) if (body.includes(a.slice(2).toLowerCase()) && !v.addresses.includes(a)) v.addresses.push(a);
    try {
      const x: unknown = JSON.parse(s.body ?? '');
      for (const { id } of (Array.isArray(x) ? x : [x]) as Array<{ id?: unknown }>) if (!v.ids.includes(id)) v.ids.push(id);
    } catch { /* not JSON-RPC */ }
  }
  return [...by.values()];
};

export const short = (x: string): string => (x.length > 14 ? `${x.slice(0, 6)}…${x.slice(-4)}` : x);
