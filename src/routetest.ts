import { DEFAULT_RPC_URL, IP_ECHO_URLS, TESTNET_CHAIN_ID } from './config.js';
import { median } from './flowlog.js';
import { parseIp } from './ipcheck.js';
import type { OpenRoute, Route } from './route.js';

/** What a round has to show to pass. Decided before any run, and printed with the result. */
export const PASS = {
  setupTimeoutMs: 120_000,
  /** Block reads per route while all routes are busy at once. */
  reads: 6,
  minGoodReads: 5,
  maxMedianReadMs: 10_000,
  readTimeoutMs: 45_000,
  /** How long the routes then sit open, to measure the cost of keeping them and see if one dies. */
  holdMs: 20_000,
} as const;

export interface RouteResult {
  setupMs?: number;
  /** Tries it took to get a tunnel up. */
  tries: number;
  exitIp?: string;
  chainId?: number;
  reads: number[];
  failedReads: number;
  aliveAfterHold?: boolean;
  gateway?: string;
  error?: string;
}

export interface Round {
  routes: number;
  coverTraffic: boolean;
  pass: boolean;
  why: string[];
  distinctExits: number;
  results: RouteResult[];
  /** Routes opened again because two landed on the same exit. */
  reopenedForExit: number;
  uploadKBps?: number;
  downloadKBps?: number;
  wasmMB: number;
  pageMB?: number;
  blocked: string[];
}

export interface RouteTestResult {
  rounds: Round[];
  /** Most routes that passed together with cover traffic on, as in Nym's defaults. */
  best: number;
  bestWithoutCover: number;
  verdict: 'GO' | 'GO WITH FEWER' | 'NO-GO';
  summary: string;
}

export interface RouteTestDeps {
  openRoute: OpenRoute;
  say: (line: string) => void;
  /** Memory of the whole page or process in MB, when the platform can tell. */
  memoryMB?: () => Promise<number | undefined>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  target?: number;
}

const rpc = async (r: Route, method: string): Promise<unknown> => {
  const res = await r.fetch(DEFAULT_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
    signal: AbortSignal.timeout(PASS.readTimeoutMs),
  });
  const j = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (j.result === undefined) throw new Error(j.error?.message ?? `HTTP ${res.status}`);
  return j.result;
};

const exitIp = async (r: Route): Promise<string | undefined> => {
  for (const url of IP_ECHO_URLS) {
    try {
      const ip = parseIp(await (await r.fetch(url, { headers: { Accept: 'text/plain' }, signal: AbortSignal.timeout(PASS.readTimeoutMs) })).text());
      if (ip) return ip;
    } catch { /* that echo service failed: ask the next one */ }
  }
  return undefined;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Open `routes` routes at the same moment, use them all at once, hold them, close them. */
export const runRound = async (routes: number, coverTraffic: boolean, d: RouteTestDeps): Promise<Round> => {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => performance.now());
  const results: RouteResult[] = Array.from({ length: routes }, () => ({ tries: 0, reads: [], failedReads: 0 }));
  const live: Array<Route | undefined> = results.map(() => undefined);
  const blocked: string[] = [];

  // Exits do go quiet and setups do fail on the live network, so each route gets a second try.
  const open = async (i: number): Promise<void> => {
    const r = results[i];
    for (let k = 0; k < 2; k++) {
      r.tries++;
      try {
        const route = await d.openRoute({ coverTraffic, setupTimeoutMs: PASS.setupTimeoutMs });
        live[i] = route;
        r.setupMs = route.setupMs;
        r.error = undefined;
        d.say(`  route ${i + 1}: tunnel up in ${secs(route.setupMs)}${r.tries > 1 ? ` (try ${r.tries})` : ''}`);
        return;
      } catch (e) {
        r.error = msg(e);
        d.say(`  route ${i + 1}: try ${r.tries} failed: ${r.error}`);
      }
    }
  };
  const drop = async (i: number) => { const r = live[i]; live[i] = undefined; await r?.close(); };

  try {
    await Promise.all(results.map((_, i) => open(i)));
    await Promise.all(live.map(async (r, i) => { if (r) results[i].exitIp = await exitIp(r); }));

    // Exits are drawn at random, so two can match by chance. Closing one route and opening another
    // is exactly what the wallet would do, so do it here too.
    let reopenedForExit = 0;
    for (let i = 1; i < routes && reopenedForExit < 2; i++) {
      const ip = results[i].exitIp;
      if (!ip || !results.slice(0, i).some((x) => x.exitIp === ip)) continue;
      d.say(`  route ${i + 1}: same exit as another route, opening it again`);
      reopenedForExit++;
      await drop(i);
      results[i].exitIp = undefined;
      await open(i);
      const again = live[i];
      if (again) results[i].exitIp = await exitIp(again);
    }

    const m0 = live.map((r) => r && { ...r.meter() });
    const t0 = now();
    await Promise.all(live.map(async (r, i) => {
      if (!r) return;
      const x = results[i];
      try { x.chainId = Number(await rpc(r, 'eth_chainId')); } catch (e) { x.error = msg(e); }
      for (let k = 0; k < PASS.reads; k++) {
        const t = now();
        try { await rpc(r, 'eth_blockNumber'); x.reads.push(now() - t); } catch (e) { x.failedReads++; x.error = msg(e); }
      }
      d.say(`  route ${i + 1}: ${x.reads.length} of ${PASS.reads} reads, ${x.reads.length ? `median ${secs(median(x.reads)!)}` : 'none worked'}`);
    }));

    d.say(`  holding ${live.filter(Boolean).length} route(s) open for ${PASS.holdMs / 1000} s to measure them`);
    const mem = d.memoryMB?.().catch(() => undefined);
    await sleep(PASS.holdMs);
    const seconds = (now() - t0) / 1000;
    const m1 = live.map((r) => r?.meter());
    const rate = (k: 'sent' | 'received') => sum(m1.map((m, i) => (m ? m[k] - (m0[i]?.[k] ?? 0) : 0))) / 1000 / seconds;
    await Promise.all(live.map(async (r, i) => {
      if (!r) return;
      try { await rpc(r, 'eth_blockNumber'); results[i].aliveAfterHold = true; } catch (e) { results[i].aliveAfterHold = false; results[i].error = msg(e); }
    }));
    m1.forEach((m, i) => { results[i].gateway = m?.gateways[0]; blocked.push(...(m?.blocked ?? [])); });

    const exits = results.flatMap((r) => (r.exitIp ? [r.exitIp] : []));
    const why = reasons(results);
    return {
      routes, coverTraffic, pass: why.length === 0, why, distinctExits: new Set(exits).size, results, reopenedForExit,
      uploadKBps: rate('sent'), downloadKBps: rate('received'),
      wasmMB: sum(m1.map((m) => m?.wasmBytes ?? 0)) / 1e6,
      pageMB: await Promise.race([mem ?? Promise.resolve(undefined), sleep(15_000).then(() => undefined)]),
      blocked: [...new Set(blocked)],
    };
  } finally {
    await Promise.all(live.map((_, i) => drop(i)));
  }
};

/** Every way a round falls short, in plain words. Empty means it passed. */
export const reasons = (results: RouteResult[]): string[] => {
  const why: string[] = [];
  results.forEach((r, i) => {
    const n = `route ${i + 1}`;
    if (r.setupMs === undefined) { why.push(`${n} never got a tunnel`); return; }
    if (r.chainId !== TESTNET_CHAIN_ID) why.push(`${n} did not read BSC testnet's chain id`);
    if (r.reads.length < PASS.minGoodReads) why.push(`${n} got only ${r.reads.length} of ${PASS.reads} reads through`);
    else if (median(r.reads)! > PASS.maxMedianReadMs) why.push(`${n} was too slow, median ${secs(median(r.reads)!)}`);
    if (!r.exitIp) why.push(`${n} did not show its exit IP`);
    if (r.aliveAfterHold === false) why.push(`${n} died while it was held open`);
  });
  const exits = results.flatMap((r) => (r.exitIp ? [r.exitIp] : []));
  if (new Set(exits).size < exits.length) why.push('two routes left through the same exit');
  return why;
};

/**
 * One route first, as the yardstick. Then all of them at once, stepping down until a round passes.
 * If the full number fails with cover traffic on, it is tried once with it off, so the result says
 * whether upload was the problem.
 */
export const runRouteTest = async (d: RouteTestDeps): Promise<RouteTestResult> => {
  const target = d.target ?? 4;
  const rounds: Round[] = [];
  const go = async (n: number, cover: boolean) => {
    d.say(`${n} route${n > 1 ? 's at once' : ''}, cover traffic ${cover ? 'on' : 'off'}`);
    const r = await runRound(n, cover, d);
    rounds.push(r);
    d.say(r.pass ? '  passed' : `  not passed: ${r.why.join('; ')}`);
    return r.pass;
  };
  const one = await go(1, true);
  let best = one ? 1 : 0;
  let bestWithoutCover = 0;
  // With no tunnel at all there is nothing to learn from trying more of them.
  const reachable = rounds[0].results[0].setupMs !== undefined;
  for (let n = target; reachable && n >= 2; n--) {
    if (await go(n, true)) { best = n; break; }
    if (n === target && (await go(n, false))) bestWithoutCover = n;
  }
  const verdict = best >= target ? 'GO' : Math.max(best, bestWithoutCover) >= 2 ? 'GO WITH FEWER' : 'NO-GO';
  const summary =
    verdict === 'GO' ? `${target} accounts can each have their own route at the same time.`
    : verdict === 'GO WITH FEWER'
      ? [best >= 2 ? `${best} routes work at the same time, not ${target}.` : `Fewer than 2 routes work with cover traffic on.`,
         bestWithoutCover ? `${bestWithoutCover} work if cover traffic is off, which is weaker.` : ''].filter(Boolean).join(' ')
    : best === 1 ? 'One route works, but not two at the same time.' : 'Not even one route passed, so this says nothing yet about several.';
  return { rounds, best, bestWithoutCover, verdict, summary };
};

/** The result as Markdown. `directIp` is only compared, never written. */
export const renderRouteTest = (t: RouteTestResult, info: { where: string; directIp?: string; hidden?: boolean; directBlocked?: boolean }): string => {
  const n = (x: number | undefined, unit: string) => (x === undefined ? 'n/a' : `${Math.round(x)} ${unit}`);
  const out = [
    '# Several Nym routes at once', '',
    `**${t.verdict}.** ${t.summary}`, '',
    `- Where: ${info.where}`,
    `- To pass, every route needs a tunnel within ${PASS.setupTimeoutMs / 1000} s (two tries), its own exit IP, ${PASS.minGoodReads} of ${PASS.reads} block reads with a median under ${PASS.maxMedianReadMs / 1000} s, and one more read after ${PASS.holdMs / 1000} s.`,
  ];
  const exits = t.rounds.flatMap((r) => r.results.flatMap((x) => (x.exitIp ? [x.exitIp] : [])));
  out.push(`- Your own IP: ${!info.directIp ? 'not checked' : exits.includes(info.directIp) ? '**SEEN AT AN EXIT. This is a leak.**' : `not seen at any of the ${exits.length} exits`}`);
  if (info.directBlocked !== undefined) out.push(`- A direct call from the page: ${info.directBlocked ? 'refused by the browser, as it should be' : '**went through. This is a leak.**'}`);
  if (info.hidden) out.push('- The tab was in the background for part of the run, which slows it down. Run it again with the tab in front if anything failed.');
  out.push('', '| Routes | Cover | Passed | Slowest setup | Median read | Different exits | Upload | Download | WASM memory | Page memory |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of t.rounds) {
    const setups = r.results.flatMap((x) => (x.setupMs === undefined ? [] : [x.setupMs]));
    const reads = r.results.flatMap((x) => x.reads);
    out.push(`| ${r.routes} | ${r.coverTraffic ? 'on' : 'off'} | ${r.pass ? 'yes' : 'no'} | ${setups.length ? secs(Math.max(...setups)) : 'n/a'} | ${reads.length ? secs(median(reads)!) : 'n/a'} | ${r.distinctExits} of ${r.routes} | ${n(r.uploadKBps, 'KB/s')} | ${n(r.downloadKBps, 'KB/s')} | ${n(r.wasmMB, 'MB')} | ${n(r.pageMB, 'MB')} |`);
  }
  for (const r of t.rounds.filter((x) => !x.pass || x.blocked.length)) {
    out.push('', `${r.routes} route${r.routes > 1 ? 's' : ''}, cover ${r.coverTraffic ? 'on' : 'off'}:`, '');
    for (const w of r.why) out.push(`- ${w}`);
    for (const e of new Set(r.results.flatMap((x) => (x.error ? [x.error.replace(/\n\s*/g, ' / ')] : [])))) out.push(`- last error: ${e}`);
    for (const b of r.blocked) out.push(`- blocked by the page's security policy: ${b}`);
  }
  out.push('', 'Upload and download are WebSocket payload to the entry gateways, without TLS and TCP overhead.', '');
  return out.join('\n');
};
