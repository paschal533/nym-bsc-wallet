# Nym BSC wallet

Work in progress for the BNB Privacy Hackathon (Nym track). A BSC testnet wallet core whose only network path is Nym's `mixFetch`, plus the first pieces of the leak checks and the routing report.

BSC testnet (chain id 97) only. Mainnet is refused. Each run makes a fresh throwaway key in memory, and nothing is ever sent on chain.

## What is here

- `src/wallet.ts` builds a viem client on a custom transport that calls `mixFetch`. It reads chain id, block number, tBNB balance, a BEP-20 `balanceOf`, gas price and nonce, and signs a BEP-20 transfer offline.
- `src/transport.ts` times every call and logs its route (mixnet or direct) and JSON-RPC method, so the report is filled from what really happened.
- `src/rpcid.ts` hides viem's request counter. viem numbers requests from one counter per page, so two accounts on two exits still send ids that fit together. Every request now carries the same id. [Veil](https://github.com/Aman035/veil) does the same for Tor.
- `src/leakguard.ts` is the Node bypass check. It watches the `net.client.socket`, `udp.socket` and `undici:client:beforeConnect` diagnostics channels from before the tunnel starts and flags any connection attempt to a host outside the allowlist, including one that is refused or hangs.
- `src/route.ts` opens one Nym client in its own worker. Each route has its own identity, entry gateway and exit.
- `src/routetest.ts` tests how many routes can run at once (see below).
- `src/ipcheck.ts` is the source IP check. It asks echo services for the IP through the mixnet and directly, accepts only a bare IP as an answer, and passes when they differ. The direct IP is replaced with `203.0.113.7` before anything is published.
- `src/report.ts` writes a first cut of the routing report as Markdown.
- `web/` is the browser page, with a Content Security Policy whose `connect-src` lists only Nym's bootstrap hosts and `wss:` for the gateway.
- `scripts/live-node.ts` is the real run over the mixnet.

## Run it

Node 22.17 or later.

```
npm install
npm test             # offline tests, no network
npm run typecheck
npm run live         # real tunnel, BSC testnet reads, IP check, leak guard; writes report/spike-report.md
npm run live:cover   # the same with Nym's cover traffic on
npm run dev:web      # wallet page with live reload, for working on it
npm run routes       # can several routes run at once in one browser page? opens a local page
npm run routes:node  # the same test without a browser
npm run accounts     # opens the wallet page and goes through its four accounts by itself
npm run wallet       # the same page, by hand
npm run linkability  # how well could a provider link the accounts? offline model
```

`BSC_TESTNET_RPC` overrides the RPC URL. It must be the final `https://` URL, because mix-fetch turns a redirected POST into a GET.

## Several routes at once

`npm run routes` opens one route, then four at the same moment, each with its own Nym client. It steps down to three and two if four fail. For each round it records setup time, exit IP, read times, upload, and memory where the browser can tell. The limits for a pass are fixed in `src/routetest.ts` and printed with the result. The result goes to the terminal and to `report/routes.md`.

The Nym SDK keeps one tunnel per module and picks one exit for it. [Nym's threat model](https://nym.com/docs/network/threat-model/choose-config) says what that leaves open: the server cannot see your IP, but it can still group your requests. A route per account is meant to make that grouping harder. Veil already gives each account its own Tor route on Ethereum, and [Umbra](https://github.com/Jfash-cmd/umbra) runs one Nym client per wallet in Node. It does not make accounts unlinkable, since a transfer between two of them links them on chain.

## Several accounts

`src/accounts.ts` holds the accounts. Each has its own viem client, on its own route from `src/routepool.ts`. Routes open on first use, close when idle, and are replaced when an exit goes silent. A call never borrows another account's route and never goes direct. Only the account on screen refreshes, at random gaps from `src/refresh.ts`.

`npm run linkability` shows why. It plays an RPC provider that guesses which accounts belong together, using shared IPs, arrival times, sessions, handovers and request ids. The table gives its best guess rate with 40 people of 4 accounts each, all using the same kind of wallet:

| Wallet | Open all hour | Open 10 minutes |
|---|---|---|
| One Nym tunnel for the wallet | 100% | 100% |
| One route per account, refreshed together | 100% | 100% |
| One route per account, own clocks, viem's request ids | 100% | 100% |
| One route per account, own clocks, same id for all | 2.3% | 60% |
| Same, but only the account on screen refreshes | 35% | 25% |

Pure chance is 1.9%. This is a model with guessed crowd and usage figures, not a measurement of Nym. It tries each kind of evidence on its own, so a provider that combines them could do better.

### Data use

An open route sends and receives even when nobody uses it. In a run on a Windows laptop on December 22, 2026, one route used about 230 KB/s in both directions together, and four used about 930 KB/s, or 3.3 GB an hour. So the wallet keeps routes open only when it needs them:

- a route opens when its account is first shown, and closes 60 s after its last call
- refreshing stops when the tab is hidden, or after 5 minutes without a click or key press

This has a price. In the live run below, a newly shown account took 22 to 31 s to show its first balance. The tunnel itself took 11 to 13 s in the route test. The rest is most likely the first name lookup and TLS handshake over the mixnet, then four RPC calls made one after another. They now go out as one batch, and `npm run accounts` times the route and the balance separately, but that version has not run live yet. One account going quiet as another appears is itself a hint, and it is the provider's best clue in the last row above. Your internet provider and the entry gateways can also see when routes open and close. Keeping all four open all the time would hide those moments and cost the 3.3 GB an hour.

### Live run

`npm run accounts` opens the wallet page, shows each account in turn, and checks that no exit saw two of them. It then measures an idle route under three of Nym's traffic settings. The result goes to the terminal and to `report/accounts.md`. `npm run wallet` opens the same page to click through.

One run on December 22, 2026, in Chrome 158 on one Windows laptop, against BSC testnet:

- Four accounts were shown, then the first one again. They left through 5 different exits, and no exit carried two accounts.
- First balance after 21.9 to 30.6 s. No refresh failed.
- 59.8 MB up and 43.3 MB down in 260 s.

| One idle route | Up | Down | Per hour |
|---|---|---|---|
| Nym's defaults | 136 KB/s | 100 KB/s | 0.85 GB |
| Cover traffic off | not measured, the check timed out | | |
| Cover traffic and steady stream off | 0 KB/s | 0 KB/s | 0 GB |

What this run does not show:

- It is one run on one laptop, with testnet reads only. No transaction was sent.
- The list of what each exit carried comes from the wallet's own record of what it sent, not from a provider's log. The exit is a node key read from the Nym SDK's own log.
- The linkability table above is a model. This run did not measure it.

## Cover traffic

The wallet page keeps Nym's defaults: cover traffic and the steady packet stream are both on. Together they make it hard to see when you are really doing something. With both off an idle route costs nothing, but every packet that leaves is then a real one, so its timing shows. The wallet does not offer that. If it ever does, it has to be a choice you make yourself, with this cost stated.

`npm run live` turns cover traffic **off**, which is faster and weaker: someone watching both ends of the mixnet can match timing more easily. The report states the setting. `npm run live:cover` leaves it on.

## Clearnet exceptions

The tunnel needs two kinds of clearnet link before it exists: the nym-api (`validator.nymtech.net`, with fronted mirrors built into smolmix-wasm 0.3.7) and the entry gateway WebSocket. Everything else goes through the mixnet.

## Known limits

- The CSP allows any `wss:` host because the gateway is picked at run time. Pinning `preferredGateway` will let the CSP name one host.
- The page's route worker is about 18.5 MB, almost all of it the inlined WASM.
- The leak guard sees new sockets only. A container firewall check is planned for reused sockets, bare DNS queries and child processes.
