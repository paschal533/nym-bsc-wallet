import { DEFAULT_RPC_URL } from '../src/config.js';
import { runRouteTest } from '../src/routetest.js';
import { openBrowserRoute } from './browser-route.js';

const out = document.getElementById('out')!;
const status = document.getElementById('status')!;
const tell = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
const say = (line: string) => { out.textContent += `${line}\n`; void tell('/say', { line }); };

let hidden = document.hidden;
document.addEventListener('visibilitychange', () => { hidden ||= document.hidden; });

// Chrome and Edge can measure the page with all its workers. Firefox cannot, and then this is left out.
const memoryMB = async (): Promise<number | undefined> => {
  const measure = (performance as unknown as { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory;
  return measure && self.crossOriginIsolated ? (await measure.call(performance)).bytes / 1e6 : undefined;
};

try {
  const directBlocked = await fetch(DEFAULT_RPC_URL, { method: 'POST', body: '{}' }).then(() => false, () => true);
  const result = await runRouteTest({ openRoute: openBrowserRoute, say, memoryMB });
  status.textContent = `${result.verdict}. ${result.summary} You can close this tab.`;
  await tell('/done', { result, hidden, directBlocked, agent: navigator.userAgent });
} catch (e) {
  const error = e instanceof Error ? e.message : String(e);
  status.textContent = `The test stopped: ${error}`;
  await tell('/done', { error });
}
