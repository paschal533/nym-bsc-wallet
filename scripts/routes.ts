/**
 * Go or no-go: can several Nym routes run at once in one browser page on this computer?
 *
 *   npm run routes        # builds the page, opens it in your browser, prints the result here
 *   npm run routes:node   # the same test without a browser, to tell which side a failure is on
 *
 * BSC testnet reads only. No key is made and nothing is sent. Your own IP is read once, directly,
 * to check that no exit shows it. It is compared in memory and never printed or saved.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { IP_ECHO_URLS } from '../src/config.js';
import { parseIp } from '../src/ipcheck.js';
import { openRouteOn, type OpenRoute } from '../src/route.js';
import { renderRouteTest, runRouteTest, type RouteTestResult } from '../src/routetest.js';
import { openPage } from './open-page.js';

const inNode = process.argv.includes('--node');

const readDirectIp = async (): Promise<string | undefined> => {
  for (const u of IP_ECHO_URLS) {
    try { const ip = parseIp(await (await fetch(u, { signal: AbortSignal.timeout(10_000) })).text()); if (ip) return ip; } catch { /* next */ }
  }
  return undefined;
};

const finish = async (t: RouteTestResult, info: Parameters<typeof renderRouteTest>[1]) => {
  const md = renderRouteTest(t, info);
  await mkdir('report', { recursive: true });
  await writeFile('report/routes.md', md);
  console.log(`\n${md}\nSaved to report/routes.md`);
  process.exit(t.verdict === 'NO-GO' ? 1 : 0); // the SDK leaves timers behind, so exit on purpose
};

const directIp = await readDirectIp();

if (inNode) {
  const openRoute: OpenRoute = (opts) => openRouteOn(() => {
    const w = new Worker(new URL('./route-thread.ts', import.meta.url));
    return {
      post: (m) => w.postMessage(m),
      onMessage: (f) => w.on('message', f),
      onError: (f) => { w.on('error', f); w.on('exit', () => f(new Error('the route thread stopped'))); },
      terminate: () => w.terminate(),
    };
  }, opts);
  const result = await runRouteTest({ openRoute, say: console.log, memoryMB: async () => process.memoryUsage().rss / 1e6 });
  await finish(result, { where: `Node ${process.version} on ${process.platform}`, directIp });
} else {
  await openPage<{ result?: RouteTestResult; hidden: boolean; directBlocked: boolean; agent: string }>('routes.html', (b) => {
    if (b.result) void finish(b.result, { where: `${b.agent} on ${process.platform}`, directIp, hidden: b.hidden, directBlocked: b.directBlocked });
    else { console.error(`The page stopped: ${b.error}`); process.exit(1); }
  });
}
