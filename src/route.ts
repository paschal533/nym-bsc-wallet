import { RESOLVERS } from './config.js';
import { emptyMeter, type Meter } from './meter.js';
import type { FetchFn } from './transport.js';

/**
 * One route is one Nym client: its own identity, entry gateway, exit and connections, in its own
 * worker. The Nym SDK holds one tunnel per module and cannot restart it, so a second route needs a
 * second worker, and a new exit needs a new route.
 */
export interface Route {
  readonly setupMs: number;
  /** Key of the exit node, when the SDK's log gave it. */
  readonly exit?: string;
  readonly fetch: FetchFn;
  meter(): Meter;
  close(): Promise<void>;
}

export interface RouteOptions {
  /** Nym's cover traffic. On by default, as in the SDK. Costs upload even when idle. */
  coverTraffic?: boolean;
  /** The steady stream of real or dummy packets. Off saves the most data and hides the least. */
  steadyStream?: boolean;
  /** Pin one exit (a Nym address). Left out, the SDK picks one at random, weighted by performance. */
  exit?: string;
  setupTimeoutMs?: number;
  /** Name resolvers to ask through the tunnel, first one first. Each must be https:// on an IP. */
  resolvers?: readonly string[];
  /** Have the SDK log its lookups and connections, so a slow start can be explained. */
  debug?: boolean;
}

export type OpenRoute = (opts?: RouteOptions) => Promise<Route>;

// ---- Messages between the page (or main thread) and a route's worker ----

export interface WireRequest { url: string; method: string; headers: Array<[string, string]>; body?: string }
export interface WireResponse { status: number; statusText: string; headers: Array<[string, string]>; body: ArrayBuffer | Uint8Array }
export type ToWorker =
  | { id: number; do: 'setup'; clientId: string; coverTraffic: boolean; steadyStream: boolean; exit?: string; debug?: boolean; resolvers: readonly string[] }
  | { id: number; do: 'fetch'; req: WireRequest }
  | { id: number; do: 'disconnect' };
export type FromWorker = { id: number; ok: unknown } | { id: number; error: string } | { meter: Meter };

/** The little that a browser Worker and a Node worker thread have in common. */
export interface Port {
  post(m: unknown): void;
  onMessage(f: (m: unknown) => void): void;
  onError(f: (e: Error) => void): void;
  terminate(): void | Promise<unknown>;
}

export interface MixModule {
  setupMixTunnel(opts: Record<string, unknown>): Promise<void>;
  mixFetch: FetchFn;
  disconnectMixTunnel(): Promise<void>;
}

/** The worker side. Every call that reaches it goes through the mixnet or fails. */
export const serveRoute = (port: Pick<Port, 'post' | 'onMessage'>, mix: MixModule): void => {
  const act = async (m: ToWorker): Promise<unknown> => {
    switch (m.do) {
      case 'setup':
        return mix.setupMixTunnel({
          clientId: m.clientId,
          disableCoverTraffic: !m.coverTraffic,
          disablePoissonTraffic: !m.steadyStream,
          connectTimeoutMs: 60_000,
          dohEndpoints: [...m.resolvers],
          ...(m.debug ? { debug: true } : {}),
          ...(m.exit ? { preferredIpr: m.exit } : {}),
        });
      case 'fetch': {
        const { url, ...init } = m.req;
        const r = await mix.mixFetch(url, init);
        const headers: Array<[string, string]> = [];
        r.headers.forEach((v, k) => headers.push([k, v]));
        return { status: r.status, statusText: r.statusText, headers, body: await r.arrayBuffer() } satisfies WireResponse;
      }
      case 'disconnect':
        return mix.disconnectMixTunnel();
    }
  };
  port.onMessage((raw) => {
    const m = raw as ToWorker;
    act(m).then(
      (ok) => port.post({ id: m.id, ok }),
      (e: unknown) => port.post({ id: m.id, error: e instanceof Error ? e.message : String(e) }),
    );
  });
};

const toWire = async (input: string | URL | Request, init?: RequestInit): Promise<WireRequest> => {
  if (init?.body !== undefined && init.body !== null && typeof init.body !== 'string') throw new TypeError('a route takes only string bodies');
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith('https://')) throw new Error('a route takes only https:// URLs, so the exit cannot read them');
  return {
    url,
    method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
    headers: [...new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))],
    body: init?.body ?? (input instanceof Request && input.body ? await input.text() : undefined),
  };
};

/** The page side: start a worker, bring its tunnel up, and hand back a fetch that only it serves. */
export const openRouteOn = async (spawn: (clientId: string) => Port, opts: RouteOptions = {}, afterClose?: (clientId: string) => Promise<void>): Promise<Route> => {
  // A fresh id gives a fresh Nym identity. Two routes that share one would share a gateway account.
  const clientId = `route-${crypto.randomUUID()}`;
  const port = spawn(clientId);
  const waiting = new Map<number, { yes: (v: unknown) => void; no: (e: Error) => void }>();
  let next = 1;
  let meter = emptyMeter();
  let dead: Error | undefined;
  const die = (e: Error) => {
    dead ??= e;
    for (const w of waiting.values()) w.no(dead);
    waiting.clear();
  };
  port.onMessage((raw) => {
    const m = raw as FromWorker;
    if ('meter' in m) { meter = m.meter; return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if ('error' in m) w?.no(new Error(m.error)); else w?.yes(m.ok);
  });
  port.onError(die);
  type Body = ToWorker extends infer M ? (M extends { id: number } ? Omit<M, 'id'> : never) : never;
  const ask = (m: Body, signal?: AbortSignal | null) => new Promise<unknown>((yes, no) => {
    if (dead) { no(dead); return; }
    signal?.throwIfAborted();
    const id = next++;
    waiting.set(id, { yes, no });
    signal?.addEventListener('abort', () => { waiting.delete(id); no(signal.reason as Error); }, { once: true });
    port.post({ id, ...m });
  });
  const close = async () => {
    if (!dead) {
      // Say goodbye to the gateway, but never wait long for it: the worker goes either way.
      await Promise.race([ask({ do: 'disconnect' }).catch(() => {}), new Promise((r) => setTimeout(r, 3_000))]);
    }
    die(new Error('route closed'));
    await port.terminate();
    await afterClose?.(clientId).catch(() => {});
  };

  const t0 = performance.now();
  const limit = opts.setupTimeoutMs ?? 120_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ask({ do: 'setup', clientId, coverTraffic: opts.coverTraffic ?? true, steadyStream: opts.steadyStream ?? true, exit: opts.exit, debug: opts.debug, resolvers: opts.resolvers ?? RESOLVERS }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no tunnel after ${Math.round(limit / 1000)} s`)), limit); }),
    ]);
  } catch (e) {
    // The meter reports twice a second. Wait for one, so the error can say what the SDK logged.
    if (!meter.log.length && !dead) await new Promise((r) => setTimeout(r, 700));
    const tail = meter.log.slice(-6).concat(meter.blocked.map((b) => `blocked by CSP: ${b}`));
    dead = new Error('route closed');
    await port.terminate();
    await afterClose?.(clientId).catch(() => {});
    throw new Error([(e as Error).message, ...tail].join('\n    '));
  } finally {
    clearTimeout(timer);
  }

  const setupMs = performance.now() - t0;
  // The exit's name comes by another path than the reply above and can be a moment behind it.
  for (let i = 0; i < 7 && !meter.exit; i++) await new Promise((r) => setTimeout(r, 100));

  return {
    setupMs,
    exit: meter.exit,
    fetch: async (input, init) => {
      const req = await toWire(input, init);
      const r = (await ask({ do: 'fetch', req }, init?.signal)) as WireResponse;
      const noBody = r.status === 204 || r.status === 304;
      return new Response(noBody ? null : (r.body as ArrayBuffer), { status: r.status, statusText: r.statusText, headers: r.headers });
    },
    meter: () => meter,
    close,
  };
};
