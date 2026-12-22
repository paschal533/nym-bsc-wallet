import type { FetchFn } from './transport.js';

/**
 * viem numbers every JSON-RPC request from one counter for the whole page. Two accounts on two
 * different exits then send ids 0, 2, 4 and 1, 3, 5, and the RPC provider can stitch them back
 * together. This wrapper sends the same ids for everyone (1, or 1..n inside a batch) and puts the
 * caller's own ids back on the reply.
 *
 * The idea of hiding the request id comes from Veil (github.com/Aman035/veil), which does it for Tor.
 */
export const blindRpcIds = (fetchFn: FetchFn): FetchFn => async (input, init) => {
  const call = parse(init?.body);
  if (!call) return fetchFn(input, init);
  const batch = Array.isArray(call) ? call : [call];
  const own = batch.map((c) => c.id);
  const sent = batch.map((c, i) => ({ ...c, id: i + 1 }));
  const res = await fetchFn(input, { ...init, body: JSON.stringify(Array.isArray(call) ? sent : sent[0]) });
  const text = await res.text();
  return new Response(restore(text, own), { status: res.status, statusText: res.statusText, headers: res.headers });
};

interface Call { jsonrpc: string; id?: unknown }
const isCall = (x: unknown): x is Call => typeof x === 'object' && x !== null && 'jsonrpc' in x;

const parse = (body: unknown): Call | Call[] | undefined => {
  if (typeof body !== 'string') return undefined;
  try {
    const x: unknown = JSON.parse(body);
    if (Array.isArray(x) ? x.length > 0 && x.every(isCall) : isCall(x)) return x as Call | Call[];
  } catch { /* not JSON, so not an RPC call */ }
  return undefined;
};

const restore = (text: string, own: unknown[]): string => {
  try {
    const x: unknown = JSON.parse(text);
    const one = (r: unknown) => {
      const i = Number((r as Call | null)?.id);
      return isCall(r) && Number.isInteger(i) && i >= 1 && i <= own.length ? { ...r, id: own[i - 1] } : r;
    };
    return JSON.stringify(Array.isArray(x) ? x.map(one) : one(x));
  } catch {
    return text; // an HTML error page, for example: hand it over untouched
  }
};
