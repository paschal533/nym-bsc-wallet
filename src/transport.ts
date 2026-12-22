import { http, type HttpTransport } from 'viem';
import { FlowLog, type Via } from './flowlog.js';
import { blindRpcIds } from './rpcid.js';

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const rpcMethods = (body: unknown): string[] | undefined => {
  if (typeof body !== 'string') return undefined;
  try {
    const parsed = JSON.parse(body);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const methods = arr.map((m) => m?.method).filter((m): m is string => typeof m === 'string');
    return methods.length ? methods : undefined;
  } catch {
    return undefined;
  }
};

const urlOf = (input: string | URL | Request): URL =>
  new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

/** Wrap a fetch so every call is timed and written to the flow log with its route. */
export const instrumentFetch = (fetchFn: FetchFn, log: FlowLog, via: Via, label = 'http'): FetchFn => {
  return async (input, init) => {
    const url = urlOf(input);
    const t0 = performance.now();
    const base = { label, via, host: url.host, method: init?.method ?? 'GET', rpc: rpcMethods(init?.body) };
    try {
      const res = await fetchFn(input, init);
      log.add({ ...base, status: res.status, ok: res.ok, ms: performance.now() - t0 });
      return res;
    } catch (e) {
      log.add({ ...base, ok: false, ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  };
};

/**
 * viem HTTP transport whose only network path is the given fetch (mixFetch in the app).
 * Request ids are blinded here, so no caller can forget to (see rpcid.ts).
 * Calls made in the same moment travel as one batch, which saves round trips through the mixnet.
 * A batch only ever holds calls of one client, so of one account.
 * viem's default 10 s timeout is too short for the first call after tunnel setup.
 */
export const mixnetTransport = (rpcUrl: string, fetchFn: FetchFn, timeoutMs = 60_000, retryCount = 1): HttpTransport => {
  if (!rpcUrl.startsWith('https://')) {
    throw new Error('RPC URL must be https:// so the exit gateway cannot read it');
  }
  return http(rpcUrl, { fetchFn: blindRpcIds(fetchFn) as typeof fetch, timeout: timeoutMs, retryCount, batch: true });
};
