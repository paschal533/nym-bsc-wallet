# Nym BSC wallet spike

First spike for the BNB Privacy Hackathon (Nym track). A BSC testnet wallet core whose only network path is Nym's `mixFetch`, plus the first pieces of the leak checks and the routing report.

BSC testnet (chain id 97) only. Mainnet is refused. Each run makes a fresh throwaway key in memory, and nothing is ever sent on chain.

## What is here

- `src/wallet.ts` builds a viem client on a custom transport that calls `mixFetch`. It reads chain id, block number, tBNB balance, a BEP-20 `balanceOf`, gas price and nonce, and signs a BEP-20 transfer offline.
- `src/transport.ts` times every call and logs its route (mixnet or direct) and JSON-RPC method, so the report is filled from what really happened.
- `src/leakguard.ts` is the Node bypass check. It watches the `net.client.socket`, `udp.socket` and `undici:client:beforeConnect` diagnostics channels from before the tunnel starts and flags any socket to a host outside the allowlist.
- `src/ipcheck.ts` is the source IP check. It asks echo services for the IP through the mixnet and directly, accepts only a bare IP as an answer, and passes when they differ. The direct IP is replaced with `203.0.113.7` before anything is published.
- `src/report.ts` writes a first cut of the routing report as Markdown.
- `web/` is the browser page, with a Content Security Policy whose `connect-src` lists only Nym's bootstrap hosts and `wss:` for the gateway.
- `scripts/live-node.ts` is the real run over the mixnet.

## Run it

Node 22.17 or later.

```
npm install
npm test             # 24 offline tests, no network
npm run typecheck
npm run live         # real tunnel, BSC testnet reads, IP check, leak guard; writes report/spike-report.md
npm run dev:web      # browser page on the mixnet
```

`BSC_TESTNET_RPC` overrides the RPC URL. It must be the final `https://` URL, because mix-fetch turns a redirected POST into a GET.

## Clearnet exceptions

The tunnel needs two kinds of clearnet link before it exists: the nym-api (`validator.nymtech.net`, with fronted mirrors built into smolmix-wasm 0.3.7) and the entry gateway WebSocket. Everything else goes through the mixnet.

## Known limits

- The CSP allows any `wss:` host because the gateway is picked at run time. Pinning `preferredGateway` will let the CSP name one host.
- The browser bundle is about 18.6 MB (6.6 MB gzipped), almost all of it the inlined WASM.
- The leak guard sees new sockets only. A container firewall check is planned for reused sockets and child processes.
