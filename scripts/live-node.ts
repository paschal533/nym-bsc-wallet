/**
 * Live spike run. Needs a machine that can reach the Nym network, which many cloud
 * hosts cannot. BSC testnet only, a fresh throwaway key, nothing is sent.
 *
 *   npm run live         # tunnel + reads + IP check + leak guard, writes report/spike-report.md
 *   npm run live:cover   # the same with Nym's cover traffic on: slower, and harder to time
 *
 * Set NO_DIRECT=1 to skip the direct IP read.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { DEFAULT_RPC_URL, IP_ECHO_URLS, NYM_BOOTSTRAP_HOSTS, TESTNET_TOKENS } from '../src/config.js';
import { FlowLog } from '../src/flowlog.js';
import { checkSourceIp, redact } from '../src/ipcheck.js';
import { LeakGuard } from '../src/leakguard.js';
import { renderReport } from '../src/report.js';
import { instrumentFetch } from '../src/transport.js';
import { startTunnel } from '../src/tunnel.js';
import { createWalletCore } from '../src/wallet.js';

const noDirect = process.env.NO_DIRECT === '1' || process.argv.includes('--no-direct');
const coverTraffic = process.argv.includes('--cover');
const rpcUrl = process.env.BSC_TESTNET_RPC ?? DEFAULT_RPC_URL;

// Start the guard before anything touches the network. Direct IP reads are allowed on purpose.
const directHosts = noDirect ? [] : IP_ECHO_URLS.map((u) => new URL(u).hostname);
const guard = new LeakGuard([...NYM_BOOTSTRAP_HOSTS], { learnGatewayFromWebSocket: true }).start();
const log = new FlowLog();
let chainId: number | undefined;
let readyMs: number | undefined;
let ip;
try {
  const { mod, readyMs: r } = await startTunnel(undefined, { disableCoverTraffic: !coverTraffic });
  readyMs = r;
  console.log(`tunnel ready in ${Math.round(r)} ms, entry gateway ${[...guard.learned].join(', ') || 'unknown'}`);

  const wallet = createWalletCore({ rpcUrl, fetchFn: instrumentFetch(mod.mixFetch, log, 'mixnet', 'bsc-rpc') });
  chainId = await wallet.checkChain();
  console.log('chain id', chainId);
  for (let i = 0; i < 3; i++) console.log('block', await wallet.blockNumber());
  console.log('tBNB balance of fresh key', await wallet.nativeBalance());
  console.log('WBNB balanceOf', await wallet.tokenBalance(TESTNET_TOKENS.WBNB));
  console.log('gas price', await wallet.gasPrice());
  const nonce = await wallet.nonce();
  const signed = await wallet.signTokenTransfer({ token: TESTNET_TOKENS.WBNB, to: wallet.account.address, amount: '0', decimals: 18, nonce, gasPrice: await wallet.gasPrice() });
  console.log('signed (not sent) BEP-20 transfer, bytes', (signed.length - 2) / 2);

  // Direct reads are the comparison side of the IP check: allow exactly those hosts.
  for (const h of directHosts) guard.learned.add(h);
  ip = await checkSourceIp(
    instrumentFetch(mod.mixFetch, log, 'mixnet', 'ip-echo'),
    noDirect ? async () => { throw new Error('skipped'); } : instrumentFetch(fetch, log, 'direct', 'ip-echo'),
    IP_ECHO_URLS,
  );
  console.log('source IP check', ip.verdict, ip.reason);
} catch (e) {
  console.error('spike run failed:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  guard.stop();
}

const leaks = guard.leaks();
const md = renderReport({
  app: 'nym-bsc-wallet-spike 0.1.0',
  node: process.version,
  tunnelReadyMs: readyMs,
  coverTraffic,
  flows: log,
  ip: ip ? redact(ip) : undefined,
  leaks,
  socketsSeen: guard.seen.length,
  chainId,
});
await mkdir('report', { recursive: true });
await writeFile('report/spike-report.md', md);
console.log(`\n${md}`);
if (leaks.length) process.exitCode = 2;
// mix-tunnel leaves timers pending, so the process does not exit by itself.
process.exit();
