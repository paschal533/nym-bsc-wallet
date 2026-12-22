import type { Accounts, AccountState } from './accounts.js';
import { DEFAULT_RPC_URL } from './config.js';
import { median } from './flowlog.js';
import { providerView, short, type Sent, type Visitor } from './providerview.js';
import type { OpenRoute, Route, RouteOptions } from './route.js';
import type { RouteState } from './routepool.js';

export const WALK = { rounds: 2, dwellMs: 12_000, idleMs: 20_000, firstLoadTimeoutMs: 180_000, costMs: 30_000 } as const;

export interface Step {
  account: string;
  /** From the moment it was shown until its first tunnel was up, and until its first balance. */
  routeMs?: number;
  firstLoadMs?: number;
  refreshes: number;
  /** Why each further route was opened. Empty is the normal case. */
  retries: string[];
}
/** The SDK's own first steps on one route, from its debug log. */
export interface FirstContact { account: string; exit?: string; lookupMs?: number; resolver?: string; /** Each resolver that failed first, and what the SDK said about it. */ failedLookups: string[]; connectMs?: number; answerMs?: number }
export interface Cost { name: string; upKBps: number; downKBps: number; works: boolean; error?: string }
export interface WalkResult { steps: Step[]; visitors: Visitor[]; errors: string[]; usage: { sent: number; received: number }; walkMs: number; contacts: FirstContact[]; costs: Cost[]; pass: boolean; why: string[] }

export interface WalkDeps {
  accounts: Accounts;
  sent: Sent[];
  /** Hooks into the wallet's own callbacks. */
  onState: (f: (account: string, s: AccountState) => void) => void;
  /** The pool's own route events. */
  onRoute: (f: (account: string, state: RouteState, route?: Route, why?: string) => void) => void;
  /** Also measure idle routes under three settings. Costs about a minute and 20 MB. */
  costs: boolean;
  errors: string[];
  openRoute: OpenRoute;
  say: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const SETTINGS: Array<[string, RouteOptions]> = [
  ["Nym's defaults", {}],
  ['Cover traffic off', { coverTraffic: false }],
  ['Cover traffic and steady stream off', { coverTraffic: false, steadyStream: false }],
];

/** What one idle route costs under each of Nym's traffic settings, all measured over the same time. */
export const measureCosts = async (openRoute: OpenRoute, sleep: (ms: number) => Promise<void>, now: () => number): Promise<Cost[]> =>
  Promise.all(SETTINGS.map(async ([name, opts]): Promise<Cost> => {
    let route;
    try {
      route = await openRoute(opts);
      await sleep(5_000); // let the setup traffic drain first
      const a = { ...route.meter() }, t = now();
      await sleep(WALK.costMs);
      const b = route.meter(), s = (now() - t) / 1000;
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
      const works = (await route.fetch(DEFAULT_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(45_000) })).ok;
      return { name, works, upKBps: (b.sent - a.sent) / 1000 / s, downKBps: (b.received - a.received) / 1000 / s };
    } catch (e) {
      return { name, works: false, upKBps: NaN, downKBps: NaN, error: e instanceof Error ? e.message : String(e) };
    } finally {
      await route?.close();
    }
  }));

/** Splits the first request on a route into its parts. A part is missing if its log line is. */
export const firstContact = (account: string, route: Pick<Route, 'exit' | 'meter'>): FirstContact => {
  const t = route.meter().trail;
  const at = (re: RegExp, from = 0) => t.find((x) => x.ms >= from && re.test(x.line));
  const ask = at(/^\[dns\] resolving /), found = at(/^\[dns\] resolved /);
  const joined = found && at(/^\[fetch\] origin lock RELEASED/, found.ms), answer = joined && at(/^\[fetch\] \d{3} /, joined.ms);
  const gap = (a?: { ms: number }, b?: { ms: number }) => (a && b ? b.ms - a.ms : undefined);
  return {
    account, exit: route.exit,
    lookupMs: gap(ask, found), resolver: found && / via https:\/\/([^/]+)/.exec(found.line)?.[1],
    failedLookups: t.flatMap((x) => {
      const m = /^\[dns\] endpoint https:\/\/([^/]+)\S* (timed out|failed) for '[^']*'(?:: (.*))?; rotating$/.exec(x.line);
      return m && ask ? [`${m[1]} ${m[3] ?? m[2]} after ${((x.ms - ask.ms) / 1000).toFixed(1)} s`] : [];
    }),
    connectMs: gap(found, joined), answerMs: gap(joined, answer),
  };
};

/** Goes through every account as a person would, twice, and checks what left. The second time each one gets a new route. */
export const runWalk = async (d: WalkDeps): Promise<WalkResult> => {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => performance.now());
  const list = d.accounts.list;
  const steps: Step[] = [];
  const t0 = now();
  const opened: Array<{ account: string; route: Route }> = [];
  for (const account of Array.from({ length: WALK.rounds }, () => list).flat()) {
    const step: Step = { account, refreshes: 0, retries: [] };
    steps.push(step);
    const t = now();
    const loaded = new Promise<void>((yes) => d.onState((a) => {
      if (a !== account) return;
      step.firstLoadMs ??= now() - t;
      step.refreshes++;
      yes();
    }));
    const name = `account ${list.indexOf(account) + 1} (${short(account)})`;
    d.onRoute((a, state, route, why) => {
      if (route && !opened.some((x) => x.route === route)) opened.push({ account: a, route });
      if (a !== account) return;
      if (state === 'open') step.routeMs ??= now() - t;
      if (state === 'retrying') { step.retries.push(why ?? ''); d.say(`  ${name}: trying another route (${why})`); }
    });
    d.accounts.show(account);
    await Promise.race([loaded, sleep(WALK.firstLoadTimeoutMs)]);
    d.say(`  ${name}: ${step.firstLoadMs === undefined ? 'never loaded' : `balance after ${(step.firstLoadMs / 1000).toFixed(1)} s`}`);
    await sleep(WALK.dwellMs);
  }
  d.onState(() => {});
  d.onRoute(() => {});
  const usage = d.accounts.usage();
  const walkMs = now() - t0;
  const visitors = providerView(d.sent, list);
  await d.accounts.lock();
  const contacts = opened.map((x) => firstContact(x.account, x.route));
  if (d.costs) d.say('Measuring what one idle route costs under three settings');
  const costs = d.costs ? await measureCosts(d.openRoute, sleep, now) : [];
  const why: string[] = [];
  for (const s of steps) if (s.firstLoadMs === undefined) why.push(`account ${short(s.account)} never loaded`);
  for (const v of visitors) if (v.addresses.length > 1) why.push(`one exit carried ${v.addresses.length} accounts`);
  if (visitors.some((v) => v.exit === 'exit not known')) why.push("some calls left through an exit the SDK's log did not name, so this run cannot vouch for them");
  // Every call or batch counts from 1, so no exit's ids may start later or leave gaps.
  if (visitors.some((v) => [...v.ids].sort((a, b) => Number(a) - Number(b)).some((id, i) => id !== i + 1))) why.push('request ids did not all count from 1');
  return { steps, visitors, errors: d.errors, usage, walkMs, contacts, costs, pass: why.length === 0, why };
};

const sec = (ms?: number) => (ms === undefined || ms === null ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);

const spread = (steps: Step[]): string[] => {
  const xs = steps.flatMap((s) => (s.firstLoadMs ? [s.firstLoadMs] : [])).sort((a, b) => a - b);
  return xs.length ? [`First balance: ${sec(xs[0])} at best, ${sec(median(xs))} in the middle, ${sec(xs[xs.length - 1])} at worst, over ${steps.length} openings.`, ''] : [];
};

export const renderWalk = (r: WalkResult, where: string): string => {
  const mb = (x: number) => `${(x / 1e6).toFixed(1)} MB`;
  const kb = (x: number) => (Number.isFinite(x) ? `${Math.round(x)} KB/s` : 'n/a');
  return [
    '# One route per account', '',
    r.pass ? '**PASS.** Every account loaded through its own exit, and no exit saw two accounts.' : `**NOT PASSED.** ${r.why.join('; ')}.`, '',
    `- Where: ${where}`,
    `- Data for ${Math.round(r.walkMs / 1000)} s with one account on screen at a time, idle routes closed after ${WALK.idleMs / 1000} s: ${mb(r.usage.sent)} up, ${mb(r.usage.received)} down`,
    `- Failed refreshes: ${r.errors.length}${r.errors.length ? ` (last: ${r.errors[r.errors.length - 1].replace(/\s+/g, ' ').slice(0, 200)})` : ''}`, '',
    ...spread(r.steps),
    '| Account shown | Route up | First balance | Routes tried | Refreshes |', '|---|---|---|---|---|',
    ...r.steps.map((s) => `| ${short(s.account)} | ${sec(s.routeMs)} | ${s.firstLoadMs === undefined ? 'never' : sec(s.firstLoadMs)} | ${s.retries.length + 1}${s.retries.length ? ` (${s.retries.join('; ')})` : ''} | ${s.refreshes} |`), '',
    '## First request on each route', '', 'Timed by the Nym SDK\'s debug log, after the tunnel was up. A route that lost to another shows only what it got through.', '',
    '| Account | Exit node | Name lookup | Failed lookups | Connect and TLS | Answer |', '|---|---|---|---|---|---|',
    ...r.contacts.map((c) => `| ${short(c.account)} | ${short(c.exit ?? 'not known')} | ${sec(c.lookupMs)}${c.resolver ? ` (${c.resolver})` : ''} | ${c.failedLookups.map((f) => f.replace(/\|/g, '/').slice(0, 120)).join('; ') || 'none'} | ${sec(c.connectMs)} | ${sec(c.answerMs)} |`), '',
    '## What the RPC provider can group', '', 'Built from the wallet\'s own record of what it sent, not from the provider\'s log.', '',
    '| Exit node | Accounts it asked about | Requests | Request ids |', '|---|---|---|---|',
    ...r.visitors.map((v) => `| ${short(v.exit)} | ${v.addresses.map(short).join(', ') || 'none'} | ${v.calls} | ${v.ids.join(', ')} |`), '',
    ...(r.costs.length ? ['## Cost of one idle route', '', '| Setting | Up | Down | Per hour | Still works |', '|---|---|---|---|---|',
    ...r.costs.map((c) => `| ${c.name} | ${kb(c.upKBps)} | ${kb(c.downKBps)} | ${Number.isFinite(c.upKBps) ? `${(((c.upKBps + c.downKBps) * 3600) / 1e6).toFixed(2)} GB` : 'n/a'} | ${c.works ? 'yes' : `no${c.error ? `: ${c.error.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`} |`), ''] : []),
  ].join('\n');
};
