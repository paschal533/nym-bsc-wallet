import { formatEther } from 'viem';
import { Accounts, type AccountState } from '../src/accounts.js';
import { DEFAULT_RPC_URL, TESTNET_TOKENS } from '../src/config.js';
import { providerView, short, type Sent } from '../src/providerview.js';
import type { Route } from '../src/route.js';
import type { RouteState } from '../src/routepool.js';
import { runWalk, WALK } from '../src/walk.js';
import { openBrowserRoute } from './browser-route.js';

const $ = (id: string) => document.getElementById(id)!;
const query = new URLSearchParams(location.search);
const walk = query.has('walk');
const tell = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
const say = (line: string) => { $('log').append(`${line}\n`); if (walk) void tell('/say', { line }); };

const sent: Sent[] = [];
const errors: string[] = [];
const rows = new Map<string, { state?: AccountState; route: string }>();
let listener: (a: string, s: AccountState) => void = () => {};
let onRoute: (a: string, s: RouteState, r?: Route, why?: string) => void = () => {};

const accounts = new Accounts({
  rpcUrl: DEFAULT_RPC_URL,
  openRoute: openBrowserRoute,
  tokens: [TESTNET_TOKENS.WBNB],
  // Four at once passed on a real laptop. With one account on screen, two is the usual most.
  pool: {
    maxOpen: 4,
    onCall: (c) => { sent.push({ t: Date.now(), exit: c.exit, body: c.body }); draw(); },
    onChange: (a, s, r, why) => {
      const text = { opening: 'opening…', open: `exit ${r?.exit ? short(r.exit) : 'open'}`, retrying: 'that route is slow, trying another…', closed: 'closed' };
      rows.get(a)!.route = text[s];
      onRoute(a, s, r, why);
      draw();
    },
    // The walk times every part of a first request, and rests routes sooner to save data.
    ...(walk ? { debug: true, idleMs: WALK.idleMs } : {}),
  },
  // Quicker in the walk, so each account refreshes a few times while it is shown.
  clock: walk ? { meanMs: 9_000, minMs: 4_000 } : undefined,
  onState: (a, s) => { rows.get(a)!.state = s; listener(a, s); draw(); },
  onError: (a, e) => { const m = e instanceof Error ? e.message : String(e); errors.push(m); say(`${short(a)}: ${m.split('\n')[0]}`); },
});
for (let i = 0; i < 4; i++) rows.set(accounts.add(), { route: 'not opened' });

const cell = (tr: HTMLTableRowElement, x: string | Node) => { const td = tr.insertCell(); td.append(x); return td; };
let queued = false;
const draw = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const body = $('accounts') as HTMLTableSectionElement;
    accounts.list.forEach((a, i) => {
      const r = rows.get(a)!;
      const tr = body.rows[i] ?? body.insertRow();
      const wbnb = r.state?.tokens[TESTNET_TOKENS.WBNB];
      const texts = [short(a), r.state ? formatEther(r.state.native) : '', wbnb === undefined ? '' : formatEther(wbnb), r.route];
      if (!tr.cells.length) {
        texts.forEach((t) => cell(tr, t));
        const b = document.createElement('button');
        b.textContent = 'Show';
        b.setAttribute('aria-label', `Show account ${i + 1}`);
        b.disabled = walk;
        b.onclick = () => { accounts.show(a); draw(); };
        cell(tr, b);
      } else texts.forEach((t, k) => { if (tr.cells[k].textContent !== t) tr.cells[k].textContent = t; });
      tr.setAttribute('aria-current', String(accounts.onScreen === a));
    });
    const p = $('provider') as HTMLTableSectionElement;
    p.replaceChildren();
    for (const v of providerView(sent, accounts.list)) {
      const tr = p.insertRow();
      for (const t of [short(v.exit), v.addresses.map(short).join(', '), String(v.calls), v.ids.join(', ')]) cell(tr, t);
    }
    const u = accounts.usage();
    $('usage').textContent = `Data used: ${(u.sent / 1e6).toFixed(1)} MB up, ${(u.received / 1e6).toFixed(1)} MB down. An open route uses data even when nobody is using it.`;
  });
};
draw();
setInterval(draw, 2_000);

document.addEventListener('securitypolicyviolation', (e) => say(`Blocked by this page's security policy: ${e.blockedURI}`));
$('leak').addEventListener('click', () => {
  fetch(DEFAULT_RPC_URL, { method: 'POST', body: '{}' }).then(() => say('LEAK: the direct call went through'), () => say('The direct call was refused, as it should be'));
});

if (walk) {
  try {
    const result = await runWalk({ accounts, sent, errors, openRoute: openBrowserRoute, say, onState: (f) => { listener = f; }, onRoute: (f) => { onRoute = f; }, costs: query.has('costs') });
    say(result.pass ? 'Passed. You can close this tab.' : `Not passed: ${result.why.join('; ')}`);
    await tell('/done', { result, agent: navigator.userAgent });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    say(`Stopped: ${error}`);
    await tell('/done', { error });
  }
} else {
  // Nobody looking means nothing to refresh, so the route closes and the data use stops.
  let away: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  const back = () => { clearTimeout(away); if (paused && !document.hidden) { paused = false; accounts.resume(); } away = setTimeout(leave, 5 * 60_000); };
  const leave = () => { clearTimeout(away); if (!paused) { paused = true; accounts.pause(); } };
  document.addEventListener('visibilitychange', () => (document.hidden ? leave() : back()));
  for (const e of ['pointerdown', 'keydown']) document.addEventListener(e, back);
  accounts.show(accounts.list[0]);
  back();
}
