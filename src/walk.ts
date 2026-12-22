import type { Accounts, AccountState } from './accounts.js';
import { DEFAULT_RPC_URL } from './config.js';
import { providerView, short, type Sent, type Visitor } from './providerview.js';
import type { OpenRoute, RouteOptions } from './route.js';

export const WALK = { dwellMs: 25_000, firstLoadTimeoutMs: 180_000, costMs: 30_000 } as const;

export interface Step { account: string; /** Time until the route was up, and until the first balance. */ routeMs?: number; firstLoadMs?: number; refreshes: number }
export interface Cost { name: string; upKBps: number; downKBps: number; works: boolean; error?: string }
export interface WalkResult { steps: Step[]; visitors: Visitor[]; errors: string[]; usage: { sent: number; received: number }; walkMs: number; costs: Cost[]; pass: boolean; why: string[] }

export interface WalkDeps {
  accounts: Accounts;
  sent: Sent[];
  /** Hooks into the wallet's own callbacks. */
  onState: (f: (account: string, s: AccountState) => void) => void;
  /** Told when an account's route is up. */
  onOpen: (f: (account: string) => void) => void;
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

/** Goes through every account as a person would, then back to the first, and checks what left. */
export const runWalk = async (d: WalkDeps): Promise<WalkResult> => {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => performance.now());
  const list = d.accounts.list;
  const steps: Step[] = [];
  const t0 = now();
  for (const account of [...list, list[0]]) {
    const step: Step = { account, refreshes: 0 };
    steps.push(step);
    const t = now();
    const loaded = new Promise<void>((yes) => d.onState((a) => {
      if (a !== account) return;
      step.firstLoadMs ??= now() - t;
      step.refreshes++;
      yes();
    }));
    d.onOpen((a) => { if (a === account) step.routeMs ??= now() - t; });
    d.accounts.show(account as (typeof list)[number]);
    await Promise.race([loaded, sleep(WALK.firstLoadTimeoutMs)]);
    d.say(`  account ${list.indexOf(account as (typeof list)[number]) + 1} (${short(account)}): ${step.firstLoadMs === undefined ? 'never loaded' : `balance after ${(step.firstLoadMs / 1000).toFixed(1)} s`}`);
    await sleep(WALK.dwellMs);
  }
  d.onState(() => {});
  d.onOpen(() => {});
  const usage = d.accounts.usage();
  const walkMs = now() - t0;
  const visitors = providerView(d.sent, list);
  await d.accounts.lock();
  d.say('Measuring what one idle route costs under three settings');
  const costs = await measureCosts(d.openRoute, sleep, now);
  const why: string[] = [];
  for (const s of steps) if (s.firstLoadMs === undefined) why.push(`account ${short(s.account)} never loaded`);
  for (const v of visitors) if (v.addresses.length > 1) why.push(`one exit carried ${v.addresses.length} accounts`);
  if (visitors.some((v) => v.exit === 'exit not known')) why.push("some calls left through an exit the SDK's log did not name, so this run cannot vouch for them");
  // Every call or batch counts from 1, so no exit's ids may start later or leave gaps.
  if (visitors.some((v) => [...v.ids].sort((a, b) => Number(a) - Number(b)).some((id, i) => id !== i + 1))) why.push('request ids did not all count from 1');
  return { steps, visitors, errors: d.errors, usage, walkMs, costs, pass: why.length === 0, why };
};

export const renderWalk = (r: WalkResult, where: string): string => {
  const mb = (x: number) => `${(x / 1e6).toFixed(1)} MB`;
  const kb = (x: number) => (Number.isFinite(x) ? `${Math.round(x)} KB/s` : 'n/a');
  return [
    '# One route per account', '',
    r.pass ? '**PASS.** Every account loaded through its own exit, and no exit saw two accounts.' : `**NOT PASSED.** ${r.why.join('; ')}.`, '',
    `- Where: ${where}`,
    `- Data for ${Math.round(r.walkMs / 1000)} s with one account on screen at a time: ${mb(r.usage.sent)} up, ${mb(r.usage.received)} down`,
    `- Failed refreshes: ${r.errors.length}${r.errors.length ? ` (last: ${r.errors[r.errors.length - 1].replace(/\s+/g, ' ').slice(0, 200)})` : ''}`, '',
    '| Account shown | Route up | First balance | Refreshes |', '|---|---|---|---|',
    ...r.steps.map((s) => `| ${short(s.account)} | ${s.routeMs === undefined ? 'n/a' : `${(s.routeMs / 1000).toFixed(1)} s`} | ${s.firstLoadMs === undefined ? 'never' : `${(s.firstLoadMs / 1000).toFixed(1)} s`} | ${s.refreshes} |`), '',
    '## What the RPC provider can group', '', 'Built from the wallet\'s own record of what it sent, not from the provider\'s log.', '',
    '| Exit node | Accounts it asked about | Requests | Request ids |', '|---|---|---|---|',
    ...r.visitors.map((v) => `| ${short(v.exit)} | ${v.addresses.map(short).join(', ') || 'none'} | ${v.calls} | ${v.ids.join(', ')} |`), '',
    '## Cost of one idle route', '', '| Setting | Up | Down | Per hour | Still works |', '|---|---|---|---|---|',
    ...r.costs.map((c) => `| ${c.name} | ${kb(c.upKBps)} | ${kb(c.downKBps)} | ${Number.isFinite(c.upKBps) ? `${(((c.upKBps + c.downKBps) * 3600) / 1e6).toFixed(2)} GB` : 'n/a'} | ${c.works ? 'yes' : `no${c.error ? `: ${c.error.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`} |`), '',
  ].join('\n');
};
