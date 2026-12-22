import { bscTestnet } from 'viem/chains';

/** The spike only ever talks to BSC testnet (chain id 97). Mainnet is refused. */
export const CHAIN = bscTestnet;
export const TESTNET_CHAIN_ID = 97;
export const MAINNET_CHAIN_ID = 56;

/** BNB Chain's own public testnet seed node. Final URL, so no redirect (mix-fetch turns a redirected POST into a GET). */
export const DEFAULT_RPC_URL = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';

/** BEP-20 tokens on BSC testnet, as listed in Chainlink's CCIP directory (fee tokens). */
export const TESTNET_TOKENS = {
  WBNB: '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd',
  LINK: '0x84b9B910527Ad5C03A9Ca831909E21e236EA7b06',
} as const;

/**
 * Hosts the Nym tunnel itself needs on the clearnet before the tunnel exists.
 * Taken from the strings inside smolmix-wasm 0.3.7 (nym-api and its fronted mirrors).
 * The entry gateway host is chosen at run time, so the guard learns it from the
 * first WebSocket the tunnel opens unless a gateway is pinned.
 */
export const NYM_BOOTSTRAP_HOSTS = [
  'validator.nymtech.net',
  'rpc.nymtech.net',
  'nymvpn.com',
  'nym-frontdoor.global.ssl.fastly.net',
  'nymvpn-frontdoor.global.ssl.fastly.net',
  'nym-frontdoor.vercel.app',
] as const;

/** Echo services used for the source-IP check. Each returns the caller's IP as plain text. */
export const IP_ECHO_URLS = ['https://api.ipify.org', 'https://icanhazip.com', 'https://ifconfig.me/ip'] as const;

/** Documentation IP (RFC 5737) that replaces the real direct IP in anything published. */
export const REDACTED_IP = '203.0.113.7';

/**
 * Name resolvers, asked over HTTPS from inside the tunnel, in this order. These are the SDK's own
 * three. The SDK asks Quad9 first, but on all 8 routes of a live run on December 22, 2026, that
 * failed and Cloudflare then answered, after 8 to 12 s in all. So Cloudflare goes first here. It
 * sees what it already saw: an exit's address asking for the RPC's name, never the wallet's own.
 */
export const RESOLVERS = ['https://1.1.1.1/dns-query', 'https://9.9.9.9/dns-query', 'https://8.8.8.8/dns-query'] as const;
