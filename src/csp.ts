import { NYM_BOOTSTRAP_HOSTS } from './config.js';

/**
 * The page's security policy. It may reach itself, Nym's bootstrap hosts and a wss gateway, and
 * nothing else, so a direct call to the RPC is refused by the browser. Any wss host is allowed
 * because each route picks its gateway at run time.
 */
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  `connect-src 'self' ${NYM_BOOTSTRAP_HOSTS.map((h) => `https://${h}`).join(' ')} wss: data: blob:`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
].join('; ');
