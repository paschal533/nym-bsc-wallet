import { setupMixTunnel, mixFetch, getTunnelState } from '@nymproject/mix-fetch';
const t0 = Date.now();
try {
  await setupMixTunnel({ disableCoverTraffic: true, debug: false });
  console.log('ready in', Date.now() - t0, 'ms', await getTunnelState());
  const r = await mixFetch('https://data-seed-prebsc-1-s1.bnbchain.org:8545', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]}) });
  console.log(r.status, await r.text());
} catch (e) { console.error('ERR', e?.message ?? e); }
process.exit(0);
