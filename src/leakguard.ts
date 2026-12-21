import dc from 'node:diagnostics_channel';
import type { Socket } from 'node:net';

export interface SocketSeen {
  source: 'net' | 'udp' | 'undici';
  host: string;
  port?: number;
  allowed: boolean;
}

/**
 * Node leak guard. Watches every new TCP socket (net.client.socket), UDP socket
 * (udp.socket) and every undici connect (fetch and WebSocket in Node 22), from
 * before the tunnel starts. Anything to a host outside the allowlist is a leak.
 *
 * Limits: it sees new sockets only, not data on a socket reused from before it
 * started, and not child processes. The container firewall check covers those.
 */
export class LeakGuard {
  readonly seen: SocketSeen[] = [];
  private allow: Set<string>;
  private learnGateways: boolean;
  private unsubs: Array<() => void> = [];

  constructor(allowHosts: readonly string[], opts: { learnGatewayFromWebSocket?: boolean } = {}) {
    this.allow = new Set(allowHosts.map((h) => h.toLowerCase()));
    this.learnGateways = opts.learnGatewayFromWebSocket ?? false;
  }

  /** Hosts learned at run time (the entry gateway the tunnel picked). */
  readonly learned = new Set<string>();

  isAllowed(host: string): boolean {
    const h = host.toLowerCase().replace(/^\[|\]$/g, '');
    return this.allow.has(h) || this.learned.has(h);
  }

  private record(s: Omit<SocketSeen, 'allowed'>): void {
    this.seen.push({ ...s, allowed: this.isAllowed(s.host) });
  }

  start(): this {
    const onNet = (msg: unknown) => {
      const socket = (msg as { socket: Socket & { _host?: string } }).socket;
      const note = () => this.record({ source: 'net', host: socket._host ?? socket.remoteAddress ?? 'unknown', port: socket.remotePort });
      socket.once('connect', note);
      socket.once('error', () => { if (!socket.remoteAddress) note(); });
    };
    const onUdp = (msg: unknown) => {
      // A UDP socket is a leak on its own: the wallet never needs one outside the tunnel.
      void msg;
      this.record({ source: 'udp', host: 'udp-socket' });
    };
    const onUndici = (msg: unknown) => {
      const p = (msg as { connectParams?: { hostname?: string; host?: string; port?: string | number; protocol?: string } }).connectParams ?? {};
      const host = (p.hostname ?? p.host ?? 'unknown').toLowerCase();
      this.record({ source: 'undici', host, port: p.port === undefined || p.port === '' ? undefined : Number(p.port) });
    };
    const onRequest = (msg: unknown) => {
      // undici rewrites wss: to https: before it connects, so beforeConnect cannot tell a WebSocket
      // from a fetch. The request can: it asks for a websocket upgrade. It is created before the
      // connect, and the tunnel's first WebSocket goes to the entry gateway.
      if (!this.learnGateways || this.learned.size > 0) return;
      const r = (msg as { request?: { origin?: string | URL; upgrade?: string | boolean | null } }).request;
      if (r?.upgrade === 'websocket' && r.origin) this.learned.add(new URL(r.origin).hostname.toLowerCase());
    };
    for (const [name, fn] of [['net.client.socket', onNet], ['udp.socket', onUdp], ['undici:client:beforeConnect', onUndici], ['undici:request:create', onRequest]] as const) {
      dc.subscribe(name, fn);
      this.unsubs.push(() => dc.unsubscribe(name, fn));
    }
    return this;
  }

  stop(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
  }

  leaks(): SocketSeen[] {
    // Re-check: a gateway learned later clears earlier undici records for that host.
    return this.seen.filter((s) => !this.isAllowed(s.host) && s.host !== 'unknown');
  }
}
