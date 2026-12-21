import type { FetchFn } from './transport.js';

export interface MixFetchModule {
  setupMixTunnel(opts?: Record<string, unknown>): Promise<void>;
  mixFetch: FetchFn;
  disconnectMixTunnel(): Promise<void>;
}

/** Bring the tunnel up and time it. The loader is injectable so tests never touch the network. */
export const startTunnel = async (
  load: () => Promise<MixFetchModule> = () => import('@nymproject/mix-fetch') as unknown as Promise<MixFetchModule>,
  opts: Record<string, unknown> = {},
): Promise<{ mod: MixFetchModule; readyMs: number }> => {
  const mod = await load();
  const t0 = performance.now();
  await mod.setupMixTunnel({ connectTimeoutMs: 60_000, ...opts });
  return { mod, readyMs: performance.now() - t0 };
};
