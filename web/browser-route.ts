import { openRouteOn, type OpenRoute } from '../src/route.js';

/** Open a route in this page. Each call starts a new worker with its own Nym client. */
export const openBrowserRoute: OpenRoute = (opts) =>
  openRouteOn((clientId) => {
    const w = new Worker(new URL('./route.worker.ts', import.meta.url), { type: 'module', name: clientId });
    return {
      post: (m) => w.postMessage(m),
      onMessage: (f) => w.addEventListener('message', (e) => f(e.data)),
      onError: (f) => w.addEventListener('error', (e) => f(new Error(e.message || 'the route worker failed to load'))),
      terminate: () => w.terminate(),
    };
  }, opts, forget);

/** The SDK saves each client's keys in IndexedDB. A route is thrown away, so its keys are too. */
const forget = async (clientId: string): Promise<void> => {
  for (const db of (await indexedDB.databases?.()) ?? []) {
    if (db.name?.includes(clientId)) indexedDB.deleteDatabase(db.name);
  }
};
