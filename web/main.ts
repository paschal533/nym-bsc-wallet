import { createMixFetch } from '@nymproject/mix-fetch';
import { DEFAULT_RPC_URL, TESTNET_TOKENS } from '../src/config.js';
import { FlowLog } from '../src/flowlog.js';
import { instrumentFetch } from '../src/transport.js';
import { createWalletCore } from '../src/wallet.js';

const status = document.getElementById('status')!;
const out = document.getElementById('out')!;
const print = (s: string) => (out.textContent += `${s}\n`);
const log = new FlowLog();

// Leak guard for the page: log any request CSP blocks, so the report can quote it.
document.addEventListener('securitypolicyviolation', (e) => print(`BLOCKED by CSP: ${e.blockedURI}`));

document.getElementById('leak')!.addEventListener('click', () => {
  fetch(DEFAULT_RPC_URL, { method: 'POST', body: '{}' }).then(
    () => print('LEAK: direct fetch went through'),
    () => print('direct fetch refused, as it should be'),
  );
});

const t0 = performance.now();
const mixFetch = await createMixFetch({ disableCoverTraffic: true });
status.textContent = `Tunnel ready in ${Math.round(performance.now() - t0)} ms, cover traffic off`;
const wallet = createWalletCore({ rpcUrl: DEFAULT_RPC_URL, fetchFn: instrumentFetch(mixFetch, log, 'mixnet', 'bsc-rpc') });
print(`fresh address ${wallet.account.address}`);
print(`chain id ${await wallet.checkChain()}`);
print(`block ${await wallet.blockNumber()}`);
print(`WBNB balanceOf ${await wallet.tokenBalance(TESTNET_TOKENS.WBNB)}`);
for (const f of log.flows) print(`${f.via} ${f.host} ${f.rpc?.join(',')} ${Math.round(f.ms)} ms`);
